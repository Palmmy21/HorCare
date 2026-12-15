/**
 * /api/support-access — HorCare staff importing rooms and tenants FOR an owner, only with the owner's consent.
 *
 * The owner (only the owner, never a member) grants the support account access to chosen properties, for the jobs
 * they tick (import, edit, create_property), for 1, 3 or 7 days (src/shared/supportAccess.ts has the policy they
 * accept). Every admin call is checked four ways before anything is read or written:
 *   1. the caller is the HorCare admin account (ADMIN_EMAIL, verified email, a sign-in from the last 12 hours, not
 *      revoked; SUPPORT_ADMIN_UIDS, when set, narrows it to those uids)
 *   2. an active grant from that owner covers the property and allows this job
 *   3. only the room and tenant fields of the owner's own import are accepted (no money, bills, chats or LINE links)
 *   4. the grant is read again before every write, so a revoke stops an import half-way
 * A grant with create_property may open up to its number of new branches (within the plan's limit); each new branch
 * joins the grant, so the same grant can then fill it in. Undoing that job removes the branch while it is empty.
 * Before writing, the rooms and tenant profiles about to change are copied to support_imports/{job}/backup, and the
 * owner (or the admin, while the grant lasts) can undo the import for 7 days. Every step goes into the owner's
 * activity log (users/{owner}/audit_logs) and to the owner on LINE and as a push.
 *
 * Grants and imports live in the top-level support_grants and support_imports collections, which the Firestore rules
 * close to every client: only this route reads and writes them.
 *
 *   owner:  owner_list | grant | revoke | rollback                                          { owner_uid, … }
 *   admin:  admin_list | read_property | import | edit | create_property | remove_property | rollback { owner_uid, … }
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { randomBytes, randomUUID } from 'node:crypto';
import { admin, db } from './_firebase.js';
import { authorize, buildingExists, type AuthContext } from './_rbac.js';
import { writeAudit } from './_audit.js';
import { linePush, staffLineToken } from './_line.js';
import { sendFCMToOwner } from './_notify-owner.js';
import { ownerLicense } from './_plan-gate.js';
import { ADMIN_EMAIL } from '../src/shared/admin.js';
import { maxRoomsFor } from '../src/shared/plans.js';
import { MAX_BULK_ROOMS } from '../src/utils/bulkRooms.js';
import { createBuildingFor } from './_inventory.js';
import type { DormConfig } from '../src/types/index.js';
import {
    canRollback, cleanNewProperty, cleanScopes, cleanSupportEdits, cleanSupportRecords, grantAllowsNewProperty, grantCovers,
    grantStatusAt, isGrantHours, planSupportImport, roomFieldsOf,
    SUPPORT_AUDIT_ROLE, SUPPORT_AUDIT_ROLE_TH, SUPPORT_GRANT_HOURS_TH, SUPPORT_MAX_NEW_PROPERTIES, SUPPORT_MAX_PROPERTIES,
    SUPPORT_POLICY_VERSION, SUPPORT_ROOM_FIELDS, SUPPORT_SCOPE_TH, type SupportGrant, type SupportImportJob, type SupportScope,
} from '../src/shared/supportAccess.js';

export const config = { maxDuration: 60 };

const GRANTS = 'support_grants';
const JOBS = 'support_imports';
const ADMIN_SESSION_MAX_SEC = 12 * 3600;
const WRITE_CHUNK = 400;
/** A backup chunk stays well under Firestore's 1 MiB document limit. */
const BACKUP_CHUNK_BYTES = 600_000;
const REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;

const nowIso = () => new Date().toISOString();
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

// ── who is calling ───────────────────────────────────────────────────────────

interface SupportAdmin { uid: string; email: string }

/** The HorCare admin account, signed in recently. On failure the response is written and null returned. */
async function supportAdmin(req: VercelRequest, res: VercelResponse): Promise<SupportAdmin | null> {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) { res.status(401).json({ error: 'unauthenticated' }); return null; }
    let d: admin.auth.DecodedIdToken;
    try {
        d = await admin.auth().verifyIdToken(header.slice('Bearer '.length), true);
    } catch {
        res.status(401).json({ error: 'unauthenticated' });
        return null;
    }
    const allow = (process.env.SUPPORT_ADMIN_UIDS ?? '').split(',').map(s => s.trim()).filter(Boolean);
    if (str(d.email).toLowerCase() !== ADMIN_EMAIL || d.email_verified !== true || (allow.length > 0 && !allow.includes(d.uid))) {
        res.status(403).json({ error: 'forbidden' });
        return null;
    }
    if (!(Number(d.auth_time) > Date.now() / 1000 - ADMIN_SESSION_MAX_SEC)) {
        res.status(401).json({ error: 'reauth_required', message: 'กรุณาออกจากระบบแล้วเข้าใหม่ก่อนนำเข้าข้อมูลให้ลูกค้า' });
        return null;
    }
    return { uid: d.uid, email: ADMIN_EMAIL };
}

/** The owner themself (members may not grant HorCare access to the organisation). */
async function ownerOnly(req: VercelRequest, res: VercelResponse, ownerUid: unknown): Promise<AuthContext | null> {
    const ctx = await authorize(req, res, { ownerUid, permission: 'property.update' });
    if (!ctx) return null;
    if (!ctx.isOwner) { res.status(403).json({ error: 'owner_only' }); return null; }
    return ctx;
}

// ── telling the owner ────────────────────────────────────────────────────────

/** LINE (the owner's own account linked on the team OA) and a push to their devices. Never throws. */
async function tellOwner(ownerUid: string, title: string, body: string): Promise<void> {
    try {
        const token = staffLineToken();
        if (token) {
            const links = (await db.collection('owner_line').where('account_uid', '==', ownerUid).get()).docs
                .filter(d => d.data().owner_uid === ownerUid);
            await Promise.all(links.map(d => linePush(d.id, [{ type: 'text', text: `${title}\n${body}`.slice(0, 4900) }], token)
                .catch(err => console.error('[support-access] LINE push failed:', (err as Error).message))));
        }
    } catch (err) {
        console.error('[support-access] LINE lookup failed:', (err as Error).message);
    }
    try {
        await sendFCMToOwner(ownerUid, { building_id: '', title, body, url: '/?view=security' });
    } catch (err) {
        console.error('[support-access] push failed:', (err as Error).message);
    }
}

const thaiTime = (ms: number) => new Date(ms).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', dateStyle: 'medium', timeStyle: 'short' });

// ── grants ───────────────────────────────────────────────────────────────────

async function readGrant(grantId: string): Promise<SupportGrant | null> {
    if (!grantId || grantId.includes('/')) return null;
    const snap = await db.doc(`${GRANTS}/${grantId}`).get();
    return snap.exists ? (snap.data() as SupportGrant) : null;
}

