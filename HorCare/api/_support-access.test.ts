import { beforeEach, describe, expect, it, vi } from 'vitest';

// The fake auth gives tokens no email_verified / auth_time: add them here, per test.
const tokenExtras = vi.hoisted(() => ({ verified: true, authAgeSec: 60 }));
vi.mock('./_firebase.js', async () => {
    const m = (await import('./_fake-firestore.js')).firebaseMock;
    return {
        db: m.db,
        admin: {
            ...m.admin,
            auth: () => ({
                ...m.admin.auth(),
                verifyIdToken: async (t: string) => ({
                    ...(await m.admin.auth().verifyIdToken(t)),
                    email_verified: tokenExtras.verified,
                    auth_time: Math.floor(Date.now() / 1000) - tokenExtras.authAgeSec,
                }),
            }),
        },
    };
});
const pushed = vi.hoisted(() => [] as { to: string; text: string }[]);
vi.mock('./_line.js', async () => {
    const real = await vi.importActual<typeof import('./_line.js')>('./_line.js');
    return {
        ...real,
        staffLineToken: () => 'staff-token',
        linePush: async (to: string, messages: { text?: string }[]) => { pushed.push({ to, text: messages[0]?.text ?? '' }); },
    };
});
vi.mock('./_notify-owner.js', () => ({ sendFCMToOwner: async () => ({ sent: 0, pruned: 0 }) }));

import handler, { defaultRentType as serverRentType } from './_support-access.js';
import { addAuthUser, fakeReq, fakeRes, listPaths, read, resetFake, seed } from './_fake-firestore.js';
import { SUPPORT_POLICY_VERSION } from '../src/shared/supportAccess.js';
import { ADMIN_EMAIL } from '../src/shared/admin.js';
import { permissionsForRole } from '../src/shared/permissions.js';

const OWNER = 'owner-1';
const BLD = 'bld-A';
const OTHER_BLD = 'bld-B';
const ADMIN = 'support-admin';
const B = `users/${OWNER}/buildings/${BLD}`;

async function call(body: Record<string, unknown>, uid?: string) {
    const res = fakeRes();
    await handler(fakeReq({ owner_uid: OWNER, ...body }, uid), res as never);
    return res as { statusCode: number; body: any };
}
const grant = (over: Record<string, unknown> = {}, uid = OWNER) =>
    call({ action: 'grant', building_ids: [BLD], hours: 24, accepted_policy: true, policy_version: SUPPORT_POLICY_VERSION, ...over }, uid);
const records = [
    { line: 2, room_number: '101', rent_amount: 4000, tenant: { full_name: 'สมชาย ใจดี', phone: '0812345678', move_in_date: '2026-01-05' } },
    { line: 3, room_number: '102', rent_amount: 4200 },
    { line: 4, room_number: '201', rent_amount: 5000, current_meter_elec: 120, tenant: { full_name: 'สมหญิง', phone: '' } },
];
const importAs = (grantId: string, over: Record<string, unknown> = {}, uid = ADMIN) =>
    call({ action: 'import', building_id: BLD, grant_id: grantId, records, file_name: 'rooms.xlsx', request_id: 'req-00000001', ...over }, uid);

beforeEach(() => {
    resetFake();
    pushed.length = 0;
    tokenExtras.verified = true;
    tokenExtras.authAgeSec = 60;
    delete process.env.SUPPORT_ADMIN_UIDS;
    addAuthUser(OWNER, 'o@x.com', 'Owner');
    addAuthUser(ADMIN, ADMIN_EMAIL, 'HorCare');
    addAuthUser('stranger', 'x@x.com', 'Stranger');
    addAuthUser('manager', 'm@x.com', 'Manager');
    seed(`users/${OWNER}`, { uid: OWNER, license: 'monthly_large' });
    seed(B, { id: BLD, name: 'หอ A' });
    seed(`users/${OWNER}/buildings/${OTHER_BLD}`, { id: OTHER_BLD, name: 'หอ B' });
    seed(`${B}/data/config`, { building_type: 'dormitory', room_rent: 3500 });
    // an existing room 201 with a tenant name the import must not overwrite, and its old meter reading
    seed(`${B}/rooms/room_old`, { id: 'room_old', room_number: '201', rent_amount: 4800, current_meter_elec: 100, note: 'owner note' });
    seed(`${B}/tenants/room_old`, { id: 'room_old', full_name: 'ผู้เช่าเดิม', phone: '0899999999' });
    seed(`users/${OWNER}/members/manager`, { uid: 'manager', role: 'property_manager', permissions: permissionsForRole('property_manager'), property_ids: ['*'], status: 'active' });
    seed('owner_line/U-owner', { account_uid: OWNER, owner_uid: OWNER });
});

