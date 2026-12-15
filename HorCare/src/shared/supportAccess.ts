// HorCare staff importing a customer's data FOR them — only with the owner's explicit, time-limited consent.
//
// The owner grants the HorCare support account access to chosen properties, for the jobs they tick (importing rooms
// and tenants, editing them, opening new branches), for 1, 3 or 7 days, and can take it back at any time. The server (api/_support-access.ts) checks the grant again
// before every batch it writes, keeps a copy of every room and tenant it is about to change, records each step in the
// owner's own activity log, tells the owner on LINE, and lets the owner undo an import for 7 days.
//
// Pure: shared by the server and both screens (the owner's grant tab and the admin's import panel).
import { IMPORT_FIELDS, parsePhone, parseSheetDate, type ImportRecord } from './importMapping.js';
import { UNIT_CATEGORIES, type UnitCategory } from './unitCategory.js';

/** Bump when the wording below changes: the owner accepts one version, and the server refuses an older one. */
export const SUPPORT_POLICY_VERSION = '2026-12-15.2';
export const SUPPORT_GRANT_HOURS = [24, 72, 168] as const;
export type SupportGrantHours = (typeof SUPPORT_GRANT_HOURS)[number];
export const SUPPORT_ROLLBACK_DAYS = 7;
export const SUPPORT_MAX_PROPERTIES = 30;
/** The role written into the owner's activity log for what HorCare staff did. */
export const SUPPORT_AUDIT_ROLE = 'horcare_support';
export const SUPPORT_AUDIT_ROLE_TH = 'ทีมงาน HorCare';

export const SUPPORT_GRANT_HOURS_TH: Record<SupportGrantHours, string> = { 24: '1 วัน', 72: '3 วัน', 168: '7 วัน' };

/** What a grant may be used for. A grant made before scopes existed is import only. */
export const SUPPORT_SCOPES = ['import', 'edit', 'create_property', 'remove_property'] as const;
export type SupportScope = (typeof SUPPORT_SCOPES)[number];
export const SUPPORT_SCOPE_TH: Record<SupportScope, string> = {
    import: 'นำเข้าห้องและผู้เช่าจากไฟล์',
    edit: 'แก้ข้อมูลห้องและผู้เช่า รวมถึงจัดห้องเข้าตึกและหมวดหมู่',
    create_property: 'สร้างสาขาใหม่',
    remove_property: 'ลบสาขาเดิมที่เลือกไว้ (คืนได้ภายใน 7 วัน)',
};
/** How many new branches one grant may open, at most (the plan's own branch limit applies too). */
export const SUPPORT_MAX_NEW_PROPERTIES = 5;
/** Rooms one edit call may change. */
export const SUPPORT_MAX_EDITS = 200;

/** What the owner reads and accepts before granting. */
export const SUPPORT_POLICY_TH: readonly string[] = [
    'ทีมงาน HorCare ทำได้เฉพาะงานที่คุณติ๊ก ในที่พักที่คุณเลือก (และสาขาที่ทีมงานสร้างให้) ไม่เห็นและแก้ไม่ได้เรื่องเงิน บิล แชท หรือการผูก LINE',
    'ทีมงานไม่ใช้รหัสผ่านของคุณ และไม่ลบห้องหรือสาขาที่คุณสร้างเอง เว้นแต่คุณติ๊กให้ลบสาขาเดิม ซึ่งลบได้เฉพาะสาขาที่คุณเลือก ไม่ลบสาขาสุดท้าย และคุณกดคืนสาขาได้ภายใน 7 วัน',
    'สิทธิ์หมดอายุเองตามเวลาที่คุณเลือก และคุณกดยกเลิกได้ทุกเมื่อ ระบบหยุดงานที่กำลังทำทันที',
    'ทุกครั้งที่นำเข้าหรือแก้ไข ระบบเก็บสำเนาข้อมูลเดิมไว้ก่อน และคุณกดคืนข้อมูลได้ภายใน 7 วัน',
    'ทุกขั้นตอนบันทึกในประวัติการใช้งานของคุณ และแจ้งคุณทาง LINE',
    'ไม่นำเข้าเลขบัตรประชาชนหรือพาสปอร์ต',
];

export type SupportGrantStatus = 'active' | 'used' | 'revoked' | 'expired';

