// /api/room-tenancy — which rooms were empty in a month (states only), and turning an empty room's bill into a reading.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./_firebase.js', async () => (await import('./_fake-firestore.js')).firebaseMock);

// the leasing module: rows per table, or an error code
const sb: { leases: object[]; leasing_reservations: object[]; error: { code: string; message: string } | null; configured: boolean } = { leases: [], leasing_reservations: [], error: null, configured: false };
vi.mock('./_supabase.js', async () => {
    const real = await vi.importActual<typeof import('./_supabase.js')>('./_supabase.js');
    return {
        ...real, supabase: () => {
            if (!sb.configured) throw new real.SupabaseNotConfigured();
            return { from: (t: 'leases' | 'leasing_reservations') => {
                const q = { select: () => q, eq: () => q, then: (ok: (v: unknown) => unknown) => ok({ data: sb.error ? null : sb[t], error: sb.error }) };
                return q;
            } };
        },
    };
});

import handler from './_room-tenancy.js';
import { addAuthUser, fakeReq, fakeRes, listPaths, read, resetFake, seed } from './_fake-firestore.js';
import { permissionsForRole } from '../src/shared/permissions.js';

const OWNER = 'owner-1';
const BLD = 'bld-A';
const B = `users/${OWNER}/buildings/${BLD}`;
const M = '2026-12';
const call = async (body: object, uid?: string) => {
    const res = fakeRes();
    await handler(fakeReq({ owner_uid: OWNER, building_id: BLD, ...body }, uid) as never, res as never);
    return res;
};
const ask = (uid?: string, over: object = {}) => call({ action: 'month', month: M, ...over }, uid);
const clear = (ids: string[], uid = OWNER) => call({ action: 'to_reading', bill_ids: ids }, uid);
const audits = () => listPaths(`users/${OWNER}/audit_logs/`).map(p => read(p) as Record<string, unknown>);
const bill = (room: string, over: object = {}) => seed(`${B}/bills/bill_${room}_${M}`, {
    id: `bill_${room}_${M}`, room_id: room, room_number: room.slice(1), month: M, prev_elec: 10, curr_elec: 12, elec_units: 2, elec_bill: 16,
    prev_water: 5, curr_water: 5, water_units: 0, water_bill: 0, common_fee: 100, room_rent: 3000, total_bill: 3116, is_saved: true, is_locked: false,
    is_notified: false, created_at: '2026-12-27T05:00:00.000Z', updated_at: '2026-12-27T05:00:00.000Z', ...over,
});
const billOf = (room: string) => read(`${B}/bills/bill_${room}_${M}`) as Record<string, unknown> | undefined;
const results = (res: { body: unknown }) => (res.body as { results: { id: string; ok: boolean; error?: string; in_books?: boolean; removed?: boolean }[] }).results;

beforeEach(() => {
    resetFake();
    Object.assign(sb, { leases: [], leasing_reservations: [], error: null, configured: false });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-30T05:00:00Z'));
    addAuthUser(OWNER, 'o@x.com', 'Owner');
    seed(`users/${OWNER}`, { uid: OWNER, license: 'active' });
    seed(B, { id: BLD, name: 'A' });
    for (const n of ['1', '2', '3', '4']) seed(`${B}/rooms/r${n}`, { id: `r${n}`, room_number: n, is_active: true });
    seed(`${B}/rooms/r9`, { id: 'r9', room_number: '9', is_active: false });
    seed(`${B}/tenants/r1`, { full_name: 'นายสมชาย ใจดี', phone: '0812345678' }); // imported: a name, no dates
    seed(`${B}/tenants/r3`, { full_name: 'นางสมหญิง', move_in_date: '2026-01-01', expected_move_out: '2026-11-30' });
    seed(`${B}/housekeepers/m1`, { name: 'ป้าแดง', is_active: true, session_version: 2 });
    addAuthUser('hk-1', '', 'hk', { hk_owner: OWNER, hk_building: BLD, hk_maid: 'm1', hk_ver: 2 });
    for (const [uid, role] of [['mgr', 'property_manager'], ['tech', 'technician'], ['fin', 'finance']] as const) {
        addAuthUser(uid, `${uid}@x.com`, uid);
        seed(`users/${OWNER}/members/${uid}`, { uid, role, permissions: permissionsForRole(role), property_ids: ['*'], status: 'active' });
    }
});

