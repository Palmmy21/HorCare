// The send-day cron (api/_auto-send-bills.ts), the owner's setting (api/_auto-bills.ts) and how the reminders follow it.
// LINE itself is a fake here: nothing in this file can reach a real tenant.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./_firebase.js', async () => (await import('./_fake-firestore.js')).firebaseMock);
const pushed: { to: string; key?: string }[] = [];
let onPush: (to: string) => Promise<void> | void = () => undefined;
vi.mock('./_line.js', async () => {
    const real = await vi.importActual<typeof import('./_line.js')>('./_line.js');
    return {
        ...real, roomLineToken: async () => 'tenant-token',
        linePush: async (to: string, _m: object[], _t?: string, opts?: { retryKey?: string }) => { await onPush(to); pushed.push({ to, key: opts?.retryKey }); },
    };
});
vi.mock('./_ledger-auto.js', () => ({ autoPostSafe: async () => undefined }));
vi.mock('./_late-fees.js', () => ({ upsertLateFee: async () => 0 }));
const alerts: { type: string; title: string; body: string; buildingId: string }[] = [];
vi.mock('./_alerts.js', () => ({ raiseAlert: async (a: never) => { alerts.push(a); return { recipients: 1, pushed: 0 }; } }));

import cron from './_auto-send-bills.js';
import settingsApi from './_auto-bills.js';
import sendApi from './_send-line-bills.js';
import remind from './_remind-bills.js';
import { addAuthUser, fakeReq, fakeRes, listPaths, read, resetFake, seed } from './_fake-firestore.js';

const OWNER = 'owner-1';
const BLD = 'b1';
const B = `users/${OWNER}/buildings/${BLD}`;
const SETTING = `bill_auto_send/${OWNER}~${BLD}`;

const at = (iso: string) => vi.setSystemTime(new Date(iso));
/** 08:10 in Thailand on that day. */
const morning = (day: string) => at(`${day}T01:10:00Z`);
const call = async (h: typeof cron, secret = 'cron-secret') => {
    const res = fakeRes();
    await h({ headers: { authorization: `Bearer ${secret}` }, body: {}, query: {} } as never, res as never);
    return res;
};
const run = () => call(cron);
const api = async (body: object, uid = OWNER) => {
    const res = fakeRes();
    await settingsApi(fakeReq({ owner_uid: OWNER, building_id: BLD, ...body }, uid), res as never);
    return res;
};
const press = async (body: object = { month: '2026-12', only_unsent: true }) => {
    const res = Object.assign(fakeRes(), { setHeader: () => undefined, end: () => undefined });
    await sendApi(fakeReq({ building_id: BLD, ...body }, OWNER), res as never);
    return res;
};
const bill = (room: string, over: object = {}) => seed(`${B}/bills/bill_${room}_2026-12`, {
    id: `bill_${room}_2026-12`, room_id: room, room_number: room.slice(1), month: '2026-12', is_saved: true, is_notified: false,
    room_rent: 3000, elec_units: 10, elec_bill: 80, water_units: 2, water_bill: 36, total_bill: 3116, payment_status: 'unpaid',
    created_at: '2026-12-27T05:00:00.000Z', ...over,
});
const billOf = (room: string) => read(`${B}/bills/bill_${room}_2026-12`);
const setting = (over: object = {}) => seed(SETTING, {
    owner_uid: OWNER, building_id: BLD, enabled: true, day: 28, bill_month: 'same', late_rooms: true, starts_on: '2026-12-20', ...over,
});
const to = () => pushed.map(p => p.to).sort();

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    morning('2026-12-28');
    resetFake(); pushed.length = 0; alerts.length = 0; onPush = () => undefined;
    process.env.CRON_SECRET = 'cron-secret';
    delete process.env.APP_URL;
    addAuthUser(OWNER, 'owner@example.com');
    seed(`users/${OWNER}`, { uid: OWNER, license: 'monthly_large' });
    seed(B, { id: BLD, name: 'หอ' });
    seed(`${B}/data/config`, { bill_customization: { dorm_name: 'บ้านสุข', due_day: 5 } });
    for (const n of ['101', '102', '103']) seed(`${B}/rooms/r${n}`, { id: `r${n}`, room_number: n, is_active: true, line_user_id: `U${n}` });
    bill('r101'); bill('r102');                 // 103: meters not recorded yet
});
afterEach(() => { vi.useRealTimers(); delete process.env.CRON_SECRET; });

