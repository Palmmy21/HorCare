import { useEffect, useState } from 'react';
import { Check, Copy, Loader2 } from 'lucide-react';
import { toast } from 'react-hot-toast';
import type { Room } from '../../types';
import Dialog from './Dialog';
import { networkError } from '../../hooks/useNetwork';
import {
    deviceLabel, formatBytes, formatRate, hasLimit, isPrivateMac, MIN_ROUTEROS, NET_LIMITS, parseMbps,
    type DeviceView, type GatewayView, type NetworkOverview, type Speed,
} from '../../shared/network';
import { DayBars, type DayPoint } from './NetChart';
import type { Act, NetworkAction } from './NetworkAdmin';

const when = (ms: number) => new Date(ms).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const mbps = (bps: number | undefined) => (bps ? String(bps / 1_000_000) : '');

/** Two boxes in Mbps; empty = no limit. */
function SpeedFields({ value, onChange, error }: { value: { down: string; up: string }; onChange: (v: { down: string; up: string }) => void; error: boolean }) {
    return (
        <>
            <div className="rt-row">
                <label className="form-label">ดาวน์โหลดไม่เกิน (Mbps)<input className="form-input" inputMode="decimal" value={value.down} onChange={e => onChange({ ...value, down: e.target.value })} placeholder="ไม่จำกัด" /></label>
                <label className="form-label">อัปโหลดไม่เกิน (Mbps)<input className="form-input" inputMode="decimal" value={value.up} onChange={e => onChange({ ...value, up: e.target.value })} placeholder="ไม่จำกัด" /></label>
            </div>
            {error && <span className="form-error" role="alert">ใส่เป็นตัวเลข เช่น 10 หรือ 2.5 (ต่ำสุด 0.07)</span>}
        </>
    );
}
const speedOf = (v: { down: string; up: string }): Speed | null => {
    const down = parseMbps(v.down), up = parseMbps(v.up);
    return down === null || up === null ? null : { down, up };
};

// ── connecting a router ─────────────────────────────────────────────────────

