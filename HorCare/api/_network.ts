/**
 * /api/network — the screen side of แอดมินเน็ต (paid: HorCare Pro and above, or the trial).
 *
 * Everyone with property.update on the building (the owner, a property manager) sees who is online, names devices, puts
 * them in rooms, blocks and limits them. Connecting, removing and restarting a router, the network-wide settings and the
 * Wi-Fi passwords are the owner's alone. Every change goes to the activity log; a password never does.
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { randomUUID } from 'node:crypto';
import { db } from './_firebase.js';
import { writeAudit } from './_audit.js';
import { authorize, buildingExists, type AuthContext } from './_rbac.js';
import { agentUrl } from './_net-agent.js';
import { installCommand } from './_net-agent-script.js';
import { buildingPath, changeConfig, hashToken, newToken, readConfig, readLive, readUsage, usageId, type GatewayDoc, type TokenDoc } from './_net-store.js';
import type { AuditAction } from '../src/shared/audit.js';
import {
    cleanMac, cleanSpeed, cleanWifi, deviceLabel, gatewayStatus, hasLimit, isBlocked, MAX_BLOCKED, MAX_GATEWAYS, NET_LIMITS, SETUP_CODE_MS, thaiDay, WATCH_MS,
    type DeviceView, type GatewayView, type KnownDevice, type LiveState, type NetConfig, type NetworkOverview, type RoomPolicy, type WifiNetwork,
} from '../src/shared/network.js';

export const config = { maxDuration: 15 };

const OWNER_ONLY = new Set(['gateway_add', 'gateway_setup', 'gateway_rename', 'gateway_delete', 'reboot', 'settings_save', 'wifi_save', 'wifi_delete']);
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const MAX_WIFI = 50;
const USAGE_DAYS = 14;

type Body = Record<string, unknown>;
interface Ctx { auth: AuthContext; base: string; buildingId: string; body: Body; req: VercelRequest; res: VercelResponse }

export default async function handler(req: VercelRequest, res: VercelResponse) {
    if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
    const body = (req.body ?? {}) as Body;
    const auth = await authorize(req, res, { ownerUid: body.owner_uid, buildingId: body.building_id, permission: 'property.update', plan: 'pro' });
    if (!auth) return;
    const buildingId = typeof body.building_id === 'string' ? body.building_id : '';
    if (!ID_RE.test(buildingId) || !(await buildingExists(auth.ownerUid, buildingId))) return res.status(404).json({ error: 'building_not_found' });
    const action = String(body.action ?? '');
    if (OWNER_ONLY.has(action) && !auth.isOwner) return res.status(403).json({ error: 'owner_only', message: 'เฉพาะเจ้าของทำรายการนี้ได้' });
    const ctx: Ctx = { auth, base: buildingPath(auth.ownerUid, buildingId), buildingId, body, req, res };
    switch (action) {
        case 'overview': return overview(ctx);
        case 'usage': return usage(ctx);
        case 'gateway_add': return gatewayAdd(ctx);
        case 'gateway_setup': return gatewaySetup(ctx);
        case 'gateway_rename': return gatewayRename(ctx);
        case 'gateway_delete': return gatewayDelete(ctx);
        case 'reboot': return reboot(ctx);
        case 'device_save': return deviceSave(ctx);
        case 'device_forget': return deviceForget(ctx);
        case 'room_save': return roomSave(ctx);
        case 'settings_save': return settingsSave(ctx);
        case 'wifi_list': return wifiList(ctx);
        case 'wifi_save': return wifiSave(ctx);
        case 'wifi_delete': return wifiDelete(ctx);
        default: return res.status(400).json({ error: 'unknown_action' });
    }
}

const audit = (c: Ctx, action: AuditAction, id: string, label: string, before: unknown, after: unknown, note?: string) => writeAudit({
    ownerUid: c.auth.ownerUid, propertyId: c.buildingId, userId: c.auth.uid, userName: c.auth.displayName, role: c.auth.role,
    action, resourceType: 'network', resourceId: id, resourceLabel: label, before, after, note, req: c.req,
});
const bad = (c: Ctx, error: string, message: string) => c.res.status(400).json({ error, message });
const idOf = (v: unknown): string | null => (typeof v === 'string' && ID_RE.test(v) ? v : null);
const nameOf = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

async function gatewayOf(c: Ctx) {
    const id = idOf(c.body.gateway_id);
    const snap = id ? await db.doc(`${c.base}/net_gateways/${id}`).get() : null;
    if (!snap?.exists) { c.res.status(404).json({ error: 'gateway_not_found', message: 'ไม่พบเราเตอร์นี้ อาจถูกถอดไปแล้ว' }); return null; }
    return { id: id!, ref: snap.ref, doc: snap.data() as GatewayDoc };
}

// ── looking ─────────────────────────────────────────────────────────────────

async function overview(c: Ctx) {
    const now = Date.now();
    const [gws, lives, cfg] = await Promise.all([
        db.collection(`${c.base}/net_gateways`).get(), db.collection(`${c.base}/net_live`).get(), readConfig(c.base),
    ]);
    const liveOf = new Map(lives.docs.map(d => [d.id, readLive(d.data())]));
    const today = thaiDay(now);
    const gateways: GatewayView[] = [];
    const seen = new Map<string, { gateway: string; live: LiveState; fresh: boolean }>();
    const usedToday = new Map<string, [number, number]>();
    for (const d of gws.docs) {
        const g = d.data() as GatewayDoc;
        const live = liveOf.get(d.id) ?? null;
        const status = gatewayStatus(live?.at, now);
        // the router reports faster while someone is looking
        if ((g.watch_until ?? 0) < now + WATCH_MS / 2) await d.ref.update({ watch_until: now + WATCH_MS });
        const isToday = live?.today.date === today;
        gateways.push({
            id: d.id, name: g.name, status, last_at: live?.at ?? null, info: live?.info ?? null,
            // an old report says nothing about now
            online: live && status === 'reporting' ? live.info.count : 0,
            rate_down: live && status === 'reporting' ? live.rate_down : 0, rate_up: live && status === 'reporting' ? live.rate_up : 0,
            today: isToday ? { down: live!.today.down, up: live!.today.up } : { down: 0, up: 0 },
            hist: live?.hist ?? [], events: live?.events ?? [],
            reboot: rebootState(g, live, now),
        });
        if (!live) continue;
        for (const mac of Object.keys(live.devices)) if (!seen.get(mac)?.fresh) seen.set(mac, { gateway: d.id, live, fresh: status === 'reporting' });
        if (isToday) for (const [mac, [down, up]] of Object.entries(live.today.devices)) { const t = usedToday.get(mac) ?? [0, 0]; usedToday.set(mac, [t[0] + down, t[1] + up]); }
    }
    gateways.sort((a, b) => a.name.localeCompare(b.name, 'th', { numeric: true }));
    const devices = Object.entries(cfg.devices).map(([mac, k]): DeviceView => {
        const s = seen.get(mac);
        return {
            ...k, mac, today: usedToday.get(mac) ?? [0, 0], is_blocked: isBlocked(cfg, mac, now),
            ...(s ? { gateway_id: s.gateway, last_seen: Math.max(k.last_seen, s.live.at) } : {}),
            ...(s?.fresh ? { online: s.live.devices[mac] } : {}),
        };
    });
    const out: NetworkOverview = { now, gateways, devices, rooms: cfg.rooms, settings: cfg.settings, is_owner: c.auth.isOwner };
    return c.res.status(200).json(out);
}

function rebootState(g: GatewayDoc, live: LiveState | null, now: number): GatewayView['reboot'] {
    const r = g.reboot;
    if (!r || now - r.at > 10 * 60_000) return null;
    if (!r.sent_at) return 'queued';
    // back again: a report made after the order, by a router that has been up for less time than that
    return live && live.at > r.sent_at && live.info.uptime * 1000 < live.at - r.sent_at + 5000 ? null : 'sent';
}

/** The last 14 days: whole property, or one device. */
async function usage(c: Ctx) {
    const mac = c.body.mac === undefined ? null : cleanMac(c.body.mac);
    if (c.body.mac !== undefined && !mac) return bad(c, 'invalid_device', 'ไม่พบเครื่องนี้');
    const now = Date.now();
    const days = Array.from({ length: USAGE_DAYS }, (_, i) => thaiDay(now - (USAGE_DAYS - 1 - i) * 86_400_000));
    const gws = await db.collection(`${c.base}/net_gateways`).get();
    const total = new Map(days.map(d => [d, { date: d, down: 0, up: 0 }]));
    const refs = gws.docs.flatMap(g => [db.doc(`${c.base}/net_live/${g.id}`), ...days.slice(0, -1).map(d => db.doc(`${c.base}/net_usage/${usageId(g.id, d)}`))]);
    const snaps = refs.length ? await db.getAll(...refs) : [];
    for (const s of snaps) {
        const day = s.ref.path.includes('/net_live/') ? readLive(s.data())?.today : readUsage(s.data());
        const t = day && total.get(day.date);
        if (!t) continue;
        const [down, up] = mac ? day.devices[mac] ?? [0, 0] : [day.down, day.up];
        t.down += down; t.up += up;
    }
    return c.res.status(200).json({ days: [...total.values()] });
}

