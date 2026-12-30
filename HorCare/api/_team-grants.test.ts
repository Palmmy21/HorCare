// The owner's switches for rooms, rent and rates: per role and per person (the person's own wins), owner only,
// stored where firestore.rules reads it, and honoured by the API on the next call.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./_firebase.js', async () => (await import('./_fake-firestore.js')).firebaseMock);

import members from './_members.js';
import inventory from './_inventory.js';
import { addAuthUser, fakeReq, fakeRes, listPaths, read, resetFake, seed } from './_fake-firestore.js';
import { effectivePermissions, permissionsForRole } from '../src/shared/permissions.js';

const OWNER = 'owner-1';
const B = `users/${OWNER}/buildings/bld-A`;
const call = async (h: typeof members, uid: string, body: Record<string, unknown>) => {
    const res = fakeRes() as { statusCode: number; body: any };
    await h(fakeReq({ owner_uid: OWNER, ...body }, uid) as never, res as never);
    return res;
};
const addRoom = (uid: string, n: string) => call(inventory, uid, { action: 'room_create', building_id: 'bld-A', rooms: [{ room_number: n }] });
const stored = (uid: string) => read(`users/${OWNER}/members/${uid}`)!.permissions as string[];

beforeEach(() => {
    resetFake();
    addAuthUser(OWNER, 'o@x.com', 'Owner');
    seed(`users/${OWNER}`, { uid: OWNER, license: 'active' });
    seed(B, { id: 'bld-A' });
    for (const uid of ['a1', 'a2']) {
        addAuthUser(uid, `${uid}@x.com`, uid);
        seed(`users/${OWNER}/members/${uid}`, { uid, email: `${uid}@x.com`, display_name: uid, role: 'property_manager', permissions: permissionsForRole('property_manager'), property_ids: ['*'], status: 'active' });
    }
});

describe('effectivePermissions', () => {
    it('role first, then the role switch, and a person\'s own setting wins; deleting is never given', () => {
        expect(effectivePermissions('property_manager')).not.toContain('room.edit');
        expect(effectivePermissions('property_manager', ['room.edit'])).toContain('room.edit');
        expect(effectivePermissions('property_manager', ['room.edit'], { 'room.edit': 'off' })).not.toContain('room.edit');
        expect(effectivePermissions('property_manager', [], { 'rates.update': 'on' })).toContain('rates.update');
        expect(effectivePermissions('property_manager', ['room.delete' as never], { 'room.delete': 'on' } as never)).not.toContain('room.delete');
        // a personal 'off' never removes what the role itself holds
        expect(effectivePermissions('property_manager', [], { 'room.read': 'off' } as never)).toContain('room.read');
    });
});

describe('the owner sets them', () => {
    it('off for everyone at first; a role switch opens it for everyone in the role at once', async () => {
        expect((await addRoom('a1', '101')).statusCode).toBe(403);
        const res = await call(members, OWNER, { action: 'grants_set_role', role: 'property_manager', permissions: ['room.create'] });
        expect(res.statusCode).toBe(200);
        expect(stored('a1')).toContain('room.create'); // the copy firestore.rules reads
        expect(stored('a2')).toContain('room.create');
        expect((await addRoom('a1', '101')).statusCode).toBe(200);
        const audit = listPaths(`users/${OWNER}/audit_logs/`).map(p => read(p) as Record<string, any>);
        expect(audit.some(a => a.action === 'PERMISSION_CHANGE' && a.resource_id === 'role:property_manager')).toBe(true);
    });

    it('a person\'s own setting wins over the role\'s, both ways', async () => {
        await call(members, OWNER, { action: 'grants_set_role', role: 'property_manager', permissions: ['room.create'] });
        await call(members, OWNER, { action: 'grants_set_member', member_uid: 'a2', personal_grants: { 'room.create': 'off', 'rates.update': 'on' } });
        expect(stored('a2')).not.toContain('room.create');
        expect(stored('a2')).toContain('rates.update');
        expect((await addRoom('a2', '102')).statusCode).toBe(403);
        expect((await addRoom('a1', '103')).statusCode).toBe(200);
        // back to "as the role"
        await call(members, OWNER, { action: 'grants_set_member', member_uid: 'a2', personal_grants: { 'room.create': null } });
        expect(stored('a2')).toContain('room.create');
    });

    it('a role change keeps the person\'s own settings', async () => {
        await call(members, OWNER, { action: 'grants_set_member', member_uid: 'a1', personal_grants: { 'room.edit': 'on' } });
        await call(members, OWNER, { action: 'update', member_uid: 'a1', role: 'front_desk' });
        expect(stored('a1')).toContain('room.edit');
    });

    it('only the owner, only the grantable ones', async () => {
        expect((await call(members, 'a1', { action: 'grants_set_role', role: 'property_manager', permissions: ['room.create'] })).statusCode).toBe(403);
        expect((await call(members, 'a1', { action: 'grants_get' })).statusCode).toBe(403);
        expect((await call(members, OWNER, { action: 'grants_set_role', role: 'property_manager', permissions: ['room.delete'] })).statusCode).toBe(400);
        expect((await call(members, OWNER, { action: 'grants_set_role', role: 'owner', permissions: [] })).statusCode).toBe(400);
        expect((await call(members, OWNER, { action: 'grants_set_member', member_uid: 'a1', personal_grants: { 'room.delete': 'on' } })).statusCode).toBe(400);
        expect((await call(members, OWNER, { action: 'grants_set_member', member_uid: 'a1', personal_grants: { 'room.edit': 'yes' } })).statusCode).toBe(400);
        const got = await call(members, OWNER, { action: 'grants_get' });
        expect(got.body.grantable).toEqual(['room.create', 'room.edit', 'rates.update']);
        expect(got.body.members).toHaveLength(2);
    });
});
