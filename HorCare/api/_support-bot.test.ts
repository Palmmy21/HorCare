import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';

vi.mock('./_firebase.js', async () => (await import('./_fake-firestore.js')).firebaseMock);

import { handleSupportEvent, hashUser, LOG_COLLECTION } from './_support-bot.js';
import digest from './_support-digest.js';
import webhook from './line-support-webhook.js';
import { fakeRes, listPaths, read, resetFake, seed } from './_fake-firestore.js';
import { bangkokDay, SUPPORT_TEXTS } from '../src/shared/supportBot.js';

const U = 'U' + 'a'.repeat(32);
const NOW = Date.parse('2026-12-15T03:00:00Z');
const fetchMock = vi.fn();
let aiText = 'ไปที่เมนูจดมิเตอร์ แล้วเลือกห้องค่ะ';

const ev = (text: string | null, over: Record<string, unknown> = {}) => ({
    type: 'message', replyToken: 'rt', timestamp: NOW, source: { type: 'user', userId: U },
    message: text === null ? { type: 'image' } : { type: 'text', text }, ...over,
});
const logs = () => listPaths(`${LOG_COLLECTION}/`).map(p => read(p) as Record<string, any>);
const lineCalls = () => fetchMock.mock.calls.filter(c => String(c[0]).includes('api.line.me'));
const aiCalls = () => fetchMock.mock.calls.filter(c => String(c[0]).includes('openrouter.ai'));
const sentText = (i = 0) => JSON.parse(lineCalls()[i][1].body).messages[0].text as string;

beforeEach(() => {
    resetFake();
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url: string) => String(url).includes('openrouter.ai')
        ? { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: aiText } }] }), text: async () => '' }
        : { ok: true, status: 200, json: async () => ({}), text: async () => '', headers: new Headers() });
    vi.stubGlobal('fetch', fetchMock);
    process.env.LINE_SUPPORT_ACCESS_TOKEN = 'support-tok';
    process.env.LINE_SUPPORT_CHANNEL_SECRET = 'support-secret';
    process.env.OPENROUTER_API_KEY = 'or-key';
    aiText = 'ไปที่เมนูจดมิเตอร์ แล้วเลือกห้องค่ะ';
});
afterEach(() => {
    vi.unstubAllGlobals();
    for (const k of ['LINE_SUPPORT_ACCESS_TOKEN', 'LINE_SUPPORT_CHANNEL_SECRET', 'OPENROUTER_API_KEY', 'SUPPORT_BOT_MODE', 'CRON_SECRET', 'SUPPORT_REPORT_LINE_USER_ID']) delete process.env[k];
});

