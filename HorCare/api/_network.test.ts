// แอดมินเน็ต end to end on the server: connecting a router, its reports, and what each person may do.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./_firebase.js', async () => (await import('./_fake-firestore.js')).firebaseMock);

import network from './_network.js';
import agent from './_net-agent.js';
import { rosString } from './_net-agent-script.js';
import { addAuthUser, fakeReq, fakeRes, listPaths, read, resetFake, seed } from './_fake-firestore.js';
import { permissionsForRole } from '../src/shared/permissions.js';
import type { NetworkOverview } from '../src/shared/network.js';

const OWNER = 'owner-1', BLD = 'bld-A', B = `users/${OWNER}/buildings/${BLD}`;
const M1 = '02:00:00:00:00:01', M2 = '02:00:00:00:00:02';
type Json = Record<string, unknown>;

const call = async (action: string, body: object = {}, uid: string | undefined = OWNER) => {
    const res = fakeRes();
    await network(fakeReq({ action, owner_uid: OWNER, building_id: BLD, ...body }, uid) as never, res as never);
    return { status: res.statusCode, body: res.body as Json };
};
const http = async (method: string, headers: Json, body?: unknown) => {
    const res = { ...fakeRes(), headers: {} as Json, setHeader(k: string, v: string) { this.headers[k] = v; } };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = res.send = (b: unknown) => { res.body = b; return res; };
    await agent({ method, headers, body, query: {} } as never, res as never);
    return { status: res.statusCode, body: res.body as Json };
};
const report = (token: string, d: unknown[] = [], more: object = {}) =>
    http('POST', { authorization: `Bearer ${token}` }, { v: 1, ver: '7.25.3', board: 'hAP', up: 500, cpu: 1, mf: 1, mt: 2, wi: 'ether1', wr: 0, wt: 0, ft: false, n: d.length, d, ...more });
const overview = async () => (await call('overview')).body as unknown as NetworkOverview;
const install = async (command: string) => {
    const code = command.match(/X-HorCare-Code: ([0-9a-f]+)/)![1];
    const r = await http('GET', { 'x-horcare-code': code });
    return { status: r.status, token: String(r.body).match(/:local token \\"([0-9a-f]{64})\\"/)?.[1] ?? '', script: String(r.body) };
};
const connect = async () => {
    const add = await call('gateway_add', { name: 'เราเตอร์หลัก' });
    return { id: add.body.id as string, command: add.body.command as string, ...(await install(add.body.command as string)) };
};
const row = (mac: string, ip: string, down = 0) => [mac, ip, 'Phone', 'bridge', down, 0, 0, 0, 1, null, null];

beforeEach(() => {
    vi.useRealTimers();
    resetFake();
    addAuthUser(OWNER, 'o@x.com', 'Owner');
    seed(`users/${OWNER}`, { uid: OWNER, license: 'active' });
    seed(B, { id: BLD, name: 'A' });
    seed(`${B}/rooms/r1`, { id: 'r1', room_number: '101' });
    for (const [uid, role, ids] of [['mgr', 'property_manager', ['*']], ['mgrB', 'property_manager', ['bld-B']], ['tech', 'technician', ['*']]] as const) {
        addAuthUser(uid, `${uid}@x.com`, uid);
        seed(`users/${OWNER}/members/${uid}`, { uid, role, permissions: permissionsForRole(role), property_ids: [...ids], status: 'active' });
    }
    addAuthUser('other', 'x@x.com', 'Other');
});

