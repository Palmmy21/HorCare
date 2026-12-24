import type { VercelRequest, VercelResponse } from '@vercel/node';
import { db, admin } from './_firebase.js';
import { buildBillFlex, linePush, runPooled, roomLineToken } from './_line.js';
import { invoicePay, loadPayAccount } from './_payment-qr.js';
import { appBaseUrl } from './_notify.js';
import { issuerFor } from '../src/shared/billIssuer.js';
import { resolveDueDate } from '../src/shared/billDue.js';
import { portalLinkFor } from './_portal-link.js';

import { errorInfo } from '../src/shared/errorInfo.js';
import type { MonthlyBill } from '../src/types/index.js';
import { autoPostSafe } from './_ledger-auto.js';
import { authorize } from './_rbac.js';
import { requireLinePlan } from './_plan-gate.js';
import { SEND_BILLS_PERMISSION } from '../src/shared/permissions.js';
import { needsSending } from '../src/shared/billSendStatus.js';

import { missPatch, sentPatch } from './_bill-send-mark.js';

async function fcmPushToOwner(uid: string, title: string, body: string) {
    try {
        const fcmDoc = await db.doc(`users/${uid}/data/fcm`).get();
        if (!fcmDoc.exists) return;
        const tokensMap: Record<string, { token: string }> = fcmDoc.data()?.tokens ?? {};
        const tokens = Object.values(tokensMap).map(v => v.token).filter(Boolean);
        if (tokens.length === 0) return;
        await admin.messaging().sendEachForMulticast({
            tokens,
            notification: { title, body },
            webpush: { notification: { icon: '/logo-icon.png', badge: '/logo-icon.png', lang: 'th' }, fcmOptions: { link: '/' } },
        });
    } catch { /* best-effort, don't fail the main operation */ }
}

// หอใหญ่อาจมี 100-200 ห้อง การยิง LINE push พร้อมกันทั้งหมดจะโดน rate-limit (429)
// และเปิด socket จำนวนมากพร้อมกัน — คุมให้ส่งทีละชุดเพื่อให้ scale ถึง 1000 หอได้นิ่ง
const PUSH_CONCURRENCY = 8;

// เผื่อเวลาให้หอใหญ่ส่งครบในครั้งเดียว (ค่า default 10s ของ Vercel ไม่พอสำหรับ 200 ห้อง)
export const config = { maxDuration: 60 };

