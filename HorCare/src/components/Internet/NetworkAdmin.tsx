import { useMemo, useState } from 'react';
import { AlertTriangle, Ban, BookOpenText, Gauge, Plus, RefreshCw, Router as RouterIcon, Search, Settings2, Smartphone, Wifi } from 'lucide-react';
import { toast } from 'react-hot-toast';
import type { Room } from '../../types';
import { networkError, useNetwork, useNetworkAction, type NetworkAction } from '../../hooks/useNetwork';
import {
    deviceLabel, formatBytes, formatRate, hasLimit,
    type DeviceView, type GatewayView, type HistPoint, type NetEvent, type NetworkOverview,
} from '../../shared/network';
import { TimeChart } from './NetChart';
import { ConnectDialog, DeviceDialog, GatewayDialog, RoomDialog, SettingsDialog } from './NetworkDialogs';

interface Props { ownerUid: string; buildingId: string | null; rooms: Room[]; unitName: string; onOpenManual: () => void }

type View = 'devices' | 'rooms' | 'events';
type Filter = 'online' | 'new' | 'unassigned' | 'blocked' | 'all';
const DAY = 86_400_000;
const PAGE = 100;

const ago = (ms: number, now: number): string => {
    const m = Math.floor((now - ms) / 60_000);
    if (m < 1) return 'เมื่อกี้';
    if (m < 60) return `${m} นาทีที่แล้ว`;
    if (m < 1440) return `${Math.floor(m / 60)} ชม.ที่แล้ว`;
    return `${Math.floor(m / 1440)} วันที่แล้ว`;
};
const upFor = (s: number): string => (s < 3600 ? `${Math.floor(s / 60)} นาที` : s < 86_400 ? `${Math.floor(s / 3600)} ชม.` : `${Math.floor(s / 86_400)} วัน`);
const clock = (ms: number): string => new Date(ms).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

type Open = { kind: 'connect'; gateway?: GatewayView } | { kind: 'gateway'; id: string } | { kind: 'device'; mac: string } | { kind: 'room'; id: string } | { kind: 'settings' };

