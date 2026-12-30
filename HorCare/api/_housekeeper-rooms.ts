/**
 * /api/housekeeper-rooms — a housekeeper (แม่บ้าน) adding or editing rooms of her own branch, when the owner allowed it.
 *
 *   create { owner_uid, building_id, room }              → { id }        needs the grant room.create
 *   update { owner_uid, building_id, room_id, patch }    → { changed }   needs the grant room.edit
 *   request_delete { owner_uid, building_id, room_id, reason? } → { ok }   a housekeeper with any room grant, or any
 *        team member of that building: nobody but the owner deletes a room. They ask, the room is marked
 *        `delete_request`, and the owner is alerted
 *   decide_delete  { owner_uid, building_id, room_id, approve }  → { deleted }   the OWNER only
 *        approve deletes the room; otherwise the request is cleared. Both are audited.
 *
 * `room` / `patch` may hold only the fields in src/shared/housekeeperRooms.ts HOUSEKEEPER_ROOM_FIELDS.
 * Every call: a live housekeeper session for this building (api/_rbac.ts liveHousekeeper), the grant on her record
 * right now, the owner's licence still running. A new room meets the same room-number and plan-limit checks as the
 * owner's (api/_inventory.ts createRoomsFor). Every change goes to the owner's audit log with before and after.
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { admin, db } from './_firebase.js';
import { writeAudit } from './_audit.js';
import { authorize, authorizeHousekeeper, buildingExists, ownerLicenseActive, type HousekeeperContext } from './_rbac.js';
import { raiseAlert } from './_alerts.js';
import { createRoomsFor } from './_inventory.js';
import { findDuplicates } from '../src/utils/bulkRooms.js';
import { cleanHousekeeperRoom, HOUSEKEEPER_ROOM_FIELDS, type HousekeeperRoomField } from '../src/shared/housekeeperRooms.js';
import { defaultRentType } from '../src/utils/workspaceTerminology.js';
import type { DormConfig } from '../src/types/index.js';

export const config = { maxDuration: 15 };

interface Body { action?: unknown; owner_uid?: unknown; building_id?: unknown; room_id?: unknown; room?: unknown; patch?: unknown; reason?: unknown; approve?: unknown }

const ACTIONS = ['create', 'update', 'request_delete', 'decide_delete'];

const audit = (req: VercelRequest, hk: HousekeeperContext, action: 'CREATE' | 'UPDATE', roomId: string, label: string, before: unknown, after: unknown, note: string) =>
    writeAudit({
        ownerUid: hk.ownerUid, propertyId: hk.buildingId, userId: hk.uid, userName: hk.displayName, role: 'housekeeper',
        action, resourceType: 'room', resourceId: roomId, resourceLabel: label, before, after, note, req,
    });

export default async function handler(req: VercelRequest, res: VercelResponse) {
    if (req.method !== 'POST') { res.status(405).json({ error: 'method_not_allowed' }); return; }
    const body = (req.body ?? {}) as Body;
    if (!ACTIONS.includes(body.action as string)) { res.status(400).json({ error: 'unknown_action' }); return; }
    if (body.action === 'decide_delete') return decideDelete(req, res, body);
    if (body.action === 'request_delete' && !(await isHousekeeperToken(req))) return memberRequestDelete(req, res, body);

    const hk = await authorizeHousekeeper(req, res, {
        ownerUid: body.owner_uid, buildingId: body.building_id,
        grant: body.action === 'create' ? 'room.create' : body.action === 'update' ? 'room.edit' : 'any',
    });
    if (!hk) return;
    if (!(await buildingExists(hk.ownerUid, hk.buildingId))) { res.status(404).json({ error: 'property_not_found' }); return; }
    if (!(await ownerLicenseActive(hk.ownerUid))) { res.status(402).json({ error: 'license_expired' }); return; }
    const B = `users/${hk.ownerUid}/buildings/${hk.buildingId}`;

    if (body.action === 'create') {
        const input = cleanHousekeeperRoom(body.room, 'create');
        if (!input) { res.status(400).json({ error: 'invalid_input' }); return; }
        // the same starting values the owner's "add room" gives (src/hooks/useFirestore.ts newRoomDefaults)
        const cfg = ((await db.doc(`${B}/data/config`).get()).data() ?? {}) as Partial<DormConfig>;
        const room: Record<string, unknown> = {
            room_type: cfg.building_type === 'commercial' ? 'commercial' : 'dormitory',
            current_meter_elec: 0,
            current_meter_water: 0,
            is_active: true,
            rent_amount: typeof cfg.room_rent === 'number' ? cfg.room_rent : 0,
            rent_type: defaultRentType(cfg.building_type, cfg.market_config?.default_rent_cycle),
            ...input,
            created_by: { role: 'housekeeper', maid_id: hk.maidId, name: hk.displayName },
            created_at: new Date().toISOString(),
        };
        const made = await createRoomsFor(hk.ownerUid, hk.buildingId, [room]);
        if ('error' in made) { res.status(made.status).json(made.body); return; }
        const [id] = made.ids;
        await audit(req, hk, 'CREATE', id, `ห้อง ${input.room_number}`, null, input, 'แม่บ้านเพิ่มห้อง (เจ้าของหอให้สิทธิ์)');
        res.status(200).json({ id });
        return;
    }

    const roomId = typeof body.room_id === 'string' ? body.room_id : '';
    if (!roomId || roomId.includes('/')) { res.status(400).json({ error: 'invalid_input' }); return; }

    if (body.action === 'request_delete') {
        await requestDelete(req, res, body, { ownerUid: hk.ownerUid, buildingId: hk.buildingId, uid: hk.uid, name: hk.displayName, role: 'housekeeper', maidId: hk.maidId });
        return;
    }

    // update
    const patch = cleanHousekeeperRoom(body.patch, 'update');
    if (!patch) { res.status(400).json({ error: 'invalid_input' }); return; }
    const ref = db.doc(`${B}/rooms/${roomId}`);
    const snap = await ref.get();
    if (!snap.exists) { res.status(404).json({ error: 'room_not_found' }); return; }
    const current = snap.data() as Record<string, unknown>;

    // only the fields that really change are written and logged
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(patch) as [HousekeeperRoomField, string | number][]) {
        const was = current[k];
        const same = HOUSEKEEPER_ROOM_FIELDS[k].kind === 'text' ? String(was ?? '') === v : was === v;
        if (same) continue;
        before[k] = was ?? null;
        after[k] = v;
    }
    if (Object.keys(after).length === 0) { res.status(200).json({ changed: [] }); return; }

    if (typeof after.room_number === 'string') {
        const others = (await db.collection(`${B}/rooms`).get()).docs
            .filter(d => d.id !== roomId).map(d => String(d.data().room_number ?? ''));
        if (findDuplicates([after.room_number], others).length) { res.status(409).json({ error: 'duplicate_room_numbers', duplicates: [after.room_number] }); return; }
    }

    await ref.update({ ...after, updated_at: new Date().toISOString() });
    const label = `ห้อง ${String(after.room_number ?? current.room_number ?? roomId)}`;
    await audit(req, hk, 'UPDATE', roomId, label, before, after, 'แม่บ้านแก้ไขข้อมูลห้อง (เจ้าของหอให้สิทธิ์)');
    res.status(200).json({ changed: Object.keys(after) });
}

/** The owner approves (deletes the room) or turns down a housekeeper's request to delete it. */
async function decideDelete(req: VercelRequest, res: VercelResponse, body: Body) {
    const ctx = await authorize(req, res, { ownerUid: body.owner_uid, buildingId: body.building_id, permission: 'room.delete' });
    if (!ctx) return;
    // deleting a room on a housekeeper's word is the owner's decision alone
    if (!ctx.isOwner) { res.status(403).json({ error: 'owner_only' }); return; }
    const buildingId = typeof body.building_id === 'string' ? body.building_id : '';
    const roomId = typeof body.room_id === 'string' ? body.room_id : '';
    if (!buildingId || !roomId || roomId.includes('/') || typeof body.approve !== 'boolean') { res.status(400).json({ error: 'invalid_input' }); return; }
    if (!(await buildingExists(ctx.ownerUid, buildingId))) { res.status(404).json({ error: 'property_not_found' }); return; }
    if (!(await ownerLicenseActive(ctx.ownerUid))) { res.status(402).json({ error: 'license_expired' }); return; }
    const ref = db.doc(`users/${ctx.ownerUid}/buildings/${buildingId}/rooms/${roomId}`);
    const snap = await ref.get();
    if (!snap.exists) { res.status(404).json({ error: 'room_not_found' }); return; }
    const room = snap.data() as Record<string, unknown> & { room_number?: string; delete_request?: unknown };
    if (!room.delete_request) { res.status(409).json({ error: 'no_request' }); return; }
    const label = `ห้อง ${String(room.room_number ?? roomId)}`;
    const log = (action: 'DELETE' | 'UPDATE', before: unknown, after: unknown, note: string) => writeAudit({
        ownerUid: ctx.ownerUid, propertyId: buildingId, userId: ctx.uid, userName: ctx.displayName, role: ctx.role,
        action, resourceType: 'room', resourceId: roomId, resourceLabel: label, before, after, note, req,
    });
    if (body.approve) {
        await ref.delete();
        await log('DELETE', room, null, 'อนุมัติคำขอลบห้องของแม่บ้าน');
        res.status(200).json({ deleted: true });
        return;
    }
    await ref.update({ delete_request: admin.firestore.FieldValue.delete() });
    await log('UPDATE', { delete_request: room.delete_request }, { delete_request: null }, 'ไม่อนุมัติคำขอลบห้องของแม่บ้าน');
    res.status(200).json({ deleted: false });
}

