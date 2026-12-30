// Did a room have a tenant in the month being recorded? Decides whether saving its meters makes a bill or only keeps the
// reading (src/shared/meterReading.ts). Pure.
//
// roomOccupancy.ts answers for today; the month being recorded is often another one, and a room that is empty today may
// have had a tenant for part of it. Rule of thumb: a real tenant's bill is never dropped silently and an empty room is
// never billed silently, so whatever the records do not settle is asked ("ask").
import { effectiveOccupancy, contractOccupancy, type ProfileFacts, type ReservationFacts, type RoomStatus, type StatusOverride } from './roomOccupancy.js';

export type TenancyState =
    /** Someone held the room in the month: bill it. */
    | 'tenant'
    /** Nobody did: keep the reading, no bill. */
    | 'vacant'
    /** The records point both ways: a person has to say. */
    | 'ask'
    /** Nothing is recorded about this room at all. */
    | 'none';

/** Why, without anything about who the tenant is: housekeepers see it, and they may not read tenants. */
export type TenancyWhy = 'tenant' | 'line' | 'moved_out' | 'left_this_month' | 'arrives_later' | 'arrives_this_month'
    | 'reserved' | 'contract_waiting' | 'set_by_hand' | 'unchecked' | 'none';

export interface MonthTenancy { state: TenancyState; why: TenancyWhy }

export interface MonthLease { id?: string; status: string; start_date: string; end_date: string; ended_on?: string | null }

export interface MonthTenancyInput {
    leases?: MonthLease[];
    reservations?: Pick<ReservationFacts, 'status' | 'reserved_until'>[];
    profile?: ProfileFacts | null;
    room: { room_status?: RoomStatus; status_override?: StatusOverride | null; line_user_id?: string | null };
}

const has = (s?: string | null): s is string => typeof s === 'string' && s.trim() !== '';
const lastDay = (month: string) => {
    const [y, m] = month.split('-').map(Number);
    return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};
/** ISO timestamp → Thai month 'YYYY-MM'. */
const thaiMonth = (iso: string) => {
    const t = Date.parse(iso);
    return Number.isNaN(t) ? '' : new Date(t + 7 * 3600_000).toISOString().slice(0, 7);
};
const out = (state: TenancyState, why: TenancyWhy): MonthTenancy => ({ state, why });

/** What the contracts and the tenant profile say about one month. */
function fromRecords(input: MonthTenancyInput, month: string, today: string): MonthTenancy {
    const first = `${month}-01`, last = lastDay(month);
    let empty: MonthTenancy | null = null; // the best reason so far to call it vacant

    // ── the leasing module ──
    let ask: MonthTenancy | null = null;
    for (const l of input.leases ?? []) {
        if (l.start_date > last) { empty ??= out('vacant', 'arrives_later'); continue; }
        if (l.status === 'active') return out('tenant', 'tenant'); // past its end date but not closed: still there
        if (l.status === 'scheduled') { ask ??= out('ask', 'arrives_this_month'); continue; }
        if (l.status === 'ended' || l.status === 'terminated') {
            const left = has(l.ended_on) ? l.ended_on : l.end_date;
            if (left >= last) return out('tenant', 'tenant');
            if (left >= first) ask ??= out('ask', 'left_this_month');
            else empty = out('vacant', 'moved_out');
        }
    }

    // ── the tenant profile ──
    const p = input.profile;
    const someone = !!p && (has(p.full_name) || has(p.move_in_date) || p.signed_contract?.status === 'signed');
    if (p && someone) {
        const start = has(p.move_in_date) ? p.move_in_date : p.signed_contract?.status === 'signed' && has(p.signed_contract.start_date) ? p.signed_contract.start_date : null;
        const left = has(p.expected_move_out) ? p.expected_move_out : null;
        if (left && left < last) {
            if (left >= first) return left > today ? out('tenant', 'tenant') : out('ask', 'left_this_month');
            // gone before the month began; a date still ahead is only a plan
            return ask ?? (left > today ? out('ask', 'moved_out') : out('vacant', 'moved_out'));
        }
        if (start && start > last) return ask ?? out('vacant', 'arrives_later');
        if (start && start > today) return out('ask', 'arrives_this_month');
        if (p.signed_contract?.status === 'pending_lessee' && !has(p.move_in_date)) return out('ask', 'contract_waiting');
        return out('tenant', 'tenant');
    }
    if (p?.signed_contract?.status === 'pending_lessee') return out('ask', 'contract_waiting');
    if (ask) return ask;
    if (empty) return empty;
    if ((input.reservations ?? []).some(r => r.status === 'active' && r.reserved_until >= today)) return out('vacant', 'reserved');
    return out('none', 'none');
}

