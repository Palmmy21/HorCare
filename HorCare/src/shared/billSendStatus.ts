// Has each room of a billing month had its bill (ใบแจ้งหนี้)? Worked out from what the bill records when it goes out
// on LINE (api/_bill-send-mark.ts) and from the room itself. Shared by the billing screen and /api/send-line-bills.

/** The bill fields this reads. Bills sent before Dec 2026 carry only is_notified. */
export interface BillSendFacts {
    is_saved?: boolean;
    is_notified?: boolean;
    total_bill?: number;
    /** ISO time of the last successful LINE send (the bill or a reminder carrying it). */
    line_sent_at?: string | null;
    /** total_bill at that send; a different total now means the tenant has the old amount. */
    line_sent_total?: number | null;
    /** The last try: 'sent', 'failed' (LINE refused) or 'not_linked' (skipped: the room is not on LINE). */
    line_send_status?: 'sent' | 'failed' | 'not_linked' | null;
    line_send_attempted_at?: string | null;
    line_send_error?: string | null;
}

export interface RoomSendFacts {
    line_user_id?: string | null;
    /** LINE says this account can't be messaged (never added the OA, or blocked it). */
    line_unreachable?: boolean | null;
}

export type BillSendState =
    /** The tenant has this month's bill with the current amount. */
    | 'sent'
    /** Sent, but the amount changed afterwards (meters re-recorded, a charge or discount added): the tenant has the old one. */
    | 'changed'
    /** Tried and LINE refused it. */
    | 'failed'
    /** The room is not on LINE: the bill has to be handed over another way (print / picture). */
    | 'not_linked'
    /** A bill, on LINE, never sent. */
    | 'not_sent'
    /** No bill this month yet: meters not recorded / rent bill not issued. */
    | 'no_bill'
    /** No bill and the room is empty: nothing to send. */
    | 'vacant';

/** True when the bill as it is now has gone out on LINE. */
export function billIsSent(bill: BillSendFacts): boolean {
    if (bill.line_sent_at) {
        // re-recording the meters clears is_notified even when nothing changed: the amount decides
        return bill.line_sent_total == null || Number(bill.line_sent_total) === Number(bill.total_bill ?? 0);
    }
    return bill.is_notified === true; // older bills: only the flag
}

/** The last try failed after (or without) the last successful send. */
export function lastTryFailed(bill: BillSendFacts): boolean {
    if (bill.line_send_status !== 'failed') return false;
    if (!bill.line_sent_at || !bill.line_send_attempted_at) return true;
    return bill.line_send_attempted_at > bill.line_sent_at;
}

/** Bills "send to the rooms still waiting" picks: saved, and not sent as they are now. */
export function needsSending(bill: BillSendFacts): boolean {
    return bill.is_saved === true && !billIsSent(bill);
}

export function billSendState(bill: BillSendFacts | null | undefined, room: RoomSendFacts, opts: { vacant?: boolean } = {}): BillSendState {
    if (!bill || bill.is_saved !== true) return opts.vacant ? 'vacant' : 'no_bill';
    if (billIsSent(bill)) return 'sent';
    if (bill.line_sent_at || bill.is_notified) return 'changed';
    if (!room.line_user_id) return 'not_linked';
    if (lastTryFailed(bill)) return 'failed';
    return 'not_sent';
}

/** A short Thai label and a tone for the badge. */
export const SEND_STATE_LABEL: Record<BillSendState, { label: string; tone: 'success' | 'warning' | 'danger' | 'muted' | 'info' }> = {
    sent: { label: 'ส่งบิลแล้ว', tone: 'success' },
    changed: { label: 'ยอดเปลี่ยนหลังส่ง', tone: 'warning' },
    failed: { label: 'ส่งไม่สำเร็จ', tone: 'danger' },
    not_linked: { label: 'ยังไม่ผูก LINE', tone: 'warning' },
    not_sent: { label: 'ยังไม่ได้ส่ง', tone: 'info' },
    no_bill: { label: 'ยังไม่ออกบิล', tone: 'danger' },
    vacant: { label: 'ห้องว่าง', tone: 'muted' },
};

/** States that still need something from the owner this month. */
export const MISSING_STATES: readonly BillSendState[] = ['changed', 'failed', 'not_linked', 'not_sent', 'no_bill'];

export interface SendSummary {
    counts: Record<BillSendState, number>;
    /** Rooms that should get a bill this month (everything but vacant). */
    due: number;
    /** Of those, still waiting. */
    missing: number;
    /** Waiting and can be sent on LINE right now (changed / failed / not_sent, room on LINE). */
    sendableNow: number;
}

export function summarizeSendStates(rows: { state: BillSendState; onLine: boolean }[]): SendSummary {
    const counts = { sent: 0, changed: 0, failed: 0, not_linked: 0, not_sent: 0, no_bill: 0, vacant: 0 } as Record<BillSendState, number>;
    let sendableNow = 0;
    for (const r of rows) {
        counts[r.state]++;
        if (r.onLine && (r.state === 'changed' || r.state === 'failed' || r.state === 'not_sent')) sendableNow++;
    }
    const due = rows.length - counts.vacant;
    const missing = MISSING_STATES.reduce((n, s) => n + counts[s], 0);
    return { counts, due, missing, sendableNow };
}

/** How a room gets its bill: by reading its meters, by saving a flat-rate (เหมาจ่าย) bill on the meter page, or as a rent bill (no meters). */
export type BillingWay = 'meter' | 'flat' | 'no_meters';

export interface UtilityMode { type: 'normal' | 'flat_rate_tier'; excess_unit_rate?: number | null }

/**
 * A room billed by the unit, or flat with an excess rate, needs its meters read; flat with no excess only needs the bill
 * saved on the meter page (a rent bill would leave the flat charge out); a unit without meters gets a rent bill.
 */
export function billingWayOf(hasMeters: boolean, elec: UtilityMode, water: UtilityMode): BillingWay {
    if (!hasMeters) return 'no_meters';
    const needsReading = (m: UtilityMode) => m.type !== 'flat_rate_tier' || (m.excess_unit_rate ?? 0) > 0;
    return needsReading(elec) || needsReading(water) ? 'meter' : 'flat';
}

/** Why a room has no bill yet, and what to do. */
export const NO_BILL_HINT: Record<BillingWay, string> = {
    meter: 'รอจดมิเตอร์',
    flat: 'เหมาจ่าย ยังไม่ได้บันทึกบิลที่หน้าจดมิเตอร์',
    no_meters: 'ไม่มีมิเตอร์ กด "ออกบิลค่าเช่า" ได้เลย',
};
