// แอดมินเน็ต: reading a router's report, adding it up, what the router is told to do, and the Wi-Fi QR text.
import { describe, expect, it } from 'vitest';
import {
  cleanMac, cleanSpeed, cleanWifi, emptyNetConfig, formatBytes, formatRate, gatewayStatus, isPrivateMac, LATE_MS, MAX_KNOWN_DEVICES, MAX_REPORT_DEVICES, mergeReport,
  parseMbps, parseReport, rememberDevices, thaiDay, wantedState, wifiQrText, type AgentReport, type LiveState, type NetConfig, type OnlineDevice,
} from './network';

const A = '02:00:00:00:00:01', B = '02:00:00:00:00:02', C = '02:00:00:00:00:03';
const T = Date.parse('2026-12-26T05:00:00Z'); // noon in Thailand
const body = (d: unknown[], more: object = {}) => ({ v: 1, ver: '7.25.3', board: 'hAP', up: 100, cpu: 3, mf: 1, mt: 2, wi: 'ether1', wr: 1000, wt: 500, ft: true, n: d.length, d, ...more });
const dev = (ip: string, down = 0, up = 0): OnlineDevice => ({ ip, bytes_down: down, bytes_up: up, rate_down: 0, rate_up: 0 });
const report = (devices: Record<string, OnlineDevice>, info: Partial<AgentReport['info']> = {}): AgentReport => ({
  devices, info: { version: '7.25.3', board: 'hAP', uptime: 100, cpu: 1, mem_free: 1, mem_total: 2, wan_port: 'ether1', wan_rx: 0, wan_tx: 0, fasttrack: false, count: Object.keys(devices).length, ...info },
});

describe('parseReport', () => {
  it('reads a real report from RouterOS 7.25.3', () => {
    const r = parseReport(body([[A, '192.168.88.254', 'Phone-1', 'bridge', 2059865, 1027414, 3000, 0, 2, null, null], [B, '192.168.88.252', 'มือถือ', 'bridge', 224, 224, 0, 0, 6, '-61', 'Dorm']]))!;
    expect(r.devices[A]).toEqual({ ip: '192.168.88.254', host: 'Phone-1', port: 'bridge', bytes_down: 2059865, bytes_up: 1027414, rate_down: 3000, rate_up: 0, idle: 2 });
    expect(r.devices[B]).toMatchObject({ host: 'มือถือ', signal: -61, ssid: 'Dorm' });
    expect(r.info).toMatchObject({ wan_port: 'ether1', fasttrack: true, count: 2 });
  });
  it('drops rows that are not devices and cleans the name a device gives itself', () => {
    const r = parseReport(body([['nope', '1.2.3.4'], [A, 'not-ip'], 7, [B, '10.0.0.2', `a\u0000b\n${'x'.repeat(200)}`, null, -5, 'NaN']]))!;
    expect(Object.keys(r.devices)).toEqual([B]);
    expect(r.devices[B].host).toBe(`ab${'x'.repeat(62)}`);
    expect(r.devices[B]).toMatchObject({ bytes_down: 0, bytes_up: 0 });
    expect(parseReport(body([[A, '10.0.0.1', 123]]))!.devices[A].host).toBe('123'); // RouterOS sends an all-digit name as a number
  });
  it('is not a report: null', () => {
    for (const x of [null, 'x', [], {}, { v: 2, d: [] }, { v: 1 }]) expect(parseReport(x)).toBeNull();
  });
  it('keeps the true count when the router could not send every device', () => {
    const many = Array.from({ length: MAX_REPORT_DEVICES + 5 }, (_, i) => [`02:00:00:00:${(i >> 8).toString(16).padStart(2, '0')}:${(i & 255).toString(16).padStart(2, '0')}`, '10.0.0.1']);
    const r = parseReport(body(many, { n: 900 }))!;
    expect(Object.keys(r.devices)).toHaveLength(MAX_REPORT_DEVICES);
    expect(r.info.count).toBe(900);
  });
});