describe('who may', () => {
    it('strangers, technicians and managers of another property get nothing', async () => {
        for (const uid of ['other', 'tech', 'mgrB']) for (const a of ['overview', 'wifi_list', 'device_save']) expect((await call(a, {}, uid)).status, `${uid} ${a}`).toBe(403);
        const res = fakeRes();
        await network(fakeReq({ action: 'overview', owner_uid: OWNER, building_id: BLD }) as never, res as never);
        expect(res.statusCode).toBe(401);
    });
    it('paid only: free and the closed Start plan are refused, a trial is let in', async () => {
        for (const license of ['free', 'monthly_small', 'monthly_medium']) {
            seed(`users/${OWNER}`, { uid: OWNER, license });
            for (const a of ['overview', 'gateway_add', 'wifi_list', 'wifi_save']) expect((await call(a, { name: 'x' })).status, `${license} ${a}`).toBe(402);
        }
        seed(`users/${OWNER}`, { uid: OWNER, license: 'monthly_large' });
        expect((await call('overview')).status).toBe(200);
    });
    it('a manager sees and controls devices, but routers, network settings and Wi-Fi passwords are changed by the owner', async () => {
        const { id, token } = await connect();
        await report(token, [row(M1, '10.0.0.1')]);
        expect((await call('overview', {}, 'mgr')).body.is_owner).toBe(false);
        expect((await call('device_save', { mac: M1, blocked: true }, 'mgr')).status).toBe(200);
        for (const a of ['gateway_add', 'gateway_setup', 'gateway_rename', 'gateway_delete', 'reboot', 'settings_save', 'wifi_save', 'wifi_delete'])
            expect((await call(a, { gateway_id: id, name: 'x' }, 'mgr')).status, a).toBe(403);
    });
    it('a building that is not there, or an id that is a path', async () => {
        for (const building_id of ['nope', 'a/b', '', '../x']) expect((await call('overview', { building_id })).status).toBe(404);
    });
});

describe('connecting a router', () => {
    it('one line installs it; only hashes of the code and the token are stored', async () => {
        const g = await connect();
        expect(g.command).toContain('check-certificate=yes');
        expect(g.command.split('\n')).toHaveLength(1);
        expect(g.status).toBe(200);
        expect((await overview()).gateways[0]).toMatchObject({ status: 'waiting', online: 0 });
        expect((await report(g.token, [row(M1, '10.0.0.1')])).body).toMatchObject({ ok: true, i: 10, b: [], q: [], s: [] });
        const o = await overview();
        expect(o.gateways[0]).toMatchObject({ name: 'เราเตอร์หลัก', status: 'reporting', online: 1 });
        expect(o.devices[0]).toMatchObject({ mac: M1, host: 'Phone', online: { ip: '10.0.0.1' } });
        const code = g.command.match(/Code: ([0-9a-f]+)/)![1];
        const stored = JSON.stringify([...listPaths('users/'), ...listPaths('net_tokens/')].map(p => [p, read(p)]));
        expect(stored).not.toContain(g.token);
        expect(stored).not.toContain(code);
        expect(JSON.stringify(o)).not.toMatch(/hash|token/);
    });
    it('pasting the line again gives a new token and stops the old one; a new line stops the old line; an hour is the limit', async () => {
        const g = await connect();
        const again = await install(g.command);
        expect(again.token).not.toBe(g.token);
        expect((await report(g.token)).status).toBe(403);
        expect((await report(again.token)).body.ok).toBe(true);
        const next = await call('gateway_setup', { gateway_id: g.id });
        expect((await install(g.command)).status).toBe(403);
        vi.useFakeTimers({ now: Date.now() + 61 * 60_000 });
        expect((await install(next.body.command as string)).status).toBe(403);
        expect((await report(again.token)).body.ok).toBe(true);
    });
    it('a setup code is not a token, and nonsense is refused', async () => {
        const g = await connect();
        expect((await report(g.command.match(/Code: ([0-9a-f]+)/)![1])).status).toBe(403);
        expect((await http('GET', { 'x-horcare-code': g.token })).status).toBe(403);
        for (const t of ['', 'x', '../a', 'a'.repeat(64)]) expect((await report(t)).status).toBe(403);
        expect((await http('POST', { authorization: `Bearer ${g.token}` }, 'junk')).body).toEqual({ error: 'bad_report' });
        expect((await http('PUT', {})).status).toBe(405);
    });
    it('removed in HorCare: the router is told to clean itself up, and its history goes', async () => {
        const g = await connect();
        await report(g.token, [row(M1, '10.0.0.1')]);
        seed(`${B}/net_usage/${g.id}_2026-01-01`, { gateway_id: g.id, date: '2026-01-01', json: '{}' });
        expect((await call('gateway_delete', { gateway_id: g.id })).status).toBe(200);
        expect((await report(g.token)).body).toEqual({ bye: true });
        expect([...listPaths(`${B}/net_live/`), ...listPaths(`${B}/net_usage/`), ...listPaths(`${B}/net_gateways/`)]).toEqual([]);
    });
    it('no more than 5 per property', async () => {
        for (let i = 0; i < 5; i++) expect((await call('gateway_add', { name: `r${i}` })).status).toBe(200);
        expect((await call('gateway_add', { name: 'r6' })).status).toBe(400);
    });
});

