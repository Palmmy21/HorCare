import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, Eye, EyeOff, Pencil, Plus, Printer, Trash2, Wifi } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { toast } from 'react-hot-toast';
import type { Room } from '../../types';
import Dialog from './Dialog';
import { canPrintNatively } from '../Documents/printSheet';
import { networkError, useNetworkAction } from '../../hooks/useNetwork';
import { ApiError } from '../../utils/api';
import { downloadBlob, renderWifiCardJpeg } from '../../utils/qrCardImage';
import { CARDS_PER_PAGE, chunk } from '../../shared/roomQr';
import { cleanWifi, NET_LIMITS, wifiQrText, type WifiNetwork } from '../../shared/network';

interface Props { ownerUid: string; buildingId: string | null; buildingName?: string; rooms: Room[]; unitName: string }
type Layout = 'poster' | 'rooms' | 'copies';
type Open = { kind: 'edit'; wifi: WifiNetwork | null } | { kind: 'print'; wifi: WifiNetwork } | { kind: 'delete'; wifi: WifiNetwork };

/** Wi-Fi names and passwords, printed as QR cards that a phone's camera joins with. Works with any brand of router. */
export default function WifiCards({ ownerUid, buildingId, buildingName, rooms, unitName }: Props) {
    const call = useNetworkAction(ownerUid, buildingId);
    const [list, setList] = useState<{ networks: WifiNetwork[]; is_owner: boolean } | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [open, setOpen] = useState<Open | null>(null);
    const [shownId, setShownId] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const close = () => setOpen(null);

    const load = useCallback(async () => {
        try { setList(await call('wifi_list') as unknown as { networks: WifiNetwork[]; is_owner: boolean }); setError(null); } catch (err) { setError(networkError(err)); }
    }, [call]);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the state is set after the server answers
    useEffect(() => { void load(); }, [load]);

    const saveImage = async (w: WifiNetwork) => {
        try { downloadBlob(await renderWifiCardJpeg({ dormName: buildingName, ssid: w.ssid, password: w.password, qr: wifiQrText(w), note: w.note }), `QR WiFi ${w.ssid.replace(/[\\/:*?"<>|]/g, '_')}.jpg`); } catch { toast.error('สร้างรูป QR ไม่สำเร็จ กรุณาลองใหม่'); }
    };
    const remove = async (w: WifiNetwork) => {
        setBusy(true);
        try { await call('wifi_delete', { id: w.id }); toast.success(`ลบ ${w.ssid} แล้ว`); close(); await load(); } catch (err) { toast.error(networkError(err)); }
        setBusy(false);
    };

    if (error) return <div className="card rt-empty" role="alert"><p>{error}</p><button type="button" className="btn btn-outline" onClick={() => void load()}>ลองใหม่</button></div>;
    if (!list) return <div className="rt-empty"><div className="loading-spinner" /></div>;
    const add = list.is_owner && <button type="button" className="btn btn-primary" onClick={() => setOpen({ kind: 'edit', wifi: null })}><Plus size={16} aria-hidden /> เพิ่ม WiFi</button>;

    return (
        <div>
            <div className="rt-toolbar">
                <p className="rt-lead">ผู้เช่าเปิดกล้องมือถือสแกน แล้วต่อ WiFi ได้เลยโดยไม่ต้องพิมพ์รหัส ใช้ได้กับเราเตอร์ทุกยี่ห้อ</p>
                {list.networks.length > 0 && add}
            </div>
            {list.networks.length === 0 ? (
                <div className="card rt-empty"><Wifi size={32} aria-hidden /><p>{list.is_owner ? 'ยังไม่มี WiFi ใส่ชื่อและรหัส WiFi ของหอ แล้วพิมพ์ QR ได้เลย' : 'ยังไม่มี WiFi เจ้าของเป็นผู้เพิ่ม'}</p>{add}</div>
            ) : (
                <ul className="rt-list">
                    {list.networks.map(w => (
                        <li key={w.id} className="card nt-wifi">
                            <div className="nt-wifi-qr"><QRCodeSVG value={wifiQrText(w)} size={116} level="M" marginSize={2} title={`QR WiFi ${w.ssid}`} /></div>
                            <div className="nt-wifi-text">
                                <h2 className="rt-name">{w.ssid}</h2>
                                {w.place && <p className="rt-meta">{w.place}</p>}
                                {w.security === 'WPA' ? (
                                    <p className="rt-meta">รหัส {shownId === w.id ? w.password : '••••••••'}
                                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShownId(shownId === w.id ? null : w.id)} aria-label={shownId === w.id ? `ซ่อนรหัสของ ${w.ssid}` : `ดูรหัสของ ${w.ssid}`}>{shownId === w.id ? <EyeOff size={15} /> : <Eye size={15} />}</button>
                                    </p>
                                ) : <p className="rt-meta">ไม่มีรหัส</p>}
                                <div className="nt-actions">
                                    <button type="button" className="btn btn-primary btn-sm" onClick={() => setOpen({ kind: 'print', wifi: w })}><Printer size={15} aria-hidden /> พิมพ์ QR</button>
                                    <button type="button" className="btn btn-outline btn-sm" onClick={() => void saveImage(w)}><Download size={15} aria-hidden /> รูปภาพ</button>
                                    {list.is_owner && <>
                                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen({ kind: 'edit', wifi: w })} aria-label={`แก้ไข ${w.ssid}`}><Pencil size={15} /></button>
                                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen({ kind: 'delete', wifi: w })} aria-label={`ลบ ${w.ssid}`}><Trash2 size={15} /></button>
                                    </>}
                                </div>
                            </div>
                        </li>
                    ))}
                </ul>
            )}
            {open?.kind === 'edit' && <WifiDialog wifi={open.wifi} onClose={close} onSave={async fields => {
                await call('wifi_save', { ...(open.wifi ? { id: open.wifi.id } : {}), wifi: fields });
                toast.success(`บันทึก ${fields.ssid} แล้ว`);
                close();
                await load();
            }} />}
            {open?.kind === 'print' && <PrintDialog wifi={open.wifi} buildingName={buildingName} rooms={rooms} unitName={unitName} onClose={close} onSaveImage={() => void saveImage(open.wifi)} />}
            {open?.kind === 'delete' && (
                <Dialog title={`ลบ ${open.wifi.ssid}?`} onClose={close} footer={<>
                    <button type="button" className="btn btn-secondary" onClick={close}>ยกเลิก</button>
                    <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void remove(open.wifi)}>ลบ WiFi</button>
                </>}><p className="rt-text">ลบเฉพาะชื่อและรหัสที่เก็บใน HorCare สัญญาณ WiFi และ QR ที่พิมพ์ไปแล้วยังใช้ได้</p></Dialog>
            )}
        </div>
    );
}