export function ConnectDialog({ call, gateway, gateways, refresh, onClose }: {
    call: NetworkAction; gateway?: GatewayView; gateways: GatewayView[]; refresh: () => Promise<void>; onClose: () => void;
}) {
    const [name, setName] = useState(gateway?.name ?? '');
    const [setup, setSetup] = useState<{ id: string; command: string; expires_at: number } | null>(null);
    const [startedAt, setStartedAt] = useState(0);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const live = setup ? gateways.find(g => g.id === setup.id) : undefined;
    const done = !!live?.last_at && live.last_at > startedAt;

    const start = async () => {
        if (!name.trim()) { setError('ใส่ชื่อเราเตอร์'); return; }
        setBusy(true); setError('');
        try {
            const r = await call(gateway ? 'gateway_setup' : 'gateway_add', gateway ? { gateway_id: gateway.id } : { name }) as unknown as { id: string; command: string; expires_at: number };
            setStartedAt(Date.now());
            setSetup(r);
            await refresh();
        } catch (err) { setError(networkError(err)); }
        setBusy(false);
    };
    const copy = async () => {
        try { await navigator.clipboard.writeText(setup!.command); toast.success('คัดลอกคำสั่งแล้ว'); } catch { toast.error('คัดลอกไม่สำเร็จ แตะค้างที่คำสั่งเพื่อคัดลอกเอง'); }
    };

    return (
        <Dialog title={gateway ? `เชื่อม ${gateway.name}` : 'เชื่อมเราเตอร์'} onClose={onClose} footer={setup
            ? <button type="button" className="btn btn-primary" onClick={onClose}>{done ? 'เสร็จแล้ว' : 'ปิด'}</button>
            : <><button type="button" className="btn btn-secondary" onClick={onClose}>ยกเลิก</button><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void start()}>สร้างคำสั่ง</button></>}>
            {!setup ? (
                <div className="rt-form">
                    {!gateway && <label className="form-label">ชื่อเราเตอร์<input className="form-input" autoFocus maxLength={NET_LIMITS.gateway} value={name} onChange={e => setName(e.target.value)} placeholder="เช่น เราเตอร์หลัก" /></label>}
                    {error && <span className="form-error" role="alert">{error}</span>}
                    <p className="rt-text">ต้องเป็น MikroTik ที่ใช้ RouterOS {MIN_ROUTEROS} ขึ้นไป และเน็ตของผู้เช่าวิ่งผ่านเราเตอร์ตัวนี้</p>
                </div>
            ) : (
                <div className="rt-form">
                    <ol className="rt-points">
                        <li>ใช้คอมที่ต่อเน็ตของหอ เปิดโปรแกรม WinBox หรือหน้าเว็บของ MikroTik แล้วเข้าสู่ระบบ</li>
                        <li>เปิดเมนู <strong>Terminal</strong></li>
                        <li>วางคำสั่งนี้ แล้วกด Enter</li>
                    </ol>
                    <pre className="nt-command" tabIndex={0}>{setup.command}</pre>
                    <button type="button" className="btn btn-primary" onClick={() => void copy()}><Copy size={16} aria-hidden /> คัดลอกคำสั่ง</button>
                    <p className={`nt-wait${done ? ' is-done' : ''}`} role="status">
                        {done ? <><Check size={18} aria-hidden /> เราเตอร์ติดต่อเข้ามาแล้ว</> : <><Loader2 size={18} className="spin" aria-hidden /> รอเราเตอร์ติดต่อเข้ามา ปกติไม่เกิน 1 นาทีหลังวางคำสั่ง</>}
                    </p>
                    <p className="nt-sub">คำสั่งใช้ได้ถึง {when(setup.expires_at)} ห้ามส่งให้คนอื่น เพราะใช้เชื่อมเราเตอร์เข้าสาขานี้ได้</p>
                    <details className="rt-find">
                        <summary>วางแล้วขึ้น error</summary>
                        <ul className="rt-points">
                            <li><strong>not allowed by device-mode</strong>: เราเตอร์บ้านรุ่นใหม่ล็อกไว้จากโรงงาน พิมพ์ <code>/system/device-mode/update mode=home fetch=yes scheduler=yes</code> แล้วภายใน 5 นาทีให้กดปุ่ม reset สั้นๆ 1 ครั้ง หรือถอดปลั๊กแล้วเสียบใหม่ จากนั้นวางคำสั่งของ HorCare อีกครั้ง (อย่ากดปุ่ม reset ค้าง เพราะจะล้างค่าเราเตอร์)</li>
                            <li><strong>please update RouterOS</strong> หรือ <strong>no trusted CA certificate</strong>: อัปเดตที่เมนู System → Packages → Check For Updates แล้วลองใหม่</li>
                            <li><strong>403</strong>: คำสั่งหมดอายุ ปิดหน้านี้แล้วสร้างคำสั่งใหม่</li>
                        </ul>
                    </details>
                    <details className="rt-find">
                        <summary>คำสั่งนี้ทำอะไรกับเราเตอร์</summary>
                        <ul className="rt-points">
                            <li>เพิ่มสคริปต์ชื่อ horcare ที่ส่งรายชื่อเครื่องและปริมาณการใช้มาที่ HorCare นาทีละครั้ง (ทุก 10 วินาทีตอนที่เปิดหน้านี้อยู่)</li>
                            <li>รับรายการเครื่องที่ต้องตัดเน็ตและความเร็วที่จำกัดกลับไปตั้งในเราเตอร์ แตะเฉพาะรายการที่ชื่อ horcare</li>
                            <li>ไม่เห็นว่าผู้เช่าเข้าเว็บอะไร และไม่ส่งรหัสของเราเตอร์ออกมา</li>
                            <li>ถอดเราเตอร์ใน HorCare เมื่อไร สคริปต์จะลบตัวเองและสิ่งที่ตั้งไว้ทั้งหมด</li>
                        </ul>
                    </details>
                </div>
            )}
        </Dialog>
    );
}