describe('granting', () => {
    it('only the owner, with the current policy accepted', async () => {
        expect((await grant({}, 'manager')).statusCode).toBe(403);
        expect((await grant({}, 'stranger')).statusCode).toBe(403);
        expect((await grant({ accepted_policy: false })).body.error).toBe('policy_not_accepted');
        expect((await grant({ policy_version: '2020-01-01' })).body.error).toBe('policy_not_accepted');
        expect((await grant({ hours: 9999 })).body.error).toBe('invalid_hours');
        expect((await grant({ building_ids: ['nope'] })).statusCode).toBe(404);

        const r = await grant();
        expect(r.statusCode).toBe(200);
        const g = read(`support_grants/${r.body.grant.id}`) as any;
        expect(g).toMatchObject({ owner_uid: OWNER, building_ids: [BLD], scope: 'import', status: 'active', single_use: true });
        expect(g.expires_at_ms - Date.now()).toBeGreaterThan(23 * 3600_000);
        expect(listPaths(`users/${OWNER}/audit_logs`)).toHaveLength(1);
        expect(pushed.map(p => p.to)).toEqual(['U-owner']);
    });

    it('the owner can revoke, and sees their grants', async () => {
        const id = (await grant()).body.grant.id;
        expect((await call({ action: 'revoke', grant_id: id }, 'manager')).statusCode).toBe(403);
        expect((await call({ action: 'revoke', grant_id: id }, OWNER)).statusCode).toBe(200);
        expect((read(`support_grants/${id}`) as any).status).toBe('revoked');
        const list = await call({ action: 'owner_list' }, OWNER);
        expect(list.body.grants.map((g: any) => g.status)).toEqual(['revoked']);
    });
});

describe('the admin side', () => {
    it('needs the HorCare admin account, verified and signed in recently', async () => {
        const id = (await grant()).body.grant.id;
        expect((await importAs(id, { dry_run: true }, 'stranger')).statusCode).toBe(403);
        expect((await importAs(id, { dry_run: true }, OWNER)).statusCode).toBe(403);
        tokenExtras.verified = false;
        expect((await importAs(id, { dry_run: true })).statusCode).toBe(403);
        tokenExtras.verified = true;
        tokenExtras.authAgeSec = 13 * 3600;
        expect((await importAs(id, { dry_run: true })).body.error).toBe('reauth_required');
        tokenExtras.authAgeSec = 60;
        process.env.SUPPORT_ADMIN_UIDS = 'someone-else';
        expect((await importAs(id, { dry_run: true })).statusCode).toBe(403);
        process.env.SUPPORT_ADMIN_UIDS = ADMIN;
        expect((await importAs(id, { dry_run: true })).statusCode).toBe(200);
    });

    it('needs a live grant that covers the property', async () => {
        expect((await importAs('sg_missing', { dry_run: true })).body.error).toBe('no_active_grant');
        const id = (await grant()).body.grant.id;
        expect((await importAs(id, { dry_run: true, building_id: OTHER_BLD })).body.error).toBe('no_active_grant');
        seed(`support_grants/${id}`, { ...(read(`support_grants/${id}`) as object), expires_at_ms: Date.now() - 1 });
        expect((await importAs(id, { dry_run: true })).body.error).toBe('no_active_grant');
        expect((await call({ action: 'admin_list' }, ADMIN)).body.grants).toHaveLength(0);
    });

    it('a dry run shows the plan and writes nothing', async () => {
        const id = (await grant()).body.grant.id;
        const before = listPaths('users/').length;
        const r = await importAs(id, { dry_run: true });
        expect(r.body).toMatchObject({ dry_run: true, rooms_created: 2, rooms_updated: 1, tenants_created: 1, create: ['101', '102'], update: ['201'] });
        expect(listPaths('users/').length).toBe(before);
        expect(listPaths('support_imports')).toHaveLength(0);
    });

    it('refuses fields the owner import does not have, an ID-card number above all', async () => {
        const id = (await grant()).body.grant.id;
        const r = await importAs(id, { dry_run: true, records: [{ room_number: '9', tenant: { full_name: 'ก', phone: '', id_card: '1234567890123' } }] });
        // unknown keys are dropped, never written
        expect(r.statusCode).toBe(200);
        expect((await importAs(id, { dry_run: true, records: [{ room_number: '9', rent_amount: -5 }] })).body.error).toBe('invalid_records');
        expect((await importAs(id, { dry_run: true, records: [{ room_number: '9' }, { room_number: '9' }] })).body.error).toBe('invalid_records');
    });
});