/** The grant, if it is still active, covers this property for this owner, and allows this job. */
async function liveGrant(grantId: string, ownerUid: string, buildingId: string, scope: SupportScope = 'import'): Promise<SupportGrant | null> {
    const g = await readGrant(grantId);
    return g && g.owner_uid === ownerUid && grantCovers(g, buildingId, Date.now(), scope) ? g : null;
}

async function grant(req: VercelRequest, res: VercelResponse, body: Record<string, unknown>) {
    const ctx = await ownerOnly(req, res, body.owner_uid);
    if (!ctx) return;
    if (body.accepted_policy !== true || body.policy_version !== SUPPORT_POLICY_VERSION) {
        res.status(400).json({ error: 'policy_not_accepted' }); return;
    }
    if (!isGrantHours(body.hours)) { res.status(400).json({ error: 'invalid_hours' }); return; }
    const scopes = cleanScopes(body.scopes);
    if (!scopes) { res.status(400).json({ error: 'invalid_scopes' }); return; }
    const newProps = scopes.includes('create_property') ? body.max_new_properties : 0;
    if (typeof newProps !== 'number' || !Number.isInteger(newProps) || newProps < 0 || newProps > SUPPORT_MAX_NEW_PROPERTIES
        || (scopes.includes('create_property') && newProps < 1)) {
        res.status(400).json({ error: 'invalid_new_properties' }); return;
    }
    const ids = Array.isArray(body.building_ids) ? [...new Set(body.building_ids)] : [];
    // a grant only for new branches may name no existing property
    if ((ids.length === 0 && newProps === 0) || ids.length > SUPPORT_MAX_PROPERTIES || !ids.every(id => typeof id === 'string' && id && !id.includes('/'))) {
        res.status(400).json({ error: 'invalid_properties' }); return;
    }
    const buildingIds = ids as string[];
    const snaps = await Promise.all(buildingIds.map(id => db.doc(`users/${ctx.ownerUid}/buildings/${id}`).get()));
    if (snaps.some(s => !s.exists)) { res.status(404).json({ error: 'property_not_found' }); return; }
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 200) : '';

    const now = Date.now();
    const g: SupportGrant = {
        id: `sg_${randomUUID()}`,
        owner_uid: ctx.ownerUid,
        owner_email: ctx.email,
        owner_name: ctx.displayName,
        building_ids: buildingIds,
        building_names: Object.fromEntries(snaps.map((s, i) => [buildingIds[i], str(s.data()?.name) || buildingIds[i]])),
        scope: 'import',
        scopes,
        max_new_properties: newProps,
        properties_reserved: 0,
        created_property_ids: [],
        status: 'active',
        hours: body.hours,
        created_at: new Date(now).toISOString(),
        expires_at_ms: now + body.hours * 3_600_000,
        policy_version: SUPPORT_POLICY_VERSION,
        single_use: body.single_use !== false,
        imports_done: 0,
        note: note || null,
    };
    await db.doc(`${GRANTS}/${g.id}`).set(g);
    const names = [...buildingIds.map(id => g.building_names[id]), ...(newProps ? [`สาขาใหม่ไม่เกิน ${newProps} แห่ง`] : [])].join(', ');
    const jobs = scopes.map(sc => SUPPORT_SCOPE_TH[sc]).join(', ');
    await writeAudit({
        ownerUid: ctx.ownerUid, userId: ctx.uid, userName: ctx.displayName, role: 'owner', req,
        action: 'PERMISSION_CHANGE', resourceType: 'support_access', resourceId: g.id,
        resourceLabel: `ให้สิทธิ์ทีมงาน HorCare: ${jobs} (${names})`,
        after: { building_ids: buildingIds, scopes, max_new_properties: newProps, hours: g.hours, expires_at: new Date(g.expires_at_ms).toISOString(), single_use: g.single_use },
    });
    await tellOwner(ctx.ownerUid, 'คุณให้สิทธิ์ทีมงาน HorCare แล้ว',
        `งาน: ${jobs}\nที่พัก: ${names}\nใช้ได้ ${SUPPORT_GRANT_HOURS_TH[g.hours]} ถึง ${thaiTime(g.expires_at_ms)}\nยกเลิกได้ทุกเมื่อที่เมนูความปลอดภัย`);
    res.status(200).json({ grant: g });
}

async function revoke(req: VercelRequest, res: VercelResponse, body: Record<string, unknown>) {
    const ctx = await ownerOnly(req, res, body.owner_uid);
    if (!ctx) return;
    const ref = db.doc(`${GRANTS}/${str(body.grant_id) || '_'}`);
    const result = await db.runTransaction(async tx => {
        const snap = await tx.get(ref);
        const g = snap.data() as SupportGrant | undefined;
        if (!g || g.owner_uid !== ctx.ownerUid) return 'not_found' as const;
        if (g.status !== 'active') return 'already' as const;
        tx.update(ref, { status: 'revoked', revoked_at: nowIso(), revoked_by: ctx.uid });
        return 'revoked' as const;
    });
    if (result === 'not_found') { res.status(404).json({ error: 'not_found' }); return; }
    if (result === 'revoked') {
        await writeAudit({
            ownerUid: ctx.ownerUid, userId: ctx.uid, userName: ctx.displayName, role: 'owner', req,
            action: 'PERMISSION_CHANGE', resourceType: 'support_access', resourceId: str(body.grant_id),
            resourceLabel: 'ยกเลิกสิทธิ์ทีมงาน HorCare',
        });
        await tellOwner(ctx.ownerUid, 'ยกเลิกสิทธิ์ทีมงาน HorCare แล้ว', 'ทีมงานนำเข้าข้อมูลของคุณไม่ได้อีก งานที่กำลังทำอยู่หยุดแล้ว');
    }
    res.status(200).json({ ok: true, status: 'revoked' });
}

const byNewest = <T extends { created_at: string }>(a: T, b: T) => b.created_at.localeCompare(a.created_at);

async function ownerList(req: VercelRequest, res: VercelResponse, body: Record<string, unknown>) {
    const ctx = await ownerOnly(req, res, body.owner_uid);
    if (!ctx) return;
    const now = Date.now();
    const [grants, jobs] = await Promise.all([
        db.collection(GRANTS).where('owner_uid', '==', ctx.ownerUid).get(),
        db.collection(JOBS).where('owner_uid', '==', ctx.ownerUid).get(),
    ]);
    res.status(200).json({
        grants: grants.docs.map(d => d.data() as SupportGrant).map(g => ({ ...g, status: grantStatusAt(g, now) })).sort(byNewest).slice(0, 30),
        imports: jobs.docs.map(d => d.data() as SupportImportJob).map(j => ({ ...j, can_rollback: canRollback(j, now) })).sort(byNewest).slice(0, 30),
    });
}