describe('devices and rooms', () => {
    it('a block reaches the router, by device and by room, and both are in the activity log', async () => {
        const { token } = await connect();
        const seen = [row(M1, '10.0.0.1'), row(M2, '10.0.0.2')];
        await report(token, seen);
        await call('device_save', { mac: M1, blocked: true, name: 'มือถือเอ' });
        expect((await report(token, seen)).body.b).toEqual([M1]);
        await call('device_save', { mac: M1, blocked: false, room_id: 'r1' });
        await call('room_save', { room_id: 'r1', blocked: true });
        expect((await report(token, seen)).body.b).toEqual([M1]);
        await call('room_save', { room_id: 'r1', blocked: false, limit: { down: 5e6, up: 1e6 } });
        expect((await report(token, seen)).body).toMatchObject({ b: [], q: [['r1', '10.0.0.1/32', '1000000/5000000']], s: ['10.0.0.1'] });
        const logs = listPaths(`users/${OWNER}/audit_logs/`).map(p => read(p) as Json);
        expect(logs.filter(l => l.resource_type === 'network' && l.resource_label === 'มือถือเอ')).toHaveLength(2);
        expect(logs.some(l => l.resource_label === 'ห้อง 101' && (l.after as Json).blocked === true)).toBe(true);
    });
    it('a timed block ends by itself', async () => {
        const { token } = await connect();
        await report(token, [row(M1, '10.0.0.1')]);
        const now = Date.now();
        expect((await call('device_save', { mac: M1, blocked: true, blocked_until: now - 1 })).status).toBe(400);
        await call('device_save', { mac: M1, blocked: true, blocked_until: now + 3_600_000 });
        expect((await report(token)).body.b).toEqual([M1]);
        vi.useFakeTimers({ now: now + 3_601_000 });
        expect((await report(token)).body.b).toEqual([]);
        expect((await overview()).devices[0]).not.toHaveProperty('blocked');
    });
    it('only the fields sent are changed, and bad ones change nothing', async () => {
        const { token } = await connect();
        await report(token, [row(M1, '10.0.0.1')]);
        await call('device_save', { mac: M1, name: 'A', room_id: 'r1', limit: { down: 1e6, up: 1e6 } });
        await call('device_save', { mac: M1, blocked: true });
        expect((await overview()).devices[0]).toMatchObject({ name: 'A', room_id: 'r1', limit: { down: 1e6, up: 1e6 }, blocked: true });
        for (const bad of [{ room_id: 'nope' }, { room_id: 'a/b' }, { limit: { down: 1, up: 1 } }, { limit: '1M/1M; /system reboot' }, { blocked_until: 'x' }]) expect((await call('device_save', { mac: M1, ...bad })).status).toBe(400);
        expect((await call('device_save', { mac: '02:00:00:00:00:99', blocked: true })).status).toBe(404);
        expect((await call('device_save', { mac: '__proto__', blocked: true })).status).toBe(400);
        await call('device_save', { mac: M1, name: '', room_id: null, limit: null, blocked: false });
        expect(Object.keys((await overview()).devices[0])).not.toEqual(expect.arrayContaining(['name']));
        await call('device_forget', { mac: M1 });
        expect((await overview()).devices).toEqual([]);
    });
    it('the plan ends: nobody stays cut off, and nothing more is recorded', async () => {
        const { id, token } = await connect();
        await report(token, [row(M1, '10.0.0.1')]);
        await call('device_save', { mac: M1, blocked: true });
        const before = read(`${B}/net_live/${id}`);
        seed(`users/${OWNER}`, { uid: OWNER, license: 'free' });
        expect((await report(token, [row(M2, '10.0.0.2')])).body).toEqual({ ok: true, i: 60, b: [], q: [], s: [] });
        expect(read(`${B}/net_live/${id}`)).toEqual(before);
    });
    it('a silent router: no one is shown as online', async () => {
        const { token } = await connect();
        await report(token, [row(M1, '10.0.0.1')]);
        vi.useFakeTimers({ now: Date.now() + 10 * 60_000 });
        const o = await overview();
        expect(o.gateways[0]).toMatchObject({ status: 'silent', online: 0, rate_down: 0 });
        expect(o.devices[0]).not.toHaveProperty('online');
    });
});