describe('importing and undoing', () => {
    it('writes rooms and tenants, keeps copies, closes a single-use grant, and tells the owner', async () => {
        const id = (await grant()).body.grant.id;
        pushed.length = 0;
        const r = await importAs(id);
        expect(r.statusCode).toBe(200);
        expect(r.body.import.status).toBe('completed');
        expect(r.body.import.counts).toEqual({ rooms_created: 2, rooms_updated: 1, tenants_created: 1 });

        const rooms = listPaths(`${B}/rooms/`).map(p => read(p) as any);
        const r101 = rooms.find(x => x.room_number === '101');
        expect(r101).toMatchObject({ rent_amount: 4000, rent_type: 'monthly', is_active: true, room_type: 'dormitory' });
        expect(read(`${B}/tenants/${r101.id}`)).toMatchObject({ full_name: 'สมชาย ใจดี', phone: '0812345678', room_id: r101.id });
        // existing room: its columns updated, the rest kept; its tenant untouched
        expect(read(`${B}/rooms/room_old`)).toMatchObject({ rent_amount: 5000, current_meter_elec: 120, note: 'owner note' });
        expect((read(`${B}/tenants/room_old`) as any).full_name).toBe('ผู้เช่าเดิม');

        expect((read(`support_grants/${id}`) as any)).toMatchObject({ status: 'used', imports_done: 1 });
        expect(listPaths('support_imports/').some(p => p.includes('/backup/'))).toBe(true);
        const log = listPaths(`users/${OWNER}/audit_logs`).map(p => read(p) as any);
        expect(log.filter(e => e.role === 'horcare_support')).toHaveLength(2);
        expect(pushed).toHaveLength(1);
        // the same request again does not import twice
        expect((await importAs(id)).statusCode).toBe(403); // the grant is used
    });

    it('stops when the owner revokes half-way', async () => {
        const id = (await grant()).body.grant.id;
        const many = Array.from({ length: 450 }, (_, i) => ({ room_number: `R${i}`, rent_amount: 1000 }));
        // revoke as soon as the first batch is in
        const { db } = await import('./_fake-firestore.js');
        const realBatch = db.batch;
        let commits = 0;
        db.batch = () => {
            const b = realBatch();
            const commit = b.commit;
            b.commit = async () => {
                await commit();
                if (++commits === 1) await call({ action: 'revoke', grant_id: id }, OWNER);
            };
            return b;
        };
        try {
            const r = await importAs(id, { records: many });
            expect(r.body.import.status).toBe('stopped');
            expect(r.body.import.counts.rooms_created).toBe(400);
        } finally {
            db.batch = realBatch;
        }
    });

    it('the owner can undo: new rooms go, changed fields come back, later edits stay', async () => {
        const id = (await grant({ single_use: false })).body.grant.id;
        const job = (await importAs(id)).body.import;
        seed(`${B}/rooms/room_old`, { ...(read(`${B}/rooms/room_old`) as object), floor_note: 'edited after' });

        expect((await call({ action: 'rollback', import_id: job.id }, 'stranger')).statusCode).toBe(403);
        const r = await call({ action: 'rollback', import_id: job.id }, OWNER);
        expect(r.statusCode).toBe(200);
        expect(listPaths(`${B}/rooms/`)).toEqual([`${B}/rooms/room_old`]);
        expect(read(`${B}/rooms/room_old`)).toMatchObject({ rent_amount: 4800, current_meter_elec: 100, note: 'owner note', floor_note: 'edited after' });
        expect(listPaths(`${B}/tenants/`)).toEqual([`${B}/tenants/room_old`]);
        expect((read(`support_imports/${job.id}`) as any).status).toBe('rolled_back');
        expect((await call({ action: 'rollback', import_id: job.id }, OWNER)).statusCode).toBe(409);
    });

    it('the admin may undo only while a grant lasts, and never a room now in use', async () => {
        const id = (await grant({ single_use: false })).body.grant.id;
        const job = (await importAs(id)).body.import;
        seed(`${B}/bills/bill_x`, { room_id: job.created_room_ids[0] });
        const busy = await call({ action: 'rollback', import_id: job.id }, ADMIN);
        expect(busy.body).toMatchObject({ error: 'rooms_in_use', rooms: ['101'] });
        expect((read(`support_imports/${job.id}`) as any).status).toBe('completed');

        await call({ action: 'revoke', grant_id: id }, OWNER);
        expect((await call({ action: 'rollback', import_id: job.id }, ADMIN)).body.error).toBe('no_active_grant');
    });

    it('respects the plan room limit', async () => {
        seed(`users/${OWNER}`, { uid: OWNER, license: 'monthly_small' }); // Start: 50 rooms
        const id = (await grant()).body.grant.id;
        const many = Array.from({ length: 60 }, (_, i) => ({ room_number: `S${i}` }));
        expect((await importAs(id, { dry_run: true, records: many })).body.error).toBe('room_limit');
    });
});

