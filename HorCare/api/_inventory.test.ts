// Rooms and properties are created by the server, which checks the plan's limits (src/shared/plans.ts).
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./_firebase.js', async () => (await import('./_fake-firestore.js')).firebaseMock);

import handler from './_inventory.js';
import { addAuthUser, fakeReq, fakeRes, listPaths, read, resetFake, seed } from './_fake-firestore.js';
import { permissionsForRole } from '../src/shared/permissions.js';

const OWNER = 'owner-1';
const BLD = 'bld-A';
const B = `users/${OWNER}/buildings/${BLD}`;
const call = async (body: object, uid = OWNER) => { const res = fakeRes(); await handler(fakeReq({ owner_uid: OWNER, ...body }, uid) as never, res as never); return res; };
const addRooms = (rooms: object[], uid = OWNER) => call({ action: 'room_create', building_id: BLD, rooms }, uid);
const plan = (license: string, extra: object = {}) => seed(`users/${OWNER}`, { uid: OWNER, license, ...extra });
const seedRooms = (n: number) => { for (let i = 0; i < n; i++) seed(`${B}/rooms/r${i}`, { id: `r${i}`, room_number: `X${i}` }); };
const roomCount = () => listPaths(`${B}/rooms/`).length;
const buildingCount = () => listPaths(`users/${OWNER}/buildings/`).filter(p => p.split('/').length === 4).length;

beforeEach(() => {
    resetFake();
    addAuthUser(OWNER, 'o@x.com', 'O');
    plan('free');
    seed(B, { id: BLD, name: 'A' });
    for (const [uid, role] of [['mgr', 'property_manager'], ['tech', 'technician']] as const) {
        addAuthUser(uid, `${uid}@x.com`, uid);
        seed(`users/${OWNER}/members/${uid}`, { uid, role, permissions: permissionsForRole(role), property_ids: ['*'], status: 'active' });
    }
});

describe('room_create', () => {
    it('the free plan keeps its 250 rooms a property: up to the limit is fine, past it nothing is created', async () => {
        seedRooms(248);
        const refused = await addRooms([{ room_number: '901' }, { room_number: '902' }, { room_number: '903' }]);
        expect(refused.statusCode).toBe(402);
        expect(refused.body).toMatchObject({ error: 'room_limit', max: 250, existing: 248, left: 2 });
        expect(String((refused.body as { message: string }).message)).toContain('HorCare Pro');
        expect(roomCount()).toBe(248);
        const ok = await addRooms([{ room_number: '901' }, { room_number: '902' }]);
        expect(ok.statusCode).toBe(200);
        expect(roomCount()).toBe(250);
    });

    it('HorCare Pro, Business and a running trial have no room limit', async () => {
        seedRooms(250);
        plan('monthly_large');
        expect((await addRooms([{ room_number: 'P1' }])).statusCode).toBe(200);
        plan('yearly_business');
        expect((await addRooms([{ room_number: 'P2' }])).statusCode).toBe(200);
        plan('free', { trial_until: Date.now() + 86_400_000 });
        expect((await addRooms([{ room_number: 'P3' }])).statusCode).toBe(200);
        plan('free', { trial_until: Date.now() - 1 });
        expect((await addRooms([{ room_number: 'P4' }])).statusCode).toBe(402);
    });

    it('a closed plan keeps its own limit (Start 50)', async () => {
        plan('monthly_small');
        seedRooms(50);
        expect((await addRooms([{ room_number: 'S1' }])).body).toMatchObject({ error: 'room_limit', max: 50 });
    });

    it('stores what the app built, under a server id, without fields only the server or a LINE link may set', async () => {
        const r = await addRooms([{ room_number: ' 101 ', rent_amount: 3500, is_active: true, line_user_id: 'Uevil', id: 'forged', portal_pin: '0000' }]);
        expect(r.statusCode).toBe(200);
        const [id] = (r.body as { ids: string[] }).ids;
        expect(id).toMatch(/^room_\d+[0-9a-f]{6}$/);
        const room = read(`${B}/rooms/${id}`)!;
        expect(room).toMatchObject({ id, room_number: '101', rent_amount: 3500, is_active: true });
        expect(room.line_user_id).toBeUndefined();
        expect(room.portal_pin).toBeUndefined();
    });

    it('refuses duplicates (with the numbers), bad input, staff without room.create, and an unknown property', async () => {
        seed(`${B}/rooms/r1`, { id: 'r1', room_number: '101' });
        expect((await addRooms([{ room_number: '101' }])).body).toMatchObject({ error: 'duplicate_room_numbers', duplicates: ['101'] });
        expect((await addRooms([{ room_number: '7' }, { room_number: '7' }])).statusCode).toBe(409);
        expect((await addRooms([{ room_number: '' }])).statusCode).toBe(400);
        expect((await addRooms([])).statusCode).toBe(400);
        expect((await addRooms([{ room_number: '8' }], 'tech')).statusCode).toBe(403);
        expect((await call({ action: 'room_create', building_id: 'nope', rooms: [{ room_number: '9' }] })).statusCode).toBe(404);
        expect(roomCount()).toBe(1);
        // adding rooms is the owner's (Dec 30, 2026): a property manager is refused too
        expect((await addRooms([{ room_number: '8' }], 'mgr')).statusCode).toBe(403);
    });
});