describe('nothing goes out unless the owner switched it on', () => {
    it('no setting, switched off, another day, or a day before it began', async () => {
        expect((await run()).body).toMatchObject({ ok: true, branches: 0, sent: 0 });
        setting({ enabled: false }); await run();
        setting({ day: 27, late_rooms: false, last_run: { date: '2026-12-27', month: '2026-12', completed: true, sent: 0, rooms: {}, at: '' } }); await run();
        setting({ starts_on: '2026-12-29' }); await run();
        setting(); morning('2026-12-27'); await run();
        expect(pushed).toEqual([]);
        expect(alerts).toEqual([]);
    });

    it('needs the cron secret', async () => {
        setting();
        expect((await call(cron, 'wrong')).statusCode).toBe(401);
        delete process.env.CRON_SECRET;
        expect((await call(cron, 'undefined')).statusCode).toBe(401);
        expect(pushed).toEqual([]);
    });
});

describe('the send day', () => {
    it('sends the recorded rooms, marks them, and tells the owner who is missing', async () => {
        setting();
        expect((await run()).body).toMatchObject({ branches: 1, sent: 2, failed: 0, unfinished: 0 });
        expect(to()).toEqual(['U101', 'U102']);
        expect(billOf('r101')).toMatchObject({ is_notified: true, line_send_status: 'sent', line_sent_total: 3116 });
        expect(billOf('r101')?.line_send_lock_at).toBeUndefined();
        expect(alerts).toHaveLength(1);
        expect(alerts[0]).toMatchObject({ type: 'auto_bills', buildingId: BLD, title: '✅ ส่งบิลอัตโนมัติแล้ว 2 ห้อง · บ้านสุข' });
        expect(alerts[0].body).toContain('ยังไม่ได้จดมิเตอร์/ออกบิล 1 ห้อง: 103');
        expect(read(SETTING)?.last_run).toMatchObject({ date: '2026-12-28', month: '2026-12', completed: true, sent: 2, rooms: { no_bill: ['103'] } });
    });

    it('running again sends and says nothing more', async () => {
        setting();
        await run(); await run();
        at('2026-12-28T01:40:00Z'); await run();
        expect(pushed).toHaveLength(2);
        expect(alerts).toHaveLength(1);
    });

    it('leaves out: already sent by hand, paid, slip waiting, ฿0, past due, not on LINE, not saved, closed rooms, empty rooms, meters read as empty', async () => {
        const more = (n: string, room: object, b?: object) => { seed(`${B}/rooms/r${n}`, { id: `r${n}`, room_number: n, is_active: true, line_user_id: `U${n}`, ...room }); if (b) bill(`r${n}`, b); };
        bill('r101', { is_notified: true, line_sent_at: '2026-12-27T06:00:00Z', line_sent_total: 3116 });
        bill('r102', { line_sent_at: '2026-12-27T06:00:00Z', line_sent_total: 2000 });
        more('104', {}, { payment_status: 'paid' });
        more('105', {}, { payment_status: 'pending' });
        more('106', {}, { total_bill: 0 });
        more('107', {}, { created_at: '2026-12-02T05:00:00.000Z' });   // due 5 Dec
        more('108', { line_user_id: undefined }, {});
        more('109', { line_user_id: undefined }, { is_saved: false, total_bill: 0 });   // an empty room's reading
        more('110', { is_active: false }, {});
        more('111', { line_user_id: undefined, room_status: 'occupied' });
        more('112', { line_user_id: undefined });
        seed(`${B}/tenants/r112`, { full_name: 'x', expected_move_out: '2026-12-01' });
        more('113', { line_user_id: undefined }, { is_saved: false, total_bill: 0 });   // read as empty, and a tenant came since
        seed(`${B}/tenants/r113`, { full_name: 'y', move_in_date: '2026-12-20' });
        setting();
        await run();
        expect(pushed).toEqual([]);
        expect((read(SETTING)?.last_run as { rooms: object }).rooms).toEqual({ no_bill: ['103', '111', '113'], changed: ['102'], zero: ['106'], overdue: ['107'], not_linked: ['108'] });
        expect(billOf('r108')).toMatchObject({ line_send_status: 'not_linked' });
        expect(alerts[0].title).toContain('ยังมีห้องที่ไม่ได้รับบิล');
    });

    it('sends the month before when the owner chose that', async () => {
        morning('2027-01-01');
        setting({ day: 1, bill_month: 'previous' });
        await run();
        expect(to()).toEqual(['U101', 'U102']);
        expect(alerts[0].body).toContain('ธ.ค. 2569');
    });

    it('only the owner\'s own branches that are on; one failing branch does not stop the next', async () => {
        setting();
        seed('bill_auto_send/owner-1~gone', { owner_uid: OWNER, building_id: 'gone', enabled: true, day: 28, bill_month: 'same', late_rooms: true, starts_on: '2026-12-01' });
        seed('bill_auto_send/a~bad', { owner_uid: 'a', building_id: 'bad', enabled: true, day: 28, starts_on: null });
        expect((await run()).body).toMatchObject({ ok: true, sent: 2 });
        expect(to()).toEqual(['U101', 'U102']);
    });
});