function WifiDialog({ wifi, onClose, onSave }: { wifi: WifiNetwork | null; onClose: () => void; onSave: (w: Omit<WifiNetwork, 'id'>) => Promise<void> }) {
    const [f, setF] = useState<Omit<WifiNetwork, 'id'>>(() => wifi ?? { ssid: '', password: '', security: 'WPA', hidden: false, place: '', note: '' });
    const [error, setError] = useState<{ field?: string; message: string } | null>(null);
    const [busy, setBusy] = useState(false);
    const set = (patch: Partial<WifiNetwork>) => { setF(prev => ({ ...prev, ...patch })); setError(null); };
    const submit = async () => {
        const v = cleanWifi(f);
        if (!v.ok) { setError(v); return; }
        setBusy(true);
        try { await onSave(v.fields); } catch (err) { setError({ field: (err as ApiError).data?.field as string | undefined, message: networkError(err) }); setBusy(false); }
    };
    const err = (field?: string) => error && error.field === field && <span className="form-error" role="alert">{error.message}</span>;
    return (
        <Dialog title={wifi ? 'แก้ไข WiFi' : 'เพิ่ม WiFi'} onClose={onClose} footer={<>
            <button type="button" className="btn btn-secondary" onClick={onClose}>ยกเลิก</button>
            <button type="submit" form="nt-wifi-form" className="btn btn-primary" disabled={busy}>บันทึก</button>
        </>}>
            <form id="nt-wifi-form" className="rt-form" noValidate autoComplete="off" onSubmit={e => { e.preventDefault(); void submit(); }}>
                <label className="form-label">ชื่อ WiFi<input className="form-input" value={f.ssid} onChange={e => set({ ssid: e.target.value })} placeholder="ตัวพิมพ์เล็กใหญ่ต้องตรงกับที่ขึ้นในมือถือ" autoCapitalize="none" spellCheck={false} />{err('ssid')}</label>
                {f.security === 'WPA' && <label className="form-label">รหัส WiFi<input className="form-input" value={f.password} onChange={e => set({ password: e.target.value })} autoCapitalize="none" autoComplete="off" spellCheck={false} />{err('password')}</label>}
                <label className="nt-check"><input type="checkbox" checked={f.security === 'nopass'} onChange={e => set({ security: e.target.checked ? 'nopass' : 'WPA' })} /><span>WiFi นี้ไม่มีรหัส</span></label>
                <label className="nt-check"><input type="checkbox" checked={f.hidden} onChange={e => set({ hidden: e.target.checked })} /><span>ซ่อนชื่อ WiFi ไว้ (hidden)</span></label>
                <label className="form-label">ใช้ที่ไหน (ถ้ามี)<input className="form-input" maxLength={NET_LIMITS.place} value={f.place ?? ''} onChange={e => set({ place: e.target.value })} placeholder="เช่น ชั้น 1 ถึง 3" /></label>
                <label className="form-label">ข้อความใต้ QR (ถ้ามี)<input className="form-input" maxLength={NET_LIMITS.note} value={f.note ?? ''} onChange={e => set({ note: e.target.value })} placeholder="เช่น ใช้ได้ไม่เกินห้องละ 3 เครื่อง" /></label>
                {err()}
                <p className="rt-nopass">ใส่รหัส WiFi ไม่ใช่รหัสเข้าหน้าตั้งค่าเราเตอร์ เจ้าของและผู้จัดการอาคารเห็นรหัสนี้ใน HorCare ได้ การแก้ที่นี่ไม่เปลี่ยนรหัสที่เราเตอร์</p>
            </form>
        </Dialog>
    );
}