// ── routers ─────────────────────────────────────────────────────────────────

/** A new one-hour code for this router, and the line to paste. */
async function issueSetup(c: Ctx, gatewayId: string, old?: string) {
    const code = newToken().slice(0, 32);
    const batch = db.batch();
    if (old) batch.delete(db.doc(`net_tokens/${old}`));
    const expires_at = Date.now() + SETUP_CODE_MS;
    batch.set(db.doc(`net_tokens/${hashToken(code)}`), { owner_uid: c.auth.ownerUid, building_id: c.buildingId, gateway_id: gatewayId, kind: 'setup', expires_at } satisfies TokenDoc);
    batch.update(db.doc(`${c.base}/net_gateways/${gatewayId}`), { setup_hash: hashToken(code) });
    await batch.commit();
    return { command: installCommand(agentUrl(), code), expires_at };
}

async function gatewayAdd(c: Ctx) {
    const name = nameOf(c.body.name, NET_LIMITS.gateway);
    if (!name) return bad(c, 'name_required', 'ใส่ชื่อเราเตอร์');
    if ((await db.collection(`${c.base}/net_gateways`).get()).size >= MAX_GATEWAYS) return bad(c, 'too_many', `เชื่อมเราเตอร์ได้ไม่เกิน ${MAX_GATEWAYS} ตัวต่อสาขา`);
    const id = randomUUID().slice(0, 18);
    await db.doc(`${c.base}/net_gateways/${id}`).set({ name, created_at: Date.now(), created_by: c.auth.uid } satisfies GatewayDoc);
    const setup = await issueSetup(c, id);
    await audit(c, 'CREATE', id, name, null, { name });
    return c.res.status(200).json({ id, ...setup });
}

