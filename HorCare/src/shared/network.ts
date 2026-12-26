// แอดมินเน็ต: what the MikroTik agent reports, what HorCare keeps about it, and what it asks the router to do.
// Pure, used by the router endpoint (api/_net-agent.ts), the screen's API (api/_network.ts) and the screen.
//
// The router always calls HorCare (outbound HTTPS), so no port is opened on site. HorCare answers with the wanted state
// as plain data (who is blocked, which speeds); the script on the router knows only those few actions.

export const MAC_RE = /^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/;
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/** Oldest RouterOS with a built-in list of certificate authorities: the router can check it is really talking to HorCare. */
export const MIN_ROUTEROS = '7.19';
/** Reports every minute, or every 10 seconds while someone has the screen open. */
export const IDLE_SECONDS = 60;
export const WATCHED_SECONDS = 10;
export const WATCH_MS = 2 * 60_000;
/** No report for this long: HorCare no longer knows what the network looks like. */
export const LATE_MS = 3 * 60_000;
export const SETUP_CODE_MS = 60 * 60_000;
/** Devices in one report (RouterOS sends at most 64 KB). */
export const MAX_REPORT_DEVICES = 500;
export const MAX_KNOWN_DEVICES = 3000;
export const FORGET_AFTER_MS = 60 * 86_400_000;
export const MAX_BLOCKED = 500;
export const MAX_GATEWAYS = 5;
export const NET_LIMITS = { gateway: 60, name: 60, ssid: 32, password: 63, place: 60, note: 120 } as const;
const HIST_MS = 5 * 60_000;
const HIST_POINTS = 288;
const MAX_EVENTS = 50;

/** Speed limit in bits per second; 0 = no limit in that direction. */
export interface Speed { down: number; up: number }

export interface KnownDevice {
  /** name the device gave itself (DHCP) */
  host?: string;
  /** name given in HorCare */
  name?: string;
  room_id?: string;
  blocked?: boolean;
  /** ms; the block ends by itself at this time */
  blocked_until?: number;
  limit?: Speed;
  first_seen: number;
  last_seen: number;
}
export interface RoomPolicy { blocked?: boolean; limit?: Speed }
export interface NetSettings {
  /** for each device that has no limit of its own or of its room */
  default_limit?: Speed;
  /** keep all traffic out of FastTrack so every byte is counted (costs router CPU) */
  count_all?: boolean;
}
export interface NetConfig { devices: Record<string, KnownDevice>; rooms: Record<string, RoomPolicy>; settings: NetSettings }
export const emptyNetConfig = (): NetConfig => ({ devices: {}, rooms: {}, settings: {} });

export interface OnlineDevice {
  ip: string; host?: string; port?: string;
  /** totals the router counts; they restart from 0 with the router */
  bytes_down: number; bytes_up: number;
  rate_down: number; rate_up: number;
  idle?: number;
  /** only when the MikroTik itself is the Wi-Fi access point */
  signal?: number; ssid?: string;
}
export interface RouterInfo {
  version: string; board: string; uptime: number; cpu: number;
  mem_free: number; mem_total: number; wan_port: string;
  wan_rx: number; wan_tx: number;
  fasttrack: boolean;
  /** devices found, also when more than fit in the report */
  count: number;
}
export interface AgentReport { info: RouterInfo; devices: Record<string, OnlineDevice> }

export type NetEvent = { at: number; type: 'connected' | 'restarted' } | { at: number; type: 'silent'; from: number };
/** [start of the 5 minutes, most devices, highest download, highest upload] */
export type HistPoint = [number, number, number, number];
export interface DayUsage { date: string; down: number; up: number; devices: Record<string, [number, number]> }
export interface LiveState {
  at: number; info: RouterInfo; devices: Record<string, OnlineDevice>;
  rate_down: number; rate_up: number;
  today: DayUsage; hist: HistPoint[]; events: NetEvent[];
}

// ── reading a report ────────────────────────────────────────────────────────

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const count = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0; };
// a device names itself, so its name is untrusted text: control characters out, length capped
// eslint-disable-next-line no-control-regex
const text = (v: unknown, max: number): string => (typeof v === 'string' || typeof v === 'number' ? String(v) : '').replace(/[\u0000-\u001f\u007f\ufffd]/g, '').trim().slice(0, max);

export function cleanMac(v: unknown): string | null {
  const m = typeof v === 'string' ? v.trim().toUpperCase().replace(/-/g, ':') : '';
  return MAC_RE.test(m) ? m : null;
}

