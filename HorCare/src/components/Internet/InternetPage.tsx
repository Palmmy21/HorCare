import { useEffect, useState } from 'react';
import { BookOpenText, Copy, ExternalLink, Info, MapPin, Pencil, Plus, Router as RouterIcon, Trash2, X } from 'lucide-react';
import { doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { toast } from 'react-hot-toast';
import { db } from '../../firebase/config';
import { useRouters } from '../../hooks/useRouters';
import {
    EMPTY_ROUTER_FORM, parseRouterForm, ROUTER_ERRORS, ROUTER_FIND_IP, ROUTER_LIMITS, ROUTER_NO_PASSWORD, ROUTER_NOTICES,
    ROUTER_TROUBLESHOOTING, ROUTER_WIFI_FIRST, routerHref, routerUrl,
    type RouterDevice, type RouterFields, type RouterForm, type RouterFormErrors, type RouterProtocol,
} from '../../shared/routers';
import './InternetPage.css';

interface Props {
    /** Whose data: the organisation's owner. */
    ownerUid: string;
    /** Who is looking: the notice is remembered per person. */
    userUid: string;
    /** null when the property could not be found: nothing can be saved then. */
    buildingId: string | null;
    buildingName?: string;
    /** Only the owner adds, edits and deletes; an assistant looks and opens. */
    canEdit: boolean;
    noticeAccepted: boolean;
    onOpenManual: () => void;
}

type Open =
    | { kind: 'add' }
    | { kind: 'edit'; router: RouterDevice }
    | { kind: 'delete'; router: RouterDevice }
    | { kind: 'first-open'; router: RouterDevice }
    | { kind: 'notice' }
    | { kind: 'help' };

const saveError = (err: unknown) => (err as { code?: string }).code === 'permission-denied'
    ? 'บันทึกไม่ได้ บัญชีนี้ไม่มีสิทธิ์ หรือแพ็กเกจหมดอายุ'
    : `ทำรายการไม่สำเร็จ: ${(err as Error).message}`;

/**
 * อินเทอร์เน็ต: the property's routers and a button that opens each one's own settings page. The page only holds links:
 * it never calls a router itself and cannot tell whether the person is on its Wi-Fi, so it shows no connection status.
 */
export default function InternetPage({ ownerUid, userUid, buildingId, buildingName, canEdit, noticeAccepted, onOpenManual }: Props) {
    const { routers, loading, error, addRouter, updateRouter, deleteRouter } = useRouters(ownerUid, buildingId, userUid);
    const [open, setOpen] = useState<Open | null>(null);
    const [acceptedNow, setAcceptedNow] = useState(false);
    const accepted = noticeAccepted || acceptedNow;
    const close = () => setOpen(null);

    const accept = () => {
        setAcceptedNow(true);
        // kept on the person, not the router; if it cannot be saved the notice simply shows again next time
        updateDoc(doc(db, 'users', userUid), { router_notice_accepted_at: serverTimestamp() })
            .catch(err => console.warn('[routers] notice not saved:', err?.code ?? err));
        // let the browser follow the link before the dialog that holds it goes away
        setTimeout(close, 0);
    };

    const copyIp = async (ip: string) => {
        try { await navigator.clipboard.writeText(ip); toast.success(`คัดลอก ${ip} แล้ว`); } catch { toast.error('คัดลอกไม่สำเร็จ'); }
    };

    const addButton = canEdit && (
        <button type="button" className="btn btn-primary" onClick={() => setOpen({ kind: 'add' })}><Plus size={16} aria-hidden /> เพิ่มเราเตอร์</button>
    );

    return (
        <div className="rt-page">
            <div className="page-header">
                <h1 className="page-title rt-title"><RouterIcon size={28} aria-hidden /> อินเทอร์เน็ต</h1>
                <p className="page-subtitle">เปิดหน้าตั้งค่าเราเตอร์{buildingName ? `ของ ${buildingName}` : ''} เพื่อตัดเน็ต เปลี่ยนรหัส WiFi หรือดูเครื่องที่ต่ออยู่</p>
            </div>

            <div className="rt-toolbar">
                <div className="rt-links">
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen({ kind: 'notice' })}><Info size={16} aria-hidden /> ข้อจำกัด</button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenManual}><BookOpenText size={16} aria-hidden /> วิธีใช้</button>
                </div>
                {routers.length > 0 && addButton}
            </div>

            {loading ? (
                <div className="rt-empty"><div className="loading-spinner" /></div>
            ) : error ? (
                <div className="card rt-empty" role="alert"><p>{error}</p></div>
            ) : routers.length === 0 ? (
                <div className="card rt-empty">
                    <RouterIcon size={32} aria-hidden />
                    <p>{canEdit ? 'ยังไม่มีเราเตอร์ ต่อ WiFi ของเราเตอร์ตัวที่จะเพิ่ม แล้วใส่ IP ครั้งเดียว ครั้งต่อไปกดปุ่มได้เลย' : 'ยังไม่มีเราเตอร์ เจ้าของเป็นผู้เพิ่มเราเตอร์'}</p>
                    {addButton}
                </div>
            ) : (
                <ul className="rt-list">
                    {routers.map(r => {
                        const href = routerHref(r, navigator.userAgent);
                        return (
                            <li key={r.id} className="card rt-card">
                                <div className="rt-card-head">
                                    <h2 className="rt-name">{r.name}</h2>
                                    {canEdit && (
                                        <div className="rt-card-actions">
                                            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen({ kind: 'edit', router: r })} aria-label={`แก้ไข ${r.name}`}><Pencil size={16} /></button>
                                            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen({ kind: 'delete', router: r })} aria-label={`ลบ ${r.name}`}><Trash2 size={16} /></button>
                                        </div>
                                    )}
                                </div>
                                {r.location && <p className="rt-meta"><MapPin size={14} aria-hidden /> {r.location}</p>}
                                <div className="rt-ip">
                                    <span>{(routerUrl(r) ?? r.ip_address).replace(/\/$/, '')}</span>
                                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copyIp(r.ip_address)} aria-label={`คัดลอก IP ของ ${r.name}`}><Copy size={15} aria-hidden /> คัดลอก IP</button>
                                </div>
                                {(r.brand_model || r.isp) && <p className="rt-meta">{[r.brand_model, r.isp].filter(Boolean).join(' · ')}</p>}
                                {r.note && <p className="rt-meta rt-note">{r.note}</p>}
                                <div className="rt-open">
                                    {!href ? <p className="form-error">{ROUTER_ERRORS.ip_format}</p>
                                        : accepted ? <a className="btn btn-primary" href={href} target="_blank" rel="noopener noreferrer"><ExternalLink size={16} aria-hidden /> เข้าเราเตอร์</a>
                                            : <button type="button" className="btn btn-primary" onClick={() => setOpen({ kind: 'first-open', router: r })}><ExternalLink size={16} aria-hidden /> เข้าเราเตอร์</button>}
                                    <button type="button" className="btn btn-ghost btn-sm rt-help" onClick={() => setOpen({ kind: 'help' })}>เปิดไม่ได้?</button>
                                </div>
                                <p className="rt-wifi">{ROUTER_WIFI_FIRST}</p>
                            </li>
                        );
                    })}
                </ul>
            )}

            {(open?.kind === 'add' || open?.kind === 'edit') && (
                <RouterDialog
                    router={open.kind === 'edit' ? open.router : null}
                    buildingId={buildingId}
                    onClose={close}
                    onSave={async fields => {
                        if (open.kind === 'edit') await updateRouter(open.router, fields); else await addRouter(fields);
                        toast.success(`บันทึก ${fields.name} แล้ว`);
                        close();
                    }}
                />
            )}
            {open?.kind === 'delete' && <DeleteDialog router={open.router} onClose={close} onDelete={deleteRouter} />}
            {(open?.kind === 'first-open' || open?.kind === 'notice') && (
                <Dialog title={open.kind === 'notice' ? 'ข้อจำกัดที่ควรรู้' : 'อ่านก่อนเข้าเราเตอร์'} onClose={close}
                    footer={open.kind === 'notice'
                        ? <button type="button" className="btn btn-primary" onClick={close}>ปิด</button>
                        : <>
                            <button type="button" className="btn btn-secondary" onClick={close}>ยกเลิก</button>
                            <a className="btn btn-primary" href={routerHref(open.router, navigator.userAgent) ?? undefined} target="_blank" rel="noopener noreferrer" onClick={accept}>เข้าใจแล้ว เปิดเลย</a>
                        </>}>
                    <ul className="rt-points">{ROUTER_NOTICES.map(n => <li key={n}>{n}</li>)}</ul>
                </Dialog>
            )}
            {open?.kind === 'help' && (
                <Dialog title="เปิดหน้าเราเตอร์ไม่ได้" onClose={close} footer={<button type="button" className="btn btn-primary" onClick={close}>ปิด</button>}>
                    <ol className="rt-points">{ROUTER_TROUBLESHOOTING.map(t => <li key={t}>{t}</li>)}</ol>
                </Dialog>
            )}
        </div>
    );
}

