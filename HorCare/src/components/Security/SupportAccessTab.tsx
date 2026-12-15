// The owner's side of HorCare support access: let the HorCare team import rooms and tenants for chosen
// properties for a short time, see what they did, take the access back, and undo an import.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { LifeBuoy, Loader2, RotateCcw, ShieldOff, RefreshCw } from 'lucide-react';
import toast from 'react-hot-toast';
import type { Building } from '../../types';
import { apiPost, ApiError } from '../../utils/api';
import {
    grantScopes, SUPPORT_GRANT_HOURS, SUPPORT_GRANT_HOURS_TH, SUPPORT_MAX_NEW_PROPERTIES, SUPPORT_POLICY_TH, SUPPORT_POLICY_VERSION,
    SUPPORT_ROLLBACK_DAYS, SUPPORT_SCOPE_TH, SUPPORT_SCOPES, type SupportGrant, type SupportGrantHours, type SupportImportJob,
    type SupportScope,
} from '../../shared/supportAccess';

type Job = SupportImportJob & { can_rollback: boolean };

const ERRORS: Record<string, string> = {
    owner_only: 'เฉพาะเจ้าของบัญชีเท่านั้นที่ให้หรือยกเลิกสิทธิ์นี้ได้',
    policy_not_accepted: 'กรุณาอ่านและยอมรับเงื่อนไขก่อน',
    invalid_properties: 'กรุณาเลือกที่พักอย่างน้อย 1 แห่ง',
    property_not_found: 'ไม่พบที่พักที่เลือก',
    rooms_in_use: 'คืนข้อมูลไม่ได้ เพราะห้องที่นำเข้ามีผู้เช่าผูก LINE หรือมีบิลแล้ว',
    property_not_empty: 'ลบสาขานี้ไม่ได้ เพราะมีห้องหรือบิลแล้ว (คืนข้อมูลการนำเข้าก่อน หรือลบสาขาเองที่เมนูสาขา)',
    invalid_scopes: 'กรุณาเลือกงานที่อนุญาตอย่างน้อย 1 อย่าง',
    invalid_new_properties: 'กรุณาเลือกจำนวนสาขาใหม่ที่อนุญาต',
    not_found: 'ไม่พบรายการนี้',
    forbidden: 'คุณไม่มีสิทธิ์ทำรายการนี้',
    unauthenticated: 'กรุณาเข้าสู่ระบบใหม่',
};
const errText = (e: unknown) => {
    const err = e as ApiError;
    if (err?.code === 'rooms_in_use' && Array.isArray(err.data?.rooms)) return `${ERRORS.rooms_in_use} (ห้อง ${(err.data.rooms as string[]).join(', ')})`;
    return ERRORS[err?.code] ?? err?.message ?? 'ดำเนินการไม่สำเร็จ';
};