/** A phone that hides its real address ("Private Wi-Fi address") uses one with this bit set, and may change it. */
export const isPrivateMac = (mac: string): boolean => (parseInt(mac.slice(0, 2), 16) & 2) === 2;

/** The router's JSON → a report, or null when it is not one. Devices: [mac, ip, host, port, down, up, rateDown, rateUp, idle, signal, ssid]. */
export function parseReport(body: unknown): AgentReport | null {
  const b = obj(body);
  if (b.v !== 1 || !Array.isArray(b.d)) return null;
  const devices: Record<string, OnlineDevice> = {};
  for (const row of b.d.slice(0, MAX_REPORT_DEVICES) as unknown[]) {
    if (!Array.isArray(row)) continue;
    const mac = cleanMac(row[0]);
    const ip = typeof row[1] === 'string' && IPV4_RE.test(row[1]) ? row[1] : null;
    if (!mac || !ip) continue;
    const d: OnlineDevice = { ip, bytes_down: count(row[4]), bytes_up: count(row[5]), rate_down: count(row[6]), rate_up: count(row[7]) };
    const host = text(row[2], 64), port = text(row[3], 40), ssid = text(row[10], 32);
    if (host) d.host = host;
    if (port) d.port = port;
    if (ssid) d.ssid = ssid;
    if (typeof row[8] === 'number' && row[8] >= 0) d.idle = Math.floor(row[8]);
    const signal = parseInt(String(row[9] ?? ''), 10);
    if (Number.isFinite(signal) && signal < 0 && signal > -130) d.signal = signal;
    devices[mac] = d;
  }
  return {
    devices,
    info: {
      version: text(b.ver, 20), board: text(b.board, 60), uptime: count(b.up), cpu: Math.min(100, count(b.cpu)),
      mem_free: count(b.mf), mem_total: count(b.mt), wan_port: text(b.wi, 40), wan_rx: count(b.wr), wan_tx: count(b.wt),
      fasttrack: b.ft === true, count: Math.max(count(b.n), Object.keys(devices).length),
    },
  };
}

// ── keeping it ──────────────────────────────────────────────────────────────

/** Calendar day in Thailand. */
export const thaiDay = (ms: number): string => new Date(ms + 7 * 3_600_000).toISOString().slice(0, 10);
/** Counters restart at 0 when the router does. The first sight of a counter counts nothing: we don't know since when it runs. */
const delta = (now: number, before: number | undefined): number => (before === undefined ? 0 : now >= before ? now - before : now);

/** The new live state, plus the finished day when midnight has passed since the last report. */
export function mergeReport(prev: LiveState | null, r: AgentReport, now: number): { live: LiveState; finished: DayUsage | null } {
  const day = thaiDay(now);
  const rolled = !!prev && prev.today.date !== day;
  const today: DayUsage = prev && !rolled ? { ...prev.today, devices: { ...prev.today.devices } } : { date: day, down: 0, up: 0, devices: {} };
  const events = [...(prev?.events ?? [])];
  let rate_down = 0, rate_up = 0;
  if (!prev) {
    events.push({ at: now, type: 'connected' });
  } else {
    if (now - prev.at > LATE_MS) events.push({ at: now, type: 'silent', from: prev.at });
    if (r.info.uptime < prev.info.uptime) events.push({ at: now, type: 'restarted' });
    const down = delta(r.info.wan_rx, prev.info.wan_rx), up = delta(r.info.wan_tx, prev.info.wan_tx);
    // another WAN port means other counters: skip that one interval
    if (r.info.wan_port === prev.info.wan_port) {
      today.down += down; today.up += up;
      const secs = Math.max(1, (now - prev.at) / 1000);
      rate_down = Math.round(down * 8 / secs); rate_up = Math.round(up * 8 / secs);
    }
    for (const [mac, d] of Object.entries(r.devices)) {
      const was = prev.devices[mac];
      const dd = delta(d.bytes_down, was?.bytes_down), du = delta(d.bytes_up, was?.bytes_up);
      if (!dd && !du) continue;
      const t = today.devices[mac] ?? [0, 0];
      today.devices[mac] = [t[0] + dd, t[1] + du];
    }
  }
  const slot = now - (now % HIST_MS);
  const hist = (prev?.hist ?? []).filter(h => h[0] > now - HIST_POINTS * HIST_MS);
  const last = hist[hist.length - 1];
  if (last && last[0] === slot) hist[hist.length - 1] = [slot, Math.max(last[1], r.info.count), Math.max(last[2], rate_down), Math.max(last[3], rate_up)];
  else hist.push([slot, r.info.count, rate_down, rate_up]);
  return {
    live: { at: now, info: r.info, devices: r.devices, rate_down, rate_up, today, hist, events: events.slice(-MAX_EVENTS) },
    finished: rolled ? prev.today : null,
  };
}

