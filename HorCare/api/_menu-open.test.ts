import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./_firebase.js', async () => (await import('./_fake-firestore.js')).firebaseMock);

import handler from './_liff-join.js';
import { fakeReq, fakeRes, resetFake, seed } from './_fake-firestore.js';
import { REGISTER_HELP, METER_HOUSEKEEPING_ONLY, NOT_LINKED } from '../src/shared/staffBot.js';
import { POS_NOT_LINKED } from '../src/shared/posCare.js';
import { MENU_TARGETS, isMenuTarget, liffOpenUrl } from '../src/shared/menuOpen.js';

const OWNER = 'owner-1';
const BLD = 'bld-A';
const B = `users/${OWNER}/buildings/${BLD}`;
const LINE_A = 'U' + 'a'.repeat(32);

/** LINE: which channel issued the token and who it belongs to; every other call (menus, pushes) just succeeds. */
let tokenChannel = '123';
let tokenValid = true;
const fetchMock = vi.fn(async (url: string) => {
    const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async (): Promise<string> => JSON.stringify(body), headers: new Headers() });
    if (url.includes('/oauth2/v2.1/verify')) return tokenValid ? ok({ client_id: tokenChannel, expires_in: 600 }) : { ok: false, status: 400, json: async () => ({}), text: async (): Promise<string> => '' };
    if (url.endsWith('/v2/profile')) return ok({ userId: LINE_A, displayName: 'Malee' });
    if (url.includes('/richmenu/list')) return ok({ richmenus: [] });
    return ok({});
});

beforeEach(() => {
    resetFake();
    fetchMock.mockClear();
    tokenChannel = '123';
    tokenValid = true;
    vi.stubGlobal('fetch', fetchMock);
    Object.assign(process.env, {
        LINE_STAFF_CHANNEL_ACCESS_TOKEN: 'staff-token', VITE_LIFF_ID: '123-abc', LINE_LOGIN_CHANNEL_ID: '123', PUBLIC_APP_URL: 'https://app.test',
    });
    seed(`users/${OWNER}`, { uid: OWNER });
    seed(B, { id: BLD, name: 'Dorm A' });
});

afterEach(() => {
    vi.unstubAllGlobals();
    for (const k of ['LINE_STAFF_CHANNEL_ACCESS_TOKEN', 'VITE_LIFF_ID', 'LINE_LOGIN_CHANNEL_ID', 'PUBLIC_APP_URL']) delete process.env[k];
});

async function open(to: unknown, extra: Record<string, unknown> = {}) {
    const res = fakeRes();
    await handler(fakeReq({ action: 'open', access_token: 'tok', to, ...extra }), res as never);
    return res as unknown as { statusCode: number; body: Record<string, any> };
}
const staff = (role: 'technician' | 'housekeeping', id = 's1') =>
    seed(`${B}/staff/${id}`, { id, name: 'Malee', role, phone: '0812345678', active: true, line_user_id: LINE_A });

describe('menu targets', () => {
    it('builds the LIFF address a button opens', () => {
        expect(liffOpenUrl('123-abc', 'meter')).toBe('https://liff.line.me/123-abc?open=meter');
        expect(MENU_TARGETS.every(isMenuTarget)).toBe(true);
        expect(isMenuTarget('nope')).toBe(false);
        expect(isMenuTarget(undefined)).toBe(false);
    });
});

describe('a rich-menu button opens its page at once (/api/liff-join open)', () => {
    it('refuses an unknown target or a token that LINE does not vouch for', async () => {
        expect((await open('format_disk')).statusCode).toBe(400);
        expect((await open('jobs', { access_token: '' })).statusCode).toBe(400);
        tokenValid = false;
        expect((await open('jobs')).statusCode).toBe(401);
        tokenValid = true;
        tokenChannel = '999';   // a token from someone else's LINE app
        expect((await open('jobs')).statusCode).toBe(401);
    });

    it('งานของฉัน and ส่งงาน go straight to the staff portal made for this person', async () => {
        staff('technician');
        const jobs = await open('jobs');
        expect(jobs.statusCode).toBe(200);
        expect(jobs.body).toEqual({ kind: 'url', url: expect.stringMatching(/^https:\/\/app\.test\/\?sp=[A-Za-z0-9_-]{20,}$/) });
        const submit = await open('submit');
        expect(submit.body.url).toMatch(/\?sp=[A-Za-z0-9_-]+&go=next$/);
    });

    it('จดมิเตอร์ opens the meter page for a housekeeper, and says why not for a technician', async () => {
        staff('housekeeping');
        expect((await open('meter')).body.url).toMatch(/\?sp=[A-Za-z0-9_-]+&go=meter$/);
        resetFake();
        seed(B, { id: BLD });
        staff('technician');
        expect((await open('meter')).body).toEqual({ kind: 'text', title: 'เปิดเมนูนี้ไม่ได้', text: METER_HOUSEKEEPING_ONLY });
    });

    it('someone not linked yet is told how to register, on the page', async () => {
        expect((await open('jobs')).body).toEqual({ kind: 'text', title: 'ยังไม่ได้ลงทะเบียน', text: NOT_LINKED });
        expect((await open('register')).body).toEqual({ kind: 'text', title: 'ลงทะเบียน', text: REGISTER_HELP });
        expect((await open('all_jobs')).body.kind).toBe('text');
    });

    it('งานทั้งหมด and ทีมงาน are for admins only', async () => {
        staff('technician');
        expect((await open('team')).body.kind).toBe('text');
    });

    it('คู่มือ and ช่วยเหลือ open the guide and the help', async () => {
        expect((await open('guide')).body).toEqual({ kind: 'url', url: 'https://app.test/?guide=staff' });
        staff('housekeeping');
        const help = await open('help');
        expect(help.body.kind).toBe('text');
        expect(help.body.text).toContain('จดมิเตอร์');
        expect((await open('register')).body.title).toBe('ลงทะเบียนแล้ว');
    });

    it('POS Care buttons need a linked cashier', async () => {
        expect((await open('pos_open')).body).toEqual({ kind: 'text', title: 'ยังไม่ได้เชื่อม LINE', text: POS_NOT_LINKED });
        expect((await open('pos_today')).body.kind).toBe('text');
    });

    it('the tenant portal goes the usual way, and notices need a registered tenant', async () => {
        expect((await open('portal')).body).toEqual({ kind: 'portal' });
        expect((await open('news')).body.title).toBe('ยังไม่ได้ลงทะเบียน');
    });
});