async function adminList(req: VercelRequest, res: VercelResponse) {
    const who = await supportAdmin(req, res);
    if (!who) return;
    const now = Date.now();
    const grants = (await db.collection(GRANTS).where('status', '==', 'active').get()).docs
        .map(d => d.data() as SupportGrant)
        .filter(g => grantStatusAt(g, now) === 'active')
        .sort(byNewest);
    const owners = [...new Set(grants.map(g => g.owner_uid))];
    const jobs = owners.length
        ? (await Promise.all(owners.map(o => db.collection(JOBS).where('owner_uid', '==', o).get()))).flatMap(s => s.docs.map(d => d.data() as SupportImportJob))
        : [];
    res.status(200).json({
        grants,
        imports: jobs.map(j => ({ ...j, can_rollback: canRollback(j, now) })).sort(byNewest).slice(0, 50),
    });
}

// ── import ───────────────────────────────────────────────────────────────────

interface BackupItem { path: string; fields: string[]; before: Record<string, unknown> | null }

/** Split the copies into documents under the size limit; null when one item alone is too big to keep. */
function chunkBackup(items: BackupItem[]): BackupItem[][] | null {
    const chunks: BackupItem[][] = [];
    let cur: BackupItem[] = [];
    let size = 0;
    for (const it of items) {
        const n = JSON.stringify(it).length;
        if (n > BACKUP_CHUNK_BYTES) return null;
        if (size + n > BACKUP_CHUNK_BYTES && cur.length) { chunks.push(cur); cur = []; size = 0; }
        cur.push(it);
        size += n;
    }
    if (cur.length) chunks.push(cur);
    return chunks;
}

const newRoomId = (stem: string, i: number) => `${stem}_${i}`;

/** The rent cycle a new room starts with: as defaultRentType in src/utils/workspaceTerminology.ts (the app's copy). */
export function defaultRentType(type: DormConfig['building_type'] | undefined, marketCycle?: 'daily' | 'weekly' | 'monthly'): string {
    if (type === 'resort' || type === 'hotel') return 'daily';
    if (type === 'market') return marketCycle ?? 'daily';
    return 'monthly';
}