export function GatewayDialog({ g, now, isOwner, act, onReconnect, onClose }: { g: GatewayView; now: number; isOwner: boolean; act: Act; onReconnect: () => void; onClose: () => void }) {
    const [name, setName] = useState(g.name);
    const [confirm, setConfirm] = useState<'reboot' | 'delete' | null>(null);
    const [busy, setBusy] = useState(false);
    const run = async (action: string, body: object, done: string) => { setBusy(true); const ok = await act(action, { gateway_id: g.id, ...body }, done); setBusy(false); if (ok) onClose(); };
    const i = g.info;
    if (confirm) {
        const reboot = confirm === 'reboot';
        return (
            <Dialog title={reboot ? `รีสตาร์ท ${g.name}?` : `ถอด ${g.name}?`} onClose={() => setConfirm(null)} footer={<>
                <button type="button" className="btn btn-secondary" onClick={() => setConfirm(null)}>ยกเลิก</button>
                <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void (reboot ? run('reboot', {}, 'สั่งรีสตาร์ทแล้ว') : run('gateway_delete', {}, `ถอด ${g.name} แล้ว`))}>{reboot ? 'รีสตาร์ท' : 'ถอดเราเตอร์'}</button>
            </>}>
                <p className="rt-text">{reboot ? 'เน็ตของทุกคนที่ใช้เราเตอร์ตัวนี้จะหลุดประมาณ 1 ถึง 3 นาที'
                    : 'ประวัติการใช้งานของเราเตอร์ตัวนี้จะถูกลบ ทุกเครื่องที่ถูกตัดเน็ตหรือจำกัดความเร็วจะใช้ได้ตามปกติ เมื่อเราเตอร์ติดต่อเข้ามาครั้งถัดไป (ไม่เกิน 1 นาทีถ้าเราเตอร์เปิดอยู่) สคริปต์ของ HorCare จะลบตัวเองออก'}</p>
            </Dialog>
        );
    }
    return (
        <Dialog title={g.name} onClose={onClose} footer={<button type="button" className="btn btn-primary" onClick={onClose}>ปิด</button>}>
            <div className="rt-form">
                {g.status === 'silent' && <p className="nt-banner is-bad">ไม่ได้รับข้อมูลตั้งแต่ {when(g.last_at!)} อาจเป็นเพราะไฟดับ เน็ตของหอล่ม หรือเราเตอร์ถูกถอดปลั๊ก</p>}
                {i && (
                    <dl className="nt-facts">
                        <div><dt>รุ่น</dt><dd>{i.board}</dd></div>
                        <div><dt>RouterOS</dt><dd>{i.version}</dd></div>
                        <div><dt>CPU</dt><dd>{i.cpu}%</dd></div>
                        <div><dt>หน่วยความจำที่ใช้</dt><dd>{i.mem_total ? `${Math.round((1 - i.mem_free / i.mem_total) * 100)}%` : '–'}</dd></div>
                        <div><dt>เปิดเครื่องตั้งแต่</dt><dd>{when(g.last_at! - i.uptime * 1000)}</dd></div>
                        <div><dt>พอร์ตที่รับเน็ตเข้า</dt><dd>{i.wan_port || 'ไม่พบ'}</dd></div>
                        <div><dt>รายงานล่าสุด</dt><dd>{when(Math.min(g.last_at!, now))}</dd></div>
                        <div><dt>วันนี้</dt><dd>{formatBytes(g.today.down + g.today.up)}</dd></div>
                    </dl>
                )}
                {isOwner && <>
                    <form className="nt-inline" onSubmit={e => { e.preventDefault(); void run('gateway_rename', { name }, 'เปลี่ยนชื่อแล้ว'); }}>
                        <label className="form-label">ชื่อเราเตอร์<input className="form-input" maxLength={NET_LIMITS.gateway} value={name} onChange={e => setName(e.target.value)} /></label>
                        <button type="submit" className="btn btn-outline" disabled={busy || !name.trim() || name.trim() === g.name}>บันทึก</button>
                    </form>
                    <div className="nt-actions">
                        <button type="button" className="btn btn-outline" disabled={g.status !== 'reporting' || !!g.reboot} onClick={() => setConfirm('reboot')}>รีสตาร์ท</button>
                        <button type="button" className="btn btn-outline" onClick={onReconnect}>สร้างคำสั่งเชื่อมใหม่</button>
                        <button type="button" className="btn btn-ghost nt-danger" onClick={() => setConfirm('delete')}>ถอดเราเตอร์</button>
                    </div>
                </>}
            </div>
        </Dialog>
    );
}

// ── one device ──────────────────────────────────────────────────────────────