async function isHousekeeperToken(req: VercelRequest): Promise<boolean> {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) return false;
    try {
        const decoded = await admin.auth().verifyIdToken(header.slice('Bearer '.length));
        return typeof decoded.hk_maid === 'string' && !!decoded.hk_maid;
    } catch {
        return false;
    }
}

/** A team member (any role on this building) asks the owner to delete a room. */
async function memberRequestDelete(req: VercelRequest, res: VercelResponse, body: Body) {
    const ctx = await authorize(req, res, { ownerUid: body.owner_uid, buildingId: body.building_id, permission: 'room.read' });
    if (!ctx) return;
    const buildingId = typeof body.building_id === 'string' ? body.building_id : '';
    if (!buildingId || !(await buildingExists(ctx.ownerUid, buildingId))) { res.status(404).json({ error: 'property_not_found' }); return; }
    if (!(await ownerLicenseActive(ctx.ownerUid))) { res.status(402).json({ error: 'license_expired' }); return; }
    // the owner deletes directly; asking is for everyone else
    if (ctx.isOwner) { res.status(400).json({ error: 'owner_deletes_directly' }); return; }
    await requestDelete(req, res, body, { ownerUid: ctx.ownerUid, buildingId, uid: ctx.uid, name: ctx.displayName, role: ctx.role });
}