/** One room, one month, from everything on file except the bills (see `decideTenancy`). */
export function monthTenancy(input: MonthTenancyInput, month: string, today: string): MonthTenancy {
    const { room } = input;
    let t = fromRecords(input, month, today);

    // a correction the owner made on the room map, while the contract it was made against has not changed
    const auto = contractOccupancy({
        leases: (input.leases ?? []).map(l => ({ id: l.id ?? '', room_id: '', status: l.status, start_date: l.start_date, end_date: l.end_date })),
        reservations: (input.reservations ?? []).map(r => ({ id: (r as ReservationFacts).id ?? '', room_id: '', status: r.status, reserved_until: r.reserved_until })),
        profile: input.profile, legacyStatus: room.room_status,
    }, today);
    const { override } = effectiveOccupancy(auto, room.status_override);
    if (override) {
        const since = thaiMonth(override.set_at);
        if (override.status === 'occupied') return out('tenant', 'set_by_hand');
        // called empty: from the month after for sure; in the month it was set, someone may have lived there first
        if (t.state === 'none' || month > since) t = out('vacant', 'set_by_hand');
        else if (month === since && t.state === 'tenant') t = out('ask', 'set_by_hand');
    } else if (t.state === 'none') {
        if (room.room_status === 'occupied') return out('tenant', 'set_by_hand');
        if (room.room_status === 'reserved') t = out('ask', 'reserved');
        else if (room.room_status === 'vacant') t = out('vacant', 'set_by_hand');
    }

    // somebody receives this room's bills on LINE: not an empty room unless a person says so
    if (has(room.line_user_id)) {
        if (t.state === 'none') return out('tenant', 'line');
        if (t.state === 'vacant') return out('ask', 'line');
    }
    return t;
}

/** Does this branch keep its tenants in the system at all? If not, a room with nothing on file says nothing. */
export const keepsTenants = (all: Iterable<MonthTenancy>): boolean => {
    for (const t of all) if (t.state !== 'none' && t.why !== 'line' && t.why !== 'unchecked') return true;
    return false;
};

export interface TenancyDecision {
    /** What saving the meters does; 'ask' = the person saving has to choose first. */
    mode: 'tenant' | 'vacant' | 'ask';
    /** The records settle it, so the screen does not offer to call a real tenant's room empty. */
    firm: boolean;
    why: TenancyWhy | 'as_last_month' | 'no_records';
}

/**
 * The records together with last month: a room with nothing on file goes on as it was (an empty room stays empty), and is
 * asked about when the branch does record its tenants. A branch that records none is billed as it always was.
 */
export function decideTenancy(t: MonthTenancy | undefined, opts: { keepsTenants: boolean; previous?: { is_saved?: boolean } | null }): TenancyDecision {
    if (!t) return { mode: 'ask', firm: false, why: 'unchecked' };
    const prevReading = opts.previous?.is_saved === false;
    const prevBill = opts.previous?.is_saved === true;
    switch (t.state) {
        case 'tenant': return { mode: 'tenant', firm: t.why !== 'line', why: t.why };
        case 'ask': return { mode: 'ask', firm: false, why: t.why };
        case 'vacant':
            // billed last month and "someone comes later" / "marked empty at some point" says nothing about who was there before
            if (prevBill && (t.why === 'arrives_later' || t.why === 'reserved' || t.why === 'set_by_hand')) return { mode: 'ask', firm: false, why: t.why };
            return { mode: 'vacant', firm: false, why: t.why };
        case 'none':
            if (prevReading) return { mode: 'vacant', firm: false, why: 'as_last_month' };
            if (!opts.keepsTenants) return { mode: 'tenant', firm: false, why: 'no_records' };
            return { mode: 'ask', firm: false, why: 'none' };
    }
}