/** Who is on the property's network now, and what the owner can do about it. Everything shown comes from the router's own last report. */
export default function NetworkAdmin({ ownerUid, buildingId, rooms, unitName, onOpenManual }: Props) {
    const call = useNetworkAction(ownerUid, buildingId);
    const { data, error, refresh } = useNetwork(call);
    const [open, setOpen] = useState<Open | null>(null);
    const [view, setView] = useState<View>('devices');

    if (!buildingId) return <div className="card rt-empty"><p>เลือกสาขาก่อน แล้วเปิดหน้านี้อีกครั้ง</p></div>;
    if (!data) {
        return error
            ? <div className="card rt-empty" role="alert"><p>{error}</p><button type="button" className="btn btn-outline" onClick={() => void refresh()}><RefreshCw size={16} aria-hidden /> ลองใหม่</button></div>
            : <div className="rt-empty"><div className="loading-spinner" /></div>;
    }

    /** Runs a change, says what happened, and reloads. True when it was saved. */
    const act = async (action: string, body: object, done: string): Promise<boolean> => {
        try {
            await call(action, body);
            const live = data.gateways.some(g => g.status === 'reporting');
            toast.success(live ? done : `${done} จะมีผลเมื่อเราเตอร์กลับมาติดต่อ`);
            await refresh();
            return true;
        } catch (err) {
            toast.error(networkError(err));
            return false;
        }
    };
    const close = () => setOpen(null);
    const connected = data.gateways.filter(g => g.status !== 'waiting');
    const device = open?.kind === 'device' ? data.devices.find(d => d.mac === open.mac) : undefined;
    const gateway = open?.kind === 'gateway' ? data.gateways.find(g => g.id === open.id) : undefined;
    const room = open?.kind === 'room' ? rooms.find(r => r.id === open.id) : undefined;

    return (
        <div className="nt">
            {error && <p className="nt-banner is-bad" role="alert"><AlertTriangle size={16} aria-hidden /> อัปเดตไม่ได้: {error} ตัวเลขด้านล่างเป็นของ {clock(data.now)}</p>}
            {data.gateways.length === 0
                ? <Intro isOwner={data.is_owner} onConnect={() => setOpen({ kind: 'connect' })} onOpenManual={onOpenManual} />
                : (
                    <>
                        <div className="nt-gateways">
                            {data.gateways.map(g => <GatewayRow key={g.id} g={g} now={data.now} isOwner={data.is_owner} onOpen={() => setOpen(g.status === 'waiting' ? { kind: 'connect', gateway: g } : { kind: 'gateway', id: g.id })} />)}
                            <div className="nt-gateway-tools">
                                {data.is_owner && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen({ kind: 'connect' })}><Plus size={16} aria-hidden /> เชื่อมเราเตอร์อีกตัว</button>}
                                {data.is_owner && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen({ kind: 'settings' })}><Settings2 size={16} aria-hidden /> ตั้งค่าเน็ตทั้งสาขา</button>}
                                <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenManual}><BookOpenText size={16} aria-hidden /> วิธีใช้</button>
                            </div>
                        </div>
                        {connected.length > 0 && (
                            <>
                                <Tiles data={data} unitName={unitName} />
                                <Charts data={data} />
                                <div className="nt-tabs is-inner" role="tablist" aria-label="รายละเอียด">
                                    {([['devices', 'เครื่อง'], ['rooms', `ราย${unitName}`], ['events', 'เหตุการณ์ของเราเตอร์']] as [View, string][]).map(([id, label]) => (
                                        <button key={id} type="button" role="tab" aria-selected={view === id} className={`nt-tab${view === id ? ' is-on' : ''}`} onClick={() => setView(id)}>{label}</button>
                                    ))}
                                </div>
                                {view === 'devices' && <Devices data={data} rooms={rooms} unitName={unitName} onOpen={mac => setOpen({ kind: 'device', mac })} />}
                                {view === 'rooms' && <Rooms data={data} rooms={rooms} unitName={unitName} onOpen={id => setOpen({ kind: 'room', id })} />}
                                {view === 'events' && <Events gateways={data.gateways} />}
                            </>
                        )}
                    </>
                )}
            {open?.kind === 'connect' && <ConnectDialog call={call} gateway={open.gateway} gateways={data.gateways} refresh={refresh} onClose={close} />}
            {gateway && <GatewayDialog g={gateway} now={data.now} isOwner={data.is_owner} act={act} onReconnect={() => setOpen({ kind: 'connect', gateway })} onClose={close} />}
            {device && <DeviceDialog key={device.mac} d={device} data={data} rooms={rooms} unitName={unitName} call={call} act={act} onClose={close} />}
            {room && <RoomDialog key={room.id} room={room} data={data} unitName={unitName} act={act} onClose={close} />}
            {open?.kind === 'settings' && <SettingsDialog data={data} unitName={unitName} act={act} onClose={close} />}
        </div>
    );
}
export type Act = (action: string, body: object, done: string) => Promise<boolean>;
export type { NetworkAction };

function Intro({ isOwner, onConnect, onOpenManual }: { isOwner: boolean; onConnect: () => void; onOpenManual: () => void }) {
    return (
        <section className="card nt-intro">
            <h2>เชื่อมเราเตอร์ครั้งเดียว แล้วจัดการเน็ตจากที่ไหนก็ได้</h2>
            <p>ก๊อปคำสั่ง 1 บรรทัดจาก HorCare ไปวางในเราเตอร์ MikroTik ของหอ จากนั้นเราเตอร์จะส่งข้อมูลเข้ามาเอง ไม่ต้องเปิดพอร์ต และไม่ต้องบอกรหัสเราเตอร์กับ HorCare</p>
            <ul>
                <li><Smartphone size={18} aria-hidden /> เห็นว่าตอนนี้มีกี่เครื่องใช้เน็ต เป็นของห้องไหน ใช้ไปเท่าไร</li>
                <li><Ban size={18} aria-hidden /> ตัดเน็ตรายเครื่องหรือทั้งห้อง ตั้งเวลาเปิดคืนได้</li>
                <li><Gauge size={18} aria-hidden /> จำกัดความเร็วรายเครื่อง รายห้อง หรือทั้งสาขา</li>
            </ul>
            <p className="nt-need">ใช้ได้กับ MikroTik ที่เป็น RouterOS 7.19 ขึ้นไป เราเตอร์ที่ค่ายเน็ตแถมมา (AIS, True, 3BB, NT) ส่งข้อมูลแบบนี้ไม่ได้ ให้ต่อ MikroTik เพิ่มหลังเราเตอร์ตัวนั้น และให้ WiFi ของหอวิ่งผ่าน MikroTik</p>
            <div className="nt-actions">
                {isOwner ? <button type="button" className="btn btn-primary" onClick={onConnect}><Plus size={16} aria-hidden /> เชื่อมเราเตอร์</button> : <p className="nt-need">เจ้าของเป็นผู้เชื่อมเราเตอร์</p>}
                <button type="button" className="btn btn-ghost" onClick={onOpenManual}><BookOpenText size={16} aria-hidden /> อ่านวิธีใช้</button>
            </div>
        </section>
    );
}

