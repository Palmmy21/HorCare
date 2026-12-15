// Editing a customer's rooms and tenants from the admin page, under the owner's grant (scope 'edit').
// Rooms are read through /api/support-access (read_property): the admin account has no direct access to them.
// Only what changed is sent, and the server keeps a copy of the old values for the owner's undo.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, RefreshCw, Save } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiPost, ApiError } from '../../utils/api';
import { SUPPORT_MAX_EDITS } from '../../shared/supportAccess';
import { UNIT_CATEGORIES, UNIT_CATEGORY_LABELS, type UnitCategory } from '../../shared/unitCategory';
import { wingsOf } from '../../shared/wings';

interface Tenant { full_name: string; phone?: string; move_in_date?: string; contract_end_date?: string }
interface RoomRow {
    id: string; room_number: string; is_active: boolean;
    floor?: string; building_name?: string; unit_category?: UnitCategory; rent_amount?: number; deposit_amount?: number; area_sqm?: number;
    current_meter_elec?: number; current_meter_water?: number; tenant: Tenant | null;
}

const NUM_FIELDS = [
    ['rent_amount', 'ค่าเช่า'], ['deposit_amount', 'มัดจำ'], ['area_sqm', 'ตร.ม.'],
    ['current_meter_elec', 'มิเตอร์ไฟ'], ['current_meter_water', 'มิเตอร์น้ำ'],
] as const;
const TENANT_FIELDS = [
    ['full_name', 'ชื่อผู้เช่า', 'text'], ['phone', 'เบอร์โทร', 'tel'],
    ['move_in_date', 'วันเข้าอยู่', 'date'], ['contract_end_date', 'สิ้นสุดสัญญา', 'date'],
] as const;

type Draft = Record<string, string>; // field → typed text, only for fields the admin touched

const ERRORS: Record<string, string> = {
    no_active_grant: 'สิทธิ์แก้ข้อมูลหมดอายุหรือถูกยกเลิกแล้ว',
    invalid_edits: 'ข้อมูลที่แก้ไม่ถูกต้อง',
    room_not_found: 'ไม่พบบางห้อง (อาจถูกลบไปแล้ว) กดโหลดใหม่',
    reauth_required: 'กรุณาออกจากระบบแล้วเข้าใหม่',
};

