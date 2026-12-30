/**
 * What a housekeeper (แม่บ้าน) may do to rooms, when the dorm owner allows it.
 *
 * "Housekeeper" here is anyone who signs in with a `housekeepers` account: the property's team, labelled แม่บ้าน or ช่าง
 * (accountRole). The label gives no rights over rooms; these switches do. The owner switches them on for one person at
 * a time (stored on the account as `permissions`, written only by /api/housekeepers `set_permissions`, owner only). They
 * reuse the staff
 * permission keys so there is one vocabulary for "may add rooms" and "may edit rooms":
 *
 *   room.create  — add a room to her branch (within the plan's room limit, like the owner)
 *   room.edit    — change the room fields listed in HOUSEKEEPER_ROOM_FIELDS
 *   rates.update — set water and electricity rates on the meter page (/api/rates)
 * Deleting is never a grant: she asks (request_delete) and the owner approves.
 *
 * Everything goes through /api/housekeeper-rooms, which checks the grant on every call and writes the audit log with
 * what each field was before and after. Firestore rules still refuse a housekeeper's direct room writes (other than
 * meter readings), so the server is the only way in, and switching a grant off takes effect on the next call.
 *
 * To let housekeepers change another field, add it to HOUSEKEEPER_ROOM_FIELDS (and its label); nothing else changes.
 */
import type { Permission } from './permissions.js';
import { isStaffRole, type StaffRole } from './workOrders.js';

export const HOUSEKEEPER_GRANTS = ['room.create', 'room.edit', 'rates.update'] as const satisfies readonly Permission[];
export type HousekeeperGrant = (typeof HOUSEKEEPER_GRANTS)[number];

export const HOUSEKEEPER_GRANT_LABELS: Record<HousekeeperGrant, string> = {
    'room.create': 'เพิ่มห้องได้',
    'room.edit': 'แก้ไขข้อมูลห้องได้',
    'rates.update': 'ตั้งค่าน้ำค่าไฟได้',
};

type FieldKind = 'text' | 'money' | 'meter';
interface FieldSpec { label: string; kind: FieldKind; /** only when adding a room (e.g. its first meter readings) */ createOnly?: boolean }

/** The room fields a housekeeper may set. Rates, fees, LINE links, tenants and contracts stay with the owner. */
export const HOUSEKEEPER_ROOM_FIELDS = {
    room_number: { label: 'เลขห้อง', kind: 'text' },
    floor: { label: 'ชั้น', kind: 'text' },
    building_name: { label: 'ตึก', kind: 'text' },
    rent_amount: { label: 'ค่าเช่า', kind: 'money' },
    deposit_amount: { label: 'เงินมัดจำ', kind: 'money' },
    current_meter_elec: { label: 'เลขมิเตอร์ไฟเริ่มต้น', kind: 'meter', createOnly: true },
    current_meter_water: { label: 'เลขมิเตอร์น้ำเริ่มต้น', kind: 'meter', createOnly: true },
} as const satisfies Record<string, FieldSpec>;

export type HousekeeperRoomField = keyof typeof HOUSEKEEPER_ROOM_FIELDS;
export type HousekeeperRoomPatch = Partial<Record<HousekeeperRoomField, string | number>>;

const MAX_TEXT = 40;
const MAX_MONEY = 10_000_000;
const MAX_METER = 100_000_000;

export function isHousekeeperGrant(v: unknown): v is HousekeeperGrant {
    return typeof v === 'string' && (HOUSEKEEPER_GRANTS as readonly string[]).includes(v);
}

/**
 * The label on a sign-in account (`housekeepers` record): the same ช่าง / แม่บ้าน as on the person's staff record. Accounts made
 * before the two became one team have none, and are housekeepers.
 */
export function accountRole(account: { role?: unknown } | null | undefined): StaffRole {
    return isStaffRole(account?.role) ? account.role : 'housekeeping';
}

/** The grants stored on a housekeeper record, ignoring anything that is not a known grant. */
export function grantsOf(maid: { permissions?: unknown } | null | undefined): HousekeeperGrant[] {
    if (!Array.isArray(maid?.permissions)) return [];
    // 'room.update' was the first name of "edit rooms" (Dec 30, 2026, a few hours live)
    const named = maid.permissions.map(p => (p === 'room.update' ? 'room.edit' : p));
    return HOUSEKEEPER_GRANTS.filter(g => named.includes(g));
}

/** The fields a housekeeper may send for a new room ('create') or an existing one ('update'). */
export function housekeeperFields(mode: 'create' | 'update'): HousekeeperRoomField[] {
    return (Object.keys(HOUSEKEEPER_ROOM_FIELDS) as HousekeeperRoomField[])
        .filter(k => mode === 'create' || !(HOUSEKEEPER_ROOM_FIELDS[k] as FieldSpec).createOnly);
}

/**
 * Validate what a housekeeper sent. Returns null when anything is malformed or not allowed (the whole save is
 * refused, nothing is half-applied). A new room must have a room number; an update must change at least one field.
 */
export function cleanHousekeeperRoom(input: unknown, mode: 'create' | 'update'): HousekeeperRoomPatch | null {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const allowed = housekeeperFields(mode);
    const out: HousekeeperRoomPatch = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
        if (!allowed.includes(k as HousekeeperRoomField)) return null;
        const spec: FieldSpec = HOUSEKEEPER_ROOM_FIELDS[k as HousekeeperRoomField];
        if (spec.kind === 'text') {
            if (typeof v !== 'string' && typeof v !== 'number') return null;
            const s = String(v).trim();
            if (s.length > MAX_TEXT || /[/\\]/.test(s)) return null;
            if (k === 'room_number' && !s) return null;
            out[k as HousekeeperRoomField] = s;
        } else {
            const max = spec.kind === 'money' ? MAX_MONEY : MAX_METER;
            if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > max) return null;
            out[k as HousekeeperRoomField] = v;
        }
    }
    if (mode === 'create' && !out.room_number) return null;
    if (Object.keys(out).length === 0) return null;
    return out;
}
