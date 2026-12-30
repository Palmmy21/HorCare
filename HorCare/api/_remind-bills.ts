import type { VercelRequest, VercelResponse } from '@vercel/node';
import { db, admin } from './_firebase.js';
import { linePush, buildBillFlex, thaiMonthLabel, runPooled, roomLineToken } from './_line.js';
import { lineGate } from './_plan-gate.js';
import { invoicePay, loadPayAccount } from './_payment-qr.js';
import { appBaseUrl } from './_notify.js';
import type { BillLanguage, LateFeeConfig, MonthlyBill } from '../src/types/index.js';
import { upsertLateFee } from './_late-fees.js';
import { resolveDueDate, type DueRoom } from '../src/shared/billDue.js';
import { enabledAutoBills, type AutoBillDoc } from './_auto-bill-settings.js';
import { coversMonth, sentToday } from '../src/shared/autoBill.js';

/**
 * ทวงบิลอัตโนมัติ (Vercel Cron — ดู vercel.json, รันทุกวัน 09:00 เวลาไทย)
 *
 * สแกนบิลที่บันทึกแล้วแต่ยังไม่จ่ายของเดือนนี้+เดือนก่อน แล้วส่งแจ้งเตือน LINE
 * ให้ลูกหอที่ผูกห้องไว้ ตามจังหวะ:
 *   • 2 วันก่อนครบกำหนด  → เตือนล่วงหน้า
 *   • วันครบกำหนด        → เตือนวันสุดท้าย
 *   • เลยกำหนด           → เตือนซ้ำทุก 3 วัน (เพดานรวม MAX_REMINDERS ครั้ง กันสแปม)
 *
 * ทุกบิลที่เลยกำหนด + วันผ่อนผัน จะได้ค่าปรับชำระล่าช้าเป็น fine (ถ้าเปิดใน config.late_fee — ดู _late-fees.ts)
 *
 * ข้ามบิลที่ payment_status เป็น 'paid' (จ่ายแล้ว) และ 'pending' (ส่งสลิปแล้ว
 * รอเจ้าของยืนยัน — ลูกหอทำหน้าที่ของเขาแล้ว ไม่ควรโดนทวง)
 *
 * สาขาที่เปิดส่งบิลอัตโนมัติ (_auto-send-bills.ts): ไม่ทวงบิลที่ผู้เช่ายังไม่เคยได้รับ และไม่ทวงในวันเดียวกับที่เพิ่งส่งบิล
 */

const PUSH_CONCURRENCY = 8;
const MAX_REMINDERS = 6;          // เพดานรวมต่อบิล กันทวงไม่รู้จบ
const OVERDUE_EVERY_DAYS = 3;

export const config = { maxDuration: 60 };

function pad(n: number): string { return String(n).padStart(2, '0'); }