const BLOCK_FOR: { id: string; label: string; until: (now: number) => number | null }[] = [
    { id: 'open', label: 'จนกว่าจะเปิดคืนเอง', until: () => null },
    { id: '1h', label: '1 ชั่วโมง', until: now => now + 3_600_000 },
    { id: 'morning', label: 'ถึง 6 โมงเช้า', until: now => { const d = new Date(now); d.setHours(6, 0, 0, 0); return d.getTime() > now ? d.getTime() : d.getTime() + 86_400_000; } },
    { id: '7d', label: '7 วัน', until: now => now + 7 * 86_400_000 },
];

export function DeviceDialog({ d, data, rooms, unitName, call, act, onClose }: {
    d: DeviceView; data: NetworkOverview; rooms: Room[]; unitName: string; call: NetworkAction; act: Act; onClose: () => void;
}) {
    const [name, setName] = useState(d.name ?? '');
    const [roomId, setRoomId] = useState(d.room_id ?? '');
    const [speed, setSpeed] = useState({ down: mbps(d.limit?.down), up: mbps(d.limit?.up) });
    const [blockFor, setBlockFor] = useState('open');
    const [busy, setBusy] = useState(false);
    const [bad, setBad] = useState(false);
    const [days, setDays] = useState<DayPoint[] | 'error' | null>(null);
    useEffect(() => {
        let on = true;
        call('usage', { mac: d.mac }).then(r => { if (on) setDays(r.days as DayPoint[]); }).catch(() => { if (on) setDays('error'); });
        return () => { on = false; };
    }, [call, d.mac]);

    const run = async (action: string, body: object, done: string) => { setBusy(true); const ok = await act(action, { mac: d.mac, ...body }, done); setBusy(false); return ok; };
    const save = async () => {
        const limit = speedOf(speed);
        if (!limit) { setBad(true); return; }
        if (await run('device_save', { name, room_id: roomId || null, limit: hasLimit(limit) ? limit : null }, 'บันทึกแล้ว')) onClose();
    };
    const viaRoom = d.is_blocked && !d.blocked;
    const room = rooms.find(r => r.id === d.room_id);
    const router = data.gateways.find(g => g.id === d.gateway_id);
    const o = d.online;
    const roomLimit = d.room_id ? data.rooms[d.room_id]?.limit : undefined;
    const inherited = hasLimit(roomLimit) ? `ใช้ความเร็วรวมของ${unitName} ${room?.room_number ?? ''}` : hasLimit(data.settings.default_limit) ? `ใช้ความเร็วมาตรฐานของสาขา (${formatRate(data.settings.default_limit.down || data.settings.default_limit.up)})` : 'ไม่จำกัด';
    const partial = data.gateways.some(g => g.info?.fasttrack) && !data.settings.count_all;

    return (
        <Dialog title={deviceLabel(d)} onClose={onClose} footer={<>
            <button type="button" className="btn btn-secondary" onClick={onClose}>ปิด</button>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>บันทึก</button>
        </>}>
            <div className="rt-form">
                <div className={`nt-block${d.is_blocked ? ' is-blocked' : ''}`}>
                    {d.is_blocked ? <>
                        <p><strong>ตัดเน็ตอยู่</strong> {viaRoom ? `เพราะตัดเน็ตทั้ง${unitName} ${room?.room_number ?? ''}` : d.blocked_until ? `เปิดคืนเอง ${when(d.blocked_until)}` : 'จนกว่าจะเปิดคืนเอง'}</p>
                        {viaRoom ? <p className="nt-sub">เปิดคืนได้ที่แท็บ ราย{unitName}</p>
                            : <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void run('device_save', { blocked: false }, 'เปิดเน็ตคืนแล้ว')}>เปิดเน็ตคืน</button>}
                    </> : (
                        <div className="nt-inline">
                            <label className="form-label">ตัดเน็ตนานเท่าไร
                                <select className="form-input" value={blockFor} onChange={e => setBlockFor(e.target.value)}>{BLOCK_FOR.map(b => <option key={b.id} value={b.id}>{b.label}</option>)}</select>
                            </label>
                            <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void run('device_save', { blocked: true, blocked_until: BLOCK_FOR.find(b => b.id === blockFor)!.until(Date.now()) }, 'สั่งตัดเน็ตแล้ว')}>ตัดเน็ต</button>
                        </div>
                    )}
                    {isPrivateMac(d.mac) && <p className="nt-sub">เครื่องนี้ซ่อนเลขเครื่องจริง (Private Wi-Fi address) ถ้าผู้ใช้เปลี่ยนเลขใหม่จะขึ้นเป็นเครื่องใหม่และใช้เน็ตได้อีก</p>}
                </div>

                <dl className="nt-facts">
                    <div><dt>ตอนนี้</dt><dd>{o ? `↓ ${formatRate(o.rate_down)} ↑ ${formatRate(o.rate_up)}` : 'ไม่ได้ต่ออยู่'}</dd></div>
                    <div><dt>วันนี้</dt><dd>{formatBytes(d.today[0] + d.today[1])}</dd></div>
                    <div><dt>IP</dt><dd>{o?.ip ?? '–'}</dd></div>
                    <div><dt>MAC</dt><dd>{d.mac}</dd></div>
                    <div><dt>ชื่อที่เครื่องบอกมา</dt><dd>{d.host ?? 'ไม่บอก'}</dd></div>
                    <div><dt>ต่อผ่าน</dt><dd>{[router?.name, o?.ssid || o?.port].filter(Boolean).join(' · ') || '–'}</dd></div>
                    <div><dt>เห็นครั้งแรก</dt><dd>{when(d.first_seen)}</dd></div>
                    <div><dt>เห็นล่าสุด</dt><dd>{when(d.last_seen)}</dd></div>
                </dl>

                <section>
                    <h3 className="nt-h3">การใช้งาน 14 วัน</h3>
                    {days === null ? <div className="loading-spinner" /> : days === 'error' ? <p className="nt-sub">โหลดประวัติไม่สำเร็จ</p> : <DayBars days={days} format={formatBytes} />}
                    {partial && <p className="nt-sub">ตัวเลขรายเครื่องอาจน้อยกว่าจริง เพราะเราเตอร์เปิด FastTrack อยู่ เจ้าของเปิด "นับการใช้งานให้ครบ" ได้ในตั้งค่าเน็ตทั้งสาขา</p>}
                </section>

                <label className="form-label">ชื่อที่ตั้งเอง<input className="form-input" maxLength={NET_LIMITS.name} value={name} onChange={e => setName(e.target.value)} placeholder={d.host || 'เช่น มือถือคุณเอ'} /></label>
                <label className="form-label">เป็นของ{unitName}
                    <select className="form-input" value={roomId} onChange={e => setRoomId(e.target.value)}>
                        <option value="">ยังไม่ระบุ</option>
                        {[...rooms].filter(r => r.is_active || r.id === d.room_id).sort((a, b) => a.room_number.localeCompare(b.room_number, 'th', { numeric: true })).map(r => <option key={r.id} value={r.id}>{r.room_number}</option>)}
                    </select>
                </label>
                <SpeedFields value={speed} error={bad} onChange={v => { setSpeed(v); setBad(false); }} />
                {!speed.down.trim() && !speed.up.trim() && <p className="nt-sub">ตอนนี้: {inherited}</p>}
                {!d.online && <button type="button" className="btn btn-ghost nt-danger" disabled={busy} onClick={() => void run('device_forget', {}, 'ลบเครื่องออกจากรายการแล้ว').then(ok => { if (ok) onClose(); })}>ลบออกจากรายการ</button>}
            </div>
        </Dialog>
    );
}

