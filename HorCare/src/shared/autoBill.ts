// Sending the month's bills on LINE by itself on a day the owner picks, per branch (ส่งบิลอัตโนมัติ). Pure: the settings
// card, /api/auto-bills and the daily cron (api/_auto-send-bills.ts) all work out dates and outcomes from here.
// Dates are Thai calendar days ("YYYY-MM-DD"). Off until the owner switches it on.
import { needsSending, type BillSendFacts, type RoomSendFacts } from './billSendStatus.js';
import { resolveDueDate, thaiDayOf, type DueBill, type DueSettings } from './billDue.js';

/** Which billing month goes out on the day: the month the day is in, or the one before it. */
export type AutoBillMonth = 'same' | 'previous';

export interface AutoBillInput {
    enabled: boolean;
    /** 1–31; in a shorter month it falls on the last day. */
    day: number;
    bill_month: AutoBillMonth;
    /** A room recorded after the day is sent on the next morning, for LATE_DAYS days; off = the owner sends it. */
    late_rooms: boolean;
}
export interface AutoBillSettings extends AutoBillInput {
    /** The first day this setting counts from: switching it on never sends anything the same day. */
    starts_on: string;
}

/** How many mornings after the day rooms recorded late are still sent. */
export const LATE_DAYS = 7;
/** With late_rooms off, a day the cron missed or did not finish is still made up for this many days. */
export const MAKE_UP_DAYS = 1;
/** LINE refuses a repeated send for 24 hours (X-Line-Retry-Key); an unfinished or failed send is tried again only within it. */
export const RETRY_SAFE_MS = 23 * 3600_000;

const pad = (n: number) => String(n).padStart(2, '0');
const daysIn = (month: string) => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
export const shiftMonth = (month: string, by: number): string => {
    const [y, m] = month.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
};
export const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** The owner's form, or null when something in it is not acceptable. */
export function cleanAutoBill(raw: unknown): AutoBillInput | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    if (typeof r.enabled !== 'boolean' || typeof r.late_rooms !== 'boolean') return null;
    if (typeof r.day !== 'number' || !Number.isInteger(r.day) || r.day < 1 || r.day > 31) return null;
    if (r.bill_month !== 'same' && r.bill_month !== 'previous') return null;
    return { enabled: r.enabled, day: r.day, bill_month: r.bill_month, late_rooms: r.late_rooms };
}

/** The send day inside a calendar month (the last day when the month is shorter). */
export const sendDateIn = (month: string, day: number): string => `${month}-${pad(Math.min(day, daysIn(month)))}`;

/** The first send day on or after `from`. */
export function nextSendDate(day: number, from: string): string {
    const month = from.slice(0, 7);
    const here = sendDateIn(month, day);
    return here >= from ? here : sendDateIn(shiftMonth(month, 1), day);
}

export const billMonthOn = (sendDate: string, which: AutoBillMonth): string =>
    which === 'previous' ? shiftMonth(sendDate.slice(0, 7), -1) : sendDate.slice(0, 7);

/** Is this billing month one the setting sends (its day is not before the setting began)? */
export function coversMonth(s: AutoBillSettings, month: string): boolean {
    return s.enabled && sendDateIn(s.bill_month === 'previous' ? shiftMonth(month, 1) : month, s.day) >= s.starts_on;
}

export interface AutoBillCycle {
    /** The chosen day this belongs to. */
    date: string;
    /** The billing month to send. */
    month: string;
    /** Days since `date`: 0 = the day itself. */
    offset: number;
    /** The last morning rooms recorded late are sent. */
    last: boolean;
}