interface Asker { ownerUid: string; buildingId: string; uid: string; name: string; role: string; maidId?: string }

async function requestDelete(req: VercelRequest, res: VercelResponse, body: Body, who: Asker) {
    const roomId = typeof body.room_id === 'string' ? body.room_id : '';
    if (!roomId || roomId.includes('/')) { res.status(400).json({ error: 'invalid_input' }); return; }
    const B = `users/${who.ownerUid}/buildings/${who.buildingId}`;
    const ref = db.doc(`${B}/rooms/${roomId}`);
    const snap = await ref.get();
    if (!snap.exists) { res.status(404).json({ error: 'room_not_found' }); return; }
    const room = snap.data() as { room_number?: string; delete_request?: unknown };
    if (room.delete_request) { res.status(200).json({ ok: true, already: true }); return; }
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 300) : '';
    const request = {
        ...(who.maidId ? { maid_id: who.maidId } : { member_uid: who.uid }),
        name: who.name, role: who.role, requested_at: new Date().toISOString(), ...(reason ? { reason } : {}),
    };
    await ref.update({ delete_request: request });
    const label = `ห้อง ${String(room.room_number ?? roomId)}`;
    await writeAudit({
        ownerUid: who.ownerUid, propertyId: who.buildingId, userId: who.uid, userName: who.name, role: who.role,
        action: 'UPDATE', resourceType: 'room', resourceId: roomId, resourceLabel: label,
        before: { delete_request: null }, after: { delete_request: request }, note: 'ขอลบห้อง รอเจ้าของหออนุมัติ', req,
    });
    const where = ((await db.doc(B).get()).data() as { name?: string } | undefined)?.name;
    await raiseAlert({
        ownerUid: who.ownerUid, buildingId: who.buildingId, type: 'room_request', kind: 'room_delete', exceptUid: who.uid,
        title: `${who.name} ขอลบ${label}`,
        body: `${where ? `${where}: ` : ''}${reason ? `เหตุผล: ${reason}` : 'ไม่ได้ระบุเหตุผล'} — เจ้าของหอกดอนุมัติหรือไม่อนุมัติได้ที่หน้าห้องพัก`,
        line: true,
    });
    res.status(200).json({ ok: true });
}
