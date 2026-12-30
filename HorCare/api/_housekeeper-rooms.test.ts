// A housekeeper adding or editing rooms: only with the owner's grant, only her own branch, only the allowed fields,
// always audited with before and after. The owner alone switches the grants (/api/housekeepers set_permissions).
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./_firebase.js', async () => (await import('./_fake-firestore.js')).firebaseMock);

import handler from './_housekeeper-rooms.js';
import hkHandler from './_housekeepers.js';
import { addAuthUser, fakeReq, fakeRes, listPaths, read, resetFake, seed } from './_fake-firestore.js';
import { permissionsForRole } from '../src/shared/permissions.js';
import { cleanHousekeeperRoom } from '../src/shared/housekeeperRooms.js';

const OWNER = 'owner-1';
const BLD = 'bld-A';
const B = `users/${OWNER}/buildings/${BLD}`;
const MAID = `${B}/housekeepers/m1`;

const call = async (body: object, uid = 'hk-1') => {
    const res = fakeRes();
    await handler(fakeReq({ owner_uid: OWNER, building_id: BLD, ...body }, uid) as never, res as never);
    return res as { statusCode: number; body: any };
};
const setGrants = async (permissions: unknown, uid = OWNER) => {
    const res = fakeRes();
    await hkHandler(fakeReq({ action: 'set_permissions', owner_uid: OWNER, building_id: BLD, maid_id: 'm1', permissions }, uid) as never, res as never);
    return res as { statusCode: number; body: any };
};
const audits = () => listPaths(`users/${OWNER}/audit_logs/`).map(p => read(p) as Record<string, any>);
const roomIds = () => listPaths(`${B}/rooms/`);

beforeEach(() => {
    resetFake();
    addAuthUser(OWNER, 'o@x.com', 'Owner');
    seed(`users/${OWNER}`, { uid: OWNER, license: 'monthly_large' });
    seed(B, { id: BLD, name: 'นิแดง' });
    seed(`${B}/data/config`, { building_type: 'dormitory', room_rent: 2500 });
    seed(`${B}/rooms/r1`, { id: 'r1', room_number: '15', floor: '1', rent_amount: 2500, line_user_id: 'U1' });
    seed(MAID, { name: 'ป้าแดง', is_active: true, session_version: 2 });
    addAuthUser('hk-1', '', 'hk', { hk_owner: OWNER, hk_building: BLD, hk_maid: 'm1', hk_ver: 2 });
    addAuthUser('mgr', 'm@x.com', 'mgr');
    seed(`users/${OWNER}/members/mgr`, { uid: 'mgr', role: 'property_manager', permissions: permissionsForRole('property_manager'), property_ids: ['*'], status: 'active' });
});

describe('the owner grants room rights', () => {
    it('off by default: a housekeeper can neither add nor edit', async () => {
        expect((await call({ action: 'create', room: { room_number: '16' } })).body).toEqual({ error: 'not_allowed_by_owner' });
        expect((await call({ action: 'update', room_id: 'r1', patch: { floor: '2' } })).statusCode).toBe(403);
        expect(roomIds()).toHaveLength(1);
    });

    it('only the owner may switch them, and the change is audited with before and after', async () => {
        expect((await setGrants(['room.create'], 'mgr')).body).toEqual({ error: 'owner_only' });
        expect((await setGrants(['room.delete'])).statusCode).toBe(400);
        const res = await setGrants(['room.update', 'room.create', 'room.create']);
        expect(res.statusCode).toBe(200);
        expect(read(MAID)!.permissions).toEqual(['room.create', 'room.update']);
        const [a] = audits();
        expect(a).toMatchObject({ resource_type: 'housekeeper', resource_id: 'm1', before: { permissions: [] }, after: { permissions: ['room.create', 'room.update'] } });
    });

    it('switching a right off works on the very next call', async () => {
        await setGrants(['room.update']);
        expect((await call({ action: 'update', room_id: 'r1', patch: { floor: '2' } })).statusCode).toBe(200);
        await setGrants([]);
        expect((await call({ action: 'update', room_id: 'r1', patch: { floor: '3' } })).statusCode).toBe(403);
        expect(read(`${B}/rooms/r1`)!.floor).toBe('2');
    });

    it('editing her details later keeps her room rights', async () => {
        await setGrants(['room.create']);
        seed(`housekeepers_auth/0812345678`, { owner_uid: OWNER, building_id: BLD, maid_id: 'm1', phone: '0812345678', passcode_hash: 'x' });
        seed(MAID, { ...read(MAID), phone: '0812345678' });
        const res = fakeRes();
        await hkHandler(fakeReq({ action: 'upsert', owner_uid: OWNER, building_id: BLD, maid_id: 'm1', name: 'ป้าแดง ใจดี', phone: '0812345678', is_active: true }, OWNER) as never, res as never);
        expect(res.statusCode).toBe(200);
        expect(read(MAID)!.permissions).toEqual(['room.create']);
    });
});