describe('mergeReport', () => {
  const first = mergeReport(null, report({ [A]: dev('10.0.0.1', 5000, 100) }, { wan_rx: 1e6, wan_tx: 1e5 }), T).live;
  it('the first report counts nothing yet: totals from before HorCare are not today', () => {
    expect(first.today).toEqual({ date: '2026-12-26', down: 0, up: 0, devices: {} });
    expect(first.events).toEqual([{ at: T, type: 'connected' }]);
  });
  it('adds the difference, and works out the speed', () => {
    const { live } = mergeReport(first, report({ [A]: dev('10.0.0.1', 8000, 150), [B]: dev('10.0.0.2', 999, 999) }, { wan_rx: 1e6 + 750_000, wan_tx: 1e5 + 7500, uptime: 160 }), T + 60_000);
    expect(live.today).toEqual({ date: '2026-12-26', down: 750_000, up: 7500, devices: { [A]: [3000, 50] } });
    expect([live.rate_down, live.rate_up]).toEqual([100_000, 1000]);
    expect(live.events).toHaveLength(1);
  });
  it('a restart: counters begin again at 0 and nothing goes negative', () => {
    const { live } = mergeReport(first, report({ [A]: dev('10.0.0.1', 700, 10) }, { wan_rx: 2000, wan_tx: 100, uptime: 20 }), T + 60_000);
    expect(live.today).toMatchObject({ down: 2000, up: 100, devices: { [A]: [700, 10] } });
    expect(live.events[1]).toEqual({ at: T + 60_000, type: 'restarted' });
  });
  it('a silence is recorded with when it began', () => {
    const at = T + LATE_MS + 1000;
    expect(mergeReport(first, report({}, { uptime: 999 }), at).live.events[1]).toEqual({ at, type: 'silent', from: T });
  });
  it('another internet port: that interval is skipped, not guessed', () => {
    expect(mergeReport(first, report({}, { wan_port: 'pppoe', wan_rx: 9e9 }), T + 60_000).live.today.down).toBe(0);
  });
  it('midnight in Thailand closes the day', () => {
    const night = Date.parse('2026-12-26T17:00:30Z');
    expect(thaiDay(night)).toBe('2026-12-27');
    const prev: LiveState = { ...first, at: night - 60_000, today: { date: '2026-12-26', down: 10, up: 5, devices: { [A]: [10, 5] } } };
    const { live, finished } = mergeReport(prev, report({ [A]: dev('10.0.0.1', 5100, 100) }, { wan_rx: 1e6 + 300, wan_tx: 1e5 }), night);
    expect(finished).toEqual(prev.today);
    expect(live.today).toEqual({ date: '2026-12-27', down: 300, up: 0, devices: { [A]: [100, 0] } });
    expect(prev.today.devices[A]).toEqual([10, 5]);
  });
  it('history: one point per 5 minutes holding the highest, for 24 hours', () => {
    let live = first;
    for (let i = 1; i <= 300; i++) live = mergeReport(live, report(i % 2 ? { [A]: dev('10.0.0.1') } : {}, { uptime: 100 + i }), T + i * 300_000).live;
    expect(live.hist).toHaveLength(288);
    const slot = T - (T % 300_000);
    const two = mergeReport(mergeReport(null, report({ [A]: dev('1.1.1.1'), [B]: dev('1.1.1.2') }), slot).live, report({ [A]: dev('1.1.1.1') }), slot + 60_000).live;
    expect(two.hist).toEqual([[slot, 2, 0, 0]]);
  });
});

describe('rememberDevices', () => {
  it('a new device is saved; seeing it again within the hour writes nothing', () => {
    const cfg = rememberDevices(emptyNetConfig(), { [A]: { ...dev('10.0.0.1'), host: 'iPhone' } }, T)!;
    expect(cfg.devices[A]).toEqual({ host: 'iPhone', first_seen: T, last_seen: T });
    expect(rememberDevices(cfg, { [A]: { ...dev('10.0.0.1'), host: 'iPhone' } }, T + 60_000)).toBeNull();
    expect(rememberDevices(cfg, { [A]: dev('10.0.0.1') }, T + 3_700_000)!.devices[A]).toEqual({ host: 'iPhone', first_seen: T, last_seen: T + 3_700_000 });
  });
  it('a timed block that is over is taken off', () => {
    const cfg: NetConfig = { ...emptyNetConfig(), devices: { [A]: { blocked: true, blocked_until: T, first_seen: 1, last_seen: T } } };
    expect(rememberDevices(cfg, {}, T + 1)!.devices[A]).toEqual({ first_seen: 1, last_seen: T });
  });
  it('phones that change their address do not fill the list for ever, but anything an owner touched stays', () => {
    const old = T - 90 * 86_400_000;
    const cfg: NetConfig = { ...emptyNetConfig(), devices: { [A]: { first_seen: old, last_seen: old }, [B]: { blocked: true, first_seen: old, last_seen: old } } };
    expect(Object.keys(rememberDevices(cfg, { [C]: dev('10.0.0.3') }, T)!.devices).sort()).toEqual([B, C]);
    const full: NetConfig = { ...emptyNetConfig(), devices: { [B]: { name: 'x', first_seen: 1, last_seen: 1 } } };
    for (let i = 0; i < MAX_KNOWN_DEVICES; i++) full.devices[`06:00:00:00:${(i >> 8).toString(16).padStart(2, '0')}:${(i & 255).toString(16).padStart(2, '0')}`] = { first_seen: T, last_seen: T - i };
    const next = rememberDevices(full, { [C]: dev('10.0.0.3') }, T)!;
    expect(Object.keys(next.devices)).toHaveLength(MAX_KNOWN_DEVICES);
    expect(next.devices[B] && next.devices[C]).toBeTruthy();
  });
});