interface CardProps { wifi: WifiNetwork; buildingName?: string; room?: string; unitName: string }
function Card({ wifi, buildingName, room, unitName }: CardProps) {
    return (
        <div className="qr-sheet-card nt-card">
            {buildingName && <span className="qr-sheet-dorm">{buildingName}</span>}
            <strong className="nt-card-title">{room ? `${unitName} ${room}` : 'สแกนเพื่อต่อ WiFi'}</strong>
            <QRCodeSVG value={wifiQrText(wifi)} size={128} level="M" marginSize={2} />
            <span className="nt-card-wifi">WiFi: <b>{wifi.ssid}</b></span>
            <span className="nt-card-wifi">{wifi.security === 'WPA' ? <>รหัส: <b>{wifi.password}</b></> : 'ไม่มีรหัส'}</span>
            {wifi.note && <span className="qr-sheet-steps">{wifi.note}</span>}
        </div>
    );
}
function Poster({ wifi, buildingName }: Omit<CardProps, 'unitName'>) {
    return (
        <div className="nt-poster">
            {buildingName && <span className="nt-poster-dorm">{buildingName}</span>}
            <strong className="nt-poster-title">สแกนเพื่อต่อ WiFi</strong>
            <QRCodeSVG value={wifiQrText(wifi)} size={400} level="M" marginSize={2} />
            <dl><dt>ชื่อ WiFi</dt><dd>{wifi.ssid}</dd><dt>รหัส</dt><dd>{wifi.security === 'WPA' ? wifi.password : 'ไม่มีรหัส'}</dd></dl>
            {wifi.note && <p>{wifi.note}</p>}
            <p className="nt-poster-how">เปิดกล้องมือถือ ส่องที่ QR แล้วแตะข้อความที่ขึ้นมา</p>
        </div>
    );
}