/** วันนี้ตามเวลาไทย (cron/serverless รันเป็น UTC) */
function todayICT(): { y: number; m: number; d: number } {
    const t = new Date(Date.now() + 7 * 3600_000);
    return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
    // fail closed เหมือน prune-slips — ไม่มี secret = ปฏิเสธทุก request
    const secret = process.env.CRON_SECRET;
    if (!secret || req.headers['authorization'] !== `Bearer ${secret}`) {
        res.status(401).send('Unauthorized');
        return;
    }

    const today = todayICT();
    const curMonth = `${today.y}-${pad(today.m)}`;
    const prevMonth = today.m === 1 ? `${today.y - 1}-12` : `${today.y}-${pad(today.m - 1)}`;
    const todayKey = `${today.y}-${pad(today.m)}-${pad(today.d)}`;

    try {
        // ต้องมี composite index แบบ COLLECTION_GROUP (month, is_saved) — ดู firestore.indexes.json
        const snap = await db
            .collectionGroup('bills')
            .where('month', 'in', [prevMonth, curMonth])
            .where('is_saved', '==', true)
            .get();

        // เฉพาะบิลใต้ users/{uid}/buildings/{bid}/bills ที่ยังไม่จ่ายและยังไม่ส่งสลิป
        const candidates = snap.docs.filter(d => {
            const status = d.data().payment_status;
            if (status === 'paid' || status === 'pending') return false;
            const parts = d.ref.path.split('/');
            return parts.length === 6 && parts[0] === 'users' && parts[2] === 'buildings';
        });

        // โหลด config + rooms ครั้งเดียวต่อตึก (ไม่ใช่ต่อบิล)
        const byBuilding = new Map<string, FirebaseFirestore.QueryDocumentSnapshot[]>();
        for (const d of candidates) {
            const [, uid, , bid] = d.ref.path.split('/');
            const key = `${uid}/${bid}`;
            if (!byBuilding.has(key)) byBuilding.set(key, []);
            byBuilding.get(key)!.push(d);
        }

        let reminded = 0, skipped = 0, failed = 0, lateFeesCharged = 0;

        // branches that send bills by themselves on a set day; unreadable = none, and reminders go on as before
        const autoSend = new Map<string, AutoBillDoc>((await enabledAutoBills().catch(err => {
            console.error('remind-bills: auto-send settings unavailable:', (err as Error).message);
            return [] as AutoBillDoc[];
        })).map(s => [`${s.owner_uid}/${s.building_id}`, s]));

        // LINE reminders are a paid-plan feature; late fees are charged on every plan
        const canSendLine = lineGate();
        for (const [key, bills] of byBuilding) {
            const [uid, bid] = key.split('/');
            const base = `users/${uid}/buildings/${bid}`;
            const lineAllowed = await canSendLine(uid);
            const auto = autoSend.get(key);

            const [cfgSnap, roomsSnap, payAccount] = await Promise.all([
                db.doc(`${base}/data/config`).get(),
                db.collection(`${base}/rooms`).get(),
                loadPayAccount(uid, bid),
            ]);
            const cfg = cfgSnap.data() ?? {};
            const dormName = cfg.bill_customization?.dorm_name || 'หอพัก';
            const dueDay = Number(cfg.bill_customization?.due_day) || 5;
            const lineByRoom = new Map<string, string>();
            const channelByRoom = new Map<string, unknown>(); // the OA each room linked through
            const langByRoom = new Map<string, BillLanguage>();
            const dueByRoom = new Map<string, DueRoom>(); // a room's own due day
            roomsSnap.docs.forEach(r => {
                const rdata = r.data();
                if (rdata.line_user_id) lineByRoom.set(r.id, rdata.line_user_id);
                if (rdata.line_channel) channelByRoom.set(r.id, rdata.line_channel);
                if (rdata.language) langByRoom.set(r.id, rdata.language as BillLanguage);
                if (rdata.due_day) dueByRoom.set(r.id, { due_day: rdata.due_day });
            });

            await runPooled(bills, PUSH_CONCURRENCY, async (billDoc) => {
                const bill = billDoc.data();
                // due on the due day counted from the day the bill was issued (this month, or the next when issued after it)
                const dueDate = resolveDueDate(bill, { ...cfg.bill_customization, due_day: dueDay }, dueByRoom.get(bill.room_id))
                    || `${bill.month}-${pad(Math.min(dueDay, 28))}`;

                // Late fee first: it applies whether or not the tenant has LINE, and on days with no reminder too.
                let lateFee = 0;
                try {
                    lateFee = await upsertLateFee(base, {
                        id: billDoc.id, room_id: bill.room_id as string, room_number: bill.room_number as string, month: bill.month as string,
                    }, cfg.late_fee as LateFeeConfig | undefined, dueDate, todayKey);
                    if (lateFee > 0) lateFeesCharged++;
                } catch (err) {
                    console.error(`late fee failed (${billDoc.ref.path}):`, (err as Error).message);
                }

                const lineUserId = lineAllowed ? lineByRoom.get(bill.room_id) : undefined;
                if (!lineUserId) { skipped++; return; }

                // on a set send day: nobody is chased for a bill they have not been sent, or were sent this morning
                if (auto && coversMonth(auto, bill.month as string) && ((!bill.line_sent_at && !bill.is_notified) || sentToday(bill, todayKey))) { skipped++; return; }

                const count = Number(bill.reminder_count) || 0;
                if (count >= MAX_REMINDERS) { skipped++; return; }

                // กันยิงซ้ำวันเดียวกัน (เผื่อ cron ถูก retry)
                const last = bill.last_reminded_at as string | undefined;
                if (last) {
                    const lastICT = new Date(new Date(last).getTime() + 7 * 3600_000);
                    const lastKey = `${lastICT.getUTCFullYear()}-${pad(lastICT.getUTCMonth() + 1)}-${pad(lastICT.getUTCDate())}`;
                    if (lastKey === todayKey) { skipped++; return; }
                }

                const [dy, dm, due] = dueDate.split('-').map(Number);
                const daysUntilDue = Math.round(
                    (Date.UTC(dy, dm - 1, due) - Date.UTC(today.y, today.m - 1, today.d)) / 86400000,
                );

                let text: string | null = null;
                const monthThai = thaiMonthLabel(bill.month as string);
                const amount = `฿${Number(bill.total_bill ?? 0).toLocaleString()}`;
                if (daysUntilDue === 2) {
                    text = `🔔 แจ้งเตือนค่ะ บิลห้อง ${bill.room_number} รอบ ${monthThai} ยอด ${amount}\nจะครบกำหนดชำระในอีก 2 วัน (วันที่ ${due})\n\nชำระแล้วส่งสลิปในแชทนี้ได้เลยค่ะ 🙏`;
                } else if (daysUntilDue === 0) {
                    text = `📢 วันนี้ครบกำหนดชำระบิลห้อง ${bill.room_number} รอบ ${monthThai} ยอด ${amount} ค่ะ\n\nชำระแล้วส่งสลิปในแชทนี้ได้เลยนะคะ 🙏`;
                } else if (daysUntilDue < 0 && (-daysUntilDue) % OVERDUE_EVERY_DAYS === 0) {
                    const feeLine = lateFee > 0 ? `\nค่าปรับชำระล่าช้า ฿${lateFee.toLocaleString()}` : '';
                    text = `⚠️ บิลห้อง ${bill.room_number} รอบ ${monthThai} เลยกำหนดชำระมา ${-daysUntilDue} วันแล้วค่ะ\nยอดค้างชำระ ${amount}${feeLine}\n\nรบกวนชำระและส่งสลิปในแชทนี้นะคะ 🙏`;
                }
                if (!text) { skipped++; return; }

                const roomLang = langByRoom.get(bill.room_id) || cfg.bill_customization?.default_language || 'th';
                const bilingual = !!cfg.bill_customization?.bilingual_mode;
                const secLang = cfg.bill_customization?.secondary_language || 'en';

                try {
                    await linePush(lineUserId, [
                        { type: 'text', text },
                        buildBillFlex(bill as MonthlyBill, dormName, dueDay, bill.month as string, {
                            lang: roomLang, bilingual, secLang, dueDate, pay: invoicePay(payAccount, bill.total_bill as number, appBaseUrl()),
                        }),
                    ], await roomLineToken({ line_channel: channelByRoom.get(bill.room_id) }));
                    await billDoc.ref.update({
                        last_reminded_at: new Date().toISOString(),
                        reminder_count: admin.firestore.FieldValue.increment(1),
                    });
                    reminded++;
                } catch (err) {
                    failed++;
                    console.error(`remind-bills push failed (${billDoc.ref.path}):`, (err as Error).message);
                }
            });
        }

        console.log(`remind-bills: reminded=${reminded} skipped=${skipped} failed=${failed} late_fees=${lateFeesCharged} candidates=${candidates.length}`);
        res.status(200).json({ ok: true, reminded, skipped, failed, late_fees: lateFeesCharged });
    } catch (err) {
        console.error('remind-bills failed:', (err as Error).message);
        res.status(500).json({ ok: false, error: (err as Error).message });
    }
}