async function runImport(req: VercelRequest, res: VercelResponse, body: Record<string, unknown>) {
    const who = await supportAdmin(req, res);
    if (!who) return;
    const ownerUid = str(body.owner_uid);
    const buildingId = str(body.building_id);
    const grantId = str(body.grant_id);
    if (!ownerUid || !buildingId || buildingId.includes('/') || ownerUid.includes('/')) { res.status(400).json({ error: 'invalid_input' }); return; }

    const g = await liveGrant(grantId, ownerUid, buildingId);
    if (!g) { res.status(403).json({ error: 'no_active_grant' }); return; }
    if (!(await buildingExists(ownerUid, buildingId))) { res.status(404).json({ error: 'property_not_found' }); return; }
    const cleaned = cleanSupportRecords(body.records, MAX_BULK_ROOMS);
    if ('error' in cleaned) { res.status(400).json({ error: 'invalid_records', detail: cleaned.error }); return; }
    const fileName = (typeof body.file_name === 'string' ? body.file_name : '').slice(0, 120);

    const base = `users/${ownerUid}/buildings/${buildingId}`;
    const [roomsSnap, tenantsSnap, cfgSnap] = await Promise.all([
        db.collection(`${base}/rooms`).get(),
        db.collection(`${base}/tenants`).get(),
        db.doc(`${base}/data/config`).get(),
    ]);
    const existing = roomsSnap.docs.map(d => ({ id: d.id, room_number: String(d.data().room_number ?? '') }));
    const withTenant = new Set(tenantsSnap.docs.filter(d => str(d.data().full_name).trim()).map(d => d.id));
    const plan = planSupportImport(cleaned.records, existing, withTenant);
    const summary = {
        rooms_created: plan.create.length, rooms_updated: plan.update.length, tenants_created: plan.tenants.length,
        create: plan.create.map(r => r.room_number), update: plan.update.map(u => u.record.room_number),
    };

    const max = maxRoomsFor(await ownerLicense(ownerUid));
    if (existing.length + plan.create.length > max) {
        res.status(402).json({ error: 'room_limit', max, existing: existing.length, ...summary }); return;
    }
    if (body.dry_run === true) { res.status(200).json({ dry_run: true, ...summary }); return; }

    const requestId = str(body.request_id);
    if (!REQUEST_ID.test(requestId)) { res.status(400).json({ error: 'invalid_request_id' }); return; }
    const jobId = `${grantId}__${requestId}`;
    const jobRef = db.doc(`${JOBS}/${jobId}`);

    // one import at a time on a property
    const running = (await db.collection(JOBS).where('owner_uid', '==', ownerUid).get()).docs
        .map(d => d.data() as SupportImportJob)
        .filter(j => j.building_id === buildingId && (j.status === 'running' || j.status === 'rolling_back') && Date.now() - j.created_at_ms < 15 * 60_000);
    if (running.some(j => j.id !== jobId)) { res.status(409).json({ error: 'import_running' }); return; }

    const stem = `room_${Date.now()}${randomBytes(3).toString('hex')}`;
    const createdIds = plan.create.map((_, i) => newRoomId(stem, i));
    const roomIdOf = new Map<string, string>([
        ...existing.map(r => [r.room_number.trim(), r.id] as [string, string]),
        ...plan.create.map((r, i) => [r.room_number, createdIds[i]] as [string, string]),
    ]);
    const tenantRoomIds = plan.tenants.map(r => roomIdOf.get(r.room_number)!);
    const now = Date.now();
    const job: SupportImportJob = {
        id: jobId, kind: 'import', owner_uid: ownerUid, building_id: buildingId, building_name: g.building_names[buildingId] ?? buildingId,
        grant_id: grantId, admin_uid: who.uid, admin_email: who.email, file_name: fileName,
        status: 'running', created_at: new Date(now).toISOString(), created_at_ms: now, finished_at: null,
        created_room_ids: createdIds, updated_room_ids: plan.update.map(u => u.roomId), tenant_room_ids: tenantRoomIds,
        counts: { rooms_created: 0, rooms_updated: 0, tenants_created: 0 }, backup_chunks: 0, error: null,
    };
    try {
        await jobRef.create(job as unknown as FirebaseFirestore.DocumentData);
    } catch {
        const prev = (await jobRef.get()).data() as SupportImportJob | undefined;
        res.status(409).json({ error: 'already_imported', import: prev ?? null });
        return;
    }

    // ── copies of what is about to change (new rooms have nothing to copy: undoing them deletes them) ──
    const tenantPath = (roomId: string) => `${base}/tenants/${roomId}`;
    const roomPath = (roomId: string) => `${base}/rooms/${roomId}`;
    const roomData = new Map(roomsSnap.docs.map(d => [d.id, d.data()]));
    const tenantData = new Map(tenantsSnap.docs.map(d => [d.id, d.data()]));
    const tenantFields = ['id', 'room_id', 'building_id', 'full_name', 'phone', 'move_in_date', 'contract_end_date', 'created_at', 'updated_at'];
    const backup: BackupItem[] = [
        ...plan.update.map(u => ({ path: roomPath(u.roomId), fields: Object.keys(roomFieldsOf(u.record)), before: roomData.get(u.roomId) ?? null })),
        ...tenantRoomIds.filter(id => !createdIds.includes(id)).map(id => ({ path: tenantPath(id), fields: tenantFields, before: tenantData.get(id) ?? null })),
    ];
    const chunks = chunkBackup(backup);
    if (!chunks) {
        await jobRef.update({ status: 'failed', error: 'backup_too_large', finished_at: nowIso() });
        res.status(422).json({ error: 'backup_too_large' });
        return;
    }
    for (const [i, items] of chunks.entries()) await db.doc(`${JOBS}/${jobId}/backup/${i}`).set({ items });
    await jobRef.update({ backup_chunks: chunks.length });

    await writeAudit({
        ownerUid, propertyId: buildingId, userId: who.uid, userName: SUPPORT_AUDIT_ROLE_TH, role: SUPPORT_AUDIT_ROLE, req,
        action: 'CREATE', resourceType: 'support_access', resourceId: jobId,
        resourceLabel: `ทีมงาน HorCare เริ่มนำเข้าข้อมูล ${fileName || ''}`.trim(),
        after: { rooms_created: summary.rooms_created, rooms_updated: summary.rooms_updated, tenants_created: summary.tenants_created },
    });

    // ── the writes, in batches; the grant is read again before each one ──
    const cfg = (cfgSnap.data() ?? {}) as Partial<DormConfig>;
    const defaults = {
        room_type: cfg.building_type === 'commercial' ? 'commercial' : 'dormitory',
        current_meter_elec: 0, current_meter_water: 0, is_active: true,
        rent_amount: typeof cfg.room_rent === 'number' ? cfg.room_rent : 0,
        rent_type: defaultRentType(cfg.building_type, cfg.market_config?.default_rent_cycle),
    };
    const stamp = nowIso();
    type Op = { path: string; data: Record<string, unknown>; merge: boolean; kind: 'room_created' | 'room_updated' | 'tenant' };
    const ops: Op[] = [
        ...plan.create.map((r, i) => ({ path: roomPath(createdIds[i]), data: { ...defaults, ...roomFieldsOf(r), room_number: r.room_number, id: createdIds[i] }, merge: false, kind: 'room_created' as const })),
        ...plan.update.map(u => ({ path: roomPath(u.roomId), data: roomFieldsOf(u.record), merge: true, kind: 'room_updated' as const })),
        ...plan.tenants.map(r => {
            const roomId = roomIdOf.get(r.room_number)!;
            return { path: tenantPath(roomId), data: { id: roomId, room_id: roomId, building_id: buildingId, ...r.tenant, created_at: stamp, updated_at: stamp }, merge: true, kind: 'tenant' as const };
        }),
    ];
    const counts = { rooms_created: 0, rooms_updated: 0, tenants_created: 0 };
    let status: SupportImportJob['status'] = 'completed';
    let error: string | null = null;
    try {
        for (let i = 0; i < ops.length; i += WRITE_CHUNK) {
            if (!(await liveGrant(grantId, ownerUid, buildingId))) { status = 'stopped'; break; }
            const batch = db.batch();
            const part = ops.slice(i, i + WRITE_CHUNK);
            for (const op of part) batch.set(db.doc(op.path), op.data, { merge: op.merge });
            await batch.commit();
            for (const op of part) {
                if (op.kind === 'room_created') counts.rooms_created++;
                else if (op.kind === 'room_updated') counts.rooms_updated++;
                else counts.tenants_created++;
            }
            await jobRef.update({ counts });
        }
    } catch (err) {
        status = 'failed';
        error = (err as Error).message?.slice(0, 300) ?? 'write_failed';
    }
    await jobRef.update({ status, counts, error, finished_at: nowIso() });
    if (status === 'completed') {
        const grantRef = db.doc(`${GRANTS}/${grantId}`);
        await db.runTransaction(async tx => {
            const cur = (await tx.get(grantRef)).data() as SupportGrant | undefined;
            if (!cur) return;
            tx.update(grantRef, { imports_done: (cur.imports_done ?? 0) + 1, ...(cur.single_use && cur.status === 'active' ? { status: 'used' } : {}) });
        });
    }

    const result = `ห้องใหม่ ${counts.rooms_created} ห้อง แก้ไข ${counts.rooms_updated} ห้อง ผู้เช่า ${counts.tenants_created} คน`;
    await writeAudit({
        ownerUid, propertyId: buildingId, userId: who.uid, userName: SUPPORT_AUDIT_ROLE_TH, role: SUPPORT_AUDIT_ROLE, req,
        action: 'CREATE', resourceType: 'support_access', resourceId: jobId,
        resourceLabel: status === 'completed' ? `ทีมงาน HorCare นำเข้าข้อมูลเสร็จ: ${result}`
            : status === 'stopped' ? `การนำเข้าหยุด เพราะสิทธิ์ถูกยกเลิกหรือหมดอายุ: ${result}`
                : `การนำเข้าไม่สำเร็จ: ${result}`,
        after: counts, note: error,
    });
    await tellOwner(ownerUid,
        status === 'completed' ? 'ทีมงาน HorCare นำเข้าข้อมูลให้คุณแล้ว' : status === 'stopped' ? 'การนำเข้าข้อมูลหยุดแล้ว' : 'การนำเข้าข้อมูลไม่สำเร็จ',
        `${job.building_name}: ${result}\nตรวจดูหรือกดคืนข้อมูลเดิมได้ภายใน 7 วัน ที่เมนูความปลอดภัย`);
    res.status(status === 'failed' ? 500 : 200).json({ import: { ...job, status, counts, error } });
}

// ── undo ─────────────────────────────────────────────────────────────────────

