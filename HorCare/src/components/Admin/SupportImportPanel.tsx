// The HorCare admin's side of support access: import a customer's rooms and tenants from their spreadsheet, only
// for a property the owner has opened to the HorCare team, and only while that grant is live. The sheet is read
// and mapped here in the browser, with no AI, so the customer's data goes nowhere but their own HorCare account.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Building2, LifeBuoy, Loader2, RefreshCw, RotateCcw, Upload } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiPost, ApiError } from '../../utils/api';
import { readSheet } from '../../utils/sheetReader';
import {
    IMPORT_FIELDS, IMPORT_FIELD_LABELS, guessMapping, toImportRecords,
    type ColumnMapping, type ImportField, type ImportProblem, type ImportRecord,
} from '../../shared/importMapping';
import {
    grantAllowsNewProperty, grantScopes, grantStatusAt, SUPPORT_BUILDING_TYPES, SUPPORT_ROLLBACK_DAYS, SUPPORT_SCOPE_TH,
    type SupportGrant, type SupportImportJob,
} from '../../shared/supportAccess';
import SupportEditRooms from './SupportEditRooms';
import { UNIT_CATEGORY_LABELS, type UnitCategory } from '../../shared/unitCategory';
import { wingsOf } from '../../shared/wings';

const BUILDING_TYPE_TH: Record<(typeof SUPPORT_BUILDING_TYPES)[number], string> = {
    dormitory: 'หอพัก', apartment: 'อพาร์ตเมนต์', condo: 'คอนโด', house: 'บ้านเช่า', commercial: 'อาคารพาณิชย์',
    resort: 'รีสอร์ต', hotel: 'โรงแรม', office: 'สำนักงาน', market: 'ตลาด', other: 'อื่น ๆ',
};
const JOB_KIND_TH = { import: 'นำเข้าไฟล์', edit: 'แก้ข้อมูล', create_property: 'สร้างสาขา', remove_property: 'ลบสาขา' } as const;

type Job = SupportImportJob & { can_rollback: boolean };
interface Summary { rooms_created: number; rooms_updated: number; tenants_created: number; create: string[]; update: string[] }

const ERRORS: Record<string, string> = {
    forbidden: 'บัญชีนี้ไม่ใช่บัญชีแอดมินของ HorCare',
    reauth_required: 'กรุณาออกจากระบบแล้วเข้าใหม่ก่อนนำเข้าข้อมูลให้ลูกค้า',
    no_active_grant: 'เจ้าของหอยังไม่ได้ให้สิทธิ์ หรือสิทธิ์หมดอายุ/ถูกยกเลิกแล้ว',
    property_not_found: 'ไม่พบที่พักนี้',
    invalid_records: 'ข้อมูลในไฟล์ไม่ถูกต้อง',
    room_limit: 'จำนวนห้องเกินแพ็กเกจของลูกค้า',
    import_running: 'มีการนำเข้าที่พักนี้ค้างอยู่ รอให้เสร็จก่อน',
    already_imported: 'ไฟล์นี้นำเข้าไปแล้ว',
    backup_too_large: 'ข้อมูลเดิมใหญ่เกินกว่าจะสำรองได้ จึงไม่นำเข้า',
    rooms_in_use: 'คืนข้อมูลไม่ได้ เพราะห้องที่นำเข้ามีผู้เช่าผูก LINE หรือมีบิลแล้ว',
    property_not_empty: 'ลบสาขาไม่ได้ เพราะมีห้องหรือบิลแล้ว (คืนข้อมูลการนำเข้าก่อน)',
    building_limit: 'จำนวนสาขาเกินแพ็กเกจของลูกค้า',
    invalid_property: 'ข้อมูลสาขาไม่ครบหรือไม่ถูกต้อง',
    already_done: 'ทำรายการนี้ไปแล้ว',
    unauthenticated: 'กรุณาเข้าสู่ระบบใหม่',
    last_property: 'ลบสาขาสุดท้ายของลูกค้าไม่ได้',
    confirm_name_mismatch: 'ชื่อสาขาที่พิมพ์ไม่ตรง',
    cannot_rollback: 'คืนไม่ได้แล้ว',
};
const errText = (e: unknown) => {
    const err = e as ApiError;
    let t = ERRORS[err?.code] ?? err?.message ?? 'ดำเนินการไม่สำเร็จ';
    if (err?.code === 'room_limit') t += ` (สูงสุด ${String(err.data?.max)} ห้อง มีอยู่แล้ว ${String(err.data?.existing)})`;
    if (err?.code === 'invalid_records' && err.data?.detail) t += `: ${String(err.data.detail)}`;
    if (err?.code === 'rooms_in_use' && Array.isArray(err.data?.rooms)) t += ` (ห้อง ${(err.data.rooms as string[]).join(', ')})`;
    return t;
};
const when = (v: string | number) => new Date(v).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const muted: React.CSSProperties = { fontSize: '0.75rem', color: 'var(--color-gray-500)' };

