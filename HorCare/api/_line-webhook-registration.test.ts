import { createHmac } from 'node:crypto';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./_firebase.js', async () => (await import('./_fake-firestore.js')).firebaseMock);

import webhook from './line-webhook.js';
import roomQr from './_room-qr.js';
import { addAuthUser, fakeReq, fakeRes, listPaths, read, resetFake, seed } from './_fake-firestore.js';

const OWNER = 'owner-1';
const BLD = 'bld-A';
const ROOM = `users/${OWNER}/buildings/${BLD}/rooms/r101`;
const SECRET = 'tenant-secret';
const LINE_USER = 'U' + 'a'.repeat(32);
const OA = '@horcare';

const fetchMock = vi.fn();
/** What LINE answers the profile lookup with. */
let profile: { ok: boolean; status: number } | Error;

beforeEach(() => {
    resetFake();
    profile = { ok: true, status: 200 };
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url: string) => {
        if (String(url).includes('/v2/bot/profile/')) {
            if (profile instanceof Error) throw profile;
            return profile;
        }
        return { ok: true, status: 200, text: async () => '', headers: new Headers() };
    });
    vi.stubGlobal('fetch', fetchMock);
    process.env.LINE_CHANNEL_SECRET = SECRET;
    process.env.LINE_CHANNEL_ACCESS_TOKEN = 'tenant-token';
    process.env.VITE_LINE_OA_ID = OA;
    addAuthUser(OWNER, 'o@x.com', 'Owner');
    seed(`users/${OWNER}`, { uid: OWNER, license: 'monthly_large' }); // LINE pushes and AI need a paid plan (api/_plan-gate.ts)
    seed(`users/${OWNER}/buildings/${BLD}`, { id: BLD });
    seed(`users/${OWNER}/buildings/${BLD}/data/config`, { bill_customization: { dorm_name: 'Dorm A' } });
    seed(ROOM, { room_number: '101', is_active: true });
});

afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.LINE_CHANNEL_SECRET;
    delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
    delete process.env.VITE_LINE_OA_ID;
});

async function post(events: object[]) {
    const raw = Buffer.from(JSON.stringify({ events }));
    const req = Readable.from([raw]) as never as { method: string; headers: object };
    req.method = 'POST';
    req.headers = { 'x-line-signature': createHmac('sha256', SECRET).update(raw).digest('base64') };
    const res = fakeRes();
    await webhook(req as never, res as never);
    expect(res.statusCode).toBe(200);
}

async function scanCard() {
    const res = fakeRes();
    await roomQr(fakeReq({ action: 'codes', owner_uid: OWNER, building_id: BLD, room_ids: ['r101'] }, OWNER), res as never);
    const { codes } = res.body as { codes: { code: string }[] };
    await post([{ type: 'message', replyToken: 'rt', source: { userId: LINE_USER }, message: { type: 'text', text: codes[0].code } }]);
}

const replyText = () => {
    const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/v2/bot/message/reply'));
    return (JSON.parse(call![1].body) as { messages: { text: string }[] }).messages[0].text;
};

describe('registering from a room QR', () => {
    it('a friend of the OA is simply registered', async () => {
        await scanCard();
        expect(read(ROOM)?.line_user_id).toBe(LINE_USER);
        expect(read(ROOM)?.line_unreachable).toBeUndefined();
        expect(replyText()).not.toContain('เพิ่มเพื่อน');
    });

    it('someone who never added the OA is registered, flagged, and told how to fix it', async () => {
        profile = { ok: false, status: 404 };
        await scanCard();
        expect(read(ROOM)).toMatchObject({ line_user_id: LINE_USER, line_unreachable: true });
        expect(replyText()).toContain('https://line.me/R/ti/p/%40horcare');
    });

    it('a LINE outage is not blamed on the tenant', async () => {
        profile = { ok: false, status: 500 };
        await scanCard();
        expect(read(ROOM)?.line_unreachable).toBeUndefined();
        expect(replyText()).not.toContain('เพิ่มเพื่อน');

        resetProfileToNetworkError();
        await post([{ type: 'unfollow', source: { userId: 'U' + 'f'.repeat(32) } }]); // unknown account: nothing to do
        expect(read(ROOM)?.line_unreachable).toBeUndefined();
    });
});

function resetProfileToNetworkError() { profile = new Error('network'); }

