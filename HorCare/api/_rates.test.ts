// /api/rates — rates and per-room billing modes from the meter page, saved by the owner, staff or a housekeeper, always audited.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./_firebase.js', async () => (await import('./_fake-firestore.js')).firebaseMock);

import handler, { cleanSave } from './_rates.js';
import { addAuthUser, fakeReq, fakeRes, listPaths, read, resetFake, seed } from './_fake-firestore.js';
import { permissionsForRole } from '../src/shared/permissions.js';

const OWNER = 'owner-1';
const BLD = 'bld-A';
const B = `users/${OWNER}/buildings/${BLD}`;
const call = async (body: object, uid?: string) => {
    const res = fakeRes();
    await handler(fakeReq({ action: 'save', owner_uid: OWNER, building_id: BLD, ...body }, uid) as never, res as never);
    return res;
};
const audits = () => listPaths(`users/${OWNER}/audit_logs/`).map(p => read(p) as Record<string, unknown>);
const RATES = { electricity_rate: 9, electricity_config: { type: 'flat_rate_tier', flat_price: 300, flat_limit_unit: 0, excess_unit_rate: 0 } };

beforeEach(() => {
    resetFake();
    addAuthUser(OWNER, 'o@x.com', 'Owner');
    seed(`users/${OWNER}`, { uid: OWNER, license: 'active' });
    seed(B, { id: BLD, name: 'A' });
    seed(`${B}/data/config`, { building_type: 'dormitory', electricity_rate: 8, water_config: { type: 'normal', unit_rate: 18 }, room_rent: 3000, dorm_code: 'ABC' });
    seed(`${B}/rooms/r1`, { id: 'r1', room_number: '101' });
    seed(`${B}/housekeepers/m1`, { name: 'ป้าแดง', is_active: true, session_version: 2, permissions: ['rates.update'] });
    addAuthUser('hk-1', '', 'hk', { hk_owner: OWNER, hk_building: BLD, hk_maid: 'm1', hk_ver: 2 });
    for (const [uid, role] of [['mgr', 'property_manager'], ['tech', 'technician']] as const) {
        addAuthUser(uid, `${uid}@x.com`, uid);
        seed(`users/${OWNER}/members/${uid}`, { uid, role, permissions: permissionsForRole(role), property_ids: ['*'], status: 'active' });
    }
});

describe('who may save', () => {
    it('the owner: only the rate fields change, everything else in the config stays, and the change is audited', async () => {
        const res = await call({ rates: RATES }, OWNER);
        expect(res.statusCode).toBe(200);
        expect(read(`${B}/data/config`)).toMatchObject({ electricity_rate: 9, electricity_config: { type: 'flat_rate_tier', flat_price: 300 }, dorm_code: 'ABC', room_rent: 3000 });
        const [a] = audits();
        expect(a).toMatchObject({ role: 'owner', action: 'UPDATE', resource_type: 'config', property_id: BLD, before: { electricity_rate: 8, electricity_config: null } });
        expect((a.after as Record<string, unknown>).electricity_rate).toBe(9);
    });

    it('a housekeeper may not set rates unless the owner switched it on for her', async () => {
        seed(`${B}/housekeepers/m1`, { name: 'ป้าแดง', is_active: true, session_version: 2 });
        const res = await call({ rates: { electricity_rate: 10 } }, 'hk-1');
        expect(res.statusCode).toBe(403);
        expect(read(`${B}/data/config`)).toMatchObject({ electricity_rate: 8 });
    });

    it('a housekeeper the owner allowed may save rates and room modes; each change is audited with her name', async () => {
        const res = await call({ rates: { electricity_rate: 10 }, room_modes: [{ room_id: 'r1', elec_mode: 'flat_rate_tier', water_mode: null }] }, 'hk-1');
        expect(res.statusCode).toBe(200);
        expect(read(`${B}/data/config`)).toMatchObject({ electricity_rate: 10 });
        expect(read(`${B}/rooms/r1`)).toMatchObject({ elec_mode: 'flat_rate_tier', water_mode: null });
        const list = audits();
        expect(list).toHaveLength(2);
        expect(list.every(a => a.role === 'housekeeper' && String(a.user_name).includes('ป้าแดง'))).toBe(true);
        expect(list.find(a => a.resource_type === 'room')).toMatchObject({ resource_id: 'r1', before: { elec_mode: null, water_mode: null }, after: { elec_mode: 'flat_rate_tier', water_mode: null } });
    });

    it('a housekeeper of another building, a switched-off one, or one whose passcode changed is refused', async () => {
        addAuthUser('hk-2', '', 'hk', { hk_owner: OWNER, hk_building: 'bld-B', hk_maid: 'm1', hk_ver: 2 });
        expect((await call({ rates: { electricity_rate: 10 } }, 'hk-2')).statusCode).toBe(403);
        addAuthUser('hk-old', '', 'hk', { hk_owner: OWNER, hk_building: BLD, hk_maid: 'm1', hk_ver: 1 });
        expect((await call({ rates: { electricity_rate: 10 } }, 'hk-old')).statusCode).toBe(403);
        seed(`${B}/housekeepers/m1`, { name: 'ป้าแดง', is_active: false, session_version: 2, permissions: ['rates.update'] });
        expect((await call({ rates: { electricity_rate: 10 } }, 'hk-1')).statusCode).toBe(403);
        expect(read(`${B}/data/config`)).toMatchObject({ electricity_rate: 8 });
        expect(audits()).toHaveLength(0);
    });

    it('rates are the owner\'s: staff, even the property manager, strangers and signed-out calls are refused', async () => {
        expect((await call({ rates: { electricity_rate: 10 } }, 'mgr')).statusCode).toBe(403);
        expect((await call({ rates: { electricity_rate: 11 } }, 'tech')).statusCode).toBe(403);
        addAuthUser('stranger', 's@x.com', 's');
        expect((await call({ rates: { electricity_rate: 11 } }, 'stranger')).statusCode).toBe(403);
        expect((await call({ rates: { electricity_rate: 11 } })).statusCode).toBe(401);
        expect(read(`${B}/data/config`)).toMatchObject({ electricity_rate: 8 });
    });

    it('an expired licence cannot save', async () => {
        seed(`users/${OWNER}`, { uid: OWNER, license: 'expired', access_until: Date.now() - 1000 });
        expect((await call({ rates: { electricity_rate: 10 } }, OWNER)).statusCode).toBe(402);
    });
});

describe('input', () => {
    it('refuses unknown fields, negative or non-number values, bad modes and unknown rooms', async () => {
        expect(cleanSave({ rates: { room_rent: 1 } })).toBeNull();
        expect(cleanSave({ rates: { electricity_rate: -1 } })).toBeNull();
        expect(cleanSave({ rates: { water_config: { type: 'x' } } })).toBeNull();
        expect(cleanSave({ room_modes: [{ room_id: 'r1', elec_mode: 'cheap', water_mode: null }] })).toBeNull();
        expect(cleanSave({})).toBeNull();
        expect((await call({ room_modes: [{ room_id: 'nope', elec_mode: null, water_mode: null }] }, OWNER)).statusCode).toBe(404);
    });

    it('nothing that stays the same is written to the audit log', async () => {
        const res = await call({ rates: { electricity_rate: 8 }, room_modes: [{ room_id: 'r1', elec_mode: null, water_mode: null }] }, OWNER);
        expect(res.statusCode).toBe(200);
        expect(res.body).toMatchObject({ config_changed: [], rooms_changed: [] });
        expect(audits()).toHaveLength(0);
    });
});