describe('month', () => {
    it('says which rooms had a tenant', async () => {
        const res = await ask(OWNER);
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({
            month: M, keeps_tenants: true,
            rooms: { r1: { state: 'tenant', why: 'tenant' }, r2: { state: 'none', why: 'none' }, r3: { state: 'vacant', why: 'moved_out' }, r4: { state: 'none', why: 'none' } },
        });
        expect((await ask(OWNER, { month: '2026-11' })).body).toMatchObject({ rooms: { r3: { state: 'tenant' } } });
    });

    it('reads the leasing module, ended leases included', async () => {
        Object.assign(sb, { configured: true, leases: [
            { id: 'l2', room_id: 'r2', status: 'ended', start_date: '2026-01-01', end_date: '2026-12-31', ended_on: '2026-12-12' },
            { id: 'l4', room_id: 'r4', status: 'active', start_date: '2026-06-01', end_date: '2027-05-31', ended_on: null },
        ] });
        expect((await ask(OWNER)).body).toMatchObject({ rooms: { r2: { state: 'ask', why: 'left_this_month' }, r4: { state: 'tenant' } } });
    });

    it('when the leases cannot be read, no room is called empty; a module never set up changes nothing', async () => {
        Object.assign(sb, { configured: true, error: { code: '57014', message: 'timeout' } });
        expect((await ask(OWNER)).body).toMatchObject({ rooms: { r1: { state: 'tenant' }, r2: { state: 'ask', why: 'unchecked' }, r3: { state: 'ask', why: 'unchecked' } } });
        sb.error = { code: 'PGRST205', message: 'no table' };
        expect((await ask(OWNER)).body).toMatchObject({ rooms: { r2: { state: 'none' }, r3: { state: 'vacant' } } });
    });

    it('a housekeeper gets the same answer, with nothing about the tenants', async () => {
        const res = await ask('hk-1');
        expect(res.statusCode).toBe(200);
        expect(JSON.stringify(res.body)).not.toMatch(/สมชาย|สมหญิง|0812345678|2026-11-30/);
    });

    it('refuses strangers, another building\'s housekeeper, a switched-off one, and bad input', async () => {
        addAuthUser('stranger', 's@x.com', 's');
        addAuthUser('hk-2', '', 'hk', { hk_owner: OWNER, hk_building: 'bld-B', hk_maid: 'm1', hk_ver: 2 });
        expect((await ask('stranger')).statusCode).toBe(403);
        expect((await ask('hk-2')).statusCode).toBe(403);
        expect((await ask()).statusCode).toBe(401);
        seed(`${B}/housekeepers/m1`, { name: 'ป้าแดง', is_active: false, session_version: 2 });
        expect((await ask('hk-1')).statusCode).toBe(403);
        expect((await ask(OWNER, { month: '2026-13' })).statusCode).toBe(400);
        expect((await call({ action: 'x' }, OWNER)).statusCode).toBe(400);
    });
});

describe('month, for rent billed by the day', () => {
    const stays = async (uid: string, over: object = {}) => ((await ask(uid, { stays: true, ...over })).body as { stays?: object }).stays;
    beforeEach(() => {
        seed(`${B}/data/config`, { room_rent: 3100, prorate_rent: true });
        seed(`${B}/tenants/r2`, { full_name: 'นายสมศักดิ์', phone: '0899999999', move_in_date: '2026-12-15', contract_end_date: '2027-12-14' });
        seed(`${B}/tenants/r4`, { full_name: 'นางสาวมาลี', move_in_date: '2025-03-02', expected_move_out: '2026-12-10' });
        seed(`${B}/tenants/r9`, { full_name: 'ห้องปิด', move_in_date: '2026-12-20' });
    });
    const DECEMBER = { r2: { from: '2026-12-15', to: '2026-12-31' }, r4: { from: '2026-12-01', to: '2026-12-10' } };

    it('everyone on the meter page gets the same days: owner, manager, finance, technician, housekeeper', async () => {
        for (const uid of [OWNER, 'mgr', 'fin', 'tech', 'hk-1']) expect(await stays(uid)).toEqual(DECEMBER);
        expect(await stays('hk-1', { month: '2027-01' })).toEqual({});
    });

    it('gives a housekeeper the days of that month only, nothing else about the tenant', async () => {
        const res = await ask('hk-1', { stays: true });
        expect(JSON.stringify(res.body)).not.toMatch(/สมชาย|สมศักดิ์|มาลี|ห้องปิด|08\d{8}|2025-03-02|2027-12-14|2026-01-01|2026-11-30/);
    });

    it('nothing when the setting is off, or when not asked for', async () => {
        expect((await ask('hk-1')).body).not.toHaveProperty('stays');
        seed(`${B}/data/config`, { room_rent: 3100, prorate_rent: false });
        for (const uid of [OWNER, 'hk-1']) expect(await stays(uid)).toBeUndefined();
    });

    it('another building\'s housekeeper is refused', async () => {
        addAuthUser('hk-2', '', 'hk', { hk_owner: OWNER, hk_building: 'bld-B', hk_maid: 'm1', hk_ver: 2 });
        expect((await ask('hk-2', { stays: true })).statusCode).toBe(403);
    });
});