export function RoomDialog({ room, data, unitName, act, onClose }: { room: Room; data: NetworkOverview; unitName: string; act: Act; onClose: () => void }) {
    const policy = data.rooms[room.id];
    const devices = data.devices.filter(d => d.room_id === room.id);
    const [speed, setSpeed] = useState({ down: mbps(policy?.limit?.down), up: mbps(policy?.limit?.up) });
    const [bad, setBad] = useState(false);
    const [busy, setBusy] = useState(false);
    const run = async (body: object, done: string) => { setBusy(true); const ok = await act('room_save', { room_id: room.id, ...body }, done); setBusy(false); return ok; };
    const save = async () => {
        const limit = speedOf(speed);
        if (!limit) { setBad(true); return; }
        if (await run({ limit: hasLimit(limit) ? limit : null }, 'บันทึกแล้ว')) onClose();
    };
    return (
        <Dialog title={`${unitName} ${room.room_number}`} onClose={onClose} footer={<>
            <button type="button" className="btn btn-secondary" onClick={onClose}>ปิด</button>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>บันทึก</button>
        </>}>
            <div className="rt-form">
                <div className={`nt-block${policy?.blocked ? ' is-blocked' : ''}`}>
                    {policy?.blocked
                        ? <><p><strong>ตัดเน็ตทั้ง{unitName}อยู่</strong></p><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void run({ blocked: false }, `เปิดเน็ต${unitName} ${room.room_number} คืนแล้ว`)}>เปิดเน็ตคืน</button></>
                        : <button type="button" className="btn btn-danger" disabled={busy || devices.length === 0} onClick={() => void run({ blocked: true }, `สั่งตัดเน็ต${unitName} ${room.room_number} แล้ว`)}>ตัดเน็ตทั้ง{unitName}</button>}
                    <p className="nt-sub">มีผลกับ {devices.length} เครื่องที่ระบุว่าเป็นของ{unitName}นี้ เครื่องอื่นที่ใช้รหัส WiFi เดียวกันยังใช้ได้</p>
                </div>
                {devices.length > 0 && <ul className="nt-mini">{devices.map(d => <li key={d.mac}><span>{deviceLabel(d)}</span><span className="nt-sub">{d.online ? formatRate(d.online.rate_down) : 'ไม่ได้ต่ออยู่'} · วันนี้ {formatBytes(d.today[0] + d.today[1])}</span></li>)}</ul>}
                <SpeedFields value={speed} error={bad} onChange={v => { setSpeed(v); setBad(false); }} />
                <p className="nt-sub">ทุกเครื่องของ{unitName}นี้แบ่งความเร็วก้อนนี้กัน เครื่องที่ตั้งความเร็วของตัวเองไว้จะแยกออกไป</p>
            </div>
        </Dialog>
    );
}