/** A device someone named, put in a room, blocked or limited is never forgotten. */
const isKept = (d: KnownDevice): boolean => !!(d.name || d.room_id || d.blocked || d.limit);

/** Adds new devices and freshens "last seen" (at most hourly, to save writes). Returns null when nothing needs saving. */
export function rememberDevices(cfg: NetConfig, online: Record<string, OnlineDevice>, now: number): NetConfig | null {
  let changed = false;
  const devices = { ...cfg.devices };
  for (const [mac, d] of Object.entries(online)) {
    const k = devices[mac];
    if (!k) { devices[mac] = { ...(d.host ? { host: d.host } : {}), first_seen: now, last_seen: now }; changed = true; continue; }
    if (now - k.last_seen > 3_600_000 || (d.host && d.host !== k.host)) { devices[mac] = { ...k, ...(d.host ? { host: d.host } : {}), last_seen: now }; changed = true; }
  }
  for (const [mac, k] of Object.entries(devices)) {
    if (k.blocked && k.blocked_until && k.blocked_until <= now) { const n = { ...k }; delete n.blocked; delete n.blocked_until; devices[mac] = n; changed = true; }
  }
  if (!changed) return null;
  for (const [mac, k] of Object.entries(devices)) if (!isKept(k) && now - k.last_seen > FORGET_AFTER_MS) delete devices[mac];
  const extra = Object.keys(devices).length - MAX_KNOWN_DEVICES;
  if (extra > 0) Object.entries(devices).filter(([, k]) => !isKept(k)).sort((a, b) => a[1].last_seen - b[1].last_seen).slice(0, extra).forEach(([mac]) => delete devices[mac]);
  return { ...cfg, devices };
}

// ── what the router should do ───────────────────────────────────────────────

export const hasLimit = (s: Speed | undefined): s is Speed => !!s && (s.down > 0 || s.up > 0);
export function isBlocked(cfg: NetConfig, mac: string, now: number): boolean {
  const d = cfg.devices[mac];
  if (!d) return false;
  if (d.blocked && (!d.blocked_until || d.blocked_until > now)) return true;
  return !!(d.room_id && cfg.rooms[d.room_id]?.blocked);
}

export interface Wanted {
  /** MAC addresses with no internet */
  b: string[];
  /** [queue key, "ip/32,ip/32", "up/down" in bit/s]; the devices of one room share its limit */
  q: [string, string, string][];
  /** addresses kept out of FastTrack so limits hold and bytes are counted */
  s: string[];
}
export const NOTHING_WANTED: Wanted = { b: [], q: [], s: [] };

