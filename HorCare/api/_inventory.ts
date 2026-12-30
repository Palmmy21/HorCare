/**
 * /api/inventory — creating rooms and properties, where the plan's limits are checked.
 *
 * The app used to write new rooms and properties straight to Firestore, so the room and branch limits of each plan
 * were only checked on screen. Creation now goes through here (and the Firestore rules refuse client creates):
 *
 *   room_create      { owner_uid, building_id, rooms: Partial<Room>[] }  → { created, ids }       (room.create)
 *   building_create  { owner_uid, name, config? }                       → { building }           (owner only)
 *   first_building   { owner_uid }                                       → { building | null }   (owner only)
 *        the account's first property on first sign-in: the old single-property data moved under it when there
 *        is any (the one-time legacy migration), otherwise an empty "หอพักหลัก". Does nothing once one exists.
 *
 * Limits (src/shared/plans.ts): rooms per property and properties per account, by the OWNER's plan (a running trial
 * counts as Pro). Properties and rooms that already exist are kept when a plan's limit is lower; only adding stops.
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { randomBytes } from 'node:crypto';
import { db } from './_firebase.js';
import { authorize, buildingExists } from './_rbac.js';
import { ownerLicense } from './_plan-gate.js';
import { maxBuildingsFor, maxRoomsFor, PLAN_DISPLAY_NAMES, parsePlan } from '../src/shared/plans.js';
import { findDuplicates, MAX_BULK_ROOMS } from '../src/utils/bulkRooms.js';

/** Set by the server or by linking flows, never by whoever creates the room. */
const PROTECTED_ROOM_FIELDS = ['id', 'line_user_id', 'line_channel', 'line_unreachable', 'portal_pin', 'meter_serial_elec', 'meter_serial_water', 'delete_request'];
const MAX_NAME = 80;

const planName = (license: string): string => {
    const p = parsePlan(license)?.plan;
    return license === 'active' ? 'ตลอดชีพ' : p ? PLAN_DISPLAY_NAMES[p] : 'ฟรี';
};
/** building_… / room_… as before, plus a random part: two made in the same millisecond (a double click) never collide */
const newId = (prefix: string) => `${prefix}_${Date.now()}${randomBytes(3).toString('hex')}`;
const limitText = (n: number) => (n === Infinity ? 'ไม่จำกัด' : n.toLocaleString('en-US'));

/** A room as the client built it, without server-owned fields or values Firestore refuses. */
function cleanRoom(input: unknown): Record<string, unknown> | null {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const room = JSON.parse(JSON.stringify(input)) as Record<string, unknown>; // drops undefined
    for (const k of PROTECTED_ROOM_FIELDS) delete room[k];
    const number = typeof room.room_number === 'string' || typeof room.room_number === 'number' ? String(room.room_number).trim() : '';
    if (!number || number.length > 40) return null;
    room.room_number = number;
    if (JSON.stringify(room).length > 20_000) return null;
    return room;
}

/** Copy the pre-property layout (users/{uid}/rooms, bills, data/config) under a new property. Admin writes, chunked. */
async function migrateLegacy(ownerUid: string, buildingId: string): Promise<boolean> {
    const [rooms, bills, config] = await Promise.all([
        db.collection(`users/${ownerUid}/rooms`).get(),
        db.collection(`users/${ownerUid}/bills`).get(),
        db.doc(`users/${ownerUid}/data/config`).get(),
    ]);
    if (rooms.empty) return false;
    const base = `users/${ownerUid}/buildings/${buildingId}`;
    const writes: [string, FirebaseFirestore.DocumentData][] = [
        ...rooms.docs.map(d => [`${base}/rooms/${d.id}`, d.data()] as [string, FirebaseFirestore.DocumentData]),
        ...bills.docs.map(d => [`${base}/bills/${d.id}`, d.data()] as [string, FirebaseFirestore.DocumentData]),
    ];
    if (config.exists) writes.push([`${base}/data/config`, config.data()!]);
    for (let i = 0; i < writes.length; i += 400) {
        const batch = db.batch();
        for (const [path, data] of writes.slice(i, i + 400)) batch.set(db.doc(path), data);
        await batch.commit();
    }
    return true;
}

export interface NewBuilding { id: string; name: string; created_at: string; order: number; building_type: string }

/**
 * A new property for this owner, within the plan's branch limit. Shared by the owner's own "add branch" and by
 * HorCare staff creating one under the owner's grant (api/_support-access.ts), so both meet the same checks.
 * `extra` is stored on the property document (e.g. who made it).
 */
export async function createBuildingFor(
    ownerUid: string, rawName: unknown, rawConfig: unknown, extra: Record<string, unknown> = {},
): Promise<{ building: NewBuilding } | { error: string; status: number; body: Record<string, unknown> }> {
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    if (!name || name.length > MAX_NAME) return { error: 'invalid_input', status: 400, body: { error: 'invalid_input' } };
    const col = db.collection(`users/${ownerUid}/buildings`);
    const count = (await col.get()).size;
    const license = await ownerLicense(ownerUid);
    const max = maxBuildingsFor(license);
    if (count >= max) {
        return {
            error: 'building_limit', status: 402, body: {
                error: 'building_limit', max, existing: count,
                message: `แพ็กเกจ${planName(license)}มีได้สูงสุด ${limitText(max)} สาขา${max === 1 ? ' อัปเกรดเป็น HorCare Pro เพื่อเพิ่มได้ถึง 5 สาขา' : ' อัปเกรดเป็น Business เพื่อเพิ่มสาขาได้ไม่จำกัด'}`,
            },
        };
    }
    const config = rawConfig && typeof rawConfig === 'object' && !Array.isArray(rawConfig) ? JSON.parse(JSON.stringify(rawConfig)) as Record<string, unknown> : null;
    if (config && JSON.stringify(config).length > 50_000) return { error: 'invalid_input', status: 400, body: { error: 'invalid_input' } };
    const id = newId('building');
    const building: NewBuilding = {
        id, name, created_at: new Date().toISOString(), order: count,
        building_type: typeof config?.building_type === 'string' ? config.building_type : 'dormitory',
    };
    await col.doc(id).set({ ...building, ...extra });
    if (config) await db.doc(`users/${ownerUid}/buildings/${id}/data/config`).set(config);
    return { building };
}