async function gatewaySetup(c: Ctx) {
    const g = await gatewayOf(c);
    if (!g) return;
    return c.res.status(200).json({ id: g.id, ...(await issueSetup(c, g.id, g.doc.setup_hash)) });
}

async function gatewayRename(c: Ctx) {
    const g = await gatewayOf(c);
    if (!g) return;
    const name = nameOf(c.body.name, NET_LIMITS.gateway);
    if (!name) return bad(c, 'name_required', 'ใส่ชื่อเราเตอร์');
    await g.ref.update({ name });
    await audit(c, 'UPDATE', g.id, name, { name: g.doc.name }, { name });
    return c.res.status(200).json({ ok: true });
}

/** The agent's token stays, pointing at nothing: the router's next call is told to clean itself up. */
async function gatewayDelete(c: Ctx) {
    const g = await gatewayOf(c);
    if (!g) return;
    const batch = db.batch();
    if (g.doc.setup_hash) batch.delete(db.doc(`net_tokens/${g.doc.setup_hash}`));
    batch.delete(db.doc(`${c.base}/net_live/${g.id}`));
    batch.delete(g.ref);
    await batch.commit();
    const days = await db.collection(`${c.base}/net_usage`).where('gateway_id', '==', g.id).get();
    await Promise.all(days.docs.map(d => d.ref.delete()));
    await audit(c, 'DELETE', g.id, g.doc.name, { name: g.doc.name }, null);
    return c.res.status(200).json({ ok: true });
}

async function reboot(c: Ctx) {
    const g = await gatewayOf(c);
    if (!g) return;
    await g.ref.update({ reboot: { at: Date.now() } });
    await audit(c, 'UPDATE', g.id, g.doc.name, null, null, 'สั่งรีสตาร์ทเราเตอร์');
    return c.res.status(200).json({ ok: true });
}

// ── devices, rooms, settings ────────────────────────────────────────────────