export interface SupportGrant {
    id: string;
    owner_uid: string;
    owner_email: string;
    owner_name: string;
    building_ids: string[];
    building_names: Record<string, string>;
    /** Legacy single scope, always 'import'; `scopes` is what counts when present. */
    scope: 'import';
    scopes?: SupportScope[];
    /** With 'create_property': how many new branches this grant may open, and the ones it has opened. */
    max_new_properties?: number;
    properties_reserved?: number;
    created_property_ids?: string[];
    status: SupportGrantStatus;
    hours: SupportGrantHours;
    created_at: string;
    expires_at_ms: number;
    policy_version: string;
    /** Close the grant after the first import that completes (the owner's choice, on by default). */
    single_use: boolean;
    imports_done: number;
    note: string | null;
    revoked_at?: string | null;
    revoked_by?: string | null;
}

export type SupportImportStatus = 'running' | 'completed' | 'stopped' | 'failed' | 'rolling_back' | 'rolled_back';

export type SupportJobKind = 'import' | 'edit' | 'create_property' | 'remove_property';

export interface SupportImportJob {
    id: string;
    /** Missing on jobs made before edits and new branches existed: those are imports. */
    kind?: SupportJobKind;
    /** With kind 'create_property': the branch it opened (undoing the job removes it while it is still empty). */
    created_property_id?: string | null;
    /** With kind 'remove_property': the branch's own document as it was, put back when the job is undone. */
    removed_property?: Record<string, unknown> | null;
    owner_uid: string;
    building_id: string;
    building_name: string;
    grant_id: string;
    admin_uid: string;
    admin_email: string;
    file_name: string;
    status: SupportImportStatus;
    created_at: string;
    created_at_ms: number;
    finished_at?: string | null;
    /** Planned before writing, so an import that stopped half-way can still be undone. */
    created_room_ids: string[];
    updated_room_ids: string[];
    /** Rooms whose tenant profile this import wrote (new rooms and rooms that had no tenant name). */
    tenant_room_ids: string[];
    counts: { rooms_created: number; rooms_updated: number; tenants_created: number };
    backup_chunks: number;
    error?: string | null;
    rolled_back_at?: string | null;
    rolled_back_by?: string | null;
}

/** Where the grant stands now: an active grant past its time reads as expired even before anything rewrites it. */
export function grantStatusAt(grant: Pick<SupportGrant, 'status' | 'expires_at_ms'>, nowMs: number): SupportGrantStatus {
    if (grant.status === 'active' && grant.expires_at_ms <= nowMs) return 'expired';
    return grant.status;
}

export function grantScopes(grant: Pick<SupportGrant, 'scope' | 'scopes'>): SupportScope[] {
    return Array.isArray(grant.scopes) && grant.scopes.length ? grant.scopes : [grant.scope];
}

type GrantView = Pick<SupportGrant, 'status' | 'expires_at_ms' | 'building_ids' | 'scope' | 'scopes'>;

/** Live, and allows this job on this property. With no scope given, any job counts (reading, undoing). */
export function grantCovers(grant: GrantView, buildingId: string, nowMs: number, scope?: SupportScope): boolean {
    if (grantStatusAt(grant, nowMs) !== 'active' || !grant.building_ids.includes(buildingId)) return false;
    return scope ? grantScopes(grant).includes(scope) : true;
}

/** Live, allows new branches, and has one left. */
export function grantAllowsNewProperty(grant: GrantView & Pick<SupportGrant, 'max_new_properties' | 'properties_reserved'>, nowMs: number): boolean {
    return grantStatusAt(grant, nowMs) === 'active' && grantScopes(grant).includes('create_property')
        && (grant.properties_reserved ?? 0) < (grant.max_new_properties ?? 0);
}

export function cleanScopes(raw: unknown): SupportScope[] | null {
    if (raw === undefined) return ['import'];
    if (!Array.isArray(raw) || raw.length === 0) return null;
    const out = [...new Set(raw)];
    return out.every(s => (SUPPORT_SCOPES as readonly unknown[]).includes(s)) ? out as SupportScope[] : null;
}

export function isGrantHours(v: unknown): v is SupportGrantHours {
    return (SUPPORT_GRANT_HOURS as readonly unknown[]).includes(v);
}

/** A rollback is open for 7 days, once the import is no longer writing (or has been stuck for 15 minutes). */
export function canRollback(job: Pick<SupportImportJob, 'status' | 'created_at_ms'>, nowMs: number): boolean {
    if (nowMs - job.created_at_ms > SUPPORT_ROLLBACK_DAYS * 86_400_000) return false;
    if (job.status === 'completed' || job.status === 'stopped' || job.status === 'failed') return true;
    return job.status === 'running' && nowMs - job.created_at_ms > 15 * 60_000;
}