/** What there is to do today; null when nothing. `done` = the send day already ran to the end (AutoBillRun). */
export function cycleFor(s: AutoBillSettings, today: string, done: (date: string) => boolean): AutoBillCycle | null {
    if (!s.enabled) return null;
    const month = today.slice(0, 7);
    const here = sendDateIn(month, s.day);
    const date = here <= today ? here : sendDateIn(shiftMonth(month, -1), s.day);
    if (date < s.starts_on) return null;
    const offset = daysBetween(date, today);
    const cycle = { date, month: billMonthOn(date, s.bill_month), offset, last: offset === LATE_DAYS };
    if (offset === 0) return cycle;
    if (s.late_rooms) return offset <= LATE_DAYS ? cycle : null;
    return offset <= MAKE_UP_DAYS && !done(date) ? cycle : null;
}

export interface AutoBillFacts extends BillSendFacts, DueBill {
    payment_status?: string;
    /** Set while a send is under way (api/_bill-push.ts); still there afterwards = it was cut off. */
    line_send_lock_at?: string | null;
}

/** What the cron does with one room's bill. */
export type AutoBillOutcome =
    | 'send'
    /** It went out already (by the owner's own press, or an earlier run). Never sent twice. */
    | 'sent'
    /** It went out and the amount changed since: the owner decides whether to send it again. */
    | 'changed'
    /** Paid, or a slip is waiting to be checked. */
    | 'paid'
    /** ฿0: something is missing in the room's rates. */
    | 'zero'
    /** Its due date passed before it could go out. */
    | 'overdue'
    | 'not_linked'
    /** LINE refused it on an earlier day: the owner has been told. */
    | 'failed'
    /** An earlier send was cut off too long ago to be sure it did not arrive. */
    | 'unsure';

export function autoBillOutcome(bill: AutoBillFacts, room: RoomSendFacts, at: { now: number; today: string; dueDate: string }): AutoBillOutcome {
    if (bill.line_sent_at || bill.is_notified) return needsSending(bill) ? 'changed' : 'sent';
    if (bill.payment_status === 'paid' || bill.payment_status === 'pending') return 'paid';
    if (!(Number(bill.total_bill) > 0)) return 'zero';
    if (at.dueDate && at.dueDate < at.today) return 'overdue';
    if (!room.line_user_id) return 'not_linked';
    const age = (iso?: string | null) => (iso ? at.now - Date.parse(iso) : 0);
    if (age(bill.line_send_lock_at) > RETRY_SAFE_MS) return 'unsure';
    if (bill.line_send_status === 'failed' && age(bill.line_send_attempted_at) > RETRY_SAFE_MS) return 'failed';
    return 'send';
}

/** Rooms the owner has to look at after a run, by reason (room numbers). */
export const ATTENTION = ['no_bill', 'not_linked', 'failed', 'unsure', 'overdue', 'zero', 'changed'] as const;
export type AutoBillAttention = (typeof ATTENTION)[number];
export const ATTENTION_LABEL: Record<AutoBillAttention, string> = {
    no_bill: 'ยังไม่ได้จดมิเตอร์/ออกบิล',
    not_linked: 'ยังไม่ผูก LINE',
    failed: 'ส่งไม่สำเร็จ',
    unsure: 'ส่งค้างกลางทาง ไม่แน่ใจว่าถึงหรือไม่',
    overdue: 'ไม่ได้ส่ง เพราะเลยวันครบกำหนดแล้ว',
    zero: 'ไม่ได้ส่ง เพราะยอดเป็น 0 บาท',
    changed: 'ยอดเปลี่ยนหลังส่ง',
};

/** What the latest send day came to: kept with the settings, shown on the card. */
export interface AutoBillRun {
    date: string;
    month: string;
    /** When the last pass over this branch ended. */
    at: string;
    /** Every room was gone through at least once. */
    completed: boolean;
    /** Bills this setting sent for the day, late rooms included. */
    sent: number;
    rooms: Partial<Record<AutoBillAttention, string[]>>;
    /** Rooms that needed nothing from this pass: they had the bill, or had paid. */
    already: number;
    /** Nothing went out: the plan does not include LINE. */
    blocked?: 'plan' | null;
}