const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const blockedCount = (cfg: NetConfig, now: number) => Object.keys(cfg.devices).filter(m => isBlocked(cfg, m, now)).length;
const TOO_MANY_BLOCKED = `บล็อกได้ไม่เกิน ${MAX_BLOCKED} เครื่อง`;

/** Changes only the fields that were sent: name, room_id (null = none), blocked (with blocked_until), limit (null = none). */
async function deviceSave(c: Ctx) {
    const mac = cleanMac(c.body.mac);
    if (!mac) return bad(c, 'invalid_device', 'ไม่พบเครื่องนี้');
    const b = c.body;
    const now = Date.now();
    let roomId: string | null | undefined;
    if (own(b, 'room_id')) {
        roomId = b.room_id === null ? null : idOf(b.room_id);
        if (b.room_id !== null && (!roomId || !(await db.doc(`${c.base}/rooms/${roomId}`).get()).exists)) return bad(c, 'room_not_found', 'ไม่พบห้องนี้');
    }
    const limit = b.limit === null ? null : own(b, 'limit') ? cleanSpeed(b.limit) : undefined;
    if (own(b, 'limit') && b.limit !== null && !limit) return bad(c, 'invalid_limit', 'ความเร็วไม่ถูกต้อง');
    const until = own(b, 'blocked_until') && b.blocked_until !== null ? Number(b.blocked_until) : undefined;
    if (until !== undefined && !(until > now && until < now + 366 * 86_400_000)) return bad(c, 'invalid_until', 'เวลาไม่ถูกต้อง');

    let before: KnownDevice | undefined, after: KnownDevice | undefined, full = false;
    await changeConfig(c.base, cfg => {
        const cur = own(cfg.devices, mac) ? cfg.devices[mac] : undefined;
        if (!cur) return null;
        const d: KnownDevice = { ...cur };
        if (own(b, 'name')) { const n = nameOf(b.name, NET_LIMITS.name); if (n) d.name = n; else delete d.name; }
        if (roomId !== undefined) { if (roomId) d.room_id = roomId; else delete d.room_id; }
        if (limit !== undefined) { if (limit && hasLimit(limit)) d.limit = limit; else delete d.limit; }
        if (own(b, 'blocked')) {
            delete d.blocked; delete d.blocked_until;
            if (b.blocked === true) { d.blocked = true; if (until) d.blocked_until = until; }
        }
        const next = { ...cfg, devices: { ...cfg.devices, [mac]: d } };
        if (blockedCount(next, now) > MAX_BLOCKED && blockedCount(next, now) > blockedCount(cfg, now)) { full = true; return null; }
        before = cur; after = d;
        return next;
    });
    if (full) return bad(c, 'too_many_blocked', TOO_MANY_BLOCKED);
    if (!after) return c.res.status(404).json({ error: 'device_not_found', message: 'ไม่พบเครื่องนี้ อาจถูกลบไปแล้ว' });
    const slim = (d?: KnownDevice) => d && { name: d.name ?? null, room_id: d.room_id ?? null, blocked: !!d.blocked, blocked_until: d.blocked_until ?? null, limit: d.limit ?? null };
    await audit(c, 'UPDATE', mac, deviceLabel({ ...after, mac }), slim(before), slim(after));
    return c.res.status(200).json({ ok: true });
}

async function deviceForget(c: Ctx) {
    const mac = cleanMac(c.body.mac);
    if (!mac) return bad(c, 'invalid_device', 'ไม่พบเครื่องนี้');
    let label: string | null = null;
    await changeConfig(c.base, cfg => {
        if (!own(cfg.devices, mac)) return null;
        label = deviceLabel({ ...cfg.devices[mac], mac });
        const devices = { ...cfg.devices };
        delete devices[mac];
        return { ...cfg, devices };
    });
    if (label) await audit(c, 'DELETE', mac, label, { mac }, null);
    return c.res.status(200).json({ ok: true });
}