function GatewayRow({ g, now, isOwner, onOpen }: { g: GatewayView; now: number; isOwner: boolean; onOpen: () => void }) {
    const text = g.status === 'waiting' ? 'รอเราเตอร์ติดต่อเข้ามา'
        : g.status === 'silent' ? `ขาดการติดต่อ ข้อมูลล่าสุด ${ago(g.last_at!, now)}`
            : `รายงานล่าสุด ${ago(g.last_at!, now)}`;
    return (
        <div className="card nt-gateway">
            <RouterIcon size={20} aria-hidden />
            <div className="nt-gateway-text">
                <strong>{g.name}</strong>
                <span className={`nt-status is-${g.status}`}>{text}</span>
                {g.info && <span className="nt-sub">{[g.info.board, `RouterOS ${g.info.version}`, g.status === 'reporting' && `เปิดมา ${upFor(g.info.uptime)}`, g.status === 'reporting' && `CPU ${g.info.cpu}%`].filter(Boolean).join(' · ')}</span>}
                {g.reboot && <span className="nt-sub">{g.reboot === 'queued' ? 'รอส่งคำสั่งรีสตาร์ท' : 'กำลังรีสตาร์ท ใช้เวลาประมาณ 1 ถึง 3 นาที'}</span>}
            </div>
            {(g.status !== 'waiting' || isOwner) && <button type="button" className="btn btn-outline btn-sm" onClick={onOpen}>{g.status === 'waiting' ? 'ดูวิธีเชื่อม' : 'จัดการ'}</button>}
        </div>
    );
}

function Tiles({ data, unitName }: { data: NetworkOverview; unitName: string }) {
    const sum = (f: (g: GatewayView) => number) => data.gateways.reduce((n, g) => n + f(g), 0);
    const online = data.devices.filter(d => d.online);
    const known = new Set(online.map(d => d.room_id).filter(Boolean));
    const reporting = data.gateways.some(g => g.status === 'reporting');
    const fresh = data.devices.filter(d => data.now - d.first_seen < DAY).length;
    const tiles: [string, string, string?][] = [
        ['เครื่องที่ใช้อยู่ตอนนี้', reporting ? sum(g => g.online).toLocaleString('th-TH') : '–', reporting ? undefined : 'เราเตอร์ขาดการติดต่อ'],
        [`${unitName}ที่ใช้อยู่`, reporting ? known.size.toLocaleString('th-TH') : '–', online.some(d => !d.room_id) ? `ยังไม่ระบุ${unitName} ${online.filter(d => !d.room_id).length} เครื่อง` : undefined],
        ['ดาวน์โหลดตอนนี้', reporting ? formatRate(sum(g => g.rate_down)) : '–', reporting ? `อัปโหลด ${formatRate(sum(g => g.rate_up))}` : undefined],
        ['ใช้ไปวันนี้', formatBytes(sum(g => g.today.down + g.today.up)), `ดาวน์โหลด ${formatBytes(sum(g => g.today.down))}`],
        ['เครื่องใหม่ใน 24 ชม.', fresh.toLocaleString('th-TH')],
        ['ถูกตัดเน็ตอยู่', data.devices.filter(d => d.is_blocked).length.toLocaleString('th-TH')],
    ];
    return (
        <dl className="nt-tiles">
            {tiles.map(([label, value, note]) => <div key={label} className="card nt-tile"><dt>{label}</dt><dd>{value}</dd>{note && <dd className="nt-sub">{note}</dd>}</div>)}
        </dl>
    );
}