describe('never the same bill twice', () => {
    it('the owner presses send while the cron is sending, and the other way round', async () => {
        setting();
        let nested = false;
        onPush = async () => {
            if (nested) return;
            nested = true;
            await press();
            expect((await run()).body).toMatchObject({ branches: 0 });  // one run at a time goes through a branch
        };
        await run();
        expect(to()).toEqual(['U101', 'U102']);
        expect(alerts).toHaveLength(1);

        for (const r of ['r101', 'r102']) bill(r);
        pushed.length = 0; nested = false;
        setting();
        onPush = async () => { if (!nested) { nested = true; await run(); } };
        await press();
        expect(to()).toEqual(['U101', 'U102']);
    });

    it('a run cut off after LINE took the bill: the next try carries the same key, so LINE drops it', async () => {
        setting();
        await run();
        const first = pushed.find(p => p.to === 'U101')!.key;
        expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
        expect(pushed.find(p => p.to === 'U102')!.key).not.toBe(first);
        // as it was left: claimed, not recorded as sent
        pushed.length = 0;
        bill('r101', { line_send_lock_at: '2026-12-28T01:10:00.000Z' });
        setting({ running_at: '2026-12-28T01:10:00.000Z' });
        at('2026-12-28T01:11:00Z'); await run();
        expect(pushed).toEqual([]);                                     // may still be going on
        at('2026-12-28T01:40:00Z'); await run();
        expect(pushed).toEqual([{ to: 'U101', key: first }]);
    });

    it('cut off more than a day ago: not sent again, the owner is told to check', async () => {
        bill('r101', { line_send_lock_at: '2026-12-27T01:10:00.000Z' });
        setting();
        await run();
        expect(to()).toEqual(['U102']);
        expect(alerts[0].body).toContain('ไม่แน่ใจว่าถึงหรือไม่ 1 ห้อง: 101');
    });

    it('a deliberate "send again" by the owner still goes out, without a key', async () => {
        setting();
        await run();
        pushed.length = 0;
        expect((await press({ bill_id: 'bill_r101_2026-12' })).body).toMatchObject({ data: { sent: 1 } });
        expect(pushed).toEqual([{ to: 'U101', key: undefined }]);
        expect(await run() && pushed).toHaveLength(1);
    });

    it('LINE down: told, tried again the same morning, then left to the owner', async () => {
        setting();
        onPush = u => { if (u === 'U101') throw new Error('LINE push 500'); };
        await run();
        expect(billOf('r101')).toMatchObject({ line_send_status: 'failed', line_send_error: 'LINE push 500' });
        expect(alerts[0].body).toContain('ส่งไม่สำเร็จ 1 ห้อง: 101');
        at('2026-12-28T01:40:00Z'); await run();
        expect(alerts).toHaveLength(1);                                 // still failing: nothing new to say
        morning('2026-12-29'); at('2026-12-29T01:45:00Z');
        onPush = () => undefined;
        await run();
        expect(to()).toEqual(['U102']);
    });
});

describe('rooms recorded after the day', () => {
    it('go out the next morning, once, with a word to the owner; after a week no more', async () => {
        setting();
        await run();
        morning('2026-12-29'); await run();
        expect(alerts).toHaveLength(1);
        bill('r103', { created_at: '2026-12-29T09:00:00.000Z' });
        morning('2026-12-30'); await run(); await run();
        expect(to()).toEqual(['U101', 'U102', 'U103']);
        expect(alerts).toHaveLength(2);
        expect(alerts[1].title).toContain('1 ห้อง');
        expect(read(SETTING)?.last_run).toMatchObject({ date: '2026-12-28', sent: 3, rooms: {} });
        seed(`${B}/rooms/r104`, { id: 'r104', room_number: '104', is_active: true, line_user_id: 'U104' });
        bill('r104');
        morning('2027-01-05'); await run();
        expect(pushed).toHaveLength(3);
    });

    it('on the last morning the owner hears who is still missing', async () => {
        setting();
        await run();
        morning('2027-01-04'); await run(); await run();
        expect(alerts).toHaveLength(2);
        expect(alerts[1].body).toContain('ครบ 7 วันแล้ว');
    });

    it('wait for the owner when late rooms are off; a day the cron missed is still made up', async () => {
        setting({ late_rooms: false });
        await run();
        bill('r103');
        morning('2026-12-29'); await run();
        expect(to()).toEqual(['U101', 'U102']);
        pushed.length = 0;
        for (const r of ['r101', 'r102', 'r103']) bill(r);
        setting({ late_rooms: false });
        await run();
        expect(to()).toEqual(['U101', 'U102', 'U103']);
    });
});

