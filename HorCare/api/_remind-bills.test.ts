// The daily reminder cron: LINE reminders only for owners on a paid plan (api/_plan-gate.ts); late fees on every plan.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./_firebase.js', async () => (await import('./_fake-firestore.js')).firebaseMock);
const pushed: string[] = [];
vi.mock('./_line.js', async () => {
    const real = await vi.importActual<typeof import('./_line.js')>('./_line.js');
    return { ...real, roomLineToken: async () => 'tenant-token', linePush: async (to: string) => { pushed.push(to); } };
});
const lateFees: string[] = [];
vi.mock('./_late-fees.js', () => ({ upsertLateFee: async (base: string) => { lateFees.push(base); return 0; } }));

import handler from './_remind-bills.js';
import { fakeRes, resetFake, seed } from './_fake-firestore.js';

const PAID = 'owner-paid';
const FREE = 'owner-free';
const TODAY = '2026-11-05T03:00:00Z'; // 10:00 in Thailand, the due day of a bill due on the 5th

const run = async () => {
    const res = Object.assign(fakeRes(), { send: () => undefined });
    await handler({ headers: { authorization: 'Bearer cron-secret' }, body: {}, query: {} } as never, res as never);
    return res;
};

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(TODAY));
    resetFake(); pushed.length = 0; lateFees.length = 0;
    process.env.CRON_SECRET = 'cron-secret';
    seed(`users/${PAID}`, { uid: PAID, license: 'monthly_large' });
    seed(`users/${FREE}`, { uid: FREE, license: 'free' });
    for (const [uid, lid] of [[PAID, 'U-paid'], [FREE, 'U-free']]) {
        const b = `users/${uid}/buildings/b1`;
        seed(b, { id: 'b1' });
        seed(`${b}/data/config`, { bill_customization: { dorm_name: 'หอ', due_day: 5 } });
        seed(`${b}/rooms/r1`, { id: 'r1', room_number: '101', line_user_id: lid });
        seed(`${b}/bills/2026-11_r1`, {
            id: '2026-11_r1', room_id: 'r1', room_number: '101', month: '2026-11', is_saved: true, payment_status: 'unpaid',
            total_bill: 3000, created_at: '2026-11-01T00:00:00.000Z',
        });
    }
});
afterEach(() => { vi.useRealTimers(); delete process.env.CRON_SECRET; });

describe('remind-bills cron', () => {
    it('reminds on LINE only for the paid owner, and checks late fees for both', async () => {
        expect((await run()).statusCode).toBe(200);
        expect(pushed).toEqual(['U-paid']);
        expect(lateFees.sort()).toEqual([`users/${FREE}/buildings/b1`, `users/${PAID}/buildings/b1`]);
    });
});
