/**
 * /api/housekeeper-rooms — a housekeeper (แม่บ้าน) adding or editing rooms of her own branch, when the owner allowed it.
 *
 *   create { owner_uid, building_id, room }              → { id }        needs the grant room.create
 *   update { owner_uid, building_id, room_id, patch }    → { changed }   needs the grant room.update
 *
 * `room` / `patch` may hold only the fields in src/shared/housekeeperRooms.ts HOUSEKEEPER_ROOM_FIELDS.
 * Every call: a live housekeeper session for this building (api/_rbac.ts liveHousekeeper), the grant on her record
 * right now, the owner's licence still running. A new room meets the same room-number and plan-limit checks as the
 * owner's (api/_inventory.ts createRoomsFor). Every change goes to the owner's audit log with before and after.
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { db } from './_firebase.js';
import { writeAudit } from './_audit.js';
import { authorizeHousekeeper, buildingExists, ownerLicenseActive, type HousekeeperContext } from './_rbac.js';
import { createRoomsFor } from './_inventory.js';
import { findDuplicates } from '../src/utils/bulkRooms.js';
import { cleanHousekeeperRoom, HOUSEKEEPER_ROOM_FIELDS, type HousekeeperRoomField } from '../src/shared/housekeeperRooms.js';
import { defaultRentType } from '../src/utils/workspaceTerminology.js';
import type { DormConfig } from '../src/types/index.js';

export const config = { maxDuration: 15 };

interface Body { action?: unknown; owner_uid?: unknown; building_id?: unknown; room_id?: unknown; room?: unknown; patch?: unknown }

const audit = (req: VercelRequest, hk: HousekeeperContext, action: 'CREATE' | 'UPDATE', roomId: string, label: string, before: unknown, after: unknown, note: string) =>
    writeAudit({
        ownerUid: hk.ownerUid, propertyId: hk.buildingId, userId: hk.uid, userName: hk.displayName, role: 'housekeeper',
        action, resourceType: 'room', resourceId: roomId, resourceLabel: label, before, after, note, req,
    });

export default async function handler(req: VercelRequest, res: VercelResponse) {
    if (req.method !== 'POST') { res.status(405).json({ error: 'method_not_allowed' }); return; }
    const body = (req.body ?? {}) as Body;
    if (body.action !== 'create' && body.action !== 'update') { res.status(400).json({ error: 'unknown_action' }); return; }

    const hk = await authorizeHousekeeper(req, res, {
        ownerUid: body.owner_uid, buildingId: body.building_id, grant: body.action === 'create' ? 'room.create' : 'room.update',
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

    // update
    const roomId = typeof body.room_id === 'string' ? body.room_id : '';
    if (!roomId || roomId.includes('/')) { res.status(400).json({ error: 'invalid_input' }); return; }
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