describe('adding a room', () => {
    beforeEach(async () => { await setGrants(['room.create']); });

    it('makes the room with the branch defaults, and logs who added it', async () => {
        const res = await call({ action: 'create', room: { room_number: ' 16 ', floor: '2', current_meter_elec: 1200 } });
        expect(res.statusCode).toBe(200);
        const room = read(`${B}/rooms/${res.body.id}`)!;
        expect(room).toMatchObject({ id: res.body.id, room_number: '16', floor: '2', rent_amount: 2500, rent_type: 'monthly', room_type: 'dormitory', is_active: true, current_meter_elec: 1200, current_meter_water: 0 });
        expect(room.created_by).toMatchObject({ role: 'housekeeper', maid_id: 'm1' });
        const a = audits().find(x => x.resource_type === 'room')!;
        expect(a).toMatchObject({ action: 'CREATE', role: 'housekeeper', resource_id: res.body.id, after: { room_number: '16', floor: '2', current_meter_elec: 1200 } });
        expect(a.user_name).toContain('ป้าแดง');
    });

    it('refuses a room number already in use, and the plan limit applies as for the owner', async () => {
        expect((await call({ action: 'create', room: { room_number: '15' } })).statusCode).toBe(409);
        seed(`users/${OWNER}`, { uid: OWNER, license: 'monthly_small' });
        for (let i = 0; i < 49; i++) seed(`${B}/rooms/x${i}`, { id: `x${i}`, room_number: `x${i}` });
        expect((await call({ action: 'create', room: { room_number: '16' } })).statusCode).toBe(402);
    });

    it('refuses fields she may not set (rates, LINE links, status)', async () => {
        for (const room of [{ room_number: '16', line_user_id: 'U9' }, { room_number: '16', custom_electricity_rate: 1 }, { room_number: '16', room_status: 'occupied' }, { floor: '2' }]) {
            expect((await call({ action: 'create', room })).statusCode).toBe(400);
        }
        expect(roomIds()).toHaveLength(1);
    });
});

describe('editing a room', () => {
    beforeEach(async () => { await setGrants(['room.update']); });

    it('writes only what changes and logs before and after', async () => {
        const res = await call({ action: 'update', room_id: 'r1', patch: { floor: '1', rent_amount: 2800, room_number: '15A' } });
        expect(res.body.changed.sort()).toEqual(['rent_amount', 'room_number']);
        expect(read(`${B}/rooms/r1`)).toMatchObject({ room_number: '15A', floor: '1', rent_amount: 2800, line_user_id: 'U1' });
        const a = audits().find(x => x.resource_type === 'room')!;
        expect(a).toMatchObject({ action: 'UPDATE', role: 'housekeeper', before: { rent_amount: 2500, room_number: '15' }, after: { rent_amount: 2800, room_number: '15A' } });
    });

    it('may not take another room\'s number, nor set starting meters or other fields', async () => {
        seed(`${B}/rooms/r2`, { id: 'r2', room_number: '16' });
        expect((await call({ action: 'update', room_id: 'r1', patch: { room_number: '16' } })).statusCode).toBe(409);
        expect((await call({ action: 'update', room_id: 'r1', patch: { current_meter_elec: 5 } })).statusCode).toBe(400);
        expect((await call({ action: 'update', room_id: 'r1', patch: { is_active: false } })).statusCode).toBe(400);
        expect((await call({ action: 'update', room_id: 'nope', patch: { floor: '2' } })).statusCode).toBe(404);
    });

    it('a housekeeper of another branch, an old session or a switched-off account is refused', async () => {
        addAuthUser('hk-b', '', 'hk', { hk_owner: OWNER, hk_building: 'bld-B', hk_maid: 'm1', hk_ver: 2 });
        expect((await call({ action: 'update', room_id: 'r1', patch: { floor: '2' } }, 'hk-b')).statusCode).toBe(403);
        addAuthUser('hk-old', '', 'hk', { hk_owner: OWNER, hk_building: BLD, hk_maid: 'm1', hk_ver: 1 });
        expect((await call({ action: 'update', room_id: 'r1', patch: { floor: '2' } }, 'hk-old')).statusCode).toBe(403);
        seed(MAID, { ...read(MAID), is_active: false });
        expect((await call({ action: 'update', room_id: 'r1', patch: { floor: '2' } })).statusCode).toBe(403);
        expect((await call({ action: 'update', room_id: 'r1', patch: { floor: '2' } }, 'mgr')).statusCode).toBe(403); // staff use the normal room page
        expect(read(`${B}/rooms/r1`)!.floor).toBe('1');
    });

    it('an expired licence cannot save', async () => {
        seed(`users/${OWNER}`, { uid: OWNER, license: 'expired', access_until: Date.now() - 1000 });
        expect((await call({ action: 'update', room_id: 'r1', patch: { floor: '2' } })).statusCode).toBe(402);
    });
});

describe('input', () => {
    it('numbers must be real non-negative numbers; text short and without slashes', () => {
        expect(cleanHousekeeperRoom({ rent_amount: -1 }, 'update')).toBeNull();
        expect(cleanHousekeeperRoom({ rent_amount: '3000' }, 'update')).toBeNull();
        expect(cleanHousekeeperRoom({ room_number: 'a/b' }, 'update')).toBeNull();
        expect(cleanHousekeeperRoom({ room_number: '' }, 'update')).toBeNull();
        expect(cleanHousekeeperRoom({}, 'update')).toBeNull();
        expect(cleanHousekeeperRoom({ room_number: 16, floor: '' }, 'update')).toEqual({ room_number: '16', floor: '' });
    });
});
