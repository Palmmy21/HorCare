/**
 * /api/rates — water and electricity rates set from the meter page (จดมิเตอร์).
 *
 *   save { owner_uid, building_id, rates?, room_modes? }
 *     rates      : { electricity_rate?, electricity_config?, water_config?, commercial_water_config? }
 *                  — the same fields of users/{o}/buildings/{b}/data/config the settings page edits (one source of truth)
 *     room_modes : [{ room_id, elec_mode, water_mode }] — per room 'normal' (คิดตามจริง) | 'flat_rate_tier' (เหมาจ่าย) | null (follow the default)
 *
 * Who may save: the owner, or someone the owner allowed to set rates (Dec 30, 2026: rates are the owner's by default) —
 * a member whose role holds rates.update on the building, or a housekeeper (แม่บ้าน) of that building whose record
 * carries the grant rates.update (src/shared/housekeeperRooms.ts). Every change is written to the audit log here, on the
 * server, with what it was before and after — so it cannot be skipped by the browser.
 * Housekeepers cannot write the config document or a room's modes directly (firestore.rules); this route is their only way.
 *
 * The browser reprices this month's open bills afterwards, as the settings page does.
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { admin, db } from './_firebase.js';
import { writeAudit } from './_audit.js';
import { liveHousekeeper, ownerLicenseActive } from './_rbac.js';
import { isRole, type MemberDoc } from '../src/shared/permissions.js';
import { memberPermissions, teamGrantsOf } from './_team-grants.js';

export const config = { maxDuration: 15 };

type Mode = 'normal' | 'flat_rate_tier';
interface UtilityConfig { type: Mode; unit_rate?: number; flat_price?: number; flat_limit_unit?: number; excess_unit_rate?: number }
export interface RatesPatch {
    electricity_rate?: number;
    electricity_config?: UtilityConfig;
    water_config?: UtilityConfig;
    commercial_water_config?: UtilityConfig;
}
export interface RoomModePatch { room_id: string; elec_mode: Mode | null; water_mode: Mode | null }

const MAX_RATE = 1_000_000;
const MAX_ROOMS = 1000;
const MODES: Mode[] = ['normal', 'flat_rate_tier'];

const num = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_RATE ? v : null;

function cleanUtility(v: unknown): UtilityConfig | null {
    if (!v || typeof v !== 'object') return null;
    const o = v as Record<string, unknown>;
    if (!MODES.includes(o.type as Mode)) return null;
    const out: UtilityConfig = { type: o.type as Mode };
    for (const k of ['unit_rate', 'flat_price', 'flat_limit_unit', 'excess_unit_rate'] as const) {
        if (o[k] === undefined) continue;
        const n = num(o[k]);
        if (n === null) return null;
        out[k] = n;
    }
    return out;
}

/** Validate the request body. Returns null on anything malformed (the whole save is refused). */
export function cleanSave(body: { rates?: unknown; room_modes?: unknown }): { rates: RatesPatch; roomModes: RoomModePatch[] } | null {
    const rates: RatesPatch = {};
    if (body.rates !== undefined) {
        if (!body.rates || typeof body.rates !== 'object') return null;
        const r = body.rates as Record<string, unknown>;
        for (const k of Object.keys(r)) {
            if (!['electricity_rate', 'electricity_config', 'water_config', 'commercial_water_config'].includes(k)) return null;
        }
        if (r.electricity_rate !== undefined) {
            const n = num(r.electricity_rate);
            if (n === null) return null;
            rates.electricity_rate = n;
        }
        for (const k of ['electricity_config', 'water_config', 'commercial_water_config'] as const) {
            if (r[k] === undefined) continue;
            const c = cleanUtility(r[k]);
            if (!c) return null;
            rates[k] = c;
        }
    }
    const roomModes: RoomModePatch[] = [];
    if (body.room_modes !== undefined) {
        if (!Array.isArray(body.room_modes) || body.room_modes.length > MAX_ROOMS) return null;
        const seen = new Set<string>();
        for (const m of body.room_modes as unknown[]) {
            if (!m || typeof m !== 'object') return null;
            const o = m as Record<string, unknown>;
            if (typeof o.room_id !== 'string' || !o.room_id || o.room_id.includes('/') || seen.has(o.room_id)) return null;
            const mode = (v: unknown): Mode | null | undefined => (v === null ? null : MODES.includes(v as Mode) ? (v as Mode) : undefined);
            const elec = mode(o.elec_mode);
            const water = mode(o.water_mode);
            if (elec === undefined || water === undefined) return null;
            seen.add(o.room_id);
            roomModes.push({ room_id: o.room_id, elec_mode: elec, water_mode: water });
        }
    }
    if (Object.keys(rates).length === 0 && roomModes.length === 0) return null;
    return { rates, roomModes };
}

interface Caller { uid: string; name: string; role: string }