export function SettingsDialog({ data, unitName, act, onClose }: { data: NetworkOverview; unitName: string; act: Act; onClose: () => void }) {
    const s = data.settings;
    const [speed, setSpeed] = useState({ down: mbps(s.default_limit?.down), up: mbps(s.default_limit?.up) });
    const [countAll, setCountAll] = useState(!!s.count_all);
    const [bad, setBad] = useState(false);
    const [busy, setBusy] = useState(false);
    const save = async () => {
        const limit = speedOf(speed);
        if (!limit) { setBad(true); return; }
        setBusy(true);
        const ok = await act('settings_save', { default_limit: hasLimit(limit) ? limit : null, count_all: countAll }, 'บันทึกแล้ว');
        setBusy(false);
        if (ok) onClose();
    };
    return (
        <Dialog title="ตั้งค่าเน็ตทั้งสาขา" onClose={onClose} footer={<>
            <button type="button" className="btn btn-secondary" onClick={onClose}>ยกเลิก</button>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>บันทึก</button>
        </>}>
            <div className="rt-form">
                <h3 className="nt-h3">ความเร็วมาตรฐานต่อเครื่อง</h3>
                <SpeedFields value={speed} error={bad} onChange={v => { setSpeed(v); setBad(false); }} />
                <p className="nt-sub">กันไม่ให้เครื่องเดียวแย่งเน็ตทั้งหอ ใช้กับทุกเครื่องที่ไม่ได้ตั้งความเร็วของเครื่องหรือของ{unitName}ไว้</p>
                <label className="nt-check"><input type="checkbox" checked={countAll} onChange={e => setCountAll(e.target.checked)} /><span><strong>นับการใช้งานให้ครบ</strong><span className="nt-sub">เราเตอร์ที่เปิด FastTrack อาจนับการใช้งานรายเครื่องไม่ครบ เปิดตัวนี้แล้วตัวเลขจะครบ แต่เราเตอร์ทำงานหนักขึ้น ถ้าเน็ตช้าลงหรือ CPU สูงให้ปิด</span></span></label>
            </div>
        </Dialog>
    );
}