const LIST_MAX = 12;
export const roomList = (rooms: string[]): string => {
    const sorted = [...rooms].sort((a, b) => a.localeCompare(b, 'th', { numeric: true }));
    return sorted.slice(0, LIST_MAX).join(', ') + (sorted.length > LIST_MAX ? ` และอีก ${sorted.length - LIST_MAX}` : '');
};

const TH_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
export const thMonth = (month: string): string => `${TH_MONTHS[Number(month.slice(5, 7)) - 1]} ${Number(month.slice(0, 4)) + 543}`;
export const thDay = (day: string): string => `${Number(day.slice(8, 10))} ${thMonth(day.slice(0, 7))}`;

/** The message to the owner; null when there is nothing to say (no room had anything to send). `newly` = bills just sent. */
export function autoBillAlert(name: string, cycle: AutoBillCycle, run: AutoBillRun, newly: number, lateRooms: boolean): { title: string; body: string } | null {
    if (run.blocked === 'plan') {
        return {
            title: `⚠️ ยังไม่ได้ส่งบิลอัตโนมัติ · ${name}`,
            body: `แพ็กเกจตอนนี้ส่ง LINE ไม่ได้ บิลรอบ ${thMonth(cycle.month)} จึงยังไม่ออก ต่ออายุแพ็กเกจหรือส่งบิลทางอื่นให้ผู้เช่า`,
        };
    }
    const lines = ATTENTION.filter(k => run.rooms[k]?.length).map(k => `• ${ATTENTION_LABEL[k]} ${run.rooms[k]!.length} ห้อง: ${roomList(run.rooms[k]!)}`);
    if (!newly && !lines.length && !run.already) return null;
    const title = newly > 0 ? `✅ ส่งบิลอัตโนมัติแล้ว ${newly} ห้อง`
        : !lines.length ? '✅ ทุกห้องได้รับบิลแล้ว ไม่ส่งซ้ำ'
        : run.already ? '⚠️ ยังมีห้องที่ไม่ได้รับบิล'
        : '⚠️ ถึงวันส่งบิลแล้ว แต่ยังไม่มีบิลที่ส่งได้';
    const waiting = !!run.rooms.no_bill?.length;
    if (waiting && cycle.last) lines.push(`ครบ ${LATE_DAYS} วันแล้ว ห้องที่เหลือต้องกดส่งเอง`);
    else if (waiting) lines.push(lateRooms ? 'จดมิเตอร์แล้วระบบส่งให้เช้าวันถัดไป' : 'จดมิเตอร์แล้วกดส่งเองที่หน้าออกบิล & ส่งบิล');
    return {
        title: `${title} · ${name}`,
        body: [`รอบ ${thMonth(cycle.month)}`, ...lines].join('\n'),
    };
}

export interface AutoBillPreview {
    date: string;
    month: string;
    /** Due date of a bill recorded on the send day itself. */
    due: string;
    /** Whole days the tenant then has to pay. */
    daysToPay: number;
    /** A due date just before the send day: bills recorded up to it are already late when the day comes, so they are held. */
    heldUntil: string | null;
}

/** What the next send day would do, for the settings card. */
export function previewAutoBill(s: Pick<AutoBillInput, 'day' | 'bill_month'>, from: string, due?: DueSettings | null): AutoBillPreview {
    const date = nextSendDate(s.day, from);
    const month = billMonthOn(date, s.bill_month);
    const dueFor = (day: string) => resolveDueDate({ month, created_at: `${day}T05:00:00.000Z` }, due);
    const d = dueFor(date);
    // meters are read within days of the send day: look two weeks back
    const early = dueFor(addDays(date, -14));
    return { date, month, due: d, daysToPay: daysBetween(date, d), heldUntil: early && early < date ? early : null };
}

/** The tenant got this bill today (Thai time): no reminder on top of it. */
export const sentToday = (bill: BillSendFacts, today: string): boolean => !!bill.line_sent_at && thaiDayOf(bill.line_sent_at) === today;