describe('wantedState', () => {
  const seen = { first_seen: 1, last_seen: 1 };
  const online = { [A]: dev('10.0.0.1'), [B]: dev('10.0.0.2'), [C]: dev('10.0.0.3') };
  it('nothing set: nothing asked', () => {
    expect(wantedState(emptyNetConfig(), online, T)).toEqual({ b: [], q: [], s: [] });
  });
  it('a block follows the device or its room, and stops at its time', () => {
    const cfg: NetConfig = { settings: {}, rooms: { r1: { blocked: true } }, devices: { [A]: { ...seen, room_id: 'r1' }, [B]: { ...seen, blocked: true, blocked_until: T + 1 }, [C]: { ...seen, blocked: true, blocked_until: T } } };
    expect(wantedState(cfg, {}, T).b).toEqual([A, B]); // also while the device is away
  });
  it("speed: the device's own, else its room's shared one, else the property's; up/down as MikroTik writes it", () => {
    const cfg: NetConfig = {
      settings: { default_limit: { down: 20e6, up: 5e6 } }, rooms: { r1: { limit: { down: 50e6, up: 0 } } },
      devices: { [A]: { ...seen, room_id: 'r1' }, [B]: { ...seen, room_id: 'r1', limit: { down: 1e6, up: 1e6 } }, '02:00:00:00:00:04': { ...seen, room_id: 'r1' } },
    };
    const w = wantedState(cfg, { ...online, '02:00:00:00:00:04': dev('10.0.0.4') }, T);
    expect(w.q).toEqual([[B, '10.0.0.2/32', '1000000/1000000'], [C, '10.0.0.3/32', '5000000/20000000'], ['r1', '10.0.0.1/32,10.0.0.4/32', '0/50000000']]);
    expect(w.s.sort()).toEqual(['10.0.0.1', '10.0.0.2', '10.0.0.3', '10.0.0.4']);
  });
  it('a blocked device needs no queue; counting everything keeps every private address out of FastTrack', () => {
    const w = wantedState({ settings: { count_all: true, default_limit: { down: 1e6, up: 1e6 } }, rooms: {}, devices: { [A]: { ...seen, blocked: true } } }, { [A]: online[A] }, T);
    expect(w).toEqual({ b: [A], q: [], s: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'] });
  });
});

describe('Wi-Fi QR', () => {
  const ok = (v: object) => { const r = cleanWifi(v); return r.ok ? wifiQrText(r.fields) : r.field; };
  it('writes the format phones read, escaping what would break it', () => {
    expect(ok({ ssid: 'Dorm', password: 'abcd1234' })).toBe('WIFI:T:WPA;S:Dorm;P:abcd1234;;');
    expect(ok({ ssid: 'A;B:"C"\\', password: 'p,a;s:s\\w' })).toBe('WIFI:T:WPA;S:A\\;B\\:\\"C\\"\\\\;P:p\\,a\\;s\\:s\\\\w;;');
    expect(ok({ ssid: 'หอพัก', security: 'nopass', password: 'ignored', hidden: true })).toBe('WIFI:T:nopass;S:หอพัก;H:true;;');
    expect(ok({ ssid: ' x ', password: ' 1234567 ' })).toBe('WIFI:T:WPA;S: x ;P: 1234567 ;;'); // spaces are part of the name and password
  });
  it('refuses what no phone could join', () => {
    for (const v of [{}, { ssid: '  ', password: 'abcd1234' }, { ssid: 'a\nb', password: 'abcd1234' }, { ssid: 'x'.repeat(33), password: 'abcd1234' }, { ssid: 'ก'.repeat(11), password: 'abcd1234' }]) expect(ok(v)).toBe('ssid');
    for (const password of ['', 'short', 'x'.repeat(64), 'รหัสผ่านไทย', 'abcd\n1234']) expect(ok({ ssid: 'a', password })).toBe('password');
  });
});

describe('small things', () => {
  it('addresses, speeds, sizes', () => {
    expect(cleanMac('aa-bb-cc-dd-ee-0f')).toBe('AA:BB:CC:DD:EE:0F');
    expect(cleanMac('aa:bb')).toBeNull();
    expect([isPrivateMac('DA:A1:19:00:00:01'), isPrivateMac('00:0C:42:00:00:01')]).toEqual([true, false]);
    expect(['', '10', '2.5', '0', '0.01', 'x', '-1', '99999'].map(parseMbps)).toEqual([0, 10e6, 2.5e6, null, null, null, null, null]);
    expect([cleanSpeed({ down: 1e6, up: 0 }), cleanSpeed({ down: 1 }), cleanSpeed({ down: '1/1;', up: 0 })]).toEqual([{ down: 1e6, up: 0 }, null, null]);
    expect([formatBytes(0), formatBytes(1536), formatBytes(3.2 * 2 ** 30)]).toEqual(['0 B', '1.5 KB', '3.2 GB']);
    expect([formatRate(500), formatRate(256_000), formatRate(12_500_000)]).toEqual(['0 Kbps', '256 Kbps', '12.5 Mbps']);
    expect([gatewayStatus(null, T), gatewayStatus(T - 1000, T), gatewayStatus(T - LATE_MS - 1, T)]).toEqual(['waiting', 'reporting', 'silent']);
  });
});
