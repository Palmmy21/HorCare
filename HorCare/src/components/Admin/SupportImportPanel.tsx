// The HorCare admin's side of support access: import a customer's rooms and tenants from their spreadsheet, only
// for a property the owner has opened to the HorCare team, and only while that grant is live. The sheet is read
// and mapped here in the browser, with no AI, so the customer's data goes nowhere but their own HorCare account.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { LifeBuoy, Loader2, RefreshCw, RotateCcw, Upload } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiPost, ApiError } from '../../utils/api';
import { readSheet } from '../../utils/sheetReader';
import {
    IMPORT_FIELDS, IMPORT_FIELD_LABELS, guessMapping, toImportRecords,
    type ColumnMapping, type ImportField, type ImportProblem, type ImportRecord,
} from '../../shared/importMapping';
import { SUPPORT_ROLLBACK_DAYS, type SupportGrant, type SupportImportJob } from '../../shared/supportAccess';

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
    unauthenticated: 'กรุณาเข้าสู่ระบบใหม่',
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

    const options = useMemo(() => grants.flatMap(g => g.building_ids.map(bid => ({
        key: `${g.id}|${bid}`, grant: g, buildingId: bid,
        label: `${g.owner_name || g.owner_email} · ${g.building_names[bid] ?? bid} (ถึง ${when(g.expires_at_ms)})`,
    }))), [grants]);
    const chosen = options.find(o => o.key === target) ?? null;

    const parsed = useMemo<{ records: ImportRecord[]; problems: ImportProblem[] }>(
        () => (rows ? toImportRecords(rows, mapping) : { records: [], problems: [] }), [rows, mapping]);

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
        if (!window.confirm(`คืนข้อมูลเดิมของ ${j.building_name}? ห้องที่สร้างจะถูกลบ และค่าที่แก้จะกลับเป็นค่าเดิม`)) return;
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

    return (
        <section className="panel span-12" aria-label="นำเข้าข้อมูลให้ลูกค้า">
            <div className="panel-head">
                <h2 className="panel-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}><LifeBuoy size={16} /> นำเข้าข้อมูลให้ลูกค้า</h2>
                <button type="button" className="btn btn-outline" onClick={() => void load()} disabled={loading} aria-label="รีเฟรช">
                    <RefreshCw size={14} className={loading ? 'spin' : undefined} />
                </button>
            </div>
            <p style={muted}>ทำได้เฉพาะที่พักที่เจ้าของให้สิทธิ์ไว้และยังไม่หมดอายุ ไฟล์อ่านในเบราว์เซอร์นี้เท่านั้น ไม่ส่งให้ AI</p>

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
                        <label className="btn btn-outline" style={{ alignSelf: 'flex-start', cursor: 'pointer' }}>
                            <Upload size={14} /> {fileName || 'เลือกไฟล์ .xlsx / .csv'}
                            <input type="file" accept=".xlsx,.csv,.txt" hidden onChange={e => { void pickFile(e.target.files?.[0]); e.target.value = ''; }} />
                        </label>
                    )}
                    {chosen && rows && (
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
                                {parsed.records.some(r => r.building_name) && ' (คอลัมน์ตึก/อาคารจะไม่ถูกใช้ ทุกห้องเข้าที่พักที่เลือก)'}
                            </div>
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
                            <span>{when(j.created_at)} · {j.building_name} · {j.status}</span>
                            <span style={muted}>ใหม่ {j.counts.rooms_created} · แก้ {j.counts.rooms_updated} · ผู้เช่า {j.counts.tenants_created}</span>
                            {j.can_rollback && (
                                <button type="button" className="link-btn" onClick={() => void undo(j)} disabled={busy !== null} title={`คืนได้ภายใน ${SUPPORT_ROLLBACK_DAYS} วัน`}>
                                    {busy === 'u:' + j.id ? <Loader2 size={12} className="spin" /> : <RotateCcw size={12} />} คืนข้อมูลเดิม
                                </button>
                            )}
                        </div>
                    ))}
                </div>
            )}
        </section>
    );
}
