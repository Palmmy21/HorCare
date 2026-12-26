import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  EMPTY_ROUTER_FORM, parseRouterForm, PRIVATE_IP_PATTERN, ROUTER_ERRORS, ROUTER_LIMITS, routerHref, routerIpError, routerUrl,
} from './routers';
import { canOpenView } from './viewAccess';
import { ROLE_PERMISSIONS, ROLES } from './permissions';

const form = (over: Partial<typeof EMPTY_ROUTER_FORM> = {}) => ({ ...EMPTY_ROUTER_FORM, name: 'เราเตอร์ชั้น 1', ip_address: '192.168.1.1', ...over });

describe('router IP', () => {
  it('takes the three private ranges, edges included', () => {
    for (const ip of ['192.168.1.1', '10.0.0.1', '172.16.0.1', '10.255.255.255', '172.31.255.254', '192.168.0.0', ' 192.168.1.1 ']) expect(routerIpError(ip), ip).toBeNull();
  });
  it('says why an address is refused', () => {
    expect(routerIpError('  ')).toBe(ROUTER_ERRORS.ip_missing);
    for (const ip of ['192.168.1.999', 'example.com', '192.168.1', '192.168.1.1.1', '192.168.01.1', 'http://192.168.1.1', '192.168.1.1/admin', '192.168.1.1:80', '192.168.1.1\n8.8.8.8', '192x168x1x1']) {
      expect(routerIpError(ip), ip).toBe(ROUTER_ERRORS.ip_format);
    }
    for (const ip of ['8.8.8.8', '172.15.0.1', '172.32.0.1', '192.169.0.1', '11.0.0.1', '127.0.0.1', '169.254.1.1']) expect(routerIpError(ip), ip).toBe(ROUTER_ERRORS.ip_public);
  });
  it('the Firestore rules check the same pattern and lengths', () => {
    const rules = readFileSync('firestore.rules', 'utf8');
    expect(rules).toContain(`d.ip_address.matches('${PRIVATE_IP_PATTERN}')`);
    expect(rules).toContain(`d.name.size() <= ${ROUTER_LIMITS.name}`);
    for (const k of ['location', 'brand_model', 'isp', 'note'] as const) expect(rules).toContain(`d.get('${k}', '').size() <= ${ROUTER_LIMITS[k]}`);
  });
});

describe('router form', () => {
  it('defaults to http without a port and leaves empty fields out', () => {
    expect(parseRouterForm(form({ note: '  ' }), 'b1')).toEqual({
      ok: true, fields: { building_id: 'b1', name: 'เราเตอร์ชั้น 1', ip_address: '192.168.1.1', protocol: 'http' },
    });
  });
  it('cannot be saved without a building', () => {
    expect(parseRouterForm(form(), null)).toEqual({ ok: false, errors: { building: ROUTER_ERRORS.building_missing } });
  });
  it('checks the name and the port', () => {
    expect(parseRouterForm(form({ name: ' ' }), 'b1')).toEqual({ ok: false, errors: { name: ROUTER_ERRORS.name_missing } });
    for (const port of ['0', '65536', '80a', '-1', '8.5']) expect(parseRouterForm(form({ port }), 'b1'), port).toEqual({ ok: false, errors: { port: ROUTER_ERRORS.port } });
    for (const port of ['1', '8080', '65535']) expect(parseRouterForm(form({ port }), 'b1'), port).toMatchObject({ ok: true, fields: { port: Number(port) } });
  });
});

describe('router link', () => {
  it('is built from protocol, IP and port only', () => {
    expect(routerUrl({ protocol: 'http', ip_address: '192.168.1.1' })).toBe('http://192.168.1.1/');
    expect(routerUrl({ protocol: 'https', ip_address: '10.0.0.1', port: 8443 })).toBe('https://10.0.0.1:8443/');
  });
  it('is refused for tampered records', () => {
    expect(routerUrl({ protocol: 'javascript' as 'http', ip_address: '192.168.1.1' })).toBeNull();
    expect(routerUrl({ protocol: 'http', ip_address: '192.168.1.1@evil.com' })).toBeNull();
    expect(routerUrl({ protocol: 'http', ip_address: '192.168.1.1', port: '80@evil.com' as unknown as number })).toBeNull();
  });
  it("asks LINE for the phone's own browser, and only LINE", () => {
    const r = { protocol: 'http' as const, ip_address: '192.168.1.1' };
    expect(routerHref(r, 'Mozilla/5.0 (iPhone) Safari Line/15.1.0')).toBe('http://192.168.1.1/?openExternalBrowser=1');
    expect(routerHref(r, 'Mozilla/5.0 (iPhone) Version/18.0 Safari/604.1')).toBe('http://192.168.1.1/');
    expect(routerHref(r, 'Mozilla/5.0 (Macintosh) Online/1')).toBe('http://192.168.1.1/');
  });
});

describe('who sees the screen', () => {
  it('the owner and the property manager, no other role', () => {
    expect(canOpenView('internet', null)).toBe(true);
    for (const role of ROLES.filter(r => r !== 'owner')) expect(canOpenView('internet', ROLE_PERMISSIONS[role]), role).toBe(role === 'property_manager');
  });
});

describe('HorCare never calls a router itself', () => {
  it('the page only holds links, and claims no connection status', () => {
    for (const f of ['src/components/Internet/InternetPage.tsx', 'src/hooks/useRouters.ts']) {
      const code = readFileSync(f, 'utf8');
      expect(code).not.toMatch(/fetch\(|<iframe|XMLHttpRequest|sendBeacon|<img|WebSocket/);
      expect(code).not.toMatch(/เชื่อมต่อแล้ว|ออนไลน์/);
    }
  });
});