async function rollback(req: VercelRequest, res: VercelResponse, body: Record<string, unknown>) {
    const ownerUid = str(body.owner_uid);
    const jobId = str(body.import_id);
    if (!ownerUid || !jobId || jobId.includes('/')) { res.status(400).json({ error: 'invalid_input' }); return; }

    // the owner always may; the HorCare admin only while a grant covers the property
    let actor: { uid: string; name: string; role: string };
    const asOwner = await callerUid(req) === ownerUid;
    const jobRef = db.doc(`${JOBS}/${jobId}`);
    if (asOwner) {
        const ctx = await ownerOnly(req, res, ownerUid);
        if (!ctx) return;
        actor = { uid: ctx.uid, name: ctx.displayName, role: 'owner' };
    } else {
        const who = await supportAdmin(req, res);
        if (!who) return;
        const j = (await jobRef.get()).data() as SupportImportJob | undefined;
        if (!j || j.owner_uid !== ownerUid) { res.status(404).json({ error: 'not_found' }); return; }
        const grants = (await db.collection(GRANTS).where('owner_uid', '==', ownerUid).get()).docs.map(d => d.data() as SupportGrant);
        // a new branch's undo needs the live grant that opened it; any other undo, a live grant on the property
        const ok = j.kind === 'create_property' || j.kind === 'remove_property'
            ? grants.some(g => g.id === j.grant_id && grantStatusAt(g, Date.now()) === 'active')
            : grants.some(g => grantCovers(g, j.building_id, Date.now()));
        if (!ok) { res.status(403).json({ error: 'no_active_grant' }); return; }
        actor = { uid: who.uid, name: SUPPORT_AUDIT_ROLE_TH, role: SUPPORT_AUDIT_ROLE };
    }

    const locked = await db.runTransaction(async tx => {
        const j = (await tx.get(jobRef)).data() as SupportImportJob | undefined;
        if (!j || j.owner_uid !== ownerUid) return { error: 'not_found' as const };
        if (!canRollback(j, Date.now())) return { error: 'cannot_rollback' as const, status: j.status };
        tx.update(jobRef, { status: 'rolling_back' });
        return { job: j };
    });
    if ('error' in locked) { res.status(locked.error === 'not_found' ? 404 : 409).json(locked); return; }
    const job = locked.job;
    if (job.kind === 'create_property') { await undoNewProperty(req, res, job, actor); return; }
    if (job.kind === 'remove_property') { await undoRemovedProperty(req, res, job, actor); return; }
    const base = `users/${ownerUid}/buildings/${job.building_id}`;

    // new rooms that are in use now (a bill, or a tenant linked on LINE) are not deleted out from under the owner
    const created = job.created_room_ids;
    const inUse = new Set<string>();
    const roomSnaps = await Promise.all(created.map(id => db.doc(`${base}/rooms/${id}`).get()));
    roomSnaps.forEach(s => { if (s.exists && s.data()?.line_user_id) inUse.add(s.id); });
    for (let i = 0; i < created.length; i += 30) {
        const bills = await db.collection(`${base}/bills`).where('room_id', 'in', created.slice(i, i + 30)).get();
        bills.docs.forEach(d => inUse.add(String(d.data().room_id)));
    }
    if (inUse.size) {
        await jobRef.update({ status: job.status });
        const numbers = roomSnaps.filter(s => inUse.has(s.id)).map(s => String(s.data()?.room_number ?? s.id));
        res.status(409).json({ error: 'rooms_in_use', rooms: numbers });
        return;
    }

    const items: BackupItem[] = [];
    for (let i = 0; i < job.backup_chunks; i++) {
        const snap = await db.doc(`${JOBS}/${jobId}/backup/${i}`).get();
        items.push(...((snap.data()?.items ?? []) as BackupItem[]));
    }
    const ops: ((b: FirebaseFirestore.WriteBatch) => void)[] = [
        ...created.flatMap(id => [
            (b: FirebaseFirestore.WriteBatch) => { b.delete(db.doc(`${base}/rooms/${id}`)); },
            (b: FirebaseFirestore.WriteBatch) => { b.delete(db.doc(`${base}/tenants/${id}`)); },
        ]),
        ...items.map(it => (b: FirebaseFirestore.WriteBatch) => {
            if (!it.before) { b.delete(db.doc(it.path)); return; }
            // only the fields the import wrote go back: what the owner changed since stays
            const patch = Object.fromEntries(it.fields.map(f => [f, it.before![f] === undefined ? admin.firestore.FieldValue.delete() : it.before![f]]));
            b.set(db.doc(it.path), patch, { merge: true });
        }),
    ];
    try {
        for (let i = 0; i < ops.length; i += WRITE_CHUNK) {
            const batch = db.batch();
            for (const op of ops.slice(i, i + WRITE_CHUNK)) op(batch);
            await batch.commit();
        }
    } catch (err) {
        await jobRef.update({ status: job.status, error: `rollback: ${(err as Error).message}`.slice(0, 300) });
        res.status(500).json({ error: 'rollback_failed' });
        return;
    }
    await jobRef.update({ status: 'rolled_back', rolled_back_at: nowIso(), rolled_back_by: actor.uid });
    await writeAudit({
        ownerUid, propertyId: job.building_id, userId: actor.uid, userName: actor.name, role: actor.role, req,
        action: 'DELETE', resourceType: 'support_access', resourceId: jobId,
        resourceLabel: `คืนข้อมูลเดิมก่อน${job.kind === 'edit' ? 'การแก้ไข' : 'การนำเข้า'}ของทีมงาน HorCare (ลบห้องใหม่ ${created.length} ห้อง คืนค่าเดิม ${items.length} รายการ)`,
    });
    await tellOwner(ownerUid, 'คืนข้อมูลเดิมแล้ว', `${job.building_name}: ยกเลิก${job.kind === 'edit' ? 'การแก้ไข' : 'การนำเข้า'}ของทีมงาน HorCare แล้ว`);
    res.status(200).json({ ok: true, rooms_deleted: created.length, restored: items.length });
}

// ── reading a property (to see what to edit) ─────────────────────────────────

const pick = (o: Record<string, unknown>, keys: readonly string[]) => Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, o[k]]));

/**
 * Rooms and tenants of a property a live grant covers, with only the fields an edit may change: no LINE links, bills
 * or money. Each read is written to the owner's activity log.
 */
async function readProperty(req: VercelRequest, res: VercelResponse, body: Record<string, unknown>) {
    const who = await supportAdmin(req, res);
    if (!who) return;
    const ownerUid = str(body.owner_uid);
    const buildingId = str(body.building_id);
    if (!ownerUid || !buildingId || buildingId.includes('/') || ownerUid.includes('/')) { res.status(400).json({ error: 'invalid_input' }); return; }
    const g = await readGrant(str(body.grant_id));
    if (!g || g.owner_uid !== ownerUid || !grantCovers(g, buildingId, Date.now())) { res.status(403).json({ error: 'no_active_grant' }); return; }
    const base = `users/${ownerUid}/buildings/${buildingId}`;
    const [rooms, tenants] = await Promise.all([db.collection(`${base}/rooms`).get(), db.collection(`${base}/tenants`).get()]);
    const tenantOf = new Map(tenants.docs.map(d => [d.id, d.data()]));
    await writeAudit({
        ownerUid, propertyId: buildingId, userId: who.uid, userName: SUPPORT_AUDIT_ROLE_TH, role: SUPPORT_AUDIT_ROLE, req,
        action: 'VIEW', resourceType: 'support_access', resourceId: g.id,
        resourceLabel: `ทีมงาน HorCare เปิดดูรายการห้องและผู้เช่า (${rooms.size} ห้อง)`,
    });
    res.status(200).json({
        rooms: rooms.docs.map(d => {
            const r = d.data();
            const t = tenantOf.get(d.id);
            return {
                id: d.id, room_number: String(r.room_number ?? ''), is_active: r.is_active !== false,
                ...pick(r, SUPPORT_ROOM_FIELDS),
                tenant: t && str(t.full_name).trim() ? pick(t, ['full_name', 'phone', 'move_in_date', 'contract_end_date']) : null,
            };
        }).sort((a, b) => a.room_number.localeCompare(b.room_number, 'th', { numeric: true })),
    });
}