describe('restart, settings, usage', () => {
    it('a restart is handed over once', async () => {
        const { id, token } = await connect();
        await report(token);
        await call('reboot', { gateway_id: id });
        expect((await overview()).gateways[0].reboot).toBe('queued');
        expect((await report(token)).body.reboot).toBe(true);
        expect((await report(token)).body).not.toHaveProperty('reboot');
        expect((await overview()).gateways[0].reboot).toBe('sent');
        vi.useFakeTimers({ now: Date.now() + 90_000 });
        await report(token, [], { up: 30 });
        expect((await overview()).gateways[0].reboot).toBeNull();
    });
    it('the property default and "count everything"', async () => {
        const { token } = await connect();
        expect((await call('settings_save', { default_limit: { down: 2e7, up: 0 }, count_all: true })).status).toBe(200);
        expect((await report(token, [row(M1, '10.0.0.1')])).body).toMatchObject({ q: [[M1, '10.0.0.1/32', '0/20000000']], s: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'] });
        await call('settings_save', { default_limit: null, count_all: false });
        expect((await report(token, [row(M1, '10.0.0.1')])).body).toMatchObject({ q: [], s: [] });
    });
    it('usage: finished days and today, for the property and for one device', async () => {
        vi.useFakeTimers({ now: Date.parse('2026-12-26T16:58:00Z') });
        const { token } = await connect();
        await report(token, [row(M1, '10.0.0.1', 0)], { wr: 0 });
        vi.setSystemTime(Date.parse('2026-12-26T16:59:00Z'));
        await report(token, [row(M1, '10.0.0.1', 1000)], { wr: 5000 });
        vi.setSystemTime(Date.parse('2026-12-26T17:01:00Z'));
        await report(token, [row(M1, '10.0.0.1', 1400)], { wr: 5600 });
        const days = (await call('usage')).body.days as { date: string; down: number }[];
        expect(days).toHaveLength(14);
        expect(days.slice(-2).map(d => [d.date, d.down])).toEqual([['2026-12-26', 5000], ['2026-12-27', 600]]);
        expect(((await call('usage', { mac: M1 })).body.days as { down: number }[]).slice(-2).map(d => d.down)).toEqual([1000, 400]);
    });
});

describe('Wi-Fi for the QR cards', () => {
    it('saved, changed, deleted; the password is never in the activity log', async () => {
        const wifi = { ssid: 'Dorm', password: 'secret-pass-1' };
        const { body } = await call('wifi_save', { wifi });
        expect((await call('wifi_list', {}, 'mgr')).body).toEqual({ is_owner: false, networks: [{ id: body.id, ssid: 'Dorm', password: 'secret-pass-1', security: 'WPA', hidden: false }] });
        await call('wifi_save', { id: body.id, wifi: { ...wifi, password: 'secret-pass-2' } });
        expect((await call('wifi_save', { wifi: { ssid: 'x', password: 'short' } })).body.field).toBe('password');
        expect((await call('wifi_save', { id: 'missing', wifi })).status).toBe(400);
        expect((await call('wifi_delete', { id: body.id })).status).toBe(200);
        expect((await call('wifi_list')).body.networks).toEqual([]);
        expect(JSON.stringify(listPaths(`users/${OWNER}/audit_logs/`).map(p => read(p)))).not.toContain('secret-pass');
    });
});

describe('the script', () => {
    it('a RouterOS string cannot be broken out of', () => {
        expect(rosString('a"b\\c$d\n?')).toBe('"a\\"b\\\\c\\$d\\r\\n\\?"');
    });
    it('is plain ASCII, checks the certificate, and touches only its own entries', async () => {
        const { script } = await connect();
        expect([...script].every(c => c === '\n' || (c >= ' ' && c <= '~'))).toBe(true);
        expect(script).toContain('check-certificate=yes');
        // the open connections of a device being cut off are the one exception
        const removes = [...script.matchAll(/\/(?:ip|ipv6|queue|system)[a-z\- /]*? remove \[find(.*?)\]/g)].filter(m => !m[0].startsWith('/ip firewall connection'));
        expect(removes.length).toBeGreaterThan(6);
        for (const m of removes) expect(m[1]).toMatch(/horcare/);
        expect(script).not.toMatch(/:parse|\/import/);
        expect(script.match(/:execute.*/g)).toEqual([':execute "/system script run horcare"']); // the first run, right after installing
    });
});