export default function SupportEditRooms({ ownerUid, grantId, buildingId }: { ownerUid: string; grantId: string; buildingId: string }) {
    const [rooms, setRooms] = useState<RoomRow[]>([]);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [drafts, setDrafts] = useState<Record<string, Draft>>({});
    const [filter, setFilter] = useState('');

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const r = await apiPost<{ rooms: RoomRow[] }>('support-access', { action: 'read_property', owner_uid: ownerUid, grant_id: grantId, building_id: buildingId });
            setRooms(r.rooms);
            setDrafts({});
        } catch (e) {
            const err = e as ApiError;
            toast.error(ERRORS[err.code] ?? err.message ?? 'โหลดห้องไม่สำเร็จ');
        } finally {
            setLoading(false);
        }
    }, [ownerUid, grantId, buildingId]);
    useEffect(() => { void load(); }, [load]);

    const shown = useMemo(() => {
        const q = filter.trim();
        return q ? rooms.filter(r => r.room_number.includes(q) || (r.tenant?.full_name ?? '').includes(q) || (r.building_name ?? '').includes(q)) : rooms;
    }, [rooms, filter]);
    const wings = useMemo(() => wingsOf(rooms), [rooms]);

    const valueOf = (r: RoomRow, f: string): string => {
        const d = drafts[r.id]?.[f];
        if (d !== undefined) return d;
        const v = TENANT_FIELDS.some(t => t[0] === f) ? (r.tenant as Record<string, unknown> | null)?.[f] : (r as unknown as Record<string, unknown>)[f];
        return v === undefined || v === null ? '' : String(v);
    };
    const setField = (roomId: string, f: string, v: string) => setDrafts(d => ({ ...d, [roomId]: { ...d[roomId], [f]: v } }));

    /** The drafts → edits for the server, or the first problem to show. */
    const build = (): { edits: unknown[] } | { problem: string } => {
        const edits: unknown[] = [];
        for (const r of rooms) {
            const d = drafts[r.id];
            if (!d) continue;
            const room: Record<string, unknown> = {};
            for (const [f] of NUM_FIELDS) {
                if (d[f] === undefined || d[f] === String(r[f] ?? '')) continue;
                const n = Number(d[f].replace(/,/g, ''));
                if (d[f].trim() === '' || !Number.isFinite(n) || n < 0) return { problem: `ห้อง ${r.room_number}: ${f === 'rent_amount' ? 'ค่าเช่า' : 'ตัวเลข'}ไม่ถูกต้อง` };
                room[f] = n;
            }
            if (d.building_name !== undefined && d.building_name.trim() !== (r.building_name ?? '').trim()) {
                const w = d.building_name.trim();
                if (!w || w.length > 40) return { problem: `ห้อง ${r.room_number}: ชื่อตึกต้องมี 1–40 ตัวอักษร` };
                room.building_name = w;
            }
            if (d.unit_category !== undefined && d.unit_category && d.unit_category !== (r.unit_category ?? '')) room.unit_category = d.unit_category;
            if (d.floor !== undefined && d.floor !== (r.floor ?? '')) {
                if (!d.floor.trim()) return { problem: `ห้อง ${r.room_number}: ชั้นว่างไม่ได้` };
                room.floor = d.floor.trim();
            }
            let tenant: Record<string, string> | null = null;
            if (TENANT_FIELDS.some(([f]) => d[f] !== undefined && d[f] !== String((r.tenant as Record<string, unknown> | null)?.[f] ?? ''))) {
                const t = Object.fromEntries(TENANT_FIELDS.map(([f]) => [f, valueOf(r, f).trim()]));
                if (!t.full_name) return { problem: `ห้อง ${r.room_number}: ต้องมีชื่อผู้เช่า` };
                tenant = { full_name: t.full_name, phone: t.phone.replace(/[^0-9]/g, '') };
                if (t.move_in_date) tenant.move_in_date = t.move_in_date;
                if (t.contract_end_date) tenant.contract_end_date = t.contract_end_date;
            }
            if (Object.keys(room).length || tenant) edits.push({ room_id: r.id, ...(Object.keys(room).length ? { room } : {}), ...(tenant ? { tenant } : {}) });
        }
        if (!edits.length) return { problem: 'ยังไม่มีอะไรเปลี่ยน' };
        if (edits.length > SUPPORT_MAX_EDITS) return { problem: `แก้ได้ครั้งละไม่เกิน ${SUPPORT_MAX_EDITS} ห้อง` };
        return { edits };
    };

    const save = async () => {
        const b = build();
        if ('problem' in b) { toast.error(b.problem); return; }
        if (!window.confirm(`บันทึกการแก้ ${b.edits.length} ห้อง? เจ้าของหอจะได้รับแจ้งทาง LINE และคืนค่าเดิมได้ 7 วัน`)) return;
        setSaving(true);
        try {
            await apiPost('support-access', {
                action: 'edit', owner_uid: ownerUid, grant_id: grantId, building_id: buildingId, edits: b.edits, request_id: crypto.randomUUID(),
            });
            toast.success(`บันทึกแล้ว ${b.edits.length} ห้อง`);
            await load();
        } catch (e) {
            const err = e as ApiError;
            toast.error(`${ERRORS[err.code] ?? err.message ?? 'บันทึกไม่สำเร็จ'}${err.data?.detail ? ` (${String(err.data.detail)})` : ''}`);
        } finally {
            setSaving(false);
        }
    };

    const changed = Object.keys(drafts).length;
    const cell: React.CSSProperties = { padding: '0.25rem', borderBottom: '1px solid var(--color-gray-200)' };
    const input: React.CSSProperties = { width: '100%', minWidth: 80, fontSize: '0.8125rem', padding: '0.25rem 0.4rem' };

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <input className="form-input" placeholder="ค้นหาเลขห้อง ตึก หรือชื่อผู้เช่า" value={filter} onChange={e => setFilter(e.target.value)} style={{ maxWidth: 260 }} aria-label="ค้นหาห้อง" />
                <button type="button" className="btn btn-outline" onClick={() => void load()} disabled={loading || saving} aria-label="โหลดห้องใหม่">
                    <RefreshCw size={14} className={loading ? 'spin' : undefined} />
                </button>
                <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={!changed || saving} style={{ marginLeft: 'auto' }}>
                    {saving ? <Loader2 size={14} className="spin" /> : <Save size={14} />} บันทึกการแก้ {changed ? `(${changed} ห้อง)` : ''}
                </button>
            </div>
            {loading ? <Loader2 size={18} className="spin" /> : rooms.length === 0 ? (
                <div style={{ fontSize: '0.8125rem', color: 'var(--color-gray-500)' }}>ที่พักนี้ยังไม่มีห้อง ใช้การนำเข้าไฟล์เพื่อเพิ่มห้อง</div>
            ) : (
                <div style={{ overflowX: 'auto', maxHeight: 480, overflowY: 'auto' }}>
                    <datalist id="support-wings">{wings.map(w => <option key={w} value={w} />)}</datalist>
                    <table style={{ borderCollapse: 'collapse', fontSize: '0.8125rem', width: '100%' }}>
                        <thead>
                            <tr>
                                <th style={cell}>ห้อง</th>
                                <th style={cell}>ตึก</th>
                                <th style={cell}>หมวดหมู่</th>
                                <th style={cell}>ชั้น</th>
                                {NUM_FIELDS.map(([f, l]) => <th key={f} style={cell}>{l}</th>)}
                                {TENANT_FIELDS.map(([f, l]) => <th key={f} style={cell}>{l}</th>)}
                            </tr>
                        </thead>
                        <tbody>
                            {shown.map(r => (
                                <tr key={r.id} style={{ background: drafts[r.id] ? 'var(--color-gray-50, #F8FAFC)' : undefined, opacity: r.is_active ? 1 : 0.6 }}>
                                    <td style={{ ...cell, fontWeight: 700 }}>{r.room_number}</td>
                                    <td style={cell}>
                                        <input className="form-input" style={input} list="support-wings" value={valueOf(r, 'building_name')} aria-label={`ตึก ห้อง ${r.room_number}`}
                                            placeholder="เช่น A" onChange={e => setField(r.id, 'building_name', e.target.value)} />
                                    </td>
                                    <td style={cell}>
                                        <select className="form-select" style={input} value={valueOf(r, 'unit_category')} aria-label={`หมวดหมู่ ห้อง ${r.room_number}`}
                                            onChange={e => setField(r.id, 'unit_category', e.target.value)}>
                                            <option value="">ตามประเภทสาขา</option>
                                            {UNIT_CATEGORIES.map(c => <option key={c} value={c}>{UNIT_CATEGORY_LABELS[c]}</option>)}
                                        </select>
                                    </td>
                                    <td style={cell}>
                                        <input className="form-input" style={input} value={valueOf(r, 'floor')} aria-label={`ชั้น ห้อง ${r.room_number}`}
                                            onChange={e => setField(r.id, 'floor', e.target.value)} />
                                    </td>
                                    {NUM_FIELDS.map(([f, l]) => (
                                        <td key={f} style={cell}>
                                            <input className="form-input" style={input} inputMode="decimal" value={valueOf(r, f)} aria-label={`${l} ห้อง ${r.room_number}`}
                                                onChange={e => setField(r.id, f, e.target.value)} />
                                        </td>
                                    ))}
                                    {TENANT_FIELDS.map(([f, l, type]) => (
                                        <td key={f} style={cell}>
                                            <input className="form-input" style={input} type={type} value={valueOf(r, f)} aria-label={`${l} ห้อง ${r.room_number}`}
                                                onChange={e => setField(r.id, f, e.target.value)} />
                                        </td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}
