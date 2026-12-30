import { describe, expect, it } from 'vitest';
import {
    autoBillAlert, autoBillOutcome, cleanAutoBill, coversMonth, cycleFor, nextSendDate, previewAutoBill, roomList, sendDateIn, sentToday,
    type AutoBillFacts, type AutoBillRun, type AutoBillSettings,
} from './autoBill';

const set = (over: Partial<AutoBillSettings> = {}): AutoBillSettings => ({ enabled: true, day: 28, bill_month: 'same', late_rooms: true, starts_on: '2026-01-01', ...over });
const never = () => false;
const done = () => true;

describe('the send day', () => {
    it('falls on the last day of a shorter month', () => {
        expect(sendDateIn('2027-02', 31)).toBe('2027-02-28');
        expect(sendDateIn('2028-02', 30)).toBe('2028-02-29');
        expect(sendDateIn('2027-04', 31)).toBe('2027-04-30');
        expect(nextSendDate(31, '2027-02-28')).toBe('2027-02-28');
        expect(nextSendDate(31, '2027-03-01')).toBe('2027-03-31');
        expect(nextSendDate(5, '2026-12-06')).toBe('2027-01-05');
    });

    it('sends the month it is in, or the one before, also over new year', () => {
        expect(cycleFor(set({ day: 1 }), '2027-01-01', never)).toMatchObject({ date: '2027-01-01', month: '2027-01', offset: 0 });
        expect(cycleFor(set({ day: 1, bill_month: 'previous' }), '2027-01-01', never)).toMatchObject({ month: '2026-12' });
        // rooms recorded late belong to the send day's month, not to the month it is now
        expect(cycleFor(set({ day: 31 }), '2027-01-03', done)).toMatchObject({ date: '2026-12-31', month: '2026-12', offset: 3 });
        expect(cycleFor(set({ day: 31 }), '2027-03-02', done)).toMatchObject({ date: '2027-02-28', month: '2027-02', offset: 2 });
    });

    it('does nothing when off, before it starts, or on other days', () => {
        expect(cycleFor(set({ enabled: false }), '2026-12-28', never)).toBeNull();
        expect(cycleFor(set({ starts_on: '2026-12-29' }), '2026-12-28', never)).toBeNull();
        expect(cycleFor(set({ starts_on: '2026-12-29' }), '2026-12-30', never)).toBeNull();   // no catching up on a day before it was on
        expect(cycleFor(set(), '2026-12-27', done)).toBeNull();                                // last month's week of late rooms is over
    });

    it('late rooms: seven mornings, the last one marked; switched off: only a day that was missed is made up', () => {
        expect(cycleFor(set(), '2027-01-04', done)).toMatchObject({ offset: 7, last: true });
        expect(cycleFor(set(), '2027-01-05', done)).toBeNull();
        expect(cycleFor(set({ late_rooms: false }), '2026-12-29', done)).toBeNull();
        expect(cycleFor(set({ late_rooms: false }), '2026-12-29', never)).toMatchObject({ date: '2026-12-28', offset: 1 });
        expect(cycleFor(set({ late_rooms: false }), '2026-12-30', never)).toBeNull();
    });

    it('covers only billing months whose send day comes after it was switched on', () => {
        expect(coversMonth(set({ starts_on: '2026-12-29' }), '2026-12')).toBe(false);
        expect(coversMonth(set({ starts_on: '2026-12-29' }), '2027-01')).toBe(true);
        expect(coversMonth(set({ day: 1, bill_month: 'previous', starts_on: '2026-12-31' }), '2026-12')).toBe(true);
        expect(coversMonth(set({ enabled: false }), '2027-01')).toBe(false);
    });
});

describe('the form', () => {
    it('takes only what makes sense', () => {
        const ok = { enabled: true, day: 1, bill_month: 'same', late_rooms: false };
        expect(cleanAutoBill({ ...ok, extra: 1 })).toEqual(ok);
        for (const bad of [null, {}, { ...ok, day: 0 }, { ...ok, day: 32 }, { ...ok, day: 1.5 }, { ...ok, day: '1' }, { ...ok, enabled: 'yes' }, { ...ok, bill_month: 'next' }, { ...ok, late_rooms: undefined }]) {
            expect(cleanAutoBill(bad)).toBeNull();
        }
    });

    it('shows what the next send day does, and warns when the bill would be late already', () => {
        const due = { due_day: 5 };
        expect(previewAutoBill({ day: 31, bill_month: 'same' }, '2026-12-31', due)).toEqual({ date: '2026-12-31', month: '2026-12', due: '2027-01-05', daysToPay: 5, heldUntil: null });
        expect(previewAutoBill({ day: 1, bill_month: 'previous' }, '2026-12-31', due)).toMatchObject({ date: '2027-01-01', month: '2026-12', due: '2027-01-05', heldUntil: null });
        expect(previewAutoBill({ day: 10, bill_month: 'same' }, '2026-12-31', due)).toMatchObject({ date: '2027-01-10', due: '2027-02-05', heldUntil: '2027-01-05' });
        expect(previewAutoBill({ day: 5, bill_month: 'same' }, '2026-12-31', due)).toMatchObject({ daysToPay: 0, heldUntil: null });
    });
});