it('new rooms start on the same rent cycle as in the app', async () => {
    // the app's module uses an extensionless import, which the API's NodeNext typecheck refuses, so load it by path
    const appModule = ['..', 'src', 'utils', 'workspaceTerminology.ts'].join('/');
    const { defaultRentType } = (await import(/* @vite-ignore */ appModule)) as { defaultRentType: typeof serverRentType };
    for (const t of ['dormitory', 'hotel', 'resort', 'market', 'condo', undefined] as const) {
        for (const c of ['daily', 'weekly', 'monthly', undefined] as const) {
            expect(serverRentType(t, c)).toBe(defaultRentType(t, c));
        }
    }
});

describe('jobs the owner ticks: new branches, edits, reading', () => {
    const full = (over: Record<string, unknown> = {}) =>
        grant({ scopes: ['import', 'edit', 'create_property'], max_new_properties: 2, single_use: false, ...over });
    const newBranch = (grantId: string, rid: string, property: Record<string, unknown> = { name: 'สาขา 3', room_rent: 4200 }) =>
        call({ action: 'create_property', grant_id: grantId, property, request_id: rid }, ADMIN);
    const edit = (grantId: string, edits: unknown, rid = 'edit-0000001', building = BLD) =>
        call({ action: 'edit', grant_id: grantId, building_id: building, edits, request_id: rid }, ADMIN);

    it('a grant made before scopes existed, or with none given, is import only', async () => {
        const id = (await grant()).body.grant.id;
        expect((read(`support_grants/${id}`) as any).scopes).toEqual(['import']);
        expect((await edit(id, [{ room_id: 'room_old', room: { rent_amount: 1 } }])).body.error).toBe('no_active_grant');
        expect((await newBranch(id, 'nb-0000001')).body.error).toBe('no_active_grant');
        expect((await grant({ scopes: ['delete_everything'] })).body.error).toBe('invalid_scopes');
        expect((await grant({ scopes: ['create_property'] })).body.error).toBe('invalid_new_properties');
        expect((await grant({ scopes: ['create_property'], max_new_properties: 99 })).body.error).toBe('invalid_new_properties');
        // a grant only for new branches may name no existing property
        expect((await grant({ scopes: ['create_property'], max_new_properties: 1, building_ids: [] })).statusCode).toBe(200);
        expect((await grant({ building_ids: [] })).body.error).toBe('invalid_properties');
    });

    it('opens a new branch within the grant and the plan, which the same grant can then fill in and undo', async () => {
        // two more of the owner's own branches: four in all, so the plan (Pro: 5 branches) has room for one more only
        seed(`users/${OWNER}/buildings/bld-C`, { id: 'bld-C', name: 'หอ C' });
        seed(`users/${OWNER}/buildings/bld-D`, { id: 'bld-D', name: 'หอ D' });
        const id = (await full()).body.grant.id;
        pushed.length = 0;
        const r = await newBranch(id, 'nb-0000001');
        expect(r.statusCode).toBe(200);
        const bid = r.body.building.id;
        expect(read(`users/${OWNER}/buildings/${bid}`)).toMatchObject({ name: 'สาขา 3', created_by: 'horcare_support', support_grant_id: id });
        expect(read(`users/${OWNER}/buildings/${bid}/data/config`)).toMatchObject({ room_rent: 4200, electricity_rate: 8, bill_customization: { dorm_name: 'สาขา 3', due_day: 5 } });
        const g = read(`support_grants/${id}`) as any;
        expect(g.building_ids).toContain(bid);
        expect(g.created_property_ids).toEqual([bid]);
        expect(pushed).toHaveLength(1);
        expect(pushed[0].text).toContain('สาขา 3');
        // the same request again does nothing more
        expect((await newBranch(id, 'nb-0000001')).body.error).toBe('already_done');

        // the plan is now full: the refusal gives the grant's place back
        const second = await newBranch(id, 'nb-0000002', { name: 'สาขา 4' });
        expect(second.statusCode).toBe(402);
        expect((read(`support_grants/${id}`) as any).properties_reserved).toBe(1);

        // fill it in, then the undo of the branch waits until the import is undone
        const imp = await importAs(id, { building_id: bid, request_id: 'req-into-new' });
        expect(imp.statusCode).toBe(200);
        const branchJob = r.body.import.id;
        expect((await call({ action: 'rollback', import_id: branchJob }, OWNER)).body.error).toBe('property_not_empty');
        expect((await call({ action: 'rollback', import_id: imp.body.import.id }, ADMIN)).statusCode).toBe(200);
        expect((await call({ action: 'rollback', import_id: branchJob }, ADMIN)).statusCode).toBe(200);
        expect(read(`users/${OWNER}/buildings/${bid}`)).toBeUndefined();
        expect((read(`support_grants/${id}`) as any).building_ids).not.toContain(bid);
    });

    it('stops at the number of branches the owner allowed', async () => {
        seed(`users/${OWNER}`, { uid: OWNER, license: 'yearly_business' });
        const id = (await full({ max_new_properties: 1 })).body.grant.id;
        expect((await newBranch(id, 'nb-0000001')).statusCode).toBe(200);
        expect((await newBranch(id, 'nb-0000002', { name: 'อีกสาขา' })).body.error).toBe('no_active_grant');
        expect((await newBranch(id, 'nb-0000003', { name: '' })).body.error).toBe('invalid_property');
    });

    it('edits only room and tenant fields, keeps a copy, and the owner can undo it', async () => {
        const id = (await full()).body.grant.id;
        expect((await edit(id, [{ room_id: 'room_old', room: { line_user_id: 'U-x' } }])).body.error).toBe('invalid_edits');
        expect((await edit(id, [{ room_id: 'room_old', room: { rent_amount: -5 } }])).body.error).toBe('invalid_edits');
        expect((await edit(id, [{ room_id: 'nope', room: { rent_amount: 1 } }])).body.error).toBe('room_not_found');
        expect((await edit(id, [{ room_id: 'room_old', room: { rent_amount: 1 } }], 'e-1', OTHER_BLD)).body.error).toBe('no_active_grant');

        pushed.length = 0;
        const r = await edit(id, [{ room_id: 'room_old', room: { rent_amount: 5200 }, tenant: { full_name: 'ผู้เช่าใหม่', phone: '0811111111' } }]);
        expect(r.statusCode).toBe(200);
        expect(read(`${B}/rooms/room_old`)).toMatchObject({ rent_amount: 5200, note: 'owner note', current_meter_elec: 100 });
        expect(read(`${B}/tenants/room_old`)).toMatchObject({ full_name: 'ผู้เช่าใหม่', phone: '0811111111' });
        expect(pushed).toHaveLength(1);
        const logs = listPaths(`users/${OWNER}/audit_logs`).map(p => read(p) as any);
        expect(logs.some(l => l.action === 'UPDATE' && l.role === 'horcare_support')).toBe(true);

        // the owner changes something else meanwhile; the undo puts back only what the edit wrote
        seed(`${B}/rooms/room_old`, { ...(read(`${B}/rooms/room_old`) as object), note: 'later note' });
        expect((await call({ action: 'rollback', import_id: r.body.import.id }, OWNER)).statusCode).toBe(200);
        expect(read(`${B}/rooms/room_old`)).toMatchObject({ rent_amount: 4800, note: 'later note' });
        expect(read(`${B}/tenants/room_old`)).toMatchObject({ full_name: 'ผู้เช่าเดิม', phone: '0899999999' });
    });

    it('puts rooms into buildings and categories inside the branch, and the undo takes them out again', async () => {
        const id = (await full()).body.grant.id;
        expect((await edit(id, [{ room_id: 'room_old', room: { unit_category: 'castle' } }])).body.error).toBe('invalid_edits');
        const r = await edit(id, [{ room_id: 'room_old', room: { building_name: 'B', unit_category: 'house' } }]);
        expect(r.statusCode).toBe(200);
        expect(read(`${B}/rooms/room_old`)).toMatchObject({ building_name: 'B', unit_category: 'house', rent_amount: 4800 });
        const seen = await call({ action: 'read_property', grant_id: id, building_id: BLD }, ADMIN);
        expect(seen.body.rooms[0]).toMatchObject({ building_name: 'B', unit_category: 'house' });
        expect((await call({ action: 'rollback', import_id: r.body.import.id }, OWNER)).statusCode).toBe(200);
        const back = read(`${B}/rooms/room_old`) as Record<string, unknown>;
        expect(back.building_name).toBeUndefined();
        expect(back.unit_category).toBeUndefined();

        // an import can name the building and category of each room too
        const imp = await importAs(id, { records: [{ room_number: '301', building_name: 'A', unit_category: 'land', rent_amount: 1000 }], request_id: 'imp-wing-01' });
        expect(imp.statusCode).toBe(200);
        const made = listPaths(`${B}/rooms/`).map(p => read(p) as any).find(x => x.room_number === '301');
        expect(made).toMatchObject({ building_name: 'A', unit_category: 'land' });
    });

    it('reads rooms without LINE links, and logs the read', async () => {
        seed(`${B}/rooms/room_old`, { ...(read(`${B}/rooms/room_old`) as object), line_user_id: 'U-tenant' });
        const id = (await full()).body.grant.id;
        expect((await call({ action: 'read_property', grant_id: id, building_id: BLD }, 'stranger')).statusCode).toBe(403);
        const r = await call({ action: 'read_property', grant_id: id, building_id: BLD }, ADMIN);
        expect(r.statusCode).toBe(200);
        expect(r.body.rooms).toEqual([expect.objectContaining({ id: 'room_old', room_number: '201', rent_amount: 4800, tenant: expect.objectContaining({ full_name: 'ผู้เช่าเดิม' }) })]);
        expect(JSON.stringify(r.body)).not.toContain('U-tenant');
        expect(listPaths(`users/${OWNER}/audit_logs`).map(p => (read(p) as any).action)).toContain('VIEW');
    });

    it('once a grant runs out or is revoked, every admin job is refused until the owner grants again', async () => {
        const id = (await full()).body.grant.id;
        const made = await edit(id, [{ room_id: 'room_old', room: { rent_amount: 5000 } }]);
        expect(made.statusCode).toBe(200);
        const tryAll = async (gid: string) => [
            (await call({ action: 'read_property', grant_id: gid, building_id: BLD }, ADMIN)).statusCode,
            (await edit(gid, [{ room_id: 'room_old', room: { rent_amount: 1 } }], 'edit-0000009')).statusCode,
            (await newBranch(gid, 'nb-0000009')).statusCode,
            (await importAs(gid, { dry_run: true })).statusCode,
            (await call({ action: 'rollback', import_id: made.body.import.id }, ADMIN)).statusCode,
        ];
        seed(`support_grants/${id}`, { ...(read(`support_grants/${id}`) as object), expires_at_ms: Date.now() - 1 });
        expect(await tryAll(id)).toEqual([403, 403, 403, 403, 403]);
        expect((await call({ action: 'admin_list' }, ADMIN)).body.grants).toHaveLength(0);

        const again = (await full()).body.grant.id;
        expect((await call({ action: 'read_property', grant_id: again, building_id: BLD }, ADMIN)).statusCode).toBe(200);
        expect((await call({ action: 'revoke', grant_id: again }, OWNER)).statusCode).toBe(200);
        expect(await tryAll(again)).toEqual([403, 403, 403, 403, 403]);
        // the owner can still undo what was done while the grant lasted
        expect((await call({ action: 'rollback', import_id: made.body.import.id }, OWNER)).statusCode).toBe(200);
    });
});

