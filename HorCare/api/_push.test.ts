import { beforeEach, describe, expect, it, vi } from 'vitest';

const sent: any[] = [];
let answer: (tokens: string[]) => { success: boolean; error?: { code: string; message: string } }[];

vi.mock('./_firebase.js', async () => {
    const { firebaseMock } = await import('./_fake-firestore.js');
    return {
        db: firebaseMock.db,
        admin: {
            ...firebaseMock.admin,
            messaging: () => ({
                sendEachForMulticast: async (msg: { tokens: string[] }) => {
                    sent.push(msg);
                    const responses = answer(msg.tokens);
                    return { responses, successCount: responses.filter(r => r.success).length };
                },
            }),
        },
    };
});

import handler, { pushToDevices, raiseAlert } from './_alerts.js';
import { addAuthUser, fakeReq, fakeRes, read, resetFake, seed } from './_fake-firestore.js';

const OWNER = 'owner-1';
const BLD = 'bld-A';

beforeEach(() => {
    resetFake();
    sent.length = 0;
    answer = tokens => tokens.map(() => ({ success: true }));
    addAuthUser(OWNER, 'o@x.com', 'Owner');
    seed(`users/${OWNER}`, { uid: OWNER });
    seed(`users/${OWNER}/buildings/${BLD}`, { id: BLD });
    seed(`users/${OWNER}/data/fcm`, { tokens: { phone: { token: 'tok-phone-xxxxxxxxxxxxxxxx' }, laptop: { token: 'tok-laptop-xxxxxxxxxxxxxxx' } } });
});

describe('push to the devices of an account', () => {
    it('a tenant\'s repair reaches the owner\'s phone: urgent, kept a day, opening an absolute https link', async () => {
        await raiseAlert({ ownerUid: OWNER, buildingId: BLD, type: 'maintenance', title: '🔧 แจ้งซ่อมใหม่ ห้อง 101', body: 'แอร์ไม่เย็น' });
        expect(sent).toHaveLength(1);
        const m = sent[0];
        expect(m.tokens).toHaveLength(2);
        expect(m.notification).toEqual({ title: '🔧 แจ้งซ่อมใหม่ ห้อง 101', body: 'แอร์ไม่เย็น' });
        expect(m.webpush.headers).toEqual({ Urgency: 'high', TTL: '86400' });
        expect(m.webpush.fcmOptions.link).toMatch(/^https:\/\/.+\/\?view=operations&tab=maintenance$/);
        // the in-app route stays relative, for the open app to follow
        expect(m.data.url).toBe('/?view=operations&tab=maintenance');
    });

    it('forgets devices FCM says are gone, and reports other failures instead of counting them as sent', async () => {
        answer = tokens => tokens.map(t => (t.startsWith('tok-phone')
            ? { success: false, error: { code: 'messaging/registration-token-not-registered', message: 'gone' } }
            : { success: false, error: { code: 'messaging/internal-error', message: 'try later' } }));
        const r = await pushToDevices(OWNER, { id: 'x', type: 'chat', url: '/', title: 't', body: 'b' });
        expect(r).toEqual({ devices: 1, sent: 0, errors: ['messaging/internal-error: try later'] });
        expect(Object.keys((read(`users/${OWNER}/data/fcm`) as any).tokens)).toEqual(['laptop']);
    });

    it('nobody is pushed who switched pushes off (the inbox still gets it)', async () => {
        seed(`users/${OWNER}/data/alert_prefs`, { push: false });
        const r = await raiseAlert({ ownerUid: OWNER, buildingId: BLD, type: 'maintenance', title: 'x', body: '' });
        expect(r).toEqual({ recipients: 1, pushed: 0 });
        expect(sent).toHaveLength(0);
    });

    it('"ส่งการแจ้งเตือนทดสอบ" pushes to the caller\'s own devices and says how it went', async () => {
        const res = fakeRes();
        await handler(fakeReq({ action: 'test_push' }, OWNER), res as never);
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ devices: 2, sent: 2, errors: [] });
        expect(sent[0].notification.title).toContain('ทดสอบ');
    });
});