/**
 * New rooms in one property, all or none: refused when a room number already exists there or repeats in the list,
 * or when they would pass the owner's plan's room limit. `rooms` are already cleaned by the caller. Shared by the
 * owner's and staff's room_create and by housekeepers adding a room (api/_housekeeper-rooms.ts), so all meet the
 * same checks.
 */
export async function createRoomsFor(
    ownerUid: string, buildingId: string, rooms: Record<string, unknown>[],
): Promise<{ ids: string[] } | { error: string; status: number; body: Record<string, unknown> }> {
    const col = db.collection(`users/${ownerUid}/buildings/${buildingId}/rooms`);
    const existing = (await col.get()).docs.map(d => String(d.data().room_number ?? ''));
    const duplicates = findDuplicates(rooms.map(r => String(r.room_number)), existing);
    if (duplicates.length) return { error: 'duplicate_room_numbers', status: 409, body: { error: 'duplicate_room_numbers', duplicates } };

    const license = await ownerLicense(ownerUid);
    const max = maxRoomsFor(license);
    if (existing.length + rooms.length > max) {
        const left = Math.max(0, max - existing.length);
        return {
            error: 'room_limit', status: 402, body: {
                error: 'room_limit', max, existing: existing.length, left,
                message: `แพ็กเกจ${planName(license)}มีได้สูงสุด ${limitText(max)} ห้องต่อที่พัก (ตอนนี้มี ${existing.length} ห้อง${left ? ` เพิ่มได้อีก ${left} ห้อง` : ''}) อัปเกรดเป็น HorCare Pro เพื่อเพิ่มห้องได้ไม่จำกัด`,
            },
        };
    }

    const stem = newId('room');
    const ids = rooms.map((_, i) => (rooms.length === 1 ? stem : `${stem}_${i}`));
    for (let i = 0; i < rooms.length; i += 400) {
        const batch = db.batch();
        rooms.slice(i, i + 400).forEach((r, j) => batch.set(col.doc(ids[i + j]), { ...r, id: ids[i + j] }));
        await batch.commit();
    }
    return { ids };
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
    if (req.method !== 'POST') { res.status(405).json({ error: 'method_not_allowed' }); return; }
    const body = (req.body ?? {}) as { action?: unknown; owner_uid?: unknown; building_id?: unknown; rooms?: unknown; name?: unknown; config?: unknown };

    if (body.action === 'room_create') {
        const ctx = await authorize(req, res, { ownerUid: body.owner_uid, buildingId: body.building_id, permission: 'room.create' });
        if (!ctx) return;
        const buildingId = typeof body.building_id === 'string' ? body.building_id : '';
        if (!buildingId || !(await buildingExists(ctx.ownerUid, buildingId))) { res.status(404).json({ error: 'property_not_found' }); return; }
        if (!Array.isArray(body.rooms) || body.rooms.length === 0) { res.status(400).json({ error: 'invalid_input' }); return; }
        if (body.rooms.length > MAX_BULK_ROOMS) { res.status(400).json({ error: 'too_many' }); return; }
        const rooms = body.rooms.map(cleanRoom);
        if (rooms.some(r => r === null)) { res.status(400).json({ error: 'invalid_input' }); return; }

        const made = await createRoomsFor(ctx.ownerUid, buildingId, rooms as Record<string, unknown>[]);
        if ('error' in made) { res.status(made.status).json(made.body); return; }
        res.status(200).json({ created: made.ids.length, ids: made.ids });
        return;
    }

    if (body.action === 'building_create' || body.action === 'first_building') {
        const ctx = await authorize(req, res, { ownerUid: body.owner_uid, permission: 'property.update' });
        if (!ctx) return;
        // creating properties stays with the owner (as in the Firestore rules)
        if (!ctx.isOwner) { res.status(403).json({ error: 'forbidden' }); return; }
        const col = db.collection(`users/${ctx.ownerUid}/buildings`);
        const count = (await col.get()).size;

        if (body.action === 'first_building') {
            if (count > 0) { res.status(200).json({ building: null }); return; }
            const id = newId('building');
            const building = { id, name: 'หอพักหลัก', created_at: new Date().toISOString(), order: 0 };
            await col.doc(id).set(building);
            const migrated = await migrateLegacy(ctx.ownerUid, id);
            res.status(200).json({ building, migrated });
            return;
        }

        const made = await createBuildingFor(ctx.ownerUid, body.name, body.config);
        if ('error' in made) { res.status(made.status).json(made.body); return; }
        res.status(200).json({ building: made.building });
        return;
    }

    res.status(400).json({ error: 'unknown_action' });
}