describe('a second person scans a taken room', () => {
    it('is told it went to an admin, and the room stays as it is', async () => {
        await scanCard();
        const res = fakeRes();
        await roomQr(fakeReq({ action: 'codes', owner_uid: OWNER, building_id: BLD, room_ids: ['r101'] }, OWNER), res as never);
        fetchMock.mockClear();
        const other = 'U' + 'b'.repeat(32);
        await post([{ type: 'message', replyToken: 'rt', source: { userId: other }, message: { type: 'text', text: (res.body as { codes: { code: string }[] }).codes[0].code } }]);
        expect(read(ROOM)?.line_user_id).toBe(LINE_USER);
        expect(replyText()).toContain('แอดมิน');
    });
});

describe('what the bot says', () => {
    const text = (t: string, user = LINE_USER) => ({ type: 'message', replyToken: 'rt', source: { userId: user }, message: { type: 'text', text: t } });
    const reply = () => {
        const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/v2/bot/message/reply'));
        return call ? (JSON.parse(call[1].body) as { messages: { type: string; text?: string; quickReply?: { items: { action: { text: string } }[] } }[] }).messages : null;
    };
    const STRANGER = 'U' + 'c'.repeat(32);

    it('one LINE account with a market stall and a dorm room: each OA files the message with its own place', async () => {
        const MKT = 'bld-M';
        seed(`users/${OWNER}/buildings/${MKT}`, { id: MKT, building_type: 'market' });
        seed(`users/${OWNER}/buildings/${MKT}/rooms/A22`, { room_number: 'A22', line_user_id: LINE_USER, line_channel: 'market' });
        seed(ROOM, { room_number: '101', is_active: true, line_user_id: LINE_USER });
        const stall = { uid: OWNER, building_id: MKT, room_id: 'A22', room_number: 'A22' };
        const dorm = { uid: OWNER, building_id: BLD, room_id: 'r101', room_number: '101' };
        seed(`line_rooms/${LINE_USER}`, { ...stall, rooms: [stall, dorm] });   // the stall is the primary
        const thread = (b: string) => listPaths(`users/${OWNER}/buildings/${b}/line_threads/${LINE_USER}/messages/`).map(p => read(p)?.text);

        await post([text('น้ำไม่ไหลค่ะ')]);   // to the tenant OA
        expect(thread(BLD)).toContain('น้ำไม่ไหลค่ะ');
        expect(thread(MKT)).not.toContain('น้ำไม่ไหลค่ะ');

        process.env.LINE_MARKET_CHANNEL_SECRET = SECRET;
        process.env.LINE_MARKET_CHANNEL_ACCESS_TOKEN = 'market-token';
        const market = (await import('./line-market-webhook.js')).default;
        const raw = Buffer.from(JSON.stringify({ events: [text('พรุ่งนี้หยุดขาย')] }));
        const req = Readable.from([raw]) as never as { method: string; headers: object };
        req.method = 'POST';
        req.headers = { 'x-line-signature': createHmac('sha256', SECRET).update(raw).digest('base64') };
        const res = fakeRes();
        await market(req as never, res as never);
        delete process.env.LINE_MARKET_CHANNEL_SECRET;
        delete process.env.LINE_MARKET_CHANNEL_ACCESS_TOKEN;
        expect(res.statusCode).toBe(200);
        expect(thread(MKT)).toContain('พรุ่งนี้หยุดขาย');
        expect(thread(BLD)).not.toContain('พรุ่งนี้หยุดขาย');
    });

    it('"บิล" on the tenant OA shows the dorm bill only, on the vendor OA the stall bill only', async () => {
        const MKT = 'bld-M';
        seed(`users/${OWNER}/buildings/${MKT}`, { id: MKT, building_type: 'market' });
        seed(`users/${OWNER}/buildings/${MKT}/rooms/A22`, { room_number: 'A22', line_user_id: LINE_USER, line_channel: 'market' });
        seed(ROOM, { room_number: '101', is_active: true, line_user_id: LINE_USER });
        const bill = (room: string, n: string) => ({ room_id: room, room_number: n, is_saved: true, month: '2026-11', total_bill: 1000, rent: 1000, payment_status: 'unpaid' });
        seed(`users/${OWNER}/buildings/${MKT}/bills/b-stall`, bill('A22', 'A22'));
        seed(`users/${OWNER}/buildings/${BLD}/bills/b-dorm`, bill('r101', '101'));
        const stall = { uid: OWNER, building_id: MKT, room_id: 'A22', room_number: 'A22', dorm_name: 'ตลาด' };
        const dorm = { uid: OWNER, building_id: BLD, room_id: 'r101', room_number: '101', dorm_name: 'หอ' };
        seed(`line_rooms/${LINE_USER}`, { ...stall, rooms: [stall, dorm] });
        const replied = () => JSON.stringify(fetchMock.mock.calls.filter(([url]) => /message\/(reply|push)$/.test(String(url))).map(c => JSON.parse(c[1].body).messages));

        fetchMock.mockClear();
        await post([text('บิล')]);
        expect(replied()).toContain('101');
        expect(replied()).not.toContain('A22');

        process.env.LINE_MARKET_CHANNEL_SECRET = SECRET;
        process.env.LINE_MARKET_CHANNEL_ACCESS_TOKEN = 'market-token';
        const market = (await import('./line-market-webhook.js')).default;
        const raw = Buffer.from(JSON.stringify({ events: [text('บิล')] }));
        const req = Readable.from([raw]) as never as { method: string; headers: object };
        req.method = 'POST';
        req.headers = { 'x-line-signature': createHmac('sha256', SECRET).update(raw).digest('base64') };
        fetchMock.mockClear();
        await market(req as never, fakeRes() as never);
        delete process.env.LINE_MARKET_CHANNEL_SECRET;
        delete process.env.LINE_MARKET_CHANNEL_ACCESS_TOKEN;
        expect(replied()).toContain('A22');
        expect(replied()).not.toContain('"101');
    });

    it('"ขอความช่วยเหลือ" alerts the property at once, with the room, in the app and on the admin\'s LINE', async () => {
        await scanCard();
        seed(`users/${OWNER}/buildings/${BLD}/tenants/r101`, { full_name: 'สมชาย' });
        seed(`owner_line/U${'d'.repeat(32)}`, { account_uid: OWNER, owner_uid: OWNER });
        process.env.LINE_STAFF_CHANNEL_ACCESS_TOKEN = 'staff-token';
        fetchMock.mockClear();
        await post([text('ขอความช่วยเหลือ')]);

        const alerts = listPaths(`users/${OWNER}/inbox/`).map(p => read(p)).filter(a => a?.type === 'help_request');
        expect(alerts).toHaveLength(1);
        expect(alerts[0]?.title).toContain('ห้อง 101');
        expect(alerts[0]?.title).toContain('สมชาย');
        const adminPush = fetchMock.mock.calls.find(([url, init]) => String(url).endsWith('/message/push') && JSON.parse(init.body).to === `U${'d'.repeat(32)}`);
        expect(adminPush![1].headers.Authorization).toBe('Bearer staff-token');
        expect(JSON.parse(adminPush![1].body).messages[0].text).toContain('ห้อง 101');
        const thread = read(`users/${OWNER}/buildings/${BLD}/line_threads/${LINE_USER}`);
        expect(thread?.help_requested_at).toBeTruthy();
        expect(thread?.unread_count).toBe(1);
        expect(reply()![0].text).toContain('แจ้งเจ้าหน้าที่แล้ว');

        // pressing again straight away does not ring everyone again, but is still answered
        fetchMock.mockClear();
        await post([text('ขอความช่วยเหลือ')]);
        expect(listPaths(`users/${OWNER}/inbox/`).map(p => read(p)).filter(a => a?.type === 'help_request')).toHaveLength(1);
        expect(reply()![0].text).toContain('แจ้งเจ้าหน้าที่แล้ว');

        // the next message keeps the flag; the inbox shows it waiting
        await post([text('ไฟดับทั้งชั้นค่ะ')]);
        expect(read(`users/${OWNER}/buildings/${BLD}/line_threads/${LINE_USER}`)?.help_requested_at).toBeTruthy();
        delete process.env.LINE_STAFF_CHANNEL_ACCESS_TOKEN;
    });

    it('an answer LINE turns down (reply token expired) is pushed instead, and kept in the inbox', async () => {
        await scanCard();
        fetchMock.mockClear();
        fetchMock.mockImplementation(async (url: string) => String(url).endsWith('/v2/bot/message/reply')
            ? { ok: false, status: 400, text: async () => '{"message":"Invalid reply token"}', headers: new Headers() }
            : { ok: true, status: 200, text: async () => '', headers: new Headers() });
        const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await post([text('บิล')]);
        const push = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/v2/bot/message/push'));
        expect(push).toBeTruthy();
        expect(JSON.parse(push![1].body).to).toBe(LINE_USER);
        expect(errors.mock.calls.some(c => String(c[0]).includes('Invalid reply token'))).toBe(true);
        errors.mockRestore();
        const thread = listPaths(`users/${OWNER}/buildings/${BLD}/line_threads/${LINE_USER}/messages/`).map(p => read(p));
        expect(thread.some(m => m?.direction === 'out')).toBe(true);
    });

    it('greets a new friend with how to register', async () => {
        await post([{ type: 'follow', replyToken: 'rt', source: { userId: STRANGER } }]);
        expect(reply()![0].text).toContain('ยังไม่ได้ลงทะเบียน');
        expect(reply()![0].quickReply!.items.map(i => i.action.text)).toEqual(['ลงทะเบียน']);
    });

    it('greets a registered friend by room, with the menu one tap away', async () => {
        await scanCard();
        fetchMock.mockClear();
        await post([{ type: 'follow', replyToken: 'rt', source: { userId: LINE_USER } }]);
        expect(reply()![0].text).toContain('ห้อง 101');
        expect(reply()![0].quickReply!.items.map(i => i.action.text)).toEqual(['บิล', 'ส่งสลิป', 'พอร์ทัล', 'ประกาศ']);
    });

    it('understands a politely worded command', async () => {
        await scanCard();
        fetchMock.mockClear();
        await post([text('ขอดูบิลหน่อยครับ')]);
        expect(reply()![0].text).toContain('ยังไม่มีบิล');
    });

    it('answers "เมนู" with what the chat can do; the command and the answer are kept in the inbox without ringing anyone', async () => {
        await scanCard();
        fetchMock.mockClear();
        await post([text('เมนู')]);
        expect(reply()![0].text).toContain('"ส่งสลิป"');
        const thread = `users/${OWNER}/buildings/${BLD}/line_threads/${LINE_USER}`;
        expect(read(thread)).toMatchObject({ unread_count: 0 });
        const msgs = listPaths(`${thread}/messages/`).map(p => read(p) as { direction: string; text: string; by: string | null });
        expect(msgs.some(m => m.direction === 'in' && m.text === 'เมนู')).toBe(true);
        expect(msgs.some(m => m.direction === 'out' && m.by === 'ตอบอัตโนมัติ' && m.text.includes('"ส่งสลิป"'))).toBe(true);
    });

    it('lets the property\'s own Q&A answer "แจ้งซ่อม" when it has one, else opens the portal', async () => {
        process.env.APP_URL = 'https://app.example';
        process.env.PORTAL_TOKEN_SECRET = 'portal-secret';
        await scanCard();
        fetchMock.mockClear();
        await post([text('แจ้งซ่อม')]);
        expect(reply()!.map(m => m.type)).toEqual(['text', 'flex']);

        seed(`users/${OWNER}/buildings/${BLD}/faqs/f1`, { id: 'f1', title: 'ซ่อม', keywords: ['แจ้งซ่อม'], answer: 'โทรหาช่าง 081-000-0000', enabled: true, hit_count: 0, created_at: '2026-01-01', updated_at: '2026-01-01' });
        fetchMock.mockClear();
        await post([text('แจ้งซ่อม')]);
        expect(reply()![0].text).toBe('โทรหาช่าง 081-000-0000');
        expect(read(`users/${OWNER}/buildings/${BLD}/faqs/f1`)?.hit_count).toBe(1);
        delete process.env.APP_URL;
        delete process.env.PORTAL_TOKEN_SECRET;
    });

    it('still passes real conversation to the owner, acknowledged once', async () => {
        await scanCard();
        fetchMock.mockClear();
        await post([text('บิลเดือนที่แล้วผิดค่ะ ช่วยดูหน่อย')]);
        expect(reply()![0].text).toContain('ได้รับข้อความแล้ว');
        expect(read(`users/${OWNER}/buildings/${BLD}/line_threads/${LINE_USER}`)?.unread_count).toBe(1);
        fetchMock.mockClear();
        await post([text('ขอบคุณค่ะ')]);
        expect(reply()).toBeNull();
    });

    describe('a person at the property is talking: the bot steps back', () => {
        const THREAD = `users/${OWNER}/buildings/${BLD}/line_threads/${LINE_USER}`;
        const water = () => seed(`users/${OWNER}/buildings/${BLD}/faqs/f2`, { id: 'f2', title: 'ค่าน้ำ', keywords: ['ค่าน้ำ'], answer: 'ค่าน้ำหน่วยละ 18 บาทค่ะ', enabled: true, hit_count: 0, created_at: '2026-01-01', updated_at: '2026-01-01' });

        it('a Q&A answer carries a "talk to a person" button, and writing again goes to a person instead of the bot', async () => {
            await scanCard();
            water();
            fetchMock.mockClear();
            await post([text('ค่าน้ำคิดยังไงคะ')]);
            const first = reply()!;
            expect(first[0].text).toBe('ค่าน้ำหน่วยละ 18 บาทค่ะ');
            expect(first[0].quickReply!.items.map(i => i.action.text)).toEqual(['คุยกับเจ้าหน้าที่']);

            // not what they asked: the follow-up is not answered by the bot again, nor "received"
            fetchMock.mockClear();
            await post([text('ไม่ใช่ค่ะ ค่าน้ำเดือนนี้ของห้องหนูผิด')]);
            expect(reply()).toBeNull();
            expect(read(THREAD)?.unread_count).toBeGreaterThanOrEqual(1);

            // the button reaches a person
            fetchMock.mockClear();
            await post([text('คุยกับเจ้าหน้าที่')]);
            expect(reply()![0].text).toContain('แจ้งเจ้าหน้าที่แล้ว');
            expect(read(THREAD)?.help_requested_at).toBeTruthy();
        });

        it('after a staff reply, ordinary messages get no Q&A answer and no "received" — but "บิล" still works', async () => {
            await scanCard();
            water();
            seed(THREAD, { line_user_id: LINE_USER, room_id: 'r101', room_number: '101', tenant_name: null, last_message_text: 'ส่งช่างไปแล้วค่ะ', last_message_at: new Date().toISOString(), last_direction: 'out', unread_count: 0, last_ack_at: null, staff_replied_at: new Date().toISOString() });
            fetchMock.mockClear();
            await post([text('ค่าน้ำเดือนนี้ด้วยนะคะ')]);
            expect(reply()).toBeNull();
            expect(read(THREAD)?.unread_count).toBe(1);

            fetchMock.mockClear();
            await post([text('บิล')]);
            expect(reply()).not.toBeNull();
        });

        it('after "ขอความช่วยเหลือ", the next message is left for the person', async () => {
            await scanCard();
            await post([text('ขอความช่วยเหลือ')]);
            fetchMock.mockClear();
            await post([text('แอร์ไม่เย็นค่ะ')]);
            expect(reply()).toBeNull();
        });

        it('a staff reply older than the window lets the bot answer again', async () => {
            await scanCard();
            water();
            seed(THREAD, { line_user_id: LINE_USER, room_id: 'r101', room_number: '101', tenant_name: null, last_message_text: 'x', last_message_at: '2026-01-01T00:00:00Z', last_direction: 'out', unread_count: 0, last_ack_at: null, staff_replied_at: '2026-01-01T00:00:00Z' });
            fetchMock.mockClear();
            await post([text('ค่าน้ำเท่าไหร่คะ')]);
            expect(reply()![0].text).toBe('ค่าน้ำหน่วยละ 18 บาทค่ะ');
        });
    });

    it('tells a stranger how to register instead of showing a menu', async () => {
        await post([text('เมนู', STRANGER)]);
        expect(reply()![0].text).toContain('ยังไม่ได้ลงทะเบียน');
    });
});

describe('friendship follows LINE', () => {
    it('blocking flags the room, adding back clears it', async () => {
        await scanCard();
        await post([{ type: 'unfollow', source: { userId: LINE_USER } }]); // LINE sends no reply token here
        expect(read(ROOM)?.line_unreachable).toBe(true);
        await post([{ type: 'follow', replyToken: 'rt2', source: { userId: LINE_USER } }]);
        expect(read(ROOM)?.line_unreachable).toBeUndefined();
    });

    it('adding the OA after registering clears the flag set at registration', async () => {
        profile = { ok: false, status: 404 };
        await scanCard();
        await post([{ type: 'follow', replyToken: 'rt2', source: { userId: LINE_USER } }]);
        expect(read(ROOM)?.line_unreachable).toBeUndefined();
    });
});