export default async function handler(req: VercelRequest, res: VercelResponse) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,PATCH,DELETE,POST,PUT');
    res.setHeader('Access-Control-Allow-Headers', 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization');
    
    if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
    }

    if (req.method !== 'POST') {
        res.status(405).json({ error: 'Method not allowed' });
        return;
    }

    try {
        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            res.status(401).json({ error: 'unauthenticated' });
            return;
        }

        const idToken = authHeader.split('Bearer ')[1];
        const decodedToken = await admin.auth().verifyIdToken(idToken);
        const bodyData = req.body?.data || req.body || {};
        // a member of the owner's team sends the owner's bills: only the roles that may (manager, finance)
        let uid = decodedToken.uid;
        if (typeof bodyData.owner_uid === 'string' && bodyData.owner_uid && bodyData.owner_uid !== decodedToken.uid) {
            const ctx = await authorize(req, res, { ownerUid: bodyData.owner_uid, buildingId: bodyData.building_id, permission: SEND_BILLS_PERMISSION });
            if (!ctx) return;
            uid = ctx.ownerUid;
        }
        if (!(await requireLinePlan(res, uid))) return;
        const { building_id } = bodyData;
        // bill_id: send that one room's bill (again, if it was sent before) instead of the whole month
        const billId = typeof bodyData.bill_id === 'string' && bodyData.bill_id ? bodyData.bill_id : null;
        let month = bodyData.month;

        if (!building_id || (!month && !billId)) {
            res.status(400).json({ error: 'Missing building_id or month' });
            return;
        }

        const configSnap = await db.doc(`users/${uid}/buildings/${building_id}/data/config`).get();
        const cfg = configSnap.data() ?? {};
        const dormName       = cfg.bill_customization?.dorm_name || 'หอพัก';
        const dueDay         = cfg.bill_customization?.due_day || 5;
        const payAccount = await loadPayAccount(uid, building_id);
        let appUrl = (process.env.APP_URL ?? '').replace(/\/$/, '');
        if (appUrl && !appUrl.startsWith('http')) appUrl = `https://${appUrl}`;

        /** Push one bill to the LINE of its room and mark it as sent. Throws when LINE refuses it. */
        const pushBill = async (ref: FirebaseFirestore.DocumentReference, bill: FirebaseFirestore.DocumentData, roomData: FirebaseFirestore.DocumentData | undefined) => {
            const portalUrl = appUrl
                ? `${appUrl}/?p=${encodeURIComponent(await portalLinkFor({ ownerUid: uid, buildingId: building_id, roomId: bill.room_id }))}`
                : undefined;
            const roomLang = roomData?.language || cfg.bill_customization?.default_language || 'th';
            const bilingual = !!cfg.bill_customization?.bilingual_mode;
            const secLang = cfg.bill_customization?.secondary_language || 'en';
            const pay = invoicePay(payAccount, bill.total_bill as number, appUrl || appBaseUrl());
            // a branch with several places: the bill carries the name of the unit's own (src/shared/billIssuer.ts)
            const placeName = issuerFor(cfg.bill_customization, roomData?.building_name).name || dormName;
            const messages: object[] = [buildBillFlex(bill as MonthlyBill, placeName, dueDay, String(bill.month ?? month), { portalUrl, lang: roomLang, bilingual, secLang, pay, dueDate: resolveDueDate(bill, cfg.bill_customization, roomData) })];
            const token = await roomLineToken(roomData); // the OA this room linked through
            // linePush quietly does nothing without a token: that must not read as "sent"
            if (!token) throw new Error('ยังไม่ได้ตั้งค่า LINE OA ของห้องนี้');
            await linePush(roomData?.line_user_id as string, messages, token);
            await ref.update(sentPatch(bill.total_bill));
        };
        /** Record what happened when a bill could not go out, so the billing screen can show it (src/shared/billSendStatus.ts). */
        const recordMiss = (ref: FirebaseFirestore.DocumentReference, status: 'failed' | 'not_linked', error?: string) =>
            ref.update(missPatch(status, error)).catch(e => console.error('sendLineBills: could not record the miss', errorInfo(e).message));

        if (billId) {
            const billDoc = await db.doc(`users/${uid}/buildings/${building_id}/bills/${billId}`).get();
            const bill = billDoc.data();
            if (!bill || bill.is_saved !== true) {
                res.status(404).json({ error: 'ไม่พบบิลที่บันทึกแล้วของห้องนี้' });
                return;
            }
            month = bill.month;
            const roomSnap = await db.doc(`users/${uid}/buildings/${building_id}/rooms/${bill.room_id}`).get();
            const roomData = roomSnap.data();
            const lineUserId = roomData?.line_user_id as string | undefined;
            if (!lineUserId) {
                await recordMiss(billDoc.ref, 'not_linked');
                res.status(200).json({ data: { sent: 0, skipped: 1, failed: 0, reason: 'not_linked', results: [`⏭ ห้อง ${bill.room_number} (ยังไม่ลงทะเบียน LINE)`] } });
                return;
            }
            try {
                await pushBill(billDoc.ref, bill, roomData);
            } catch (errRaw) {
                console.error('Send one bill error:', errRaw);
                await recordMiss(billDoc.ref, 'failed', errorInfo(errRaw).message);
                res.status(502).json({ error: `ส่งบิลห้อง ${bill.room_number} ไม่สำเร็จ: ${errorInfo(errRaw).message}` });
                return;
            }
            console.log(`sendLineBills uid=${uid} building=${building_id} bill=${billId} room=${bill.room_number} sent=1`);
            await autoPostSafe(uid, building_id);
            res.status(200).json({ data: { sent: 1, skipped: 0, failed: 0, results: [`✅ ห้อง ${bill.room_number}`] } });
            return;
        }

        const [monthBillsSnap, roomsSnap] = await Promise.all([
            db.collection(`users/${uid}/buildings/${building_id}/bills`)
                .where('month', '==', String(month))
                .get(),
            db.collection(`users/${uid}/buildings/${building_id}/rooms`).get(),
        ]);

        // only_unsent: the rooms still waiting for this month's bill (never sent, failed, not on LINE yet, or whose amount
        // changed after it went out), so pressing it again never sends a tenant the same bill twice
        const onlyUnsent = bodyData.only_unsent === true;
        const billDocs = monthBillsSnap.docs.filter(d => d.data().is_saved === true && (!onlyUnsent || needsSending(d.data())));

        console.log(`sendLineBills uid=${uid} building=${building_id} month=${month} month_bills=${monthBillsSnap.size} saved=${billDocs.length}`);

        if (billDocs.length === 0) {
            res.status(200).json({ data: { sent: 0, skipped: 0, failed: 0, message: onlyUnsent ? 'ทุกห้องที่มีบิลได้รับบิลเดือนนี้แล้ว' : 'ไม่มีบิลที่บันทึกแล้วในเดือนนี้' } });
            return;
        }

        const roomsMap = new Map();
        roomsSnap.docs.forEach(doc => roomsMap.set(doc.id, doc.data()));

        let sent = 0;
        let skipped = 0;
        let failed = 0;
        const results: string[] = [];

        await runPooled(billDocs, PUSH_CONCURRENCY, async (billDoc: FirebaseFirestore.QueryDocumentSnapshot) => {
            const bill = billDoc.data();
            const roomData = roomsMap.get(bill.room_id);
            const lineUserId = roomData?.line_user_id as string | undefined;

            if (!lineUserId) {
                skipped++;
                results.push(`⏭ ห้อง ${bill.room_number} (ยังไม่ลงทะเบียน LINE)`);
                await recordMiss(billDoc.ref, 'not_linked');
                return;
            }

            try {
                await pushBill(billDoc.ref, bill, roomData);
                sent++;
                results.push(`✅ ห้อง ${bill.room_number}`);
            } catch (errRaw) {
                const err = errorInfo(errRaw);
                failed++;
                results.push(`❌ ห้อง ${bill.room_number}: ${err.message}`);
                await recordMiss(billDoc.ref, 'failed', err.message);
            }
        });

        console.log(`sendLineBills uid=${uid} building=${building_id} month=${month} sent=${sent} skipped=${skipped} failed=${failed} only_unsent=${onlyUnsent}`);

        if (sent > 0 || failed > 0) {
            await fcmPushToOwner(
                uid,
                failed > 0 ? `⚠️ ส่งบิลไม่สำเร็จ ${failed} ห้อง` : `✅ ส่งบิลสำเร็จ ${sent} ห้อง`,
                `เดือน ${month} · ส่งแล้ว ${sent} ห้อง · ข้ามไป ${skipped} ห้อง (ยังไม่ลงทะเบียน LINE)${failed > 0 ? ` · ไม่สำเร็จ ${failed} ห้อง` : ''}`,
            );
        }

        await autoPostSafe(uid, building_id); // the bills just issued become receivables in the books
        res.status(200).json({ data: { sent, skipped, failed, results } });

    } catch (errorRaw) {
        console.error('Send bills error:', errorRaw);
        res.status(500).json({ error: 'Internal Server Error' });
    }
}
