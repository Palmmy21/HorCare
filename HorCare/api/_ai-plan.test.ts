// The paid AI helpers check the OWNER's plan: a team member's own account is on the free plan, and the owner's plan is
// what they work under (api/_plan-gate.ts). Meter photo reading is Plus and above; น้องแคร์ is HorCare Pro and above.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./_firebase.js', async () => (await import('./_fake-firestore.js')).firebaseMock);
const prompts: string[] = [];
vi.mock('./_ai.js', async () => {
    const real = await vi.importActual<typeof import('./_ai.js')>('./_ai.js');
    return {
        ...real,
        aiGenerate: async (r: { prompt: string }) => {
            prompts.push(r.prompt);
            return r.prompt.includes('มิเตอร์') ? '{"reading": 1234, "meterType": "electric", "confidence": "high", "note": ""}' : 'คำตอบ';
        },
    };
});

import readMeter from './_read-meter.js';
import nongCare from './_nong-care.js';
import { addAuthUser, fakeReq, fakeRes, resetFake, seed } from './_fake-firestore.js';
import { permissionsForRole } from '../src/shared/permissions.js';

const OWNER = 'owner-1';
const BLD = 'bld-A';
const res = () => Object.assign(fakeRes(), { setHeader: () => undefined, end: () => undefined });
const call = async (h: typeof readMeter, body: object, uid: string) => { const r = res(); await h(fakeReq(body, uid) as never, r as never); return r; };
const meter = (uid: string, over: object = {}) => call(readMeter, { imageBase64: 'aGVsbG8=', mimeType: 'image/jpeg', owner_uid: OWNER, building_id: BLD, ...over }, uid);
const ask = (uid: string, over: object = {}) => call(nongCare as never, { prompt: 'กำไรเดือนนี้เท่าไร', context: { income: 1 }, owner_uid: OWNER, building_id: BLD, ...over }, uid);
const member = (uid: string, role: string) => {
    addAuthUser(uid, `${uid}@x.com`, uid);
    seed(`users/${uid}`, { uid, license: 'free', staff_account_of: OWNER });
    seed(`users/${OWNER}/members/${uid}`, { uid, role, permissions: permissionsForRole(role as never), property_ids: ['*'], status: 'active' });
};

beforeEach(() => {
    resetFake(); prompts.length = 0;
    addAuthUser(OWNER, 'o@x.com', 'O');
    seed(`users/${OWNER}`, { uid: OWNER, license: 'monthly_medium' });
    seed(`users/${OWNER}/buildings/${BLD}`, { id: BLD });
    member('meter-staff', 'property_manager');
    member('tech', 'technician');
    member('no-meters', 'front_desk');
    addAuthUser('stranger', 's@x.com', 'S');
    seed('users/stranger', { uid: 'stranger', license: 'monthly_business' });
});

describe('/api/read-meter', () => {
    it("a team member reads meters under the owner's Plus plan, though their own account is free", async () => {
        const r = await meter('meter-staff');
        expect(r.statusCode).toBe(200);
        expect(r.body).toMatchObject({ data: { reading: 1234 } });
    });

    it('the owner on the free plan, someone without meter rights, and an outsider on a paid plan are refused before the AI', async () => {
        expect((await meter('no-meters')).statusCode).toBe(403);
        expect((await meter('stranger')).statusCode).toBe(403);
        seed(`users/${OWNER}`, { uid: OWNER, license: 'free' });
        expect((await meter(OWNER)).statusCode).toBe(403);
        expect((await meter('meter-staff')).statusCode).toBe(403);
        expect(prompts).toEqual([]);
    });

    it('an older client without owner_uid is checked as the owner itself', async () => {
        expect((await meter(OWNER, { owner_uid: undefined })).statusCode).toBe(200);
        expect((await meter('meter-staff', { owner_uid: undefined })).statusCode).toBe(403); // their own free plan
    });
});

describe('/api/nong-care', () => {
    it("is HorCare Pro and above — Business included — on the owner's plan", async () => {
        expect((await ask(OWNER)).statusCode).toBe(403); // Plus
        seed(`users/${OWNER}`, { uid: OWNER, license: 'monthly_business' });
        expect((await ask(OWNER)).statusCode).toBe(200);
        expect((await ask('meter-staff')).statusCode).toBe(200); // a manager may read finances
        expect((await ask('tech')).statusCode).toBe(403);
        seed(`users/${OWNER}`, { uid: OWNER, license: 'free', trial_until: Date.now() + 86_400_000 });
        expect((await ask(OWNER)).statusCode).toBe(200); // a running trial is Pro
    });

    it('refuses an oversized question without calling the AI', async () => {
        seed(`users/${OWNER}`, { uid: OWNER, license: 'yearly_large' });
        expect((await ask(OWNER, { prompt: 'x'.repeat(2001) })).statusCode).toBe(400);
        expect(prompts).toEqual([]);
    });
});