// ── editing rooms and tenants ────────────────────────────────────────────────

const TENANT_FIELDS = ['id', 'room_id', 'building_id', 'full_name', 'phone', 'move_in_date', 'contract_end_date', 'created_at', 'updated_at'];

async function editRooms(req: VercelRequest, res: VercelResponse, body: Record<string, unknown>) {
    const who = await supportAdmin(req, res);
    if (!who) return;
    const ownerUid = str(body.owner_uid);
    const buildingId = str(body.building_id);
    const grantId = str(body.grant_id);
    if (!ownerUid || !buildingId || buildingId.includes('/') || ownerUid.includes('/')) { res.status(400).json({ error: 'invalid_input' }); return; }
    const g = await liveGrant(grantId, ownerUid, buildingId, 'edit');
    if (!g) { res.status(403).json({ error: 'no_active_grant' }); return; }
    const cleaned = cleanSupportEdits(body.edits);
    if ('error' in cleaned) { res.status(400).json({ error: 'invalid_edits', detail: cleaned.error }); return; }
    const requestId = str(body.request_id);
    if (!REQUEST_ID.test(requestId)) { res.status(400).json({ error: 'invalid_request_id' }); return; }

    const base = `users/${ownerUid}/buildings/${buildingId}`;
    const roomSnaps = await Promise.all(cleaned.edits.map(e => db.doc(`${base}/rooms/${e.room_id}`).get()));
    const missing = roomSnaps.filter(s => !s.exists).map(s => s.id);
    if (missing.length) { res.status(404).json({ error: 'room_not_found', rooms: missing }); return; }
    const tenantSnaps = await Promise.all(cleaned.edits.map(e => db.doc(`${base}/tenants/${e.room_id}`).get()));

    const jobId = `${grantId}__${requestId}`;
    const jobRef = db.doc(`${JOBS}/${jobId}`);
    const now = Date.now();
    const roomsChanged = cleaned.edits.filter(e => Object.keys(e.room).length).map(e => e.room_id);
    const tenantsChanged = cleaned.edits.filter(e => e.tenant).map(e => e.room_id);
    const job: SupportImportJob = {
        id: jobId, kind: 'edit', owner_uid: ownerUid, building_id: buildingId, building_name: g.building_names[buildingId] ?? buildingId,
        grant_id: grantId, admin_uid: who.uid, admin_email: who.email, file_name: '',
        status: 'running', created_at: new Date(now).toISOString(), created_at_ms: now, finished_at: null,
        created_room_ids: [], updated_room_ids: roomsChanged, tenant_room_ids: tenantsChanged,
        counts: { rooms_created: 0, rooms_updated: 0, tenants_created: 0 }, backup_chunks: 0, error: null,
    };
    try {
        await jobRef.create(job as unknown as FirebaseFirestore.DocumentData);
    } catch {
        res.status(409).json({ error: 'already_done', import: (await jobRef.get()).data() ?? null });
        return;
    }

    // copies of what is about to change, for the undo
    const backup: BackupItem[] = cleaned.edits.flatMap((e, i) => [
        ...(Object.keys(e.room).length ? [{ path: `${base}/rooms/${e.room_id}`, fields: Object.keys(e.room), before: roomSnaps[i].data() ?? null }] : []),
        ...(e.tenant ? [{ path: `${base}/tenants/${e.room_id}`, fields: TENANT_FIELDS, before: tenantSnaps[i].data() ?? null }] : []),
    ]);
    const chunks = chunkBackup(backup);
    if (!chunks) {
        await jobRef.update({ status: 'failed', error: 'backup_too_large', finished_at: nowIso() });
        res.status(422).json({ error: 'backup_too_large' });
        return;
    }
    for (const [i, items] of chunks.entries()) await db.doc(`${JOBS}/${jobId}/backup/${i}`).set({ items });
    await jobRef.update({ backup_chunks: chunks.length });

    const stamp = nowIso();
    const batch = db.batch();
    cleaned.edits.forEach((e, i) => {
        if (Object.keys(e.room).length) batch.set(db.doc(`${base}/rooms/${e.room_id}`), e.room, { merge: true });
        if (e.tenant) {
            batch.set(db.doc(`${base}/tenants/${e.room_id}`), {
                id: e.room_id, room_id: e.room_id, building_id: buildingId, ...e.tenant,
                updated_at: stamp, ...(tenantSnaps[i].exists ? {} : { created_at: stamp }),
            }, { merge: true });
        }
    });
    const counts = { rooms_created: 0, rooms_updated: 0, tenants_created: 0 };
    let status: SupportImportJob['status'] = 'completed';
    let error: string | null = null;
    // the grant once more, right before the write
    if (!(await liveGrant(grantId, ownerUid, buildingId, 'edit'))) status = 'stopped';
    else {
        try {
            await batch.commit();
            counts.rooms_updated = roomsChanged.length;
            counts.tenants_created = tenantsChanged.length;
        } catch (err) {
            status = 'failed';
            error = (err as Error).message?.slice(0, 300) ?? 'write_failed';
        }
    }
    await jobRef.update({ status, counts, error, finished_at: nowIso() });

    const numbers = roomSnaps.map(s => String(s.data()?.room_number ?? s.id));
    const rooms = `ห้อง ${numbers.slice(0, 20).join(', ')}${numbers.length > 20 ? ` และอีก ${numbers.length - 20} ห้อง` : ''}`;
    await writeAudit({
        ownerUid, propertyId: buildingId, userId: who.uid, userName: SUPPORT_AUDIT_ROLE_TH, role: SUPPORT_AUDIT_ROLE, req,
        action: 'UPDATE', resourceType: 'support_access', resourceId: jobId,
        resourceLabel: status === 'completed' ? `ทีมงาน HorCare แก้ข้อมูล${rooms}`
            : status === 'stopped' ? `การแก้ข้อมูลหยุด เพราะสิทธิ์ถูกยกเลิกหรือหมดอายุ (${rooms})`
                : `การแก้ข้อมูลโดยทีมงาน HorCare ไม่สำเร็จ (${rooms})`,
        after: counts, note: error,
    });
    if (status === 'completed') {
        await tellOwner(ownerUid, 'ทีมงาน HorCare แก้ข้อมูลให้คุณแล้ว', `${job.building_name}: ${rooms}\nตรวจดูหรือกดคืนข้อมูลเดิมได้ภายใน 7 วัน ที่เมนูความปลอดภัย`);
    }
    res.status(status === 'failed' ? 500 : status === 'stopped' ? 403 : 200)
        .json({ ...(status === 'stopped' ? { error: 'no_active_grant' } : {}), import: { ...job, status, counts, error } });
}

// ── new branches ─────────────────────────────────────────────────────────────