describe('building_create', () => {
    const add = (name = 'สาขาใหม่', uid = OWNER) => call({ action: 'building_create', name, config: { building_type: 'dormitory', room_rent: 4000 } }, uid);

    it('free and Start: one property; HorCare Pro: five; Business: no limit', async () => {
        expect((await add()).body).toMatchObject({ error: 'building_limit', max: 1 });
        plan('monthly_large');
        for (const n of ['B2', 'B3', 'B4', 'B5']) expect((await add(n)).statusCode).toBe(200);
        const sixth = await add('B6');
        expect(sixth.body).toMatchObject({ error: 'building_limit', max: 5 });
        expect(String((sixth.body as { message: string }).message)).toContain('Business');
        plan('monthly_business');
        expect((await add('B6')).statusCode).toBe(200);
        expect(buildingCount()).toBe(6);
    });

    it('writes the property and its settings; only the owner may, with a sane name', async () => {
        plan('monthly_large');
        const r = await add('  สาขา 2  ');
        const b = (r.body as { building: { id: string; name: string; order: number } }).building;
        expect(b).toMatchObject({ name: 'สาขา 2', order: 1 });
        expect(read(`users/${OWNER}/buildings/${b.id}/data/config`)).toMatchObject({ room_rent: 4000 });
        expect((await add('x', 'mgr')).statusCode).toBe(403);
        expect((await add('   ')).statusCode).toBe(400);
    });
});

describe('first_building', () => {
    it('makes the first property once, moving the old single-property data under it', async () => {
        resetFake();
        addAuthUser(OWNER, 'o@x.com', 'O');
        plan('free');
        seed(`users/${OWNER}/rooms/r1`, { id: 'r1', room_number: '101' });
        seed(`users/${OWNER}/bills/b1`, { id: 'b1', room_id: 'r1' });
        seed(`users/${OWNER}/data/config`, { room_rent: 3000 });
        const r = await call({ action: 'first_building' });
        expect(r.body).toMatchObject({ migrated: true, building: { name: 'หอพักหลัก' } });
        const id = (r.body as { building: { id: string } }).building.id;
        expect(read(`users/${OWNER}/buildings/${id}/rooms/r1`)).toMatchObject({ room_number: '101' });
        expect(read(`users/${OWNER}/buildings/${id}/bills/b1`)).toMatchObject({ room_id: 'r1' });
        expect(read(`users/${OWNER}/buildings/${id}/data/config`)).toMatchObject({ room_rent: 3000 });
        expect((await call({ action: 'first_building' })).body).toEqual({ building: null });
        expect(buildingCount()).toBe(1);
    });
});
