import { createHmac } from 'node:crypto';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./_firebase.js', async () => (await import('./_fake-firestore.js')).firebaseMock);

import webhook from './line-staff-webhook.js';
import groups from './_line-groups.js';
import { raiseAlert } from './_alerts.js';
import { addAuthUser, fakeReq, fakeRes, read, resetFake, seed } from './_fake-firestore.js';
import { parseGroupCommand } from '../src/shared/groupBot.js';
import { todayTh } from '../src/shared/market.js';

const OWNER = 'owner-1';
const OTHER = 'owner-2';
const BLD = 'bld-A';
const B = `users/${OWNER}/buildings/${BLD}`;
const SECRET = 'staff-secret';
const GROUP = 'C' + 'a'.repeat(32);
const MEMBER = 'U' + 'm'.repeat(32);

const fetchMock = vi.fn();
const replies = () => fetchMock.mock.calls.filter(c => String(c[0]).endsWith('/message/reply')).map(c => JSON.parse(c[1].body).messages[0].text as string);
const pushes = () => fetchMock.mock.calls.filter(c => String(c[0]).endsWith('/message/push')).map(c => JSON.parse(c[1].body) as { to: string; messages: { text: string }[] });

beforeEach(() => {
    resetFake();
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url: string) => {
        if (String(url).endsWith('/summary')) return { ok: true, status: 200, json: async () => ({ groupName: 'ทีมหอ A' }), text: async () => '', headers: new Headers() };
        return { ok: true, status: 200, json: async () => ({}), text: async () => '', headers: new Headers() };
    });
    vi.stubGlobal('fetch', fetchMock);
    process.env.LINE_STAFF_CHANNEL_ACCESS_TOKEN = 'staff-token';
    process.env.LINE_STAFF_CHANNEL_SECRET = SECRET;
    for (const uid of [OWNER, OTHER]) { addAuthUser(uid, `${uid}@x.com`, uid); seed(`users/${uid}`, { uid, license: 'monthly_large' }); }
    seed(B, { id: BLD });
    seed(`${B}/data/config`, { bill_customization: { dorm_name: 'Dorm A' } });
    seed(`${B}/bills/b1`, { room_number: '101', month: todayTh().slice(0, 7), total_bill: 4000, payment_status: 'unpaid' });
    seed(`${B}/maintenance/m1`, { room_number: '102', description: 'แอร์ไม่เย็น', urgency: 'urgent', status: 'open', created_at: '2026-12-01' });
    seed(`${B}/maintenance/m2`, { room_number: '103', description: 'done', status: 'completed' });
});
afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.LINE_STAFF_CHANNEL_ACCESS_TOKEN;
    delete process.env.LINE_STAFF_CHANNEL_SECRET;
});

async function api(uid: string, body: Record<string, unknown>, owner = uid) {
    const res = fakeRes();
    await groups(fakeReq({ owner_uid: owner, ...body }, uid), res as never);
    return res as unknown as { statusCode: number; body: any };
}
async function inGroup(event: Record<string, unknown>) {
    const raw = Buffer.from(JSON.stringify({ events: [{ replyToken: 'rt', source: { type: 'group', groupId: GROUP, userId: MEMBER }, ...event }] }));
    const req = Readable.from([raw]) as any;
    req.method = 'POST';
    req.headers = { 'x-line-signature': createHmac('sha256', SECRET).update(raw).digest('base64') };
    const res = fakeRes();
    await webhook(req, res as never);
}
const say = (text: string) => inGroup({ type: 'message', message: { type: 'text', text } });
async function link() {
    const { code } = (await api(OWNER, { action: 'code' })).body;
    await say(code);
}

describe('commands', () => {
    it('are whole messages only, so ordinary chat is left alone', () => {
        expect(parseGroupCommand('ยอดวันนี้')).toBe('summary');
        expect(parseGroupCommand(' #ค้าง ')).toBe('unpaid');
        expect(parseGroupCommand('ยอดวันนี้เท่าไรนะ')).toBeNull();
        expect(parseGroupCommand('กินข้าวยัง')).toBeNull();
    });
});