/** What saving a room's meters makes: the month's bill, or a reading only. */
export type RoomMode = 'tenant' | 'vacant';

/** What one room's card on the meter page shows and does. */
export interface CardVacancy {
    mode: TenancyDecision['mode'];
    why: TenancyDecision['why'];
    /** The person may switch it on this card. */
    canSwitch: boolean;
    /** Already billed this month: saving again keeps the bill; turning it back is done on the billing screen. */
    billed: boolean;
    /** Read as empty, and the records now show a tenant for the month: it needs its bill. */
    arrived: boolean;
}

/** null = the records are still being read, so the room cannot be saved yet. */
export function cardVacancy(i: {
    /** False where a month's tenant means nothing (stalls, hotels): saving bills as it always did. */
    applies: boolean;
    status: 'off' | 'loading' | 'ready' | 'failed';
    tenancy?: MonthTenancy;
    keepsTenants: boolean;
    /** The room's document of the month being recorded, and the latest one before it. */
    existing?: { is_saved?: boolean } | null;
    previous?: { is_saved?: boolean } | null;
    /** What the person chose on this card. */
    answer?: RoomMode;
}): CardVacancy | null {
    const billed = !!i.existing && i.existing.is_saved !== false;
    const reading = i.existing?.is_saved === false;
    const asBefore: CardVacancy = { mode: 'tenant', why: 'tenant', canSwitch: false, billed, arrived: false };
    if (!i.applies) return asBefore;
    if (i.status === 'loading') {
        // nothing to wait for on a room whose document already says what it is
        if (billed) return asBefore;
        return reading ? { ...asBefore, mode: 'vacant', why: 'as_last_month' } : null;
    }
    const d = decideTenancy(i.tenancy, { keepsTenants: i.keepsTenants, previous: i.previous });
    if (billed) return { mode: d.mode, why: d.why, canSwitch: false, billed, arrived: false };
    if (reading && i.answer !== 'tenant') return { mode: 'vacant', why: d.why, canSwitch: true, billed, arrived: d.mode === 'tenant' && d.firm };
    if (i.answer) return { mode: i.answer, why: d.why, canSwitch: true, billed, arrived: false };
    return { mode: d.mode, why: d.why, canSwitch: !d.firm, billed, arrived: false };
}

/** One line for the person at the meter. Says nothing about who the tenant is. */
export const TENANCY_WHY_TH: Record<TenancyDecision['why'], string> = {
    tenant: 'มีผู้เช่าในเดือนนี้',
    line: 'มี LINE ผูกกับห้องนี้อยู่',
    moved_out: 'ผู้เช่าย้ายออกก่อนเดือนนี้',
    left_this_month: 'ผู้เช่าย้ายออกระหว่างเดือนนี้',
    arrives_later: 'ผู้เช่าใหม่เข้าอยู่หลังเดือนนี้',
    arrives_this_month: 'ผู้เช่าใหม่มีกำหนดเข้าอยู่เดือนนี้',
    reserved: 'ห้องติดจอง ยังไม่มีผู้เช่าเข้าอยู่',
    contract_waiting: 'สัญญายังรอผู้เช่าเซ็น',
    set_by_hand: 'ตามสถานะห้องที่ตั้งไว้',
    unchecked: 'ระบบเช็กข้อมูลผู้เช่าไม่ได้',
    none: 'ไม่มีข้อมูลผู้เช่าของห้องนี้',
    as_last_month: 'เดือนก่อนเป็นห้องว่าง และยังไม่มีผู้เช่า',
    no_records: 'สาขานี้ยังไม่ได้ใส่ข้อมูลผู้เช่า',
};
