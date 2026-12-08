import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installOaMenu, MENU_PREFIX, oaMenuPayload, oaMenuState, removeOaMenu } from './_oa-rich-menu.js';

/** A tiny LINE: rich menus by id, the default one, and what each call did. */
let menus: Map<string, { name: string; image?: boolean }>;
let defaultId: string | null;
let failUpload: boolean;
let next: number;
const calls: string[] = [];

const res = (status: number, data?: unknown) => new Response(data === undefined ? '' : JSON.stringify(data), { status });

beforeEach(() => {
    menus = new Map([['other-1', { name: 'owners-own-menu', image: true }]]);
    defaultId = null;
    failUpload = false;
    next = 1;
    calls.length = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        const path = String(url).replace(/^https:\/\/api(-data)?\.line\.me\/v2\/bot/, '');
        calls.push(`${method} ${path}`);
        if (path === '/richmenu/validate') return res(200, {});
        if (path === '/richmenu/list') return res(200, { richmenus: [...menus].map(([richMenuId, m]) => ({ richMenuId, name: m.name })) });
        if (path === '/richmenu' && method === 'POST') {
            const id = `rm-${next++}`;
            menus.set(id, { name: JSON.parse(String(init?.body)).name });
            return res(200, { richMenuId: id });
        }
        let m = path.match(/^\/richmenu\/([^/]+)\/content$/);
        if (m) { if (failUpload) return res(500, {}); menus.get(m[1])!.image = true; return res(200, {}); }
        m = path.match(/^\/user\/all\/richmenu\/([^/]+)$/);
        if (m) { defaultId = m[1]; return res(200, {}); }
        if (path === '/user/all/richmenu') {
            if (method === 'DELETE') { defaultId = null; return res(200, {}); }
            return defaultId ? res(200, { richMenuId: defaultId }) : res(404, { message: 'no default' });
        }
        m = path.match(/^\/richmenu\/([^/]+)$/);
        if (m && method === 'DELETE') { menus.delete(m[1]); return res(200, {}); }
        return res(404, {});
    }));
});
afterEach(() => vi.unstubAllGlobals());

const png = async () => new Response(new Uint8Array(5000), { status: 200 });

describe('the HorCare menu on a team OA', () => {
    it('is laid out like the shared OA: six buttons, each sending a word the tenant bot knows', () => {
        const p = oaMenuPayload('tenant');
        expect(p.areas.map(a => a.action.text)).toEqual(['บิล', 'ส่งสลิป', 'พอร์ทัล', 'ประกาศ', 'แจ้งซ่อม', 'ขอความช่วยเหลือ']);
        // the six tiles cover the picture exactly
        expect(p.areas.reduce((s, a) => s + a.bounds.width * a.bounds.height, 0)).toBe(2500 * 1686);
        expect(oaMenuPayload('market').areas[2].action.text).toBe('แจ้งหยุด');
    });

    it('says there is none, then installs it as the default', async () => {
        expect(await oaMenuState('t')).toEqual({ menu: 'none' });
        const id = await installOaMenu('t', 'tenant', png);
        expect(defaultId).toBe(id);
        expect(menus.get(id)).toEqual({ name: `${MENU_PREFIX}tenant`, image: true });
        expect(await oaMenuState('t')).toEqual({ menu: 'horcare', kind: 'tenant' });
    });

    it('replaces its own older copy, never the owner\'s other menus', async () => {
        const first = await installOaMenu('t', 'tenant', png);
        const second = await installOaMenu('t', 'market', png);
        expect(menus.has(first)).toBe(false);
        expect(menus.has('other-1')).toBe(true);
        expect(await oaMenuState('t')).toEqual({ menu: 'horcare', kind: 'market' });
        expect(defaultId).toBe(second);
    });

    it('tells another default menu apart from its own', async () => {
        defaultId = 'other-1';
        expect(await oaMenuState('t')).toEqual({ menu: 'other' });
    });

    it('a failed picture upload leaves the OA as it was', async () => {
        failUpload = true;
        await expect(installOaMenu('t', 'tenant', png)).rejects.toThrow('menu_failed');
        expect([...menus.keys()]).toEqual(['other-1']);
        expect(defaultId).toBeNull();
    });

    it('refuses to make a menu without its picture', async () => {
        await expect(installOaMenu('t', 'tenant', async () => new Response('', { status: 404 }))).rejects.toThrow('menu_image');
        expect(calls.some(c => c === 'POST /richmenu')).toBe(false);
    });

    it('removing takes off only HorCare\'s menu', async () => {
        await installOaMenu('t', 'tenant', png);
        await removeOaMenu('t');
        expect(defaultId).toBeNull();
        expect([...menus.keys()]).toEqual(['other-1']);

        defaultId = 'other-1';
        await removeOaMenu('t');
        expect(defaultId).toBe('other-1');
    });
});