describe('the plan', () => {
    it('without LINE sending nothing goes out and the owner is told once', async () => {
        seed(`users/${OWNER}`, { uid: OWNER, license: 'free' });
        setting();
        await run(); await run();
        expect(pushed).toEqual([]);
        expect(alerts).toHaveLength(1);
        expect(alerts[0].title).toContain('ยังไม่ได้ส่งบิลอัตโนมัติ');
    });

    it('a banned owner: nothing', async () => {
        seed(`users/${OWNER}`, { uid: OWNER, license: 'monthly_large', status: 'banned' });
        setting();
        await run();
        expect(pushed).toEqual([]);
        expect(alerts).toEqual([]);
    });
});

describe('the reminders follow it', () => {
    // 09:10 in Thailand; bills due 5 Jan, so 3 Jan is "2 days before"
    const remindOn = async (day: string) => { at(`${day}T02:10:00Z`); pushed.length = 0; await call(remind); return to(); };

    it('a tenant is not reminded about a bill they never received; others are as before', async () => {
        setting({ day: 28 });
        bill('r101', { line_sent_at: '2026-12-28T01:10:00Z', line_sent_total: 3116, is_notified: true });
        expect(await remindOn('2027-01-03')).toEqual(['U101']);        // 102 never got it
    });

    it('nor the same morning the bill went out', async () => {
        bill('r101', { line_sent_at: '2027-01-03T01:10:00Z', line_sent_total: 3116, is_notified: true });
        bill('r102', { line_sent_at: '2027-01-02T01:10:00Z', line_sent_total: 3116, is_notified: true });
        setting();
        expect(await remindOn('2027-01-03')).toEqual(['U102']);
    });

    it('branches without it, and months from before it was on, are reminded exactly as before', async () => {
        expect(await remindOn('2027-01-03')).toEqual(['U101', 'U102']);
        for (const r of ['r101', 'r102']) bill(r);
        setting({ enabled: false });
        expect(await remindOn('2027-01-03')).toEqual(['U101', 'U102']);
        for (const r of ['r101', 'r102']) bill(r);
        setting({ starts_on: '2026-12-31' });                          // December's send day was the 28th
        expect(await remindOn('2027-01-03')).toEqual(['U101', 'U102']);
    });
});

describe('/api/auto-bills: the owner sets it', () => {
    const input = { enabled: true, day: 28, bill_month: 'same', late_rooms: true };
    const save = (settings: object, uid?: string) => api({ action: 'save', settings }, uid);

    it('is off until saved, and saving on the send day does not send that day', async () => {
        expect((await api({ action: 'get' })).body).toMatchObject({ settings: null, last_run: null, today: '2026-12-28' });
        expect((await save(input)).body).toMatchObject({ settings: { ...input, starts_on: '2026-12-29' } });
        await run();
        expect(pushed).toEqual([]);
        expect(listPaths(`users/${OWNER}/audit_logs/`)).toHaveLength(1);
    });

    it('a new day starts over from tomorrow; the late-room switch alone does not', async () => {
        setting();
        expect((await save({ ...input, late_rooms: false })).body).toMatchObject({ settings: { starts_on: '2026-12-20' } });
        expect((await save({ ...input, day: 30 })).body).toMatchObject({ settings: { starts_on: '2026-12-29' } });
        expect((await save({ ...input, enabled: false, day: 30 })).body).toMatchObject({ settings: { enabled: false } });
        expect((await save({ ...input, day: 30 })).body).toMatchObject({ settings: { starts_on: '2026-12-29' } });
    });

    it('nobody but the owner: not a manager, not a stranger, not another property', async () => {
        for (const role of ['property_manager', 'finance']) {
            addAuthUser(role, `${role}@example.com`);
            seed(`users/${OWNER}/members/${role}`, { uid: role, role, property_ids: ['*'], status: 'active' });
            expect((await save(input, role)).statusCode, role).toBe(403);
            expect((await api({ action: 'get' }, role)).statusCode, role).toBe(403);
        }
        addAuthUser('stranger', 's@example.com');
        expect((await save(input, 'stranger')).statusCode).toBe(403);
        expect((await api({ action: 'save', settings: input, building_id: 'nope' })).statusCode).toBe(404);
        expect((await api({ action: 'save', settings: input, building_id: 'a/b' })).statusCode).toBe(400);
        expect((await save({ ...input, day: 40 })).statusCode).toBe(400);
        expect(read(SETTING)).toBeUndefined();
    });

    it('needs a plan with LINE to switch on, never to switch off', async () => {
        seed(`users/${OWNER}`, { uid: OWNER, license: 'free' });
        expect((await save(input)).statusCode).toBe(402);
        expect((await save({ ...input, enabled: false })).statusCode).toBe(200);
    });
});
