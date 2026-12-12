import { useCallback, useEffect, useState } from 'react';
import { Copy, Link2Off, Loader2, RefreshCw, Users } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { apiPost, ApiError } from '../../utils/api';
import PlanLockNote from '../Common/PlanLockNote';
import { DEFAULT_GROUP_ALERTS, GROUP_ALERT_TYPES, GROUP_HELP, groupAlertLabel, type GroupAlertType } from '../../shared/groupBot';

interface Group { id: string; name: string; kind: 'group' | 'room'; properties: '*' | string[]; alerts: GroupAlertType[]; linked_at: string }

/**
 * Settings → การเชื่อมต่อ: the HorCare bot in the team's own LINE group (api/_line-groups.ts). Invite the team OA into the
 * group, type a one-time code there, then pick what the group is told. Owner only: a group sees money and every room.
 */
export default function LineGroupSection({ ownerUid, canSendLine = true, onUpgrade }: {
    ownerUid?: string;
    /** a paid plan or a running trial: linking a group and its alerts are refused on the free plan (api/_plan-gate.ts) */
    canSendLine?: boolean;
    onUpgrade?: () => void;
}) {
    const [groups, setGroups] = useState<Group[] | null>(null);
    const [properties, setProperties] = useState<{ id: string; name: string }[]>([]);
    const [hidden, setHidden] = useState(false);
    const [code, setCode] = useState<{ code: string; expires_at: number } | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const oaId = import.meta.env.VITE_LINE_STAFF_OA_ID as string | undefined;

    const load = useCallback(async () => {
        if (!ownerUid) return;
        try {
            const r = await apiPost<{ groups: Group[]; properties: { id: string; name: string }[] }>('line-groups', { action: 'list', owner_uid: ownerUid });
            setGroups(r.groups);
            setProperties(r.properties ?? []);
        }
        catch (e) { if ((e as ApiError).code === 'forbidden') setHidden(true); else setGroups([]); }
    }, [ownerUid]);
    useEffect(() => { void load(); }, [load]);

    if (!ownerUid || hidden) return null;

    const issue = async () => {
        setBusy('code');
        try { setCode(await apiPost<{ code: string; expires_at: number }>('line-groups', { action: 'code', owner_uid: ownerUid })); }
        catch (e) { toast.error(`สร้างรหัสไม่สำเร็จ: ${(e as Error).message}`); }
        finally { setBusy(null); }
    };
    const update = async (g: Group, patch: Partial<Pick<Group, 'alerts' | 'properties'>>) => {
        setGroups(list => list?.map(x => (x.id === g.id ? { ...x, ...patch } : x)) ?? null);
        try { await apiPost('line-groups', { action: 'update', owner_uid: ownerUid, group_id: g.id, ...patch }); }
        catch (e) { toast.error(`บันทึกไม่สำเร็จ: ${(e as Error).message}`); await load(); }
    };
    const unlink = async (g: Group) => {
        if (!confirm(`เลิกเชื่อมกลุ่ม "${g.name}"? บอทจะออกจากกลุ่ม และกลุ่มจะไม่ได้รับแจ้งเตือนอีก`)) return;
        setBusy(g.id);
        try { await apiPost('line-groups', { action: 'unlink', owner_uid: ownerUid, group_id: g.id }); toast.success('เลิกเชื่อมแล้ว'); await load(); }
        catch (e) { toast.error(`ไม่สำเร็จ: ${(e as Error).message}`); }
        finally { setBusy(null); }
    };
    const copy = async (t: string) => { try { await navigator.clipboard.writeText(t); toast.success('คัดลอกแล้ว พิมพ์ (วาง) ในกลุ่ม LINE ได้เลย'); } catch { toast.error('คัดลอกไม่สำเร็จ'); } };

    const addFriend = oaId ? `https://line.me/R/ti/p/${encodeURIComponent(oaId)}` : null;
    const minutesLeft = code ? Math.max(0, Math.ceil((code.expires_at - Date.now()) / 60000)) : 0;
    const toggleAlert = (g: Group, t: GroupAlertType) => update(g, { alerts: g.alerts.includes(t) ? g.alerts.filter(a => a !== t) : [...g.alerts, t] });
    const toggleProperty = (g: Group, id: string) => {
        const now = g.properties === '*' ? properties.map(p => p.id) : g.properties;
        const next = now.includes(id) ? now.filter(x => x !== id) : [...now, id];
        if (next.length === 0) { toast.error('ต้องเลือกอย่างน้อย 1 ที่'); return; }
        void update(g, { properties: next.length === properties.length ? '*' : next });
    };

    return (
        <div className="settings-section">
            <h3 className="settings-title">
                <Users size={20} color="#06C755" />
                บอทในกลุ่ม LINE ทีมงาน
                {!!groups?.length && <span className="badge badge-success" style={{ marginLeft: 'auto' }}>{groups.length} กลุ่ม</span>}
            </h3>
            <p className="form-hint" style={{ marginBottom: '1rem' }}>
                เชิญบอท HorCare เข้ากลุ่ม LINE ของทีม (เจ้าของ แอดมิน ช่าง แม่บ้าน) ทั้งทีมเห็นสลิปเข้า งานแจ้งซ่อม และผู้เช่าขอความช่วยเหลือพร้อมกัน
                และพิมพ์ <strong>ยอดวันนี้</strong> <strong>ค้างชำระ</strong> <strong>ห้องว่าง</strong> <strong>งานซ่อม</strong> ในกลุ่มเพื่อดูสรุปได้ บอทไม่ตอบแชทปกติของกลุ่ม
            </p>

            {!canSendLine && (
                <PlanLockNote onUpgrade={onUpgrade}>
                    บอทในกลุ่ม LINE ใช้ได้ในแพ็กเกจที่ชำระเงินหรือช่วงทดลองใช้
                    {groups?.length ? ' กลุ่มที่เชื่อมไว้ยังตอบคำสั่งได้ แต่จะไม่ได้รับแจ้งเตือนจนกว่าจะต่ออายุแพ็กเกจ' : ''}
                </PlanLockNote>
            )}

            <ol className="owner-line-steps">
                <li>{addFriend ? <>เพิ่มเพื่อน <a href={addFriend} target="_blank" rel="noopener noreferrer">LINE ทีมงาน HorCare</a></> : 'เพิ่มเพื่อน LINE OA ทีมงานของ HorCare'}</li>
                <li>ในกลุ่ม LINE ของทีม กด ☰ → เชิญ → เลือก <strong>HorCare</strong> (บอทจะทักทายในกลุ่ม)</li>
                <li>กด “สร้างรหัสเชื่อมกลุ่ม” ด้านล่าง แล้วพิมพ์รหัส HCG-… ในกลุ่มนั้น</li>
            </ol>

            {code && (
                <div className="lg-code">
                    <span className="mono">{code.code}</span>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => void copy(code.code)}><Copy size={14} aria-hidden /> คัดลอก</button>
                    <span className="form-hint">ใช้ได้อีก {minutesLeft} นาที ครั้งเดียว</span>
                </div>
            )}

            <div className="listing-actions">
                <button type="button" className="btn btn-primary" disabled={busy === 'code' || !canSendLine} onClick={() => void issue()}>
                    {busy === 'code' && <Loader2 size={16} className="pp-spin" aria-hidden />} สร้างรหัสเชื่อมกลุ่ม
                </button>
                <button type="button" className="btn btn-ghost" onClick={() => void load()}><RefreshCw size={16} aria-hidden /> โหลดรายชื่อกลุ่มใหม่</button>
            </div>

            {groups === null ? <Loader2 size={18} className="pp-spin" aria-label="กำลังโหลด" /> : groups.length > 0 && (
                <ul className="lg-list">
                    {groups.map(g => (
                        <li key={g.id} className="lg-item">
                            <div className="lg-head">
                                <strong>{g.name}</strong>
                                <button type="button" className="btn btn-ghost btn-sm" disabled={busy === g.id} onClick={() => void unlink(g)}><Link2Off size={14} aria-hidden /> เลิกเชื่อม</button>
                            </div>
                            <div className="lg-label">แจ้งเตือนเข้ากลุ่มนี้</div>
                            <div className="lg-chips">
                                {GROUP_ALERT_TYPES.map(t => (
                                    <label key={t} className={`lg-chip${g.alerts.includes(t) ? ' is-on' : ''}`}>
                                        <input type="checkbox" checked={g.alerts.includes(t)} onChange={() => void toggleAlert(g, t)} />
                                        {groupAlertLabel(t)}
                                    </label>
                                ))}
                            </div>
                            {properties.length > 1 && (
                                <>
                                    <div className="lg-label">ที่พักที่กลุ่มนี้ดูแล</div>
                                    <div className="lg-chips">
                                        {properties.map(p => {
                                            const on = g.properties === '*' || g.properties.includes(p.id);
                                            return (
                                                <label key={p.id} className={`lg-chip${on ? ' is-on' : ''}`}>
                                                    <input type="checkbox" checked={on} onChange={() => toggleProperty(g, p.id)} />
                                                    {p.name}
                                                </label>
                                            );
                                        })}
                                    </div>
                                </>
                            )}
                        </li>
                    ))}
                </ul>
            )}

            <p className="form-hint">
                ข้อความแจ้งเตือนที่บอทส่งเข้ากลุ่มนับโควตาข้อความ LINE ตามจำนวนสมาชิกในกลุ่ม จึงเปิดเฉพาะเรื่องที่ทีมต้องรู้ทันที
                (ค่าเริ่มต้น: {DEFAULT_GROUP_ALERTS.map(groupAlertLabel).join(', ')}) การตอบคำสั่งในกลุ่มไม่นับโควตา
                ทุกคนในกลุ่มจะเห็นยอดเงินและเลขห้อง ควรใช้กับกลุ่มทีมงานเท่านั้น ไม่ใช่กลุ่มผู้เช่า
            </p>
            <details className="owner-line-help">
                <summary>คำสั่งในกลุ่มทั้งหมด</summary>
                <pre>{GROUP_HELP}</pre>
            </details>
        </div>
    );
}