describe('the bot in a group', () => {
    it('greets when invited, and says nothing to normal chat', async () => {
        await inGroup({ type: 'join' });
        expect(replies()[0]).toContain('HCG-');
        fetchMock.mockClear();
        await say('พรุ่งนี้ใครเข้าเวร');
        expect(replies()).toHaveLength(0);
    });

    it('asks to be linked before answering figures', async () => {
        await say('ยอดวันนี้');
        expect(replies()[0]).toContain('ยังไม่ได้เชื่อม');
    });

    it('links with the owner\'s code, once, and then answers', async () => {
        const { code } = (await api(OWNER, { action: 'code' })).body;
        await say(code);
        expect(replies()[0]).toContain('ทีมหอ A');
        expect(read(`line_groups/${GROUP}`)).toMatchObject({ owner_uid: OWNER, properties: '*', alerts: ['payment', 'maintenance', 'help_request'] });

        fetchMock.mockClear();
        await say(code);
        expect(replies()[0]).toContain('ถูกใช้ไปแล้ว');

        fetchMock.mockClear();
        await say('ค้างชำระ');
        expect(replies()[0]).toContain('101');
        fetchMock.mockClear();
        await say('งานซ่อม');
        expect(replies()[0]).toContain('แอร์ไม่เย็น');
        expect(replies()[0]).not.toContain('done');
    });

    it('a group linked to one account cannot be taken by another', async () => {
        await link();
        const { code } = (await api(OTHER, { action: 'code' })).body;
        fetchMock.mockClear();
        await say(code);
        expect(replies()[0]).toContain('บัญชี HorCare อื่น');
        expect(read(`line_groups/${GROUP}`)?.owner_uid).toBe(OWNER);
    });

    it('forgets the group when the bot is removed', async () => {
        await link();
        await inGroup({ type: 'leave', replyToken: undefined });
        expect(read(`line_groups/${GROUP}`)).toBeUndefined();
    });
});

describe('alerts into the group', () => {
    it('only the kinds and properties the owner picked', async () => {
        await link();
        fetchMock.mockClear();
        await raiseAlert({ ownerUid: OWNER, buildingId: BLD, type: 'payment', title: 'สลิปใหม่ ห้อง 101', body: '฿4,000' });
        expect(pushes().filter(p => p.to === GROUP)).toHaveLength(1);
        expect(pushes()[0].messages[0].text).toContain('สลิปใหม่ ห้อง 101');

        fetchMock.mockClear();
        await raiseAlert({ ownerUid: OWNER, buildingId: BLD, type: 'chat', title: 'แชท', body: 'private' });
        expect(pushes().filter(p => p.to === GROUP)).toHaveLength(0);

        await api(OWNER, { action: 'update', group_id: GROUP, alerts: ['maintenance'], properties: ['other-bld'] });
        fetchMock.mockClear();
        await raiseAlert({ ownerUid: OWNER, buildingId: BLD, type: 'maintenance', title: 'แจ้งซ่อม', body: '...' });
        expect(pushes().filter(p => p.to === GROUP)).toHaveLength(0);
    });
});

describe('/api/line-groups', () => {
    it('lists, updates and unlinks (the bot leaves the group)', async () => {
        await link();
        expect((await api(OWNER, { action: 'list' })).body.groups).toMatchObject([{ id: GROUP, name: 'ทีมหอ A' }]);
        const upd = await api(OWNER, { action: 'update', group_id: GROUP, alerts: ['payment', 'chat', 'nope'] });
        expect(upd.body.alerts).toEqual(['payment']);
        fetchMock.mockClear();
        expect((await api(OWNER, { action: 'unlink', group_id: GROUP })).body.ok).toBe(true);
        expect(read(`line_groups/${GROUP}`)).toBeUndefined();
        expect(fetchMock.mock.calls.some(c => String(c[0]).endsWith(`/group/${GROUP}/leave`))).toBe(true);
    });

    it('is the owner\'s alone, and only for their own groups', async () => {
        await link();
        expect((await api(OTHER, { action: 'unlink', group_id: GROUP })).statusCode).toBe(404);
        expect((await api(OTHER, { action: 'list' })).body.groups).toEqual([]);
    });
});