describe('to_reading', () => {
    it('keeps the readings, zeroes the money, withdraws the late fee, and audits the bill as it was', async () => {
        bill('r2', { adjustments: [{ id: 'a', label: 'ค่าขยะ', amount: 50 }], total_bill: 3166, is_notified: true, line_sent_at: '2026-12-28T01:00:00Z', line_sent_total: 3166, due_date: '2027-01-05' });
        seed(`${B}/fines/late_bill_r2_${M}`, { id: `late_bill_r2_${M}`, source: 'late_fee', status: 'unpaid', amount: 50 });
        const res = await clear([`bill_r2_${M}`]);
        expect(res.statusCode).toBe(200);
        expect(results(res)).toEqual([{ id: `bill_r2_${M}`, room_number: '2', ok: true }]);
        expect(billOf('r2')).toMatchObject({ is_saved: false, prev_elec: 10, curr_elec: 12, curr_water: 5, elec_units: 2, room_rent: 0, elec_bill: 0, common_fee: 0, total_bill: 0, adjustments: [], is_notified: false });
        for (const k of ['line_sent_at', 'line_sent_total', 'due_date']) expect(billOf('r2')).not.toHaveProperty(k);
        expect(read(`${B}/fines/late_bill_r2_${M}`)).toBeUndefined();
        expect(audits()).toHaveLength(1);
        expect(audits()[0]).toMatchObject({ action: 'UPDATE', resource_type: 'bill', resource_label: `Room 2 ${M}`, role: 'owner', before: { total_bill: 3166, room_rent: 3000 }, after: { is_saved: false, curr_elec: 12 } });
    });

    it('never touches a paid bill, one with a slip waiting, partly paid, a closed month, or a paid late fee', async () => {
        const cases: [object, string][] = [
            [{ payment_status: 'paid' }, 'paid'], [{ payment_status: 'pending' }, 'slip_pending'], [{ allocated_satang: 100 }, 'paid'],
            [{ payments_recorded: true }, 'paid'], [{ is_locked: true }, 'locked'], [{ is_saved: false }, 'already_reading'],
        ];
        for (const [over, error] of cases) {
            bill('r2', over);
            const before = billOf('r2');
            expect(results(await clear([`bill_r2_${M}`]))).toMatchObject([{ ok: false, error }]);
            expect(billOf('r2')).toEqual(before);
        }
        bill('r2');
        seed(`${B}/fines/late_bill_r2_${M}`, { status: 'paid', source: 'late_fee', amount: 50 });
        expect(results(await clear([`bill_r2_${M}`]))).toMatchObject([{ ok: false, error: 'fine_paid' }]);
        expect(audits()).toHaveLength(0);
    });

    it('a room with a tenant on file, or on LINE, keeps its bill; the others in the same call still go through', async () => {
        bill('r1'); bill('r2'); bill('r3');
        seed(`${B}/rooms/r4`, { id: 'r4', room_number: '4', is_active: true, line_user_id: 'U4' }); bill('r4');
        const r = results(await clear(['r1', 'r2', 'r3', 'r4', 'r7'].map(x => `bill_${x}_${M}`)));
        expect(r.map(x => x.ok ? 'ok' : x.error)).toEqual(['has_tenant', 'ok', 'ok', 'has_tenant', 'not_found']);
        expect(billOf('r1')).toMatchObject({ is_saved: true, total_bill: 3116 });
        expect(billOf('r4')).toMatchObject({ is_saved: true, total_bill: 3116 });
        expect(audits()).toHaveLength(2);
    });

    it('a rent bill issued without meters holds no reading, so it is removed', async () => {
        bill('r2', { rent_only: true });
        expect(results(await clear([`bill_r2_${M}`]))).toMatchObject([{ ok: true, removed: true }]);
        expect(billOf('r2')).toBeUndefined();
        expect(audits()[0]).toMatchObject({ action: 'DELETE', before: { total_bill: 3116 } });
    });

    it('says when the bill is already in the books', async () => {
        bill('r2'); bill('r3');
        seed(`users/${OWNER}/ledgers/l1`, { id: 'l1', property_ids: [BLD] });
        seed(`users/${OWNER}/ledgers/l1/entries/e1`, { id: 'e1', kind: 'invoice', date: '2026-12-27', sources: [{ kind: 'bill', id: `bill_r2_${M}`, revision: 'x' }] });
        expect(results(await clear([`bill_r2_${M}`, `bill_r3_${M}`])).map(r => !!r.in_books)).toEqual([true, false]);
    });

    it('only the owner and staff who may edit bills: not a technician, a housekeeper or a stranger, nor on an expired licence', async () => {
        bill('r2');
        for (const uid of ['tech', 'hk-1']) expect((await clear([`bill_r2_${M}`], uid)).statusCode).toBe(403);
        seed(`users/${OWNER}`, { uid: OWNER, license: 'expired', access_until: Date.now() - 1000 });
        expect((await clear([`bill_r2_${M}`])).statusCode).toBe(402);
        expect(billOf('r2')).toMatchObject({ is_saved: true });
        seed(`users/${OWNER}`, { uid: OWNER, license: 'active' });
        expect((await clear([`bill_r2_${M}`], 'mgr')).statusCode).toBe(200);
        expect(audits()[0]).toMatchObject({ role: 'property_manager' });
    });

    it('refuses bad input', async () => {
        for (const bill_ids of [undefined, [], ['a/b'], [1]]) expect((await call({ action: 'to_reading', bill_ids }, OWNER)).statusCode).toBe(400);
    });
});