// ── records sent by the admin's browser, checked again here ──────────────────

const NUMBER_FIELDS = ['rent_amount', 'deposit_amount', 'area_sqm', 'current_meter_elec', 'current_meter_water'] as const;
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() && v.trim().length <= max ? v.trim() : undefined);

/**
 * The admin's records → clean ImportRecords, or the reason they were refused. Only the fields the owner's own import
 * understands get through (IMPORT_FIELDS), so nothing else — an ID-card number above all — can be written.
 */
export function cleanSupportRecords(raw: unknown, max: number): { records: ImportRecord[] } | { error: string } {
    if (!Array.isArray(raw) || raw.length === 0) return { error: 'no_records' };
    if (raw.length > max) return { error: 'too_many' };
    const seen = new Set<string>();
    const records: ImportRecord[] = [];
    for (const [i, r] of raw.entries()) {
        if (!r || typeof r !== 'object' || Array.isArray(r)) return { error: `bad_record:${i}` };
        const o = r as Record<string, unknown>;
        const room = typeof o.room_number === 'number' ? String(o.room_number) : str(o.room_number, 20);
        if (!room) return { error: `bad_record:${i}` };
        if (seen.has(room)) return { error: `duplicate_room:${room}` };
        seen.add(room);
        const rec: ImportRecord = { line: typeof o.line === 'number' && Number.isInteger(o.line) ? o.line : i + 2, room_number: room };
        for (const f of NUMBER_FIELDS) {
            if (o[f] === undefined || o[f] === null) continue;
            if (typeof o[f] !== 'number' || !Number.isFinite(o[f]) || (o[f] as number) < 0 || (o[f] as number) > 1e9) return { error: `bad_record:${i}` };
            rec[f] = o[f] as number;
        }
        if (o.floor !== undefined) { const v = str(o.floor, 20); if (!v) return { error: `bad_record:${i}` }; rec.floor = v; }
        if (o.building_name !== undefined) { const v = str(o.building_name, 40); if (!v) return { error: `bad_record:${i}` }; rec.building_name = v; }
        if (o.unit_category !== undefined) {
            if (!(UNIT_CATEGORIES as readonly unknown[]).includes(o.unit_category)) return { error: `bad_record:${i}` };
            rec.unit_category = o.unit_category as UnitCategory;
        }
        if (o.tenant !== undefined) {
            const t = o.tenant as Record<string, unknown> | null;
            if (!t || typeof t !== 'object') return { error: `bad_record:${i}` };
            const name = str(t.full_name, 100);
            const phone = t.phone === '' || t.phone === undefined ? '' : typeof t.phone === 'string' ? parsePhone(t.phone) : undefined;
            const moveIn = t.move_in_date === undefined ? undefined : typeof t.move_in_date === 'string' && YMD.test(t.move_in_date) ? parseSheetDate(t.move_in_date) : null;
            const end = t.contract_end_date === undefined ? undefined : typeof t.contract_end_date === 'string' && YMD.test(t.contract_end_date) ? parseSheetDate(t.contract_end_date) : null;
            if (!name || phone === undefined || phone === null || moveIn === null || end === null) return { error: `bad_record:${i}` };
            rec.tenant = { full_name: name, phone, ...(moveIn ? { move_in_date: moveIn } : {}), ...(end ? { contract_end_date: end } : {}) };
        }
        records.push(rec);
    }
    return { records };
}

/** The room fields an import may set (the same list as the owner's own import screen). */
export const SUPPORT_ROOM_FIELDS = ['unit_category', 'floor', 'building_name', 'rent_amount', 'deposit_amount', 'area_sqm', 'current_meter_elec', 'current_meter_water'] as const;
// every room field above is an import field: a renamed field fails the type check here
const _fieldsCheck: readonly (typeof IMPORT_FIELDS)[number][] = SUPPORT_ROOM_FIELDS;
void _fieldsCheck;

export function roomFieldsOf(r: ImportRecord): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const f of SUPPORT_ROOM_FIELDS) if (r[f] !== undefined) out[f] = r[f];
    return out;
}

export interface SupportImportPlan {
    create: ImportRecord[];
    update: { roomId: string; record: ImportRecord }[];
    /** Records whose tenant profile gets written: on a new room, or a room with no tenant name yet. */
    tenants: ImportRecord[];
}

/**
 * What an import would do, decided the way the owner's own import screen decides it: new room numbers become rooms,
 * existing rooms take the columns the file has, and a tenant profile is written only where the room has none yet
 * (never over what the owner typed in).
 */