async function createProperty(req: VercelRequest, res: VercelResponse, body: Record<string, unknown>) {
    const who = await supportAdmin(req, res);
    if (!who) return;
    const ownerUid = str(body.owner_uid);
    const grantId = str(body.grant_id);
    if (!ownerUid || ownerUid.includes('/') || !grantId || grantId.includes('/')) { res.status(400).json({ error: 'invalid_input' }); return; }
    const spec = cleanNewProperty(body.property);
    if (!spec) { res.status(400).json({ error: 'invalid_property' }); return; }
    const requestId = str(body.request_id);
    if (!REQUEST_ID.test(requestId)) { res.status(400).json({ error: 'invalid_request_id' }); return; }

    const jobId = `${grantId}__${requestId}`;
    const jobRef = db.doc(`${JOBS}/${jobId}`);
    if ((await jobRef.get()).exists) { res.status(409).json({ error: 'already_done', import: (await jobRef.get()).data() ?? null }); return; }

    // hold one of the grant's places for this branch (a refusal or a failure gives it back)
    const grantRef = db.doc(`${GRANTS}/${grantId}`);
    const held = await db.runTransaction(async tx => {
        const cur = (await tx.get(grantRef)).data() as SupportGrant | undefined;
        if (!cur || cur.owner_uid !== ownerUid || !grantAllowsNewProperty(cur, Date.now())) return false;
        tx.update(grantRef, { properties_reserved: (cur.properties_reserved ?? 0) + 1 });
        return true;
    });
    if (!held) { res.status(403).json({ error: 'no_active_grant' }); return; }
    const giveBack = () => db.runTransaction(async tx => {
        const cur = (await tx.get(grantRef)).data() as SupportGrant | undefined;
        if (cur) tx.update(grantRef, { properties_reserved: Math.max(0, (cur.properties_reserved ?? 1) - 1) });
    });

    const now = Date.now();
    const job: SupportImportJob = {
        id: jobId, kind: 'create_property', created_property_id: null, owner_uid: ownerUid, building_id: '', building_name: spec.name,
        grant_id: grantId, admin_uid: who.uid, admin_email: who.email, file_name: '',
        status: 'running', created_at: new Date(now).toISOString(), created_at_ms: now, finished_at: null,
        created_room_ids: [], updated_room_ids: [], tenant_room_ids: [],
        counts: { rooms_created: 0, rooms_updated: 0, tenants_created: 0 }, backup_chunks: 0, error: null,
    };
    try {
        await jobRef.create(job as unknown as FirebaseFirestore.DocumentData);
    } catch {
        await giveBack();
        res.status(409).json({ error: 'already_done', import: (await jobRef.get()).data() ?? null });
        return;
    }

    let made: Awaited<ReturnType<typeof createBuildingFor>>;
    try {
        made = await createBuildingFor(ownerUid, spec.name, spec.config, { created_by: SUPPORT_AUDIT_ROLE, support_grant_id: grantId });
    } catch (err) {
        console.error('[support-access] new property failed:', (err as Error).message);
        made = { error: 'write_failed', status: 500, body: { error: 'write_failed' } };
    }
    if ('error' in made) {
        await giveBack();
        await jobRef.update({ status: 'failed', error: made.error, finished_at: nowIso() });
        res.status(made.status).json(made.body);
        return;
    }
    const b = made.building;
    // the new branch joins the grant, so the same grant can fill it in
    await db.runTransaction(async tx => {
        const cur = (await tx.get(grantRef)).data() as SupportGrant | undefined;
        if (!cur) return;
        tx.update(grantRef, {
            building_ids: [...cur.building_ids, b.id],
            building_names: { ...cur.building_names, [b.id]: b.name },
            created_property_ids: [...(cur.created_property_ids ?? []), b.id],
        });
    });
    const done = { status: 'completed' as const, building_id: b.id, created_property_id: b.id, finished_at: nowIso() };
    await jobRef.update(done);
    await writeAudit({
        ownerUid, propertyId: b.id, userId: who.uid, userName: SUPPORT_AUDIT_ROLE_TH, role: SUPPORT_AUDIT_ROLE, req,
        action: 'CREATE', resourceType: 'support_access', resourceId: jobId,
        resourceLabel: `ทีมงาน HorCare สร้างสาขาใหม่ "${b.name}"`,
        after: { building_id: b.id, name: b.name, building_type: b.building_type },
    });
    await tellOwner(ownerUid, 'ทีมงาน HorCare สร้างสาขาใหม่ให้คุณแล้ว',
        `สาขา: ${b.name}\nลบสาขานี้ได้ภายใน 7 วันถ้ายังไม่มีห้อง ที่เมนูความปลอดภัย`);
    res.status(200).json({ building: b, import: { ...job, ...done } });
}

/** The undo of a new branch: only while it has no rooms and no bills (undo the imports into it first). */
async function undoNewProperty(
    req: VercelRequest, res: VercelResponse, job: SupportImportJob, actor: { uid: string; name: string; role: string },
) {
    const jobRef = db.doc(`${JOBS}/${job.id}`);
    const unlock = () => jobRef.update({ status: job.status });
    const bid = job.created_property_id;
    if (!bid) { await unlock(); res.status(409).json({ error: 'cannot_rollback' }); return; }
    const base = `users/${job.owner_uid}/buildings/${bid}`;
    const [rooms, bills] = await Promise.all([db.collection(`${base}/rooms`).count().get(), db.collection(`${base}/bills`).count().get()]);
    if (rooms.data().count > 0 || bills.data().count > 0) { await unlock(); res.status(409).json({ error: 'property_not_empty' }); return; }
    const batch = db.batch();
    batch.delete(db.doc(`${base}/data/config`));
    batch.delete(db.doc(base));
    await batch.commit();
    const grantRef = db.doc(`${GRANTS}/${job.grant_id}`);
    await db.runTransaction(async tx => {
        const cur = (await tx.get(grantRef)).data() as SupportGrant | undefined;
        if (cur) tx.update(grantRef, { building_ids: cur.building_ids.filter(id => id !== bid) });
    });
    await jobRef.update({ status: 'rolled_back', rolled_back_at: nowIso(), rolled_back_by: actor.uid });
    await writeAudit({
        ownerUid: job.owner_uid, propertyId: bid, userId: actor.uid, userName: actor.name, role: actor.role, req,
        action: 'DELETE', resourceType: 'support_access', resourceId: job.id,
        resourceLabel: `ลบสาขา "${job.building_name}" ที่ทีมงาน HorCare สร้าง`,
    });
    await tellOwner(job.owner_uid, 'ลบสาขาที่ทีมงานสร้างแล้ว', `สาขา: ${job.building_name}`);
    res.status(200).json({ ok: true, property_deleted: bid });
}

/**
 * Remove one of the owner's properties, only with a live grant that names it and allows remove_property, and never
 * the owner's last one. Like the owner's own delete in the app, only the branch's document goes; its rooms, tenants
 * and bills stay where they are, so undoing the job (the owner any time within 7 days, the admin while the grant
 * lasts) brings the branch back whole. The admin types the branch's name to confirm.
 */