describe('support bot modes', () => {
    it('off (the default) reads, keeps and sends nothing', async () => {
        const r = await handleSupportEvent(ev('จดมิเตอร์ยังไง'), NOW);
        expect(r.logged).toBe(false);
        expect(logs()).toEqual([]);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('shadow logs and keeps a draft, but never replies to the customer', async () => {
        process.env.SUPPORT_BOT_MODE = 'shadow';
        const r = await handleSupportEvent(ev('จดมิเตอร์ค่าไฟยังไง'), NOW);
        expect(r).toEqual({ route: 'answer', replied: 'none', logged: true });
        expect(lineCalls()).toEqual([]);
        const [log] = logs();
        expect(log.draft).toContain('จดมิเตอร์');
        expect(log.user).toBe(hashUser(U));
        expect(JSON.stringify(log)).not.toContain(U);
    });

    it('on answers how-to questions from the manual with the support OA token', async () => {
        process.env.SUPPORT_BOT_MODE = 'on';
        const r = await handleSupportEvent(ev('จดมิเตอร์ค่าไฟยังไง'), NOW);
        expect(r.replied).toBe('ai');
        expect(lineCalls()[0][1].headers.Authorization).toBe('Bearer support-tok');
        expect(sentText()).toBe('ไปที่เมนูจดมิเตอร์ แล้วเลือกห้องค่ะ' + SUPPORT_TEXTS.answerFooter);
    });
});

describe('support bot scope and hand-off', () => {
    beforeEach(() => { process.env.SUPPORT_BOT_MODE = 'on'; });

    it('hands money questions to a person without asking the AI, then stays quiet', async () => {
        await handleSupportEvent(ev('แพ็กเกจราคาเท่าไหร่'), NOW);
        expect(aiCalls()).toEqual([]);
        expect(sentText()).toBe(SUPPORT_TEXTS.handoff);
        const again = await handleSupportEvent(ev('จดมิเตอร์ยังไง'), NOW + 60_000);
        expect(again.route).toBe('silent');
        expect(lineCalls()).toHaveLength(1);
        expect(logs()).toHaveLength(2);   // still kept for the report
    });

    it('falls back to a person when the AI says the manual does not cover it', async () => {
        aiText = 'NOT_IN_MANUAL';
        expect((await handleSupportEvent(ev('จดมิเตอร์ยังไง'), NOW)).route).toBe('handoff');
        expect(sentText()).toBe(SUPPORT_TEXTS.handoff);
    });

    it('answers out-of-scope messages with the fixed note and asks no AI', async () => {
        await handleSupportEvent(ev('แนะนำร้านอาหารหน่อย'), NOW);
        expect(sentText()).toBe(SUPPORT_TEXTS.offTopic);
        expect(aiCalls()).toEqual([]);
    });

    it('says nothing to spam but logs it with its flags, masked', async () => {
        const r = await handleSupportEvent(ev('รายได้เสริม คลิกลิงก์ bit.ly/abc โทร 0812345678'), NOW);
        expect(r.route).toBe('silent');
        expect(lineCalls()).toEqual([]);
        const [log] = logs();
        expect(log.kind).toBe('suspicious');
        expect(log.snippet).not.toMatch(/bit\.ly|0812345678/);
    });

    it('treats pictures as a hand-off and ignores group chats', async () => {
        expect((await handleSupportEvent(ev(null), NOW)).route).toBe('handoff');
        expect((await handleSupportEvent(ev('จดมิเตอร์', { source: { type: 'group', groupId: 'G1', userId: U } }), NOW)).logged).toBe(false);
    });

    it('keeps only hashes of recent texts, not the texts', async () => {
        await handleSupportEvent(ev('สวัสดีค่ะ'), NOW);
        const state = read(`support_users/${hashUser(U)}`) as Record<string, any>;
        expect(JSON.stringify(state)).not.toContain('สวัสดี');
    });
});

describe('/api/support-digest', () => {
    const call = async (auth?: string) => {
        const res = fakeRes();
        await digest({ method: 'GET', headers: auth ? { authorization: auth } : {}, query: {}, body: {} } as never, res as never);
        return res as { statusCode: number; body: any };
    };

    it('fails closed without the cron secret', async () => {
        expect((await call('Bearer x')).statusCode).toBe(401);
    });

    it('reports yesterday, pushes it to the owner and deletes entries past the retention period', async () => {
        process.env.CRON_SECRET = 'cron';
        process.env.SUPPORT_REPORT_LINE_USER_ID = 'Uowner';
        const now = Date.now();
        seed(`${LOG_COLLECTION}/a`, { day: bangkokDay(now, -1), at: new Date(now).toISOString(), user: 'h1', kind: 'bug', route: 'handoff', flags: [], snippet: 'ส่งบิลไม่ได้', replied: 'fixed' });
        seed(`${LOG_COLLECTION}/old`, { day: bangkokDay(now, -31), at: '', user: 'h2', kind: 'how_to', route: 'answer', flags: [], snippet: 'x', replied: 'ai' });
        seed(`${LOG_COLLECTION}/keep`, { day: bangkokDay(now, -10), at: '', user: 'h3', kind: 'how_to', route: 'answer', flags: [], snippet: 'y', replied: 'ai' });
        const res = await call('Bearer cron');
        expect(res.statusCode).toBe(200);
        expect(res.body).toMatchObject({ messages: 1, pushed: true, pruned: 1 });
        expect(res.body.report).toContain('ส่งบิลไม่ได้');
        expect(JSON.parse(lineCalls()[0][1].body).to).toBe('Uowner');
        expect(read(`${LOG_COLLECTION}/old`)).toBeUndefined();
        expect(read(`${LOG_COLLECTION}/keep`)).toBeDefined();
    });
});

describe('/api/line-support-webhook', () => {
    const post = async (body: string, signature: string) => {
        const res = fakeRes();
        const req = Object.assign((async function* () { yield Buffer.from(body); })(), { method: 'POST', headers: { 'x-line-signature': signature } });
        await webhook(req as never, res as never);
        return res as { statusCode: number };
    };
    const sign = (b: string) => createHmac('sha256', 'support-secret').update(b).digest('base64');

    it('rejects a bad signature and accepts a signed batch', async () => {
        process.env.SUPPORT_BOT_MODE = 'on';
        const body = JSON.stringify({ events: [ev('แนะนำร้านอาหาร')] });
        expect((await post(body, 'bad')).statusCode).toBe(401);
        expect((await post(body, sign(body))).statusCode).toBe(200);
        expect(sentText()).toBe(SUPPORT_TEXTS.offTopic);
    });
});