export function planSupportImport(
    records: ImportRecord[], existing: { id: string; room_number: string }[], roomsWithTenant: Set<string>,
): SupportImportPlan {
    const byNumber = new Map(existing.map(r => [String(r.room_number).trim(), r.id]));
    const plan: SupportImportPlan = { create: [], update: [], tenants: [] };
    for (const r of records) {
        const roomId = byNumber.get(r.room_number);
        if (!roomId) {
            plan.create.push(r);
            if (r.tenant) plan.tenants.push(r);
            continue;
        }
        if (Object.keys(roomFieldsOf(r)).length) plan.update.push({ roomId, record: r });
        if (r.tenant && !roomsWithTenant.has(roomId)) plan.tenants.push(r);
    }
    return plan;
}

// ── edits ────────────────────────────────────────────────────────────────────

export interface SupportEdit { room_id: string; room: Record<string, unknown>; tenant: ImportRecord['tenant'] | null }

/**
 * Edits sent by the admin (or, later, an agent) → clean edits, or why they were refused. Each edit names a room by its
 * id and may set the import's room fields and the tenant's name, phone and dates; nothing else can be written, the
 * same way as an import (cleanSupportRecords checks every value).
 */
export function cleanSupportEdits(raw: unknown): { edits: SupportEdit[] } | { error: string } {
    if (!Array.isArray(raw) || raw.length === 0) return { error: 'no_edits' };
    if (raw.length > SUPPORT_MAX_EDITS) return { error: 'too_many' };
    const edits: SupportEdit[] = [];
    const seen = new Set<string>();
    for (const [i, e] of raw.entries()) {
        if (!e || typeof e !== 'object' || Array.isArray(e)) return { error: `bad_edit:${i}` };
        const o = e as Record<string, unknown>;
        const roomId = str(o.room_id, 80);
        if (!roomId || roomId.includes('/') || seen.has(roomId)) return { error: `bad_edit:${i}` };
        seen.add(roomId);
        const fields = o.room && typeof o.room === 'object' && !Array.isArray(o.room) ? o.room as Record<string, unknown> : {};
        if (Object.keys(fields).some(k => !(SUPPORT_ROOM_FIELDS as readonly string[]).includes(k))) return { error: `bad_field:${i}` };
        const checked = cleanSupportRecords([{ ...fields, room_number: 'x', ...(o.tenant != null ? { tenant: o.tenant } : {}) }], 1);
        if ('error' in checked) return { error: `bad_edit:${i}` };
        const rec = checked.records[0];
        const room = roomFieldsOf(rec);
        if (!Object.keys(room).length && !rec.tenant) return { error: `empty_edit:${i}` };
        edits.push({ room_id: roomId, room, tenant: rec.tenant ?? null });
    }
    return { edits };
}

// ── new branches ─────────────────────────────────────────────────────────────

export const SUPPORT_BUILDING_TYPES = ['dormitory', 'apartment', 'condo', 'house', 'commercial', 'resort', 'hotel', 'office', 'market', 'other'] as const;

/**
 * A new branch's name and starting settings → the config the owner's own "add branch" would have saved, or null.
 * Only the starting rent, utility rates and due day can be set; the owner fills in the rest.
 */
export function cleanNewProperty(raw: unknown): { name: string; config: Record<string, unknown> } | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const o = raw as Record<string, unknown>;
    const name = str(o.name, 80);
    if (!name) return null;
    const type = o.building_type === undefined ? 'dormitory' : o.building_type;
    if (!(SUPPORT_BUILDING_TYPES as readonly unknown[]).includes(type)) return null;
    const num = (v: unknown, dflt: number, max: number) => (v === undefined ? dflt : typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : NaN);
    const rent = num(o.room_rent, 3500, 1e7);
    const elec = num(o.electricity_rate, 8, 1000);
    const water = num(o.water_unit_rate, 18, 1000);
    const due = num(o.due_day, 5, 28);
    if ([rent, elec, water, due].some(Number.isNaN) || !Number.isInteger(due) || due < 1) return null;
    return {
        name,
        config: {
            building_type: type, electricity_rate: elec, water_config: { type: 'normal', unit_rate: water }, room_rent: rent,
            bill_customization: {
                dorm_name: name, dorm_address: '', dorm_phone: '', footer_text: 'กรุณาชำระภายในวันที่กำหนด ขอบคุณครับ',
                due_day: due, default_language: 'th', bilingual_mode: false, secondary_language: 'en',
            },
        },
    };
}