async function roomSave(c: Ctx) {
    const id = idOf(c.body.room_id);
    const room = id ? await db.doc(`${c.base}/rooms/${id}`).get() : null;
    if (!id || !room?.exists) return bad(c, 'room_not_found', 'ไม่พบห้องนี้');
    const b = c.body;
    const limit = b.limit === null ? null : own(b, 'limit') ? cleanSpeed(b.limit) : undefined;
    if (own(b, 'limit') && b.limit !== null && !limit) return bad(c, 'invalid_limit', 'ความเร็วไม่ถูกต้อง');
    let before: RoomPolicy = {}, after: RoomPolicy = {}, full = false;
    const now = Date.now();
    await changeConfig(c.base, cfg => {
        before = own(cfg.rooms, id) ? cfg.rooms[id] : {};
        const p: RoomPolicy = { ...before };
        if (own(b, 'blocked')) { if (b.blocked === true) p.blocked = true; else delete p.blocked; }
        if (limit !== undefined) { if (limit && hasLimit(limit)) p.limit = limit; else delete p.limit; }
        const rooms = { ...cfg.rooms, [id]: p };
        if (!p.blocked && !p.limit) delete rooms[id];
        const next = { ...cfg, rooms };
        if (p.blocked && !before.blocked && blockedCount(next, now) > MAX_BLOCKED) { full = true; return null; }
        after = p;
        return next;
    });
    if (full) return bad(c, 'too_many_blocked', TOO_MANY_BLOCKED);
    await audit(c, 'UPDATE', id, `ห้อง ${String(room.data()?.room_number ?? id)}`, { blocked: !!before.blocked, limit: before.limit ?? null }, { blocked: !!after.blocked, limit: after.limit ?? null });
    return c.res.status(200).json({ ok: true });
}

async function settingsSave(c: Ctx) {
    const b = c.body;
    const limit = b.default_limit === null ? null : cleanSpeed(b.default_limit);
    if (b.default_limit !== null && !limit) return bad(c, 'invalid_limit', 'ความเร็วไม่ถูกต้อง');
    const settings = { ...(limit && hasLimit(limit) ? { default_limit: limit } : {}), ...(b.count_all === true ? { count_all: true } : {}) };
    let before: unknown = null;
    await changeConfig(c.base, cfg => { before = cfg.settings; return { ...cfg, settings }; });
    await audit(c, 'UPDATE', 'settings', 'ตั้งค่าแอดมินเน็ต', before, settings);
    return c.res.status(200).json({ ok: true });
}

// ── Wi-Fi for the QR cards ──────────────────────────────────────────────────

async function wifiList(c: Ctx) {
    const snap = await db.collection(`${c.base}/net_wifi`).get();
    const networks = snap.docs.map(d => ({ ...(d.data() as Omit<WifiNetwork, 'id'>), id: d.id }));
    networks.sort((a, b) => a.ssid.localeCompare(b.ssid, 'th', { numeric: true }));
    return c.res.status(200).json({ networks, is_owner: c.auth.isOwner });
}

async function wifiSave(c: Ctx) {
    const v = cleanWifi(c.body.wifi);
    if (!v.ok) return c.res.status(400).json({ error: 'invalid_wifi', field: v.field, message: v.message });
    const id = c.body.id === undefined ? randomUUID().slice(0, 18) : idOf(c.body.id);
    if (!id) return bad(c, 'wifi_not_found', 'ไม่พบ WiFi นี้');
    const ref = db.doc(`${c.base}/net_wifi/${id}`);
    const cur = await ref.get();
    if (c.body.id !== undefined && !cur.exists) return bad(c, 'wifi_not_found', 'ไม่พบ WiFi นี้');
    if (!cur.exists && (await db.collection(`${c.base}/net_wifi`).get()).size >= MAX_WIFI) return bad(c, 'too_many', `เก็บ WiFi ได้ไม่เกิน ${MAX_WIFI} ชื่อ`);
    await ref.set(v.fields);
    const old = cur.data();
    await audit(c, cur.exists ? 'UPDATE' : 'CREATE', id, v.fields.ssid, old ? { ssid: old.ssid } : null,
        { ssid: v.fields.ssid }, old && old.password !== v.fields.password ? 'เปลี่ยนรหัส WiFi ที่เก็บไว้' : undefined);
    return c.res.status(200).json({ id });
}

async function wifiDelete(c: Ctx) {
    const id = idOf(c.body.id);
    const snap = id ? await db.doc(`${c.base}/net_wifi/${id}`).get() : null;
    if (!id || !snap?.exists) return bad(c, 'wifi_not_found', 'ไม่พบ WiFi นี้');
    await snap.ref.delete();
    await audit(c, 'DELETE', id, String(snap.data()?.ssid ?? id), { ssid: snap.data()?.ssid ?? null }, null);
    return c.res.status(200).json({ ok: true });
}
