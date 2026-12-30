/**
 * One bill to the LINE of its room, sent once. Used by the owner's press (/api/send-line-bills) and by the send-day cron
 * (/api/auto-send-bills), which can happen at the same moment:
 *
 *   • claimBill   re-reads the bill in a transaction and marks it as being sent, so only one of them sends it
 *   • retry key   the same bill, amount and receiver give LINE the same X-Line-Retry-Key: when a send was cut off before it
 *                 could be recorded, sending again within 24 hours reaches the tenant once (LINE answers 409)
 */
import { createHash } from 'node:crypto';
import { db } from './_firebase.js';
import { buildBillFlex, linePush, roomLineToken } from './_line.js';
import { invoicePay, loadPayAccount } from './_payment-qr.js';
import { appBaseUrl } from './_notify.js';
import { portalLinkFor } from './_portal-link.js';
import { missPatch, sentPatch } from './_bill-send-mark.js';
import { issuerFor } from '../src/shared/billIssuer.js';
import { resolveDueDate } from '../src/shared/billDue.js';
import { needsSending } from '../src/shared/billSendStatus.js';
import { errorInfo } from '../src/shared/errorInfo.js';
import type { MonthlyBill } from '../src/types/index.js';

type Data = FirebaseFirestore.DocumentData;
type Ref = FirebaseFirestore.DocumentReference;

/** Longer than any function may run (maxDuration 60): an older mark was left by a send that was cut off. */
const LOCK_MS = 90_000;

/** The bill as it is now, marked as being sent; or why it is not to be sent. `accept` decides on the fresh data. */
export async function claimBill(ref: Ref, accept: (bill: Data) => boolean): Promise<{ bill: Data } | { skip: 'busy' | 'declined' }> {
    return db.runTransaction(async tx => {
        const bill = (await tx.get(ref)).data();
        if (!bill || bill.is_saved !== true || !accept(bill)) return { skip: 'declined' as const };
        const lock = Date.parse(String(bill.line_send_lock_at ?? ''));
        if (Date.now() - lock < LOCK_MS) return { skip: 'busy' as const };
        tx.update(ref, { line_send_lock_at: new Date().toISOString() });
        return { bill };
    });
}

/** Stable for one bill as it is now; a new amount, or a bill that went out before, gives another key. */
export function billRetryKey(path: string, bill: Data, to: string): string {
    const h = createHash('sha256').update([path, to, bill.total_bill ?? 0, bill.line_sent_at ?? ''].join('|')).digest('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Record why a bill could not go out, so the billing screen can show it (src/shared/billSendStatus.ts). */
export const recordMiss = (ref: Ref, status: 'failed' | 'not_linked', error?: string) =>
    ref.update(missPatch(status, error)).catch(e => console.error('bill push: could not record the miss', errorInfo(e).message));

/** Sends bills of one property. The returned function pushes a claimed bill and marks it sent; it throws when LINE refuses. */
export async function billPusher(uid: string, buildingId: string, cfg: Data) {
    const custom = cfg.bill_customization;
    const dormName = custom?.dorm_name || 'หอพัก';
    const dueDay = custom?.due_day || 5;
    const payAccount = await loadPayAccount(uid, buildingId);
    let appUrl = (process.env.APP_URL ?? '').replace(/\/$/, '');
    if (appUrl && !appUrl.startsWith('http')) appUrl = `https://${appUrl}`;

    return async (ref: Ref, bill: Data, room: Data | undefined): Promise<void> => {
        const portalUrl = appUrl
            ? `${appUrl}/?p=${encodeURIComponent(await portalLinkFor({ ownerUid: uid, buildingId, roomId: bill.room_id }))}`
            : undefined;
        const message = buildBillFlex(
            // a branch with several places: the bill carries the name of the unit's own (src/shared/billIssuer.ts)
            bill as MonthlyBill, issuerFor(custom, room?.building_name).name || dormName, dueDay, String(bill.month),
            {
                portalUrl, lang: room?.language || custom?.default_language || 'th', bilingual: !!custom?.bilingual_mode,
                secLang: custom?.secondary_language || 'en', pay: invoicePay(payAccount, bill.total_bill as number, appUrl || appBaseUrl()),
                dueDate: resolveDueDate(bill, custom, room),
            },
        );
        const token = await roomLineToken(room); // the OA this room linked through
        // linePush quietly does nothing without a token: that must not read as "sent"
        if (!token) throw new Error('ยังไม่ได้ตั้งค่า LINE OA ของห้องนี้');
        const to = room?.line_user_id as string;
        // a deliberate second send of a bill the tenant already has goes without a key, or LINE would drop it
        await linePush(to, [message], token, needsSending(bill) ? { retryKey: billRetryKey(ref.path, bill, to) } : {});
        await ref.update(sentPatch(bill.total_bill));
    };
}