function PrintDialog({ wifi, buildingName, rooms, unitName, onClose, onSaveImage }: CardProps & { rooms: Room[]; onClose: () => void; onSaveImage: () => void }) {
    const active = useMemo(() => rooms.filter(r => r.is_active).sort((a, b) => a.room_number.localeCompare(b.room_number, 'th', { numeric: true })), [rooms]);
    const [layout, setLayout] = useState<Layout>('poster');
    const [copies, setCopies] = useState(String(CARDS_PER_PAGE));
    const [picked, setPicked] = useState('');
    const n = Math.min(500, Math.max(1, parseInt(copies, 10) || 1));
    // "101, 105-110": which rooms to print; empty = every room
    const chosen = useMemo(() => {
        const parts = picked.split(/[,\s]+/).filter(Boolean);
        if (!parts.length) return active;
        return active.filter(r => parts.some(p => {
            const range = p.match(/^(\d+)-(\d+)$/);
            return range ? /^\d+$/.test(r.room_number) && +r.room_number >= +range[1] && +r.room_number <= +range[2] : r.room_number.toLowerCase() === p.toLowerCase();
        }));
    }, [picked, active]);
    const cards: (string | undefined)[] = layout === 'rooms' ? chosen.map(r => r.room_number) : layout === 'copies' ? Array.from({ length: n }, () => undefined) : [];
    const pages = layout === 'poster' ? 1 : Math.ceil(cards.length / CARDS_PER_PAGE);
    const canPrint = canPrintNatively();
    return (
        <Dialog title={`พิมพ์ QR ${wifi.ssid}`} onClose={onClose} footer={<>
            <button type="button" className="btn btn-secondary" onClick={onClose}>ปิด</button>
            <button type="button" className="btn btn-outline" onClick={onSaveImage}><Download size={16} aria-hidden /> รูปภาพ</button>
            {canPrint && <button type="button" className="btn btn-primary" disabled={pages === 0} onClick={() => window.print()}><Printer size={16} aria-hidden /> พิมพ์ {pages.toLocaleString('th-TH')} หน้า</button>}
        </>}>
            <div className="rt-form">
                <fieldset className="nt-layouts">
                    <legend className="form-label">แบบที่จะพิมพ์</legend>
                    {([['poster', 'ใบใหญ่ติดผนัง', 'A4 หน้าละ 1 ใบ'], ['rooms', `การ์ดราย${unitName}`, `มีเลข${unitName}บนการ์ด หน้าละ ${CARDS_PER_PAGE} ใบ`], ['copies', 'การ์ดแบบไม่ระบุเลข', `หน้าละ ${CARDS_PER_PAGE} ใบ`]] as [Layout, string, string][]).map(([id, label, hint]) => (
                        <label key={id} className={`nt-layout${layout === id ? ' is-on' : ''}`}><input type="radio" name="nt-layout" checked={layout === id} onChange={() => setLayout(id)} /><span><strong>{label}</strong><span className="nt-sub">{hint}</span></span></label>
                    ))}
                </fieldset>
                {layout === 'rooms' && <label className="form-label">{unitName}ที่จะพิมพ์ ({chosen.length.toLocaleString('th-TH')} {unitName})<input className="form-input" value={picked} onChange={e => setPicked(e.target.value)} placeholder={`ว่างไว้ = ทุก${unitName} หรือใส่ 101, 105-110`} /></label>}
                {layout === 'copies' && <label className="form-label">จำนวนการ์ด<input className="form-input" inputMode="numeric" value={copies} onChange={e => setCopies(e.target.value)} /></label>}
                {!canPrint && <p className="nt-banner">พิมพ์จากใน LINE หรือ Facebook ไม่ได้ เปิด HorCare ใน Chrome หรือ Safari แล้วพิมพ์ หรือบันทึกเป็นรูปภาพ</p>}
                <div className={`nt-preview${layout === 'poster' ? ' is-poster' : ''}`} aria-label="ตัวอย่าง">
                    {layout === 'poster' ? <Poster wifi={wifi} buildingName={buildingName} />
                        : <div className="qr-sheet-grid">{cards.slice(0, 3).map((r, i) => <Card key={r ?? i} wifi={wifi} buildingName={buildingName} room={r} unitName={unitName} />)}</div>}
                </div>
            </div>
            {/* the printed copy lives outside the dialog so it lays out on plain A4 pages (index.css, .qr-sheet-print) */}
            {pages > 0 && createPortal(
                <div className="qr-sheet-print">
                    {layout === 'poster' ? <section className="qr-sheet-page"><Poster wifi={wifi} buildingName={buildingName} /></section>
                        : chunk(cards, CARDS_PER_PAGE).map((page, p) => (
                            <section className="qr-sheet-page" key={p}><div className="qr-sheet-grid">{page.map((r, i) => <Card key={r ?? i} wifi={wifi} buildingName={buildingName} room={r} unitName={unitName} />)}</div></section>
                        ))}
                </div>, document.body)}
        </Dialog>
    );
}