export default function SupportImportPanel() {
    const [grants, setGrants] = useState<SupportGrant[]>([]);
    const [imports, setImports] = useState<Job[]>([]);
    const [loading, setLoading] = useState(true);
    const [target, setTarget] = useState(''); // `${grantId}|${buildingId}`
    const [fileName, setFileName] = useState('');
    const [rows, setRows] = useState<string[][] | null>(null);
    const [mapping, setMapping] = useState<ColumnMapping>([]);
    const [summary, setSummary] = useState<Summary | null>(null);
    const [requestId, setRequestId] = useState('');
    const [busy, setBusy] = useState<string | null>(null);
    const [mode, setMode] = useState<'import' | 'edit'>('import');
    const [branchGrant, setBranchGrant] = useState('');
    const [branch, setBranch] = useState({ name: '', building_type: 'dormitory', room_rent: '3500', electricity_rate: '8', water_unit_rate: '18', due_day: '5' });

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const r = await apiPost<{ grants: SupportGrant[]; imports: Job[] }>('support-access', { action: 'admin_list' });
            setGrants(r.grants);
            setImports(r.imports);
        } catch (e) {
            toast.error(errText(e));
        } finally {
            setLoading(false);
        }
    }, []);
    useEffect(() => { void load(); }, [load]);

    // A grant that runs out while this page is open disappears at once, with what was shown for it.
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const t = window.setInterval(() => setNow(Date.now()), 15_000);
        return () => window.clearInterval(t);
    }, []);
    const liveGrants = useMemo(() => grants.filter(g => grantStatusAt(g, now) === 'active'), [grants, now]);
    useEffect(() => {
        if (liveGrants.length < grants.length) {
            toast('สิทธิ์ของลูกค้าบางรายหมดเวลาแล้ว ข้อมูลของรายนั้นถูกปิดจากหน้านี้');
            void load();
        }
    }, [liveGrants.length, grants.length, load]);

    const options = useMemo(() => liveGrants.flatMap(g => g.building_ids.map(bid => ({
        key: `${g.id}|${bid}`, grant: g, buildingId: bid,
        label: `${g.owner_name || g.owner_email} · ${g.building_names[bid] ?? bid} (ถึง ${when(g.expires_at_ms)})`,
    }))), [liveGrants]);
    const chosen = options.find(o => o.key === target) ?? null;
    const chosenScopes = chosen ? grantScopes(chosen.grant) : [];
    const activeMode = chosenScopes.includes(mode) ? mode : chosenScopes.includes('import') ? 'import' : 'edit';
    const branchGrants = useMemo(() => liveGrants.filter(g => grantAllowsNewProperty(g, now)), [liveGrants, now]);

    const createBranch = async () => {
        const g = branchGrants.find(x => x.id === branchGrant);
        if (!g || !branch.name.trim()) return;
        const n = (v: string) => Number(v.replace(/,/g, ''));
        if (!window.confirm(`สร้างสาขา "${branch.name.trim()}" ให้ ${g.owner_name || g.owner_email}? เจ้าของหอจะได้รับแจ้งทาง LINE`)) return;
        setBusy('branch');
        try {
            const r = await apiPost<{ building: { id: string; name: string } }>('support-access', {
                action: 'create_property', owner_uid: g.owner_uid, grant_id: g.id, request_id: crypto.randomUUID(),
                property: {
                    name: branch.name.trim(), building_type: branch.building_type, room_rent: n(branch.room_rent),
                    electricity_rate: n(branch.electricity_rate), water_unit_rate: n(branch.water_unit_rate), due_day: n(branch.due_day),
                },
            });
            toast.success(`สร้างสาขา "${r.building.name}" แล้ว`);
            setBranch(b => ({ ...b, name: '' }));
            await load();
            setTarget(`${g.id}|${r.building.id}`);
        } catch (e) {
            toast.error(errText(e));
        } finally {
            setBusy(null);
        }
    };

    const parsed = useMemo<{ records: ImportRecord[]; problems: ImportProblem[] }>(
        () => (rows ? toImportRecords(rows, mapping) : { records: [], problems: [] }), [rows, mapping]);

    const fileWings = useMemo(() => wingsOf(parsed.records.map(r => ({ id: r.room_number, building_name: r.building_name }))), [parsed]);

    const resetPreview = () => { setSummary(null); setRequestId(''); };

    const pickFile = async (file: File | undefined) => {
        resetPreview();
        setRows(null);
        if (!file) return;
        try {
            const r = await readSheet(file);
            setRows(r);
            setMapping(guessMapping(r[0]));
            setFileName(file.name);
        } catch (e) {
            const m = (e as Error).message;
            toast.error(m === 'unsupported_file' ? 'รองรับเฉพาะ .xlsx หรือ .csv' : m === 'empty_file' ? 'ไฟล์ไม่มีข้อมูล' : 'อ่านไฟล์ไม่ได้');
        }
    };

    const setColumn = (i: number, f: ImportField | '') => {
        resetPreview();
        setMapping(m => m.map((x, j) => (j === i ? (f || null) : x === f ? null : x)));
    };

    const send = async (dryRun: boolean) => {
        if (!chosen || !parsed.records.length) return;
        const rid = dryRun ? '' : requestId || crypto.randomUUID();
        if (!dryRun) setRequestId(rid);
        setBusy(dryRun ? 'check' : 'import');
        try {
            const body = {
                action: 'import', owner_uid: chosen.grant.owner_uid, building_id: chosen.buildingId, grant_id: chosen.grant.id,
                records: parsed.records, file_name: fileName, dry_run: dryRun, ...(dryRun ? {} : { request_id: rid }),
            };
            if (dryRun) {
                setSummary(await apiPost<Summary>('support-access', body));
            } else {
                const r = await apiPost<{ import: Job }>('support-access', body);
                const c = r.import.counts;
                toast.success(`นำเข้าแล้ว: ห้องใหม่ ${c.rooms_created} แก้ห้องเดิม ${c.rooms_updated} ผู้เช่า ${c.tenants_created}`);
                setRows(null); setFileName(''); resetPreview();
                await load();
            }
        } catch (e) {
            toast.error(errText(e));
            if (!dryRun) await load();
        } finally {
            setBusy(null);
        }
    };

    const undo = async (j: Job) => {
        const ask = j.kind === 'remove_property'
            ? `คืนสาขา ${j.building_name} พร้อมห้องและผู้เช่าเดิม?`
            : `คืนข้อมูลเดิมของ ${j.building_name}? ห้องที่สร้างจะถูกลบ และค่าที่แก้จะกลับเป็นค่าเดิม`;
        if (!window.confirm(ask)) return;
        setBusy('u:' + j.id);
        try {
            await apiPost('support-access', { action: 'rollback', owner_uid: j.owner_uid, import_id: j.id });
            toast.success('คืนข้อมูลเดิมแล้ว');
            await load();
        } catch (e) {
            toast.error(errText(e));
        } finally {
            setBusy(null);
        }
    };

    const removeBranch = async () => {
        if (!chosen) return;
        const name = chosen.grant.building_names[chosen.buildingId] ?? chosen.buildingId;
        const typed = window.prompt(`ลบสาขา "${name}" ของ ${chosen.grant.owner_name || chosen.grant.owner_email}?\nห้อง ผู้เช่า และบิลในสาขานี้จะหายจากแอปของลูกค้า เจ้าของหอจะได้รับแจ้งทาง LINE และกดคืนได้ภายใน ${SUPPORT_ROLLBACK_DAYS} วัน\n\nพิมพ์ชื่อสาขาเพื่อยืนยัน`);
        if (typed === null) return;
        if (typed.trim() !== name.trim()) { toast.error(ERRORS.confirm_name_mismatch); return; }
        setBusy('remove');
        try {
            await apiPost('support-access', {
                action: 'remove_property', owner_uid: chosen.grant.owner_uid, grant_id: chosen.grant.id,
                building_id: chosen.buildingId, request_id: crypto.randomUUID(), confirm_name: typed.trim(),
            });
            toast.success(`ลบสาขา "${name}" แล้ว`);
            setTarget('');
            await load();
        } catch (e) {
            toast.error(errText(e));
        } finally {
            setBusy(null);
        }
    };

    return (
        <section className="panel span-12" aria-label="เพิ่มข้อมูลให้ลูกค้า">
            <div className="panel-head">
                <h2 className="panel-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}><LifeBuoy size={16} /> เพิ่มข้อมูลให้ลูกค้า</h2>
                <button type="button" className="btn btn-outline" onClick={() => void load()} disabled={loading} aria-label="รีเฟรช">
                    <RefreshCw size={14} className={loading ? 'spin' : undefined} />
                </button>
            </div>
            <p style={muted}>ทำได้เฉพาะงานและที่พักที่เจ้าของให้สิทธิ์ไว้และยังไม่หมดอายุ ไฟล์อ่านในเบราว์เซอร์นี้เท่านั้น ไม่ส่งให้ AI</p>

            {branchGrants.length > 0 && (
                <fieldset style={{ border: '1px solid var(--color-gray-200)', borderRadius: 10, padding: '0.75rem', margin: '0 0 1rem', display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <legend style={{ fontSize: '0.8125rem', fontWeight: 700, padding: '0 4px', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <Building2 size={14} /> สร้างสาขาใหม่ให้ลูกค้า
                    </legend>
                    <select className="form-select" value={branchGrant} onChange={e => setBranchGrant(e.target.value)} aria-label="ลูกค้าที่จะสร้างสาขาให้">
                        <option value="">เลือกลูกค้า…</option>
                        {branchGrants.map(g => (
                            <option key={g.id} value={g.id}>
                                {g.owner_name || g.owner_email} (สร้างได้อีก {(g.max_new_properties ?? 0) - (g.properties_reserved ?? 0)} สาขา ถึง {when(g.expires_at_ms)})
                            </option>
                        ))}
                    </select>
                    {branchGrant && (
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: 8, fontSize: '0.75rem' }}>
                            <label style={{ display: 'flex', flexDirection: 'column', gap: 2, gridColumn: 'span 2' }}>ชื่อสาขา
                                <input className="form-input" value={branch.name} maxLength={80} onChange={e => setBranch(b => ({ ...b, name: e.target.value }))} />
                            </label>
                            <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>ประเภท
                                <select className="form-select" value={branch.building_type} onChange={e => setBranch(b => ({ ...b, building_type: e.target.value }))}>
                                    {SUPPORT_BUILDING_TYPES.map(t => <option key={t} value={t}>{BUILDING_TYPE_TH[t]}</option>)}
                                </select>
                            </label>
                            {([['room_rent', 'ค่าเช่าเริ่มต้น'], ['electricity_rate', 'ค่าไฟต่อหน่วย'], ['water_unit_rate', 'ค่าน้ำต่อหน่วย'], ['due_day', 'วันครบกำหนดชำระ (1-28)']] as const).map(([f, l]) => (
                                <label key={f} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>{l}
                                    <input className="form-input" inputMode="decimal" value={branch[f]} onChange={e => setBranch(b => ({ ...b, [f]: e.target.value }))} />
                                </label>
                            ))}
                            <div style={{ alignSelf: 'end' }}>
                                <button type="button" className="btn btn-primary" onClick={() => void createBranch()} disabled={!branch.name.trim() || busy !== null}>
                                    {busy === 'branch' && <Loader2 size={14} className="spin" />} สร้างสาขา
                                </button>
                            </div>
                        </div>
                    )}
                </fieldset>
            )}

            {loading ? <Loader2 size={18} className="spin" /> : options.length === 0 ? (
                <div style={muted}>ตอนนี้ยังไม่มีลูกค้าที่ให้สิทธิ์</div>
            ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                    <select className="form-select" value={target} onChange={e => { setTarget(e.target.value); resetPreview(); }}>
                        <option value="">เลือกลูกค้าและที่พัก…</option>
                        {options.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
                    </select>
                    {chosen?.grant.note && <div style={muted}>บันทึกจากเจ้าของ: {chosen.grant.note}</div>}
                    {chosen && (
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                            <span style={muted}>เจ้าของอนุญาต: {chosenScopes.map(sc => SUPPORT_SCOPE_TH[sc]).join(', ')}</span>
                            {(['import', 'edit'] as const).filter(m => chosenScopes.includes(m)).map(m => (
                                <button key={m} type="button" className={activeMode === m ? 'btn btn-primary' : 'btn btn-outline'} aria-pressed={activeMode === m}
                                    onClick={() => setMode(m)}>
                                    {m === 'import' ? 'นำเข้าจากไฟล์' : 'แก้ข้อมูลห้องและผู้เช่า'}
                                </button>
                            ))}
                            {chosenScopes.includes('remove_property') && (
                                <button type="button" className="btn btn-outline" style={{ color: 'var(--color-danger, #C62828)' }}
                                    onClick={() => void removeBranch()} disabled={busy !== null}>
                                    {busy === 'remove' ? <Loader2 size={14} className="spin" /> : null} ลบสาขานี้
                                </button>
                            )}
                        </div>
                    )}
                    {chosen && activeMode === 'edit' && chosenScopes.includes('edit') && (
                        <SupportEditRooms key={chosen.key} ownerUid={chosen.grant.owner_uid} grantId={chosen.grant.id} buildingId={chosen.buildingId} />
                    )}
                    {chosen && activeMode === 'import' && chosenScopes.includes('import') && (
                        <label className="btn btn-outline" style={{ alignSelf: 'flex-start', cursor: 'pointer' }}>
                            <Upload size={14} /> {fileName || 'เลือกไฟล์ .xlsx / .csv'}
                            <input type="file" accept=".xlsx,.csv,.txt" hidden onChange={e => { void pickFile(e.target.files?.[0]); e.target.value = ''; }} />
                        </label>
                    )}
                    {chosen && activeMode === 'import' && chosenScopes.includes('import') && rows && (
                        <>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 8 }}>
                                {rows[0].map((h, i) => (
                                    <label key={i} style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: '0.75rem' }}>
                                        <span style={{ fontWeight: 600 }}>{h || `คอลัมน์ ${i + 1}`}</span>
                                        <select className="form-select" value={mapping[i] ?? ''} onChange={e => setColumn(i, e.target.value as ImportField | '')}>
                                            <option value="">— ไม่ใช้ —</option>
                                            {IMPORT_FIELDS.map(f => <option key={f} value={f}>{IMPORT_FIELD_LABELS[f]}</option>)}
                                        </select>
                                    </label>
                                ))}
                            </div>
                            <div style={{ fontSize: '0.8125rem' }}>
                                พร้อมนำเข้า {parsed.records.length} ห้อง
                                {fileWings.length > 0 && ` · ตึก: ${fileWings.join(', ')}`}
                                {parsed.records.some(r => r.unit_category) && ` · หมวดหมู่: ${[...new Set(parsed.records.map(r => r.unit_category).filter((c): c is UnitCategory => !!c))].map(c => UNIT_CATEGORY_LABELS[c]).join(', ')}`}
                            </div>
                            {parsed.records.length > 0 && (
                                <div style={{ overflowX: 'auto' }}>
                                    <table aria-label="ตัวอย่างข้อมูลที่อ่านได้ 5 แถวแรก" style={{ fontSize: '0.75rem', borderCollapse: 'collapse', minWidth: 640 }}>
                                        <caption style={{ textAlign: 'left', ...muted }}>ตัวอย่าง 5 แถวแรก ตรวจว่าตัวเลขอยู่ถูกช่องก่อนนำเข้า</caption>
                                        <thead><tr>{['ห้อง', 'ตึก', 'หมวดหมู่', 'ชั้น', 'ค่าเช่า', 'มัดจำ', 'มิเตอร์ไฟ', 'มิเตอร์น้ำ', 'ผู้เช่า', 'วันเข้า'].map(h => <th key={h} style={{ textAlign: 'left', padding: '2px 6px' }}>{h}</th>)}</tr></thead>
                                        <tbody>
                                            {parsed.records.slice(0, 5).map(r => (
                                                <tr key={r.line}>
                                                    {[r.room_number, r.building_name, r.unit_category && UNIT_CATEGORY_LABELS[r.unit_category], r.floor, r.rent_amount, r.deposit_amount, r.current_meter_elec, r.current_meter_water, r.tenant?.full_name, r.tenant?.move_in_date]
                                                        .map((v, i) => <td key={i} style={{ padding: '2px 6px', borderTop: '1px solid var(--color-gray-200)' }}>{v ?? '–'}</td>)}
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                            {parsed.problems.length > 0 && (
                                <ul style={{ margin: 0, paddingLeft: '1.2rem', fontSize: '0.75rem', color: '#B45309' }}>
                                    {parsed.problems.slice(0, 20).map(p => <li key={`${p.line}-${p.message}`}>แถว {p.line}: {p.message}</li>)}
                                    {parsed.problems.length > 20 && <li>และอีก {parsed.problems.length - 20} แถว</li>}
                                </ul>
                            )}
                            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                                <button type="button" className="btn btn-outline" onClick={() => void send(true)} disabled={!parsed.records.length || busy !== null}>
                                    {busy === 'check' && <Loader2 size={14} className="spin" />} ตรวจก่อนนำเข้า
                                </button>
                                <button
                                    type="button" className="btn btn-primary" onClick={() => void send(false)}
                                    disabled={!summary || busy !== null}
                                    title={summary ? undefined : 'กดตรวจก่อนนำเข้าก่อน'}
                                >
                                    {busy === 'import' && <Loader2 size={14} className="spin" />} นำเข้าจริง
                                </button>
                            </div>
                            {summary && (
                                <div className="adm-alert" role="status" style={{ flexDirection: 'column', alignItems: 'flex-start' }}>
                                    <span>จะสร้างห้องใหม่ {summary.rooms_created} · แก้ห้องเดิม {summary.rooms_updated} · เพิ่มผู้เช่า {summary.tenants_created}</span>
                                    {summary.update.length > 0 && <span style={muted}>ห้องเดิมที่จะถูกแก้: {summary.update.slice(0, 30).join(', ')}{summary.update.length > 30 ? ' …' : ''}</span>}
                                    <span style={muted}>ระบบเก็บสำเนาข้อมูลเดิมไว้ก่อน และแจ้งเจ้าของทาง LINE</span>
                                </div>
                            )}
                        </>
                    )}
                </div>
            )}

            {imports.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: '1rem' }}>
                    <h3 className="adm-sec-title">การนำเข้าล่าสุด</h3>
                    {imports.map(j => (
                        <div key={j.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: '0.8125rem' }}>
                            <span>{when(j.created_at)} · {JOB_KIND_TH[j.kind ?? 'import']} · {j.building_name} · {j.status}</span>
                            {j.kind !== 'create_property' && j.kind !== 'remove_property' && <span style={muted}>ใหม่ {j.counts.rooms_created} · แก้ {j.counts.rooms_updated} · ผู้เช่า {j.counts.tenants_created}</span>}
                            {j.can_rollback && (
                                <button type="button" className="link-btn" onClick={() => void undo(j)} disabled={busy !== null} title={`คืนได้ภายใน ${SUPPORT_ROLLBACK_DAYS} วัน`}>
                                    {busy === 'u:' + j.id ? <Loader2 size={12} className="spin" /> : <RotateCcw size={12} />} {j.kind === 'create_property' ? 'ลบสาขา' : j.kind === 'remove_property' ? 'คืนสาขา' : 'คืนข้อมูลเดิม'}
                                </button>
                            )}
                        </div>
                    ))}
                </div>
            )}
        </section>
    );
}