describe('one bill', () => {
    const now = Date.parse('2026-12-28T01:10:00Z');
    const at = { now, today: '2026-12-28', dueDate: '2027-01-05' };
    const bill = (over: Partial<AutoBillFacts> = {}): AutoBillFacts => ({ is_saved: true, total_bill: 3000, payment_status: 'unpaid', ...over });
    const room = { line_user_id: 'U1' };
    const ago = (h: number) => new Date(now - h * 3600_000).toISOString();

    it('goes out once', () => {
        expect(autoBillOutcome(bill(), room, at)).toBe('send');
        expect(autoBillOutcome(bill({ is_notified: true }), room, at)).toBe('sent');                                    // sent before sends were recorded
        expect(autoBillOutcome(bill({ line_sent_at: ago(50), line_sent_total: 3000 }), room, at)).toBe('sent');
        expect(autoBillOutcome(bill({ line_sent_at: ago(50), line_sent_total: 2800 }), room, at)).toBe('changed');
    });

    it('is held back when it should not reach the tenant like this', () => {
        expect(autoBillOutcome(bill({ payment_status: 'paid' }), room, at)).toBe('paid');
        expect(autoBillOutcome(bill({ payment_status: 'pending' }), room, at)).toBe('paid');
        expect(autoBillOutcome(bill({ total_bill: 0 }), room, at)).toBe('zero');
        expect(autoBillOutcome(bill(), room, { ...at, dueDate: '2026-12-27' })).toBe('overdue');
        expect(autoBillOutcome(bill(), room, { ...at, dueDate: '2026-12-28' })).toBe('send');                          // due today still leaves today
        expect(autoBillOutcome(bill(), {}, at)).toBe('not_linked');
    });

    it('a failed or cut-off send is tried again only while LINE still refuses a double', () => {
        expect(autoBillOutcome(bill({ line_send_status: 'failed', line_send_attempted_at: ago(0.5) }), room, at)).toBe('send');
        expect(autoBillOutcome(bill({ line_send_status: 'failed', line_send_attempted_at: ago(24) }), room, at)).toBe('failed');
        expect(autoBillOutcome(bill({ line_send_lock_at: ago(0.5) }), room, at)).toBe('send');
        expect(autoBillOutcome(bill({ line_send_lock_at: ago(24) }), room, at)).toBe('unsure');
        expect(autoBillOutcome(bill({ line_send_status: 'not_linked', line_send_attempted_at: ago(48) }), room, at)).toBe('send'); // linked since
    });
});

describe('what the owner is told', () => {
    const run = (over: Partial<AutoBillRun> = {}): AutoBillRun => ({ date: '2026-12-28', month: '2026-12', at: '', completed: true, sent: 0, rooms: {}, already: 0, ...over });
    const cyc = (offset = 0) => ({ date: '2026-12-28', month: '2026-12', offset, last: offset === 7 });

    it('how many went out and which rooms are missing', () => {
        const m = autoBillAlert('หอสุข', cyc(), run({ rooms: { no_bill: ['102', '9'], not_linked: ['103'] } }), 30, true)!;
        expect(m.title).toBe('✅ ส่งบิลอัตโนมัติแล้ว 30 ห้อง · หอสุข');
        expect(m.body).toContain('รอบ ธ.ค. 2569');
        expect(m.body).toContain('ยังไม่ได้จดมิเตอร์/ออกบิล 2 ห้อง: 9, 102');
        expect(m.body).toContain('ยังไม่ผูก LINE 1 ห้อง: 103');
        expect(m.body).toContain('เช้าวันถัดไป');
        expect(autoBillAlert('หอสุข', cyc(), run({ rooms: { no_bill: ['1'] } }), 0, false)!.body).toContain('กดส่งเอง');
        expect(autoBillAlert('หอสุข', cyc(7), run({ rooms: { no_bill: ['1'] }, already: 5 }), 0, true)!).toMatchObject({ title: '⚠️ ยังมีห้องที่ไม่ได้รับบิล · หอสุข', body: expect.stringContaining('ครบ 7 วันแล้ว') });
    });

    it('says so when everyone had it already, the plan stops it, or nothing was recorded; silent for an empty property', () => {
        expect(autoBillAlert('หอ', cyc(), run({ already: 4 }), 0, true)!.title).toContain('ทุกห้องได้รับบิลแล้ว');
        expect(autoBillAlert('หอ', cyc(), run({ blocked: 'plan' }), 0, true)!.body).toContain('แพ็กเกจ');
        expect(autoBillAlert('หอ', cyc(), run({ rooms: { no_bill: ['1'] } }), 0, true)!.title).toContain('ยังไม่มีบิลที่ส่งได้');
        expect(autoBillAlert('หอ', cyc(), run(), 0, true)).toBeNull();
    });

    it('a long list is cut short', () => {
        expect(roomList(Array.from({ length: 15 }, (_, i) => String(101 + i)))).toMatch(/112 และอีก 3$/);
    });
});

it('sent today is a Thai day', () => {
    expect(sentToday({ line_sent_at: '2026-12-27T18:00:00Z' }, '2026-12-28')).toBe(true);
    expect(sentToday({ line_sent_at: '2026-12-27T16:00:00Z' }, '2026-12-28')).toBe(false);
    expect(sentToday({}, '2026-12-28')).toBe(false);
});