function Charts({ data }: { data: NetworkOverview }) {
    // routers of one property add up; a router that said nothing in a slot adds nothing
    const hist = useMemo(() => {
        const by = new Map<number, HistPoint>();
        for (const g of data.gateways) for (const h of g.hist) { const t = by.get(h[0]) ?? [h[0], 0, 0, 0]; by.set(h[0], [h[0], t[1] + h[1], t[2] + h[2], t[3] + h[3]]); }
        return [...by.values()].filter(h => h[0] > data.now - DAY).sort((a, b) => a[0] - b[0]);
    }, [data]);
    const pts = (i: 1 | 2 | 3) => hist.map(h => ({ x: h[0], y: h[i] }));
    const people = (n: number) => `${Math.round(n).toLocaleString('th-TH')} เครื่อง`;
    const top = (i: 1 | 2 | 3) => Math.max(0, ...hist.map(h => h[i]));
    // a router connected this morning fills the width with this morning, not with an empty day
    const start = Math.max(data.now - DAY, Math.min(hist[0]?.[0] ?? data.now, data.now - 3_600_000));
    const common = { from: start, to: data.now, gapMs: 11 * 60_000 };
    return (
        <section className="card nt-charts" aria-label="24 ชั่วโมงที่ผ่านมา">
            <div className="nt-chart-grid">
                <TimeChart {...common} title="เครื่องที่ใช้พร้อมกัน" points={pts(1)} format={people} headline={`สูงสุด ${people(top(1))}`} />
                <TimeChart {...common} title="ดาวน์โหลด" points={pts(2)} format={formatRate} headline={`สูงสุด ${formatRate(top(2))}`} />
                <TimeChart {...common} title="อัปโหลด" points={pts(3)} format={formatRate} headline={`สูงสุด ${formatRate(top(3))}`} />
            </div>
            <details className="nt-table-view">
                <summary>ดูเป็นตาราง</summary>
                <div className="table-container">
                    <table className="table">
                        <thead><tr><th>เวลา</th><th className="num">เครื่องพร้อมกัน</th><th className="num">ดาวน์โหลดสูงสุด</th><th className="num">อัปโหลดสูงสุด</th></tr></thead>
                        <tbody>{byHour(hist).map(h => <tr key={h[0]}><td>{clock(h[0])}</td><td className="num">{h[1]}</td><td className="num">{formatRate(h[2])}</td><td className="num">{formatRate(h[3])}</td></tr>)}</tbody>
                    </table>
                </div>
            </details>
        </section>
    );
}
function byHour(hist: HistPoint[]): HistPoint[] {
    const by = new Map<number, HistPoint>();
    for (const h of hist) { const k = h[0] - (h[0] % 3_600_000); const t = by.get(k); by.set(k, t ? [k, Math.max(t[1], h[1]), Math.max(t[2], h[2]), Math.max(t[3], h[3])] : [k, h[1], h[2], h[3]]); }
    return [...by.values()].reverse();
}

const isNew = (d: DeviceView, now: number) => now - d.first_seen < DAY;
const FILTERS: { id: Filter; label: (unit: string) => string; test: (d: DeviceView, now: number) => boolean }[] = [
    { id: 'online', label: () => 'ใช้อยู่ตอนนี้', test: d => !!d.online },
    { id: 'new', label: () => 'เครื่องใหม่', test: isNew },
    { id: 'unassigned', label: u => `ยังไม่ระบุ${u}`, test: d => !d.room_id },
    { id: 'blocked', label: () => 'ถูกตัดเน็ต', test: d => d.is_blocked },
    { id: 'all', label: () => 'ทั้งหมด', test: () => true },
];
const SORTS = {
    rate: { label: 'กำลังใช้มากสุด', by: (d: DeviceView) => (d.online ? d.online.rate_down + d.online.rate_up : -1) },
    today: { label: 'วันนี้ใช้มากสุด', by: (d: DeviceView) => d.today[0] + d.today[1] },
    recent: { label: 'เพิ่งเข้ามาใหม่', by: (d: DeviceView) => d.first_seen },
} as const;