describe('removing a branch the owner chose', () => {
    const removeGrant = (over: Record<string, unknown> = {}) =>
        grant({ scopes: ['import', 'remove_property'], building_ids: [BLD], single_use: false, ...over });
    const remove = (grantId: string, rid = 'rm-00000001', over: Record<string, unknown> = {}) =>
        call({ action: 'remove_property', grant_id: grantId, building_id: BLD, request_id: rid, confirm_name: 'หอ A', ...over }, ADMIN);

    it('needs the remove scope, the admin and the branch name typed back', async () => {
        const importOnly = (await grant()).body.grant.id;
        expect((await remove(importOnly)).body.error).toBe('no_active_grant');
        const id = (await removeGrant()).body.grant.id;
        expect((await call({ action: 'remove_property', grant_id: id, building_id: BLD, request_id: 'rm-00000002', confirm_name: 'หอ A' }, 'stranger')).statusCode).toBe(403);
        expect((await remove(id, 'rm-00000003', { confirm_name: 'หอ B' })).body.error).toBe('confirm_name_mismatch');
        expect(read(B)).toBeTruthy();
    });

    it('removes only the branch document, logs it, tells the owner, and the owner can bring it back whole', async () => {
        const id = (await removeGrant()).body.grant.id;
        pushed.length = 0;
        const r = await remove(id);
        expect(r.statusCode).toBe(200);
        expect(read(B)).toBeFalsy();
        expect(read(`${B}/rooms/room_old`)).toBeTruthy();
        expect((read(`support_grants/${id}`) as any).building_ids).toEqual([]);
        expect(pushed.map(p => p.to)).toEqual(['U-owner']);
        expect(pushed[0].text).toContain('หอ A');
        const audit = listPaths(`users/${OWNER}/audit_logs`).map(p => read(p) as any);
        expect(audit.some(a => a.action === 'DELETE' && String(a.resource_label ?? a.resourceLabel ?? '').includes('หอ A'))).toBe(true);

        const undo = await call({ action: 'rollback', import_id: r.body.import.id }, OWNER);
        expect(undo.statusCode).toBe(200);
        expect(read(B)).toMatchObject({ id: BLD, name: 'หอ A' });
        expect((read(`support_imports/${r.body.import.id}`) as any).status).toBe('rolled_back');
    });

    it('never removes the owner\'s last branch', async () => {
        const id = (await removeGrant({ building_ids: [BLD, OTHER_BLD] })).body.grant.id;
        expect((await remove(id)).statusCode).toBe(200);
        const last = await call({ action: 'remove_property', grant_id: id, building_id: OTHER_BLD, request_id: 'rm-00000009', confirm_name: 'หอ B' }, ADMIN);
        expect(last.body.error).toBe('last_property');
        expect(read(`users/${OWNER}/buildings/${OTHER_BLD}`)).toBeTruthy();
    });

    it('is refused once the owner revokes', async () => {
        const id = (await removeGrant()).body.grant.id;
        await call({ action: 'revoke', grant_id: id }, OWNER);
        expect((await remove(id)).body.error).toBe('no_active_grant');
        expect(read(B)).toBeTruthy();
    });
});
