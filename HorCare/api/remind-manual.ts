import type { VercelRequest, VercelResponse } from '@vercel/node';
import { db, admin } from './_firebase.js';
import { buildBillFlex, linePush, runPooled, thaiMonthLabel, roomLineToken } from './_line.js';
import { invoicePay, loadPayAccount } from './_payment-qr.js';
import { appBaseUrl } from './_notify.js';
import { portalLinkFor } from './_portal-link.js';
import { resolveDueDate } from '../src/shared/billDue.js';

import { errorInfo } from '../src/shared/errorInfo.js';
import type { MonthlyBill } from '../src/types/index.js';
import { authorize } from './_rbac.js';
import { requireLinePlan } from './_plan-gate.js';
import { SEND_BILLS_PERMISSION } from '../src/shared/permissions.js';
import { sentPatch } from './_bill-send-mark.js';

const PUSH_CONCURRENCY = 8;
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
        // a member of the owner's team chases the owner's bills: the same roles that may send them (manager, finance)
        let uid = decodedToken.uid;
        if (typeof bodyData.owner_uid === 'string' && bodyData.owner_uid && bodyData.owner_uid !== decodedToken.uid) {
            const ctx = await authorize(req, res, { ownerUid: bodyData.owner_uid, buildingId: bodyData.building_id, permission: SEND_BILLS_PERMISSION });
            if (!ctx) return;
            uid = ctx.ownerUid;
        }
        if (!(await requireLinePlan(res, uid))) return;
        const { building_id, month } = bodyData;
        
        if (!building_id || !month) {
            res.status(400).json({ error: 'Missing building_id or month' });
            return;
        }

        const configSnap = await db.doc(`users/${uid}/buildings/${building_id}/data/config`).get();
        const cfg = configSnap.data() ?? {};
        const dormName       = cfg.bill_customization?.dorm_name || 'หอพัก';
        const dueDay         = Number(cfg.bill_customization?.due_day) || 5;
        const payAccount = await loadPayAccount(uid, building_id);
        let appUrl = (process.env.APP_URL ?? '').replace(/\/$/, '');
        if (appUrl && !appUrl.startsWith('http')) appUrl = `https://${appUrl}`;

        const [allBillsSnap, roomsSnap] = await Promise.all([
            db.collection(`users/${uid}/buildings/${building_id}/bills`).get(),
            db.collection(`users/${uid}/buildings/${building_id}/rooms`).get(),
        ]);

        const billDocs = allBillsSnap.docs.filter(d => {
            const data = d.data();
            return String(data.month) === String(month) && data.is_saved === true && data.payment_status !== 'paid' && data.payment_status !== 'pending';
        });

        console.log(`remindManualBills uid=${uid} building=${building_id} month=${month} total_bills=${allBillsSnap.size} unpaid_matched=${billDocs.length}`);

        if (billDocs.length === 0) {
            res.status(200).json({ data: { sent: 0, skipped: 0, message: 'ไม่มีบิลที่ค้างชำระในเดือนนี้' } });
            return;
        }

        const roomsMap = new Map();
        roomsSnap.docs.forEach(doc => roomsMap.set(doc.id, doc.data()));

        let sent = 0;
        let skipped = 0;
        const results: string[] = [];

        await runPooled(billDocs, PUSH_CONCURRENCY, async (billDoc: FirebaseFirestore.QueryDocumentSnapshot) => {
            const bill = billDoc.data();
            const roomData = roomsMap.get(bill.room_id);
            const lineUserId = roomData?.line_user_id as string | undefined;

            if (!lineUserId) {
                skipped++;
                results.push(`⏭ ห้อง ${bill.room_number} (ยังไม่ลงทะเบียน LINE)`);
                return;
            }

            try {
                const monthThai = thaiMonthLabel(bill.month as string);
                const amount = `฿${Number(bill.total_bill ?? 0).toLocaleString()}`;
                
                // For manual reminder, we just send a gentle overdue/reminder message regardless of days until due
                const text = `⚠️ แจ้งเตือนยอดค้างชำระ\nบิลห้อง ${bill.room_number} รอบ ${monthThai}\nยอดค้างชำระ ${amount}\n\nรบกวนชำระและส่งสลิปในแชทนี้นะคะ 🙏`;

                const portalUrl = appUrl
                    ? `${appUrl}/?p=${encodeURIComponent(await portalLinkFor({ ownerUid: uid, buildingId: building_id, roomId: bill.room_id }))}`
                    : undefined;

                const roomLang = roomData?.language || cfg.bill_customization?.default_language || 'th';
                const bilingual = !!cfg.bill_customization?.bilingual_mode;
                const secLang = cfg.bill_customization?.secondary_language || 'en';

                const messages: object[] = [
                    { type: 'text', text },
                    buildBillFlex(bill as MonthlyBill, dormName, dueDay, month, {
                        portalUrl, lang: roomLang, bilingual, secLang,
                        dueDate: resolveDueDate(bill, cfg.bill_customization, roomData),
                        pay: invoicePay(payAccount, bill.total_bill as number, appUrl || appBaseUrl()),
                    })
                ];

                const token = await roomLineToken(roomData);
                if (!token) throw new Error('ยังไม่ได้ตั้งค่า LINE OA ของห้องนี้'); // linePush does nothing without one
                await linePush(lineUserId, messages, token);
                
                await billDoc.ref.update({
                    last_reminded_at: new Date().toISOString(),
                    reminder_count: admin.firestore.FieldValue.increment(1),
                    ...sentPatch(bill.total_bill), // the reminder carries the whole bill, so the room has it now
                });
                
                sent++;
                results.push(`✅ ห้อง ${bill.room_number}`);
            } catch (errRaw) {
                const err = errorInfo(errRaw);
                results.push(`❌ ห้อง ${bill.room_number}: ${err.message}`);
            }
        });

        res.status(200).json({ data: { sent, skipped, results } });

    } catch (errorRaw) {
        console.error('Manual remind error:', errorRaw);
        res.status(500).json({ error: 'Internal Server Error' });
    }
}