function Devices({ data, rooms, unitName, onOpen }: { data: NetworkOverview; rooms: Room[]; unitName: string; onOpen: (mac: string) => void }) {
    const [filter, setFilter] = useState<Filter>('online');
    const [sort, setSort] = useState<keyof typeof SORTS>('rate');
    const [q, setQ] = useState('');
    const [limit, setLimit] = useState(PAGE);
    const roomOf = useMemo(() => new Map(rooms.map(r => [r.id, r.room_number])), [rooms]);
    const test = FILTERS.find(f => f.id === filter)!.test;
    const needle = q.trim().toLowerCase();
    const list = data.devices.filter(d => test(d, data.now) && (!needle || [d.name, d.host, d.mac, d.online?.ip, d.room_id && roomOf.get(d.room_id)].some(x => x?.toLowerCase().includes(needle))));
    list.sort((a, b) => SORTS[sort].by(b) - SORTS[sort].by(a) || deviceLabel(a).localeCompare(deviceLabel(b), 'th', { numeric: true }));
    const unseen = data.gateways.reduce((n, g) => n + (g.status === 'reporting' ? g.online : 0), 0) - data.devices.filter(d => d.online).length;
    return (
        <section>
            <div className="nt-filters">
                <div className="nt-chips">
                    {FILTERS.map(f => (
                        <button key={f.id} type="button" className={`nt-chip${filter === f.id ? ' is-on' : ''}`} aria-pressed={filter === f.id} onClick={() => { setFilter(f.id); setLimit(PAGE); }}>
                            {f.label(unitName)} {data.devices.filter(d => f.test(d, data.now)).length.toLocaleString('th-TH')}
                        </button>
                    ))}
                </div>
                <div className="nt-find">
                    <label className="nt-search"><Search size={15} aria-hidden /><input className="form-input" value={q} onChange={e => setQ(e.target.value)} placeholder={`ชื่อเครื่อง เลข${unitName} IP`} aria-label="ค้นหาเครื่อง" /></label>
                    <select className="form-input" value={sort} onChange={e => setSort(e.target.value as keyof typeof SORTS)} aria-label="เรียงตาม">
                        {Object.entries(SORTS).map(([id, s]) => <option key={id} value={id}>{s.label}</option>)}
                    </select>
                </div>
            </div>
            {unseen > 0 && <p className="nt-banner">เราเตอร์เห็นเครื่องมากกว่าที่ส่งมาได้ {unseen.toLocaleString('th-TH')} เครื่อง</p>}
            {list.length === 0
                ? <div className="card rt-empty"><p>{needle ? 'ไม่พบเครื่องที่ค้นหา' : filter === 'online' ? 'ตอนนี้ไม่มีเครื่องใช้เน็ตอยู่' : 'ไม่มีเครื่องในกลุ่มนี้'}</p></div>
                : (
                    <ul className="card nt-list">
                        {list.slice(0, limit).map(d => {
                            const room = d.room_id ? roomOf.get(d.room_id) : undefined;
                            return (
                                <li key={d.mac}>
                                    <button type="button" className="nt-row" onClick={() => onOpen(d.mac)}>
                                        <span className="nt-row-main">
                                            <strong>{deviceLabel(d)}</strong>
                                            <span className="nt-sub">{[room ? `${unitName} ${room}` : `ยังไม่ระบุ${unitName}`, d.online ? d.online.ip : `ล่าสุด ${ago(d.last_seen, data.now)}`, d.online?.signal !== undefined && `สัญญาณ ${d.online.signal} dBm`].filter(Boolean).join(' · ')}</span>
                                        </span>
                                        <span className="nt-row-tags">
                                            {d.is_blocked && <span className="badge badge-danger">ตัดเน็ตอยู่</span>}
                                            {!d.is_blocked && hasLimit(d.limit) && <span className="badge badge-gray">จำกัด {formatRate(d.limit.down || d.limit.up)}</span>}
                                            {isNew(d, data.now) && <span className="badge badge-warning">ใหม่</span>}
                                        </span>
                                        <span className="nt-row-num"><strong>{d.online ? formatRate(d.online.rate_down) : '–'}</strong><span className="nt-sub">ตอนนี้</span></span>
                                        <span className="nt-row-num"><strong>{formatBytes(d.today[0] + d.today[1])}</strong><span className="nt-sub">วันนี้</span></span>
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                )}
            {list.length > limit && <button type="button" className="btn btn-outline nt-more" onClick={() => setLimit(n => n + PAGE)}>แสดงเพิ่ม (เหลือ {(list.length - limit).toLocaleString('th-TH')} เครื่อง)</button>}
        </section>
    );
}

function Rooms({ data, rooms, unitName, onOpen }: { data: NetworkOverview; rooms: Room[]; unitName: string; onOpen: (id: string) => void }) {
    const [q, setQ] = useState('');
    const rows = useMemo(() => {
        const by = new Map<string, DeviceView[]>();
        for (const d of data.devices) if (d.room_id) by.set(d.room_id, [...(by.get(d.room_id) ?? []), d]);
        return rooms.filter(r => r.is_active || data.rooms[r.id]).map(r => ({ room: r, devices: by.get(r.id) ?? [], policy: data.rooms[r.id] }))
            .sort((a, b) => a.room.room_number.localeCompare(b.room.room_number, 'th', { numeric: true }));
    }, [data, rooms]);
    const list = rows.filter(r => r.room.room_number.toLowerCase().includes(q.trim().toLowerCase()));
    return (
        <section>
            <div className="nt-filters">
                <p className="nt-sub">HorCare รู้เฉพาะเครื่องที่ระบุ{unitName}ไว้แล้ว (แตะที่เครื่องในแท็บ "เครื่อง" เพื่อระบุ)</p>
                <div className="nt-find"><label className="nt-search"><Search size={15} aria-hidden /><input className="form-input" value={q} onChange={e => setQ(e.target.value)} placeholder={`ค้นหาเลข${unitName}`} aria-label={`ค้นหาเลข${unitName}`} /></label></div>
            </div>
            {list.length === 0 ? <div className="card rt-empty"><p>{rows.length ? `ไม่พบ${unitName}ที่ค้นหา` : `สาขานี้ยังไม่มี${unitName}`}</p></div> : (
                <ul className="card nt-list">
                    {list.map(({ room, devices, policy }) => (
                        <li key={room.id}>
                            <button type="button" className="nt-row" onClick={() => onOpen(room.id)}>
                                <span className="nt-row-main"><strong>{unitName} {room.room_number}</strong><span className="nt-sub">{devices.length ? `${devices.length} เครื่อง · ใช้อยู่ ${devices.filter(d => d.online).length}` : 'ยังไม่มีเครื่อง'}</span></span>
                                <span className="nt-row-tags">
                                    {policy?.blocked && <span className="badge badge-danger">ตัดเน็ตทั้ง{unitName}</span>}
                                    {!policy?.blocked && hasLimit(policy?.limit) && <span className="badge badge-gray">รวม {formatRate(policy.limit.down || policy.limit.up)}</span>}
                                </span>
                                <span className="nt-row-num"><strong>{formatRate(devices.reduce((n, d) => n + (d.online?.rate_down ?? 0), 0))}</strong><span className="nt-sub">ตอนนี้</span></span>
                                <span className="nt-row-num"><strong>{formatBytes(devices.reduce((n, d) => n + d.today[0] + d.today[1], 0))}</strong><span className="nt-sub">วันนี้</span></span>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}

const eventText = (e: NetEvent): string => {
    if (e.type === 'silent') return `ขาดการติดต่อ ${upFor((e.at - e.from) / 1000)} ตั้งแต่ ${clock(e.from)}`;
    return e.type === 'connected' ? 'เชื่อมกับ HorCare ครั้งแรก' : 'เราเตอร์รีสตาร์ท (ไฟดับ ถูกถอดปลั๊ก หรือสั่งรีสตาร์ท)';
};

function Events({ gateways }: { gateways: GatewayView[] }) {
    const list = gateways.flatMap(g => g.events.map(e => ({ ...e, router: g.name }))).sort((a, b) => b.at - a.at);
    return (
        <section>
            <p className="nt-sub nt-events-note">ใครสั่งตัดเน็ตหรือจำกัดความเร็ว ดูได้ในประวัติการใช้งานของหน้า "ความปลอดภัย"</p>
            <ul className="card nt-list">
                {list.map(e => <li key={`${e.router}${e.at}${e.type}`} className="nt-event"><Wifi size={16} aria-hidden /><span><strong>{eventText(e)}</strong><span className="nt-sub">{e.router} · {clock(e.at)}</span></span></li>)}
            </ul>
        </section>
    );
}