function Dialog({ title, onClose, children, footer }: { title: string; onClose: () => void; children: React.ReactNode; footer: React.ReactNode }) {
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);
    return (
        <div className="modal-overlay" onClick={onClose}>
            <div className="modal" role="dialog" aria-modal="true" aria-label={title} onClick={e => e.stopPropagation()}>
                <div className="modal-header rt-dialog-head">
                    <h2 className="modal-title">{title}</h2>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="ปิด"><X size={18} /></button>
                </div>
                <div className="modal-body">{children}</div>
                <div className="modal-footer">{footer}</div>
            </div>
        </div>
    );
}

function DeleteDialog({ router, onClose, onDelete }: { router: RouterDevice; onClose: () => void; onDelete: (r: RouterDevice) => Promise<void> }) {
    const [busy, setBusy] = useState(false);
    const remove = async () => {
        setBusy(true);
        try {
            await onDelete(router);
            toast.success(`ลบ ${router.name} แล้ว`);
            onClose();
        } catch (err) {
            toast.error(saveError(err));
            setBusy(false);
        }
    };
    return (
        <Dialog title={`ลบ ${router.name}?`} onClose={onClose} footer={<>
            <button type="button" className="btn btn-secondary" onClick={onClose}>ยกเลิก</button>
            <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void remove()}>ลบเราเตอร์</button>
        </>}>
            <p className="rt-text">ลบเฉพาะข้อมูลที่บันทึกไว้ใน HorCare ({router.ip_address}) เราเตอร์และ WiFi ยังใช้งานได้ตามเดิม</p>
        </Dialog>
    );
}