/** The wanted state for one router, from the settings and the devices it sees now. */
export function wantedState(cfg: NetConfig, online: Record<string, OnlineDevice>, now: number): Wanted {
  const b = Object.keys(cfg.devices).filter(mac => isBlocked(cfg, mac, now)).sort().slice(0, MAX_BLOCKED);
  const blocked = new Set(b);
  const q: Wanted['q'] = [];
  const rooms = new Map<string, string[]>();
  const slow: string[] = [];
  const rate = (s: Speed) => `${s.up}/${s.down}`;
  for (const mac of Object.keys(online).sort()) {
    if (blocked.has(mac)) continue;
    const ip = online[mac].ip;
    const k = cfg.devices[mac];
    const room = k?.room_id;
    if (hasLimit(k?.limit)) q.push([mac, `${ip}/32`, rate(k.limit)]);
    else if (room && hasLimit(cfg.rooms[room]?.limit)) { rooms.set(room, [...(rooms.get(room) ?? []), `${ip}/32`]); }
    else if (hasLimit(cfg.settings.default_limit)) q.push([mac, `${ip}/32`, rate(cfg.settings.default_limit)]);
    else continue;
    slow.push(ip);
  }
  for (const [room, ips] of rooms) q.push([room, ips.join(','), rate(cfg.rooms[room].limit!)]);
  return { b, q, s: cfg.settings.count_all ? ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'] : slow };
}

// ── what the screen shows ───────────────────────────────────────────────────

export type GatewayStatus = 'waiting' | 'reporting' | 'silent';
export interface GatewayView {
  id: string; name: string; status: GatewayStatus; last_at: number | null;
  info: RouterInfo | null; online: number; rate_down: number; rate_up: number;
  today: { down: number; up: number }; hist: HistPoint[]; events: NetEvent[];
  reboot: 'queued' | 'sent' | null;
}
export interface DeviceView extends KnownDevice {
  mac: string; gateway_id?: string; online?: OnlineDevice; today: [number, number];
  /** blocked now, by itself or through its room */
  is_blocked: boolean;
}
export interface NetworkOverview {
  now: number; gateways: GatewayView[]; devices: DeviceView[]; rooms: Record<string, RoomPolicy>; settings: NetSettings;
  /** the owner: may connect and remove routers, restart them and change network-wide settings */
  is_owner: boolean;
}
export function gatewayStatus(lastAt: number | null | undefined, now: number): GatewayStatus {
  return !lastAt ? 'waiting' : now - lastAt > LATE_MS ? 'silent' : 'reporting';
}

export const deviceLabel = (d: { name?: string; host?: string; mac: string }): string => d.name || d.host || d.mac;

export function formatBytes(n: number): string {
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n, i = -1;
  do { v /= 1024; i++; } while (v >= 1024 && i < units.length - 1);
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
export function formatRate(bps: number): string {
  if (bps < 1000) return '0 Kbps';
  if (bps < 1_000_000) return `${Math.round(bps / 1000)} Kbps`;
  const m = bps / 1_000_000;
  return `${m >= 100 ? Math.round(m) : Number(m.toFixed(1))} Mbps`;
}

/** Speeds are typed in Mbps. '' = no limit; null = not a speed. */
export function parseMbps(s: string): number | null {
  const t = s.trim();
  if (!t) return 0;
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(t)) return null;
  const bps = Math.round(Number(t) * 1_000_000);
  return bps >= 64_000 && bps <= 10_000_000_000 ? bps : null;
}
export const cleanSpeed = (v: unknown): Speed | null => {
  const o = obj(v);
  const ok = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && (n === 0 || (n >= 64_000 && n <= 10_000_000_000));
  return ok(o.down) && ok(o.up) ? { down: o.down, up: o.up } : null;
};

// ── Wi-Fi QR ────────────────────────────────────────────────────────────────

export type WifiSecurity = 'WPA' | 'nopass';
export interface WifiNetwork { id: string; ssid: string; password: string; security: WifiSecurity; hidden: boolean; place?: string; note?: string }
export type WifiFields = Omit<WifiNetwork, 'id'>;

// eslint-disable-next-line no-control-regex
const HAS_CONTROL = /[\u0000-\u001f\u007f]/;
/** Same checks on the screen and on the server; the texts are what the person reads. */
export function cleanWifi(v: unknown): { ok: true; fields: WifiFields } | { ok: false; field: 'ssid' | 'password'; message: string } {
  const o = obj(v);
  // spaces at the ends are legal in both, and dropping one would print a QR that does not work
  const ssid = typeof o.ssid === 'string' ? o.ssid : '';
  const password = typeof o.password === 'string' ? o.password : '';
  const security: WifiSecurity = o.security === 'nopass' ? 'nopass' : 'WPA';
  const bytes = new TextEncoder().encode(ssid).length;
  if (!ssid.trim() || HAS_CONTROL.test(ssid)) return { ok: false, field: 'ssid', message: 'ใส่ชื่อ WiFi ให้ตรงกับที่ขึ้นในมือถือ' };
  if (bytes > NET_LIMITS.ssid) return { ok: false, field: 'ssid', message: 'ชื่อ WiFi ยาวเกินไป (อังกฤษไม่เกิน 32 ตัว ภาษาไทยประมาณ 10 ตัว)' };
  if (security === 'WPA' && !/^[\x20-\x7e]{8,63}$/.test(password)) return { ok: false, field: 'password', message: 'รหัส WiFi ต้องมี 8 ถึง 63 ตัว เป็นตัวอังกฤษ ตัวเลข หรือสัญลักษณ์' };
  const place = text(o.place, NET_LIMITS.place), note = text(o.note, NET_LIMITS.note);
  return { ok: true, fields: { ssid, password: security === 'WPA' ? password : '', security, hidden: o.hidden === true, ...(place ? { place } : {}), ...(note ? { note } : {}) } };
}

/** The text phones read as "join this Wi-Fi". \ ; , : " are escaped with a backslash. */
export function wifiQrText(w: Pick<WifiNetwork, 'ssid' | 'password' | 'security' | 'hidden'>): string {
  const esc = (s: string) => s.replace(/([\\;,:"])/g, '\\$1');
  return `WIFI:T:${w.security};S:${esc(w.ssid)};${w.security === 'WPA' ? `P:${esc(w.password)};` : ''}${w.hidden ? 'H:true;' : ''};`;
}