/** Owner, a member with rates.update on the building, or a live housekeeper session for that building with that grant. */
async function callerFor(req: VercelRequest, res: VercelResponse, ownerUid: string, buildingId: string): Promise<Caller | null> {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) { res.status(401).json({ error: 'unauthenticated' }); return null; }
    let decoded: admin.auth.DecodedIdToken;
    try {
        decoded = await admin.auth().verifyIdToken(header.slice('Bearer '.length));
    } catch {
        res.status(401).json({ error: 'unauthenticated' });
        return null;
    }
    const forbid = () => { res.status(403).json({ error: 'forbidden' }); return null; };

    if (typeof decoded.hk_maid === 'string' && decoded.hk_maid) {
        // a housekeeper's custom token counts only for its own building, while the record is active and its
        // session_version still matches (the same test as firestore.rules isHousekeeper)
        const hk = await liveHousekeeper(decoded, ownerUid, buildingId);
        if (!hk) return forbid();
        if (!hk.grants.includes('rates.update')) { res.status(403).json({ error: 'not_allowed_by_owner' }); return null; }
        return { uid: hk.uid, name: hk.displayName, role: 'housekeeper' };
    }

    const profile = (await db.doc(`users/${decoded.uid}`).get()).data();
    if (profile?.status === 'banned') return forbid();
    const name = (decoded.name as string | undefined) ?? decoded.email ?? '';
    if (decoded.uid === ownerUid) return { uid: decoded.uid, name, role: 'owner' };

    const member = (await db.doc(`users/${ownerUid}/members/${decoded.uid}`).get()).data() as MemberDoc | undefined;
    if (!member || member.status !== 'active' || !isRole(member.role)) return forbid();
    if (!memberPermissions(member, await teamGrantsOf(ownerUid)).includes('rates.update')) return forbid();
    const places = Array.isArray(member.property_ids) ? member.property_ids : [];
    if (!places.includes('*') && !places.includes(buildingId)) return forbid();
    return { uid: decoded.uid, name, role: member.role };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export default async function handler(req: VercelRequest, res: VercelResponse) {
    if (req.method !== 'POST') { res.status(405).json({ error: 'method_not_allowed' }); return; }
    const body = (req.body ?? {}) as { action?: unknown; owner_uid?: unknown; building_id?: unknown; rates?: unknown; room_modes?: unknown };
    if (body.action !== 'save') { res.status(400).json({ error: 'unknown_action' }); return; }
    const ownerUid = typeof body.owner_uid === 'string' ? body.owner_uid : '';
    const buildingId = typeof body.building_id === 'string' ? body.building_id : '';
    if (!ownerUid || !buildingId || ownerUid.includes('/') || buildingId.includes('/')) { res.status(400).json({ error: 'invalid_input' }); return; }

    const caller = await callerFor(req, res, ownerUid, buildingId);
    if (!caller) return;
    const input = cleanSave(body);
    if (!input) { res.status(400).json({ error: 'invalid_input' }); return; }

    const B = `users/${ownerUid}/buildings/${buildingId}`;
    const building = await db.doc(B).get();
    if (!building.exists) { res.status(404).json({ error: 'property_not_found' }); return; }
    if (!(await ownerLicenseActive(ownerUid))) { res.status(402).json({ error: 'license_expired' }); return; }

    const configRef = db.doc(`${B}/data/config`);
    const configSnap = await configRef.get();
    const current = (configSnap.data() ?? {}) as Record<string, unknown>;

    // only the fields that really change are written and logged
    const configPatch: Record<string, unknown> = {};
    const before: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input.rates)) {
        if (same(current[k], v)) continue;
        configPatch[k] = v;
        before[k] = current[k] ?? null;
    }

    const roomSnaps = await Promise.all(input.roomModes.map(m => db.doc(`${B}/rooms/${m.room_id}`).get()));
    if (roomSnaps.some(s => !s.exists)) { res.status(404).json({ error: 'room_not_found' }); return; }
    const roomChanges = input.roomModes.map((m, i) => {
        const r = (roomSnaps[i].data() ?? {}) as { room_number?: string; elec_mode?: Mode | null; water_mode?: Mode | null };
        return { ...m, room_number: String(r.room_number ?? m.room_id), before: { elec_mode: r.elec_mode ?? null, water_mode: r.water_mode ?? null } };
    }).filter(c => c.before.elec_mode !== c.elec_mode || c.before.water_mode !== c.water_mode);

    const now = new Date().toISOString();
    const batch = db.batch();
    if (Object.keys(configPatch).length) batch.set(configRef, configPatch, { merge: true });
    for (const c of roomChanges) {
        batch.update(db.doc(`${B}/rooms/${c.room_id}`), { elec_mode: c.elec_mode, water_mode: c.water_mode, updated_at: now });
    }
    await batch.commit();

    const audit = (resourceType: 'config' | 'room', resourceId: string, label: string, b: unknown, a: unknown) => writeAudit({
        ownerUid, propertyId: buildingId, userId: caller.uid, userName: caller.name, role: caller.role,
        action: 'UPDATE', resourceType, resourceId, resourceLabel: label, before: b, after: a,
        note: 'แก้อัตราน้ำไฟจากหน้าจดมิเตอร์', req,
    });
    if (Object.keys(configPatch).length) await audit('config', 'config', 'อัตราค่าน้ำค่าไฟ', before, configPatch);
    for (const c of roomChanges) {
        await audit('room', c.room_id, `ห้อง ${c.room_number} วิธีคิดค่าน้ำไฟ`, c.before, { elec_mode: c.elec_mode, water_mode: c.water_mode });
    }

    res.status(200).json({ ok: true, config_changed: Object.keys(configPatch), rooms_changed: roomChanges.map(c => c.room_id) });
}