async function removeProperty(req: VercelRequest, res: VercelResponse, body: Record<string, unknown>) {
    const who = await supportAdmin(req, res);
    if (!who) return;
    const ownerUid = str(body.owner_uid);
    const grantId = str(body.grant_id);
    const buildingId = str(body.building_id);
    const requestId = str(body.request_id);
    if (!ownerUid || ownerUid.includes('/') || !grantId || grantId.includes('/') || !buildingId || buildingId.includes('/')) {
        res.status(400).json({ error: 'invalid_input' }); return;
    }
    if (!REQUEST_ID.test(requestId)) { res.status(400).json({ error: 'invalid_request_id' }); return; }
    const g = await liveGrant(grantId, ownerUid, buildingId, 'remove_property');
    if (!g) { res.status(403).json({ error: 'no_active_grant' }); return; }

    const ref = db.doc(`users/${ownerUid}/buildings/${buildingId}`);
    const snap = await ref.get();
    if (!snap.exists) { res.status(404).json({ error: 'property_not_found' }); return; }
    const before = snap.data() as Record<string, unknown>;
    const name = str(before.name) || g.building_names[buildingId] || buildingId;
    if (str(body.confirm_name).trim() !== name.trim()) { res.status(400).json({ error: 'confirm_name_mismatch' }); return; }
    const count = (await db.collection(`users/${ownerUid}/buildings`).count().get()).data().count;
    if (count <= 1) { res.status(409).json({ error: 'last_property' }); return; }
    const running = await db.collection(JOBS).where('owner_uid', '==', ownerUid).where('building_id', '==', buildingId).where('status', '==', 'running').get();
    if (!running.empty) { res.status(409).json({ error: 'import_running' }); return; }

    const jobId = `${grantId}__${requestId}`;
    const jobRef = db.doc(`${JOBS}/${jobId}`);
    const now = Date.now();
    const job: SupportImportJob = {
        id: jobId, kind: 'remove_property', removed_property: before, owner_uid: ownerUid, building_id: buildingId, building_name: name,
        grant_id: grantId, admin_uid: who.uid, admin_email: who.email, file_name: '',
        status: 'running', created_at: new Date(now).toISOString(), created_at_ms: now, finished_at: null,
        created_room_ids: [], updated_room_ids: [], tenant_room_ids: [],
        counts: { rooms_created: 0, rooms_updated: 0, tenants_created: 0 }, backup_chunks: 0, error: null,
    };
    try {
        await jobRef.create(job as unknown as FirebaseFirestore.DocumentData);
    } catch {
        res.status(409).json({ error: 'already_done', import: (await jobRef.get()).data() ?? null });
        return;
    }
    // the grant is read once more right before the write, so a revoke a moment ago still stops it
    if (!(await liveGrant(grantId, ownerUid, buildingId, 'remove_property'))) {
        await jobRef.update({ status: 'stopped', error: 'grant_ended', finished_at: nowIso() });
        res.status(403).json({ error: 'no_active_grant' });
        return;
    }
    const [rooms, tenants] = await Promise.all([
        db.collection(`users/${ownerUid}/buildings/${buildingId}/rooms`).count().get(),
        db.collection(`users/${ownerUid}/buildings/${buildingId}/tenants`).count().get(),
    ]);
    await ref.delete();
    const grantRef = db.doc(`${GRANTS}/${grantId}`);
    await db.runTransaction(async tx => {
        const cur = (await tx.get(grantRef)).data() as SupportGrant | undefined;
        if (cur) tx.update(grantRef, { building_ids: cur.building_ids.filter(id => id !== buildingId) });
    });
    const done = { status: 'completed' as const, finished_at: nowIso() };
    await jobRef.update(done);
    await writeAudit({
        ownerUid, propertyId: buildingId, userId: who.uid, userName: SUPPORT_AUDIT_ROLE_TH, role: SUPPORT_AUDIT_ROLE, req,
        action: 'DELETE', resourceType: 'support_access', resourceId: jobId,
        resourceLabel: `ทีมงาน HorCare ลบสาขา "${name}" (${rooms.data().count} ห้อง ผู้เช่า ${tenants.data().count} ราย คืนได้ภายใน 7 วัน)`,
        before: { building_id: buildingId, name },
    });
    await tellOwner(ownerUid, 'ทีมงาน HorCare ลบสาขาให้คุณแล้ว',
        `สาขา: ${name}\nคืนสาขานี้พร้อมห้องและผู้เช่าได้ภายใน 7 วัน ที่เมนูความปลอดภัย`);
    res.status(200).json({ ok: true, removed: buildingId, import: { ...job, ...done, removed_property: null } });
}

/** The undo of a removed branch: put its document back, unless one with that id is there again. */
async function undoRemovedProperty(
    req: VercelRequest, res: VercelResponse, job: SupportImportJob, actor: { uid: string; name: string; role: string },
) {
    const jobRef = db.doc(`${JOBS}/${job.id}`);
    const ref = db.doc(`users/${job.owner_uid}/buildings/${job.building_id}`);
    if (!job.removed_property || (await ref.get()).exists) {
        await jobRef.update({ status: job.status });
        res.status(409).json({ error: 'cannot_rollback' });
        return;
    }
    await ref.set(job.removed_property);
    await jobRef.update({ status: 'rolled_back', rolled_back_at: nowIso(), rolled_back_by: actor.uid });
    await writeAudit({
        ownerUid: job.owner_uid, propertyId: job.building_id, userId: actor.uid, userName: actor.name, role: actor.role, req,
        action: 'CREATE', resourceType: 'support_access', resourceId: job.id,
        resourceLabel: `คืนสาขา "${job.building_name}" ที่ทีมงาน HorCare ลบ`,
    });
    await tellOwner(job.owner_uid, 'คืนสาขาแล้ว', `สาขา: ${job.building_name} กลับมาพร้อมห้องและผู้เช่าเดิม`);
    res.status(200).json({ ok: true, property_restored: job.building_id });
}

async function callerUid(req: VercelRequest): Promise<string | null> {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) return null;
    try { return (await admin.auth().verifyIdToken(header.slice('Bearer '.length))).uid; } catch { return null; }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
    if (req.method !== 'POST') { res.status(405).json({ error: 'method_not_allowed' }); return; }
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    switch (body.action) {
        case 'owner_list': return ownerList(req, res, body);
        case 'grant': return grant(req, res, body);
        case 'revoke': return revoke(req, res, body);
        case 'admin_list': return adminList(req, res);
        case 'read_property': return readProperty(req, res, body);
        case 'import': return runImport(req, res, body);
        case 'edit': return editRooms(req, res, body);
        case 'create_property': return createProperty(req, res, body);
        case 'remove_property': return removeProperty(req, res, body);
        case 'rollback': return rollback(req, res, body);
        default: res.status(400).json({ error: 'unknown_action' });
    }
}