function RouterDialog({ router, buildingId, onClose, onSave }: {
    router: RouterDevice | null; buildingId: string | null; onClose: () => void; onSave: (fields: RouterFields) => Promise<void>;
}) {
    const [f, setF] = useState<RouterForm>(() => router ? {
        name: router.name, ip_address: router.ip_address, protocol: router.protocol, port: router.port === undefined ? '' : String(router.port),
        location: router.location ?? '', brand_model: router.brand_model ?? '', isp: router.isp ?? '', note: router.note ?? '',
    } : EMPTY_ROUTER_FORM);
    const [errors, setErrors] = useState<RouterFormErrors>({});
    const [busy, setBusy] = useState(false);

    const set = (k: keyof RouterForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
        setF(prev => ({ ...prev, [k]: e.target.value }));
        setErrors(prev => ({ ...prev, [k]: undefined }));
    };

    const submit = async () => {
        const parsed = parseRouterForm(f, buildingId);
        if (!parsed.ok) { setErrors(parsed.errors); return; }
        setErrors({});
        setBusy(true);
        try {
            await onSave(parsed.fields);
        } catch (err) {
            toast.error(saveError(err));
            setBusy(false);
        }
    };

    const errorOf = (k: 'name' | 'ip_address' | 'port') => errors[k] && <span id={`rt-err-${k}`} className="form-error" role="alert">{errors[k]}</span>;
    const invalid = (k: 'name' | 'ip_address' | 'port') => ({ 'aria-invalid': !!errors[k], 'aria-describedby': errors[k] ? `rt-err-${k}` : undefined });

    return (
        <Dialog title={router ? 'แก้ไขเราเตอร์' : 'เพิ่มเราเตอร์'} onClose={onClose} footer={<>
            <button type="button" className="btn btn-secondary" onClick={onClose}>ยกเลิก</button>
            <button type="submit" form="rt-form" className="btn btn-primary" disabled={busy}>บันทึก</button>
        </>}>
            <form id="rt-form" className="rt-form" noValidate autoComplete="off" onSubmit={e => { e.preventDefault(); void submit(); }}>
                {errors.building && <p className="form-error" role="alert">{errors.building}</p>}
                <label className="form-label">ชื่อเราเตอร์
                    <input className="form-input" maxLength={ROUTER_LIMITS.name} value={f.name} onChange={set('name')} placeholder="เช่น เราเตอร์ชั้น 1" {...invalid('name')} />
                    {errorOf('name')}
                </label>
                <label className="form-label">IP ของเราเตอร์
                    <input className="form-input mono" inputMode="decimal" maxLength={40} value={f.ip_address} onChange={set('ip_address')} placeholder="192.168.1.1" {...invalid('ip_address')} />
                    {errorOf('ip_address')}
                </label>
                <details className="rt-find">
                    <summary>วิธีหา IP ของเราเตอร์</summary>
                    <ul className="rt-points">{ROUTER_FIND_IP.map(t => <li key={t}>{t}</li>)}</ul>
                </details>
                <label className="form-label">จุดที่ติดตั้ง (ถ้ามี)
                    <input className="form-input" maxLength={ROUTER_LIMITS.location} value={f.location} onChange={set('location')} placeholder="เช่น ข้างห้องสำนักงาน" />
                </label>
                <div className="rt-row">
                    <label className="form-label">การเชื่อมต่อ
                        <select className="form-input" value={f.protocol} onChange={set('protocol')}>
                            {(['http', 'https'] as RouterProtocol[]).map(p => <option key={p} value={p}>{p}</option>)}
                        </select>
                    </label>
                    <label className="form-label">พอร์ต (ถ้ามี)
                        <input className="form-input mono" inputMode="numeric" maxLength={5} value={f.port} onChange={set('port')} placeholder="ไม่ระบุ" {...invalid('port')} />
                        {errorOf('port')}
                    </label>
                </div>
                <div className="rt-row">
                    <label className="form-label">ยี่ห้อและรุ่น (ถ้ามี)
                        <input className="form-input" maxLength={ROUTER_LIMITS.brand_model} value={f.brand_model} onChange={set('brand_model')} placeholder="ดูจากสติกเกอร์" />
                    </label>
                    <label className="form-label">ค่ายเน็ต (ถ้ามี)
                        <input className="form-input" maxLength={ROUTER_LIMITS.isp} value={f.isp} onChange={set('isp')} />
                    </label>
                </div>
                <label className="form-label">หมายเหตุ (ถ้ามี)
                    <input className="form-input" maxLength={ROUTER_LIMITS.note} value={f.note} onChange={set('note')} placeholder="เช่น เบอร์ช่าง" />
                </label>
                <p className="rt-nopass">{ROUTER_NO_PASSWORD}</p>
            </form>
        </Dialog>
    );
}