const when = (v: string | number) => new Date(v).toLocaleString('th-TH', { day: 'numeric', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' });
const card: React.CSSProperties = { border: '1px solid var(--color-gray-200, #DCE5EF)', borderRadius: 12, padding: '0.75rem', background: 'var(--color-white, #fff)', display: 'flex', flexDirection: 'column', gap: 6 };
const muted: React.CSSProperties = { fontSize: '0.75rem', color: 'var(--color-gray-500)' };

const GRANT_STATUS_TH: Record<SupportGrant['status'], string> = { active: 'ใช้งานอยู่', used: 'ใช้แล้ว', revoked: 'ยกเลิกแล้ว', expired: 'หมดอายุ' };
const JOB_KIND_TH: Record<NonNullable<SupportImportJob['kind']>, string> = { import: 'นำเข้าไฟล์', edit: 'แก้ข้อมูล', create_property: 'สร้างสาขาใหม่', remove_property: 'ลบสาขา' };
const JOB_STATUS_TH: Record<SupportImportJob['status'], string> = {
    running: 'กำลังทำ', completed: 'เสร็จแล้ว', stopped: 'หยุดกลางทาง', failed: 'ไม่สำเร็จ', rolling_back: 'กำลังคืนข้อมูล', rolled_back: 'คืนข้อมูลเดิมแล้ว',
};

export default function SupportAccessTab({ ownerUid, buildings }: { ownerUid: string; buildings: Building[] }) {
    const [grants, setGrants] = useState<SupportGrant[]>([]);
    const [imports, setImports] = useState<Job[]>([]);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState<string | null>(null);
    const [picked, setPicked] = useState<string[]>([]);
    const [hours, setHours] = useState<SupportGrantHours>(24);
    const [singleUse, setSingleUse] = useState(true);
    const [scopes, setScopes] = useState<SupportScope[]>(['import']);
    const [newProps, setNewProps] = useState(1);
    const [note, setNote] = useState('');
    const [accepted, setAccepted] = useState(false);
    const nameOf = useMemo(() => new Map(buildings.map(b => [b.id, b.name])), [buildings]);

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const r = await apiPost<{ grants: SupportGrant[]; imports: Job[] }>('support-access', { action: 'owner_list', owner_uid: ownerUid });
            setGrants(r.grants);
            setImports(r.imports);
        } catch (e) {
            toast.error(errText(e));
        } finally {
            setLoading(false);
        }
    }, [ownerUid]);
    useEffect(() => { void load(); }, [load]);

    const run = async (key: string, body: Record<string, unknown>, ok: string) => {
        setBusy(key);
        try {
            await apiPost('support-access', { owner_uid: ownerUid, ...body });
            toast.success(ok);
            await load();
            return true;
        } catch (e) {
            toast.error(errText(e));
            return false;
        } finally {
            setBusy(null);
        }
    };

    const wantsNew = scopes.includes('create_property');
    const canGive = accepted && scopes.length > 0 && (picked.length > 0 || wantsNew);
    const give = async () => {
        if (!canGive) return;
        const done = await run('grant', {
            action: 'grant', building_ids: picked, hours, single_use: singleUse, note, scopes,
            ...(wantsNew ? { max_new_properties: newProps } : {}),
            accepted_policy: true, policy_version: SUPPORT_POLICY_VERSION,
        }, 'ให้สิทธิ์ทีมงาน HorCare แล้ว');
        if (done) { setPicked([]); setAccepted(false); setNote(''); setScopes(['import']); }
    };
    const revoke = (g: SupportGrant) => {
        if (!window.confirm('ยกเลิกสิทธิ์ทีมงาน HorCare ตอนนี้เลย?\nถ้ากำลังนำเข้าอยู่ ระบบจะหยุดทันที')) return;
        void run('r:' + g.id, { action: 'revoke', grant_id: g.id }, 'ยกเลิกสิทธิ์แล้ว');
    };
    const undo = (j: Job) => {
        const ask = j.kind === 'create_property'
            ? `ลบสาขา "${j.building_name}" ที่ทีมงานสร้าง?\nลบได้เฉพาะตอนที่สาขายังไม่มีห้อง`
            : j.kind === 'remove_property'
            ? `คืนสาขา "${j.building_name}" ที่ทีมงานลบ พร้อมห้องและผู้เช่าเดิม?`
            : `คืนข้อมูลเดิมของ ${j.building_name}?\nห้องที่ทีมงานสร้างจะถูกลบ และค่าที่ถูกแก้จะกลับเป็นค่าเดิม (การแก้ไขอื่นของคุณหลังจากนั้นจะยังอยู่)`;
        if (!window.confirm(ask)) return;
        void run('u:' + j.id, { action: 'rollback', import_id: j.id }, 'คืนข้อมูลเดิมแล้ว');
    };

    const active = grants.filter(g => g.status === 'active');

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            <section className="card" style={{ padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
                    <LifeBuoy size={18} /> ให้ทีมงาน HorCare ช่วยตั้งค่าและเพิ่มข้อมูลให้
                </div>
                <ul style={{ margin: 0, paddingLeft: '1.2rem', fontSize: '0.8125rem', color: 'var(--color-gray-700)', display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {SUPPORT_POLICY_TH.map(t => <li key={t}>{t}</li>)}
                </ul>
                <fieldset style={{ border: 'none', padding: 0, margin: 0, display: 'flex', flexWrap: 'wrap', gap: '0.5rem 1rem', alignItems: 'center' }}>
                    <legend style={{ fontSize: '0.8125rem', fontWeight: 600, marginBottom: 4 }}>งานที่อนุญาต</legend>
                    {SUPPORT_SCOPES.map(sc => (
                        <label key={sc} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.8125rem' }}>
                            <input
                                type="checkbox" checked={scopes.includes(sc)}
                                onChange={e => setScopes(p => e.target.checked ? [...p, sc] : p.filter(x => x !== sc))}
                            />
                            {SUPPORT_SCOPE_TH[sc]}
                        </label>
                    ))}
                    {wantsNew && (
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.8125rem' }}>
                            ไม่เกิน
                            <select className="form-select" value={newProps} onChange={e => setNewProps(Number(e.target.value))}>
                                {Array.from({ length: SUPPORT_MAX_NEW_PROPERTIES }, (_, i) => i + 1).map(n => <option key={n} value={n}>{n}</option>)}
                            </select>
                            สาขา
                        </label>
                    )}
                </fieldset>
                <fieldset style={{ border: 'none', padding: 0, margin: 0, display: 'flex', flexWrap: 'wrap', gap: '0.5rem 1rem' }}>
                    <legend style={{ fontSize: '0.8125rem', fontWeight: 600, marginBottom: 4 }}>
                        ที่พักที่อนุญาต{wantsNew ? ' (ไม่เลือกก็ได้ ถ้าให้สร้างสาขาใหม่อย่างเดียว)' : ''}
                    </legend>
                    {buildings.map(b => (
                        <label key={b.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.8125rem' }}>
                            <input
                                type="checkbox" checked={picked.includes(b.id)}
                                onChange={e => setPicked(p => e.target.checked ? [...p, b.id] : p.filter(x => x !== b.id))}
                            />
                            {b.name}
                        </label>
                    ))}
                </fieldset>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center', fontSize: '0.8125rem' }}>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        ระยะเวลา
                        <select className="form-select" value={hours} onChange={e => setHours(Number(e.target.value) as SupportGrantHours)}>
                            {SUPPORT_GRANT_HOURS.map(h => <option key={h} value={h}>{SUPPORT_GRANT_HOURS_TH[h]}</option>)}
                        </select>
                    </label>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <input type="checkbox" checked={singleUse} onChange={e => setSingleUse(e.target.checked)} />
                        ปิดสิทธิ์เองหลังนำเข้าไฟล์เสร็จ 1 ครั้ง
                    </label>
                </div>
                <input
                    className="form-input" placeholder="บันทึกถึงทีมงาน (ไม่บังคับ) เช่น ใช้ไฟล์ที่ส่งทาง LINE วันนี้"
                    value={note} maxLength={200} onChange={e => setNote(e.target.value)}
                />
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.8125rem' }}>
                    <input type="checkbox" checked={accepted} onChange={e => setAccepted(e.target.checked)} />
                    ฉันอ่านเงื่อนไขข้างบนแล้ว และยินยอมให้ทีมงาน HorCare ทำงานที่เลือกไว้ตามนี้
                </label>
                <div>
                    <button type="button" className="btn btn-primary" onClick={give} disabled={!canGive || busy === 'grant'}>
                        {busy === 'grant' && <Loader2 size={14} className="spin" />} ให้สิทธิ์ {SUPPORT_GRANT_HOURS_TH[hours]}
                    </button>
                </div>
            </section>

            <section style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <h3 style={{ margin: 0, fontSize: '0.95rem' }}>สิทธิ์ที่ให้ไว้</h3>
                    <button type="button" className="btn btn-outline" onClick={() => void load()} disabled={loading} aria-label="รีเฟรช" style={{ marginLeft: 'auto' }}>
                        <RefreshCw size={14} className={loading ? 'spin' : undefined} />
                    </button>
                </div>
                {loading ? <Loader2 size={18} className="spin" /> : grants.length === 0 ? (
                    <div style={muted}>ยังไม่เคยให้สิทธิ์ทีมงาน HorCare</div>
                ) : grants.map(g => (
                    <div key={g.id} style={card}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: '0.8125rem' }}>
                            <strong>{g.building_ids.map(id => g.building_names[id] ?? nameOf.get(id) ?? id).join(', ')}</strong>
                            <span style={{ background: 'var(--color-gray-100)', borderRadius: 6, padding: '0.1rem 0.45rem', fontWeight: 700, fontSize: '0.72rem' }}>
                                {GRANT_STATUS_TH[g.status]}
                            </span>
                            {g.status === 'active' && (
                                <button type="button" className="btn btn-outline" style={{ marginLeft: 'auto' }} onClick={() => revoke(g)} disabled={busy === 'r:' + g.id}>
                                    {busy === 'r:' + g.id ? <Loader2 size={14} className="spin" /> : <ShieldOff size={14} />} ยกเลิกสิทธิ์
                                </button>
                            )}
                        </div>
                        <div style={muted}>งาน: {grantScopes(g).map(sc => SUPPORT_SCOPE_TH[sc]).join(', ')}
                            {g.max_new_properties ? ` (สร้างแล้ว ${g.created_property_ids?.length ?? 0}/${g.max_new_properties} สาขา)` : ''}</div>
                        <div style={muted}>
                            ให้เมื่อ {when(g.created_at)} · {g.status === 'active' ? `หมดอายุ ${when(g.expires_at_ms)}` : `ใช้ได้ถึง ${when(g.expires_at_ms)}`}
                            {g.single_use ? ' · ใช้ได้ 1 ครั้ง' : ''} · นำเข้าแล้ว {g.imports_done} ครั้ง
                        </div>
                    </div>
                ))}
                {active.length > 0 && <div style={muted}>ทีมงานจะเห็นเฉพาะที่พักในสิทธิ์ที่ใช้งานอยู่</div>}
            </section>

            <section style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <h3 style={{ margin: 0, fontSize: '0.95rem' }}>สิ่งที่ทีมงานทำให้</h3>
                {!loading && imports.length === 0 ? (
                    <div style={muted}>ยังไม่มีการนำเข้า</div>
                ) : imports.map(j => (
                    <div key={j.id} style={card}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: '0.8125rem' }}>
                            <strong>{j.building_name}</strong>
                            <span style={{ background: 'var(--color-gray-100)', borderRadius: 6, padding: '0.1rem 0.45rem', fontWeight: 700, fontSize: '0.72rem' }}>
                                {JOB_STATUS_TH[j.status]}
                            </span>
                            {j.can_rollback && (
                                <button type="button" className="btn btn-outline" style={{ marginLeft: 'auto' }} onClick={() => undo(j)} disabled={busy === 'u:' + j.id}>
                                    {busy === 'u:' + j.id ? <Loader2 size={14} className="spin" /> : <RotateCcw size={14} />} {j.kind === 'create_property' ? 'ลบสาขานี้' : j.kind === 'remove_property' ? 'คืนสาขานี้' : 'คืนข้อมูลเดิม'}
                                </button>
                            )}
                        </div>
                        <div style={muted}>
                            {when(j.created_at)} · {JOB_KIND_TH[j.kind ?? 'import']}
                            {j.kind === 'create_property' ? '' : ` · ห้องใหม่ ${j.counts.rooms_created} · แก้ห้องเดิม ${j.counts.rooms_updated} · ผู้เช่า ${j.counts.tenants_created}`}
                            {j.file_name ? ` · ไฟล์ ${j.file_name}` : ''}
                        </div>
                        {j.can_rollback && <div style={muted}>คืนข้อมูลเดิมได้ภายใน {SUPPORT_ROLLBACK_DAYS} วันหลังนำเข้า</div>}
                        {j.error && <div style={{ ...muted, color: '#DC2626' }}>{j.error}</div>}
                    </div>
                ))}
            </section>
        </div>
    );
}
