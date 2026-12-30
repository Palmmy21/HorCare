/**
 * /api/housekeepers — the sign-in accounts of a property's team (labelled แม่บ้าน or ช่าง).
 *
 * Passcodes never reach a browser: they are stored as scrypt hashes in `housekeepers_auth/{phone}`, which no client may
 * read, and checked here. A successful sign-in returns a Firebase custom token whose claims bind the session to one
 * building and one housekeeper record:
 *     hk_owner, hk_building, hk_maid, hk_ver
 * Firestore rules accept those claims only while the housekeeper record is active AND its `session_version` still equals
 * hk_ver — so changing the passcode, switching the account off or deleting it cuts every open session at once.
 *
 * Public:
 *   login    { phone, passcode, place? }    → { token, session }   (rate-limited per phone and per visitor)
 *            A phone that works at several branches of one owner, with the same passcode at more than one, first gets
 *            { places: [{ key, name }] } and signs in again with the chosen `place`.
 * Staff (property.update on the building):
 *   upsert   { building_id, maid_id?, name, phone, passcode?, notes?, is_active, role? }   role: the person's label (kept
 *            when left out); the person's staff record, matched by phone, follows (api/_team-label.ts)
 *   set_role { building_id, maid_id, role }   the label alone (ช่าง / แม่บ้าน): no passcode needed, no session ends
 *   delete   { building_id, maid_id }
 *   migrate  { building_id }  – strips passcodes stored in plain text by older versions; those accounts must be given a new one
 * Housekeeper (her own session):
 *   features { owner_uid, building_id }   → { meter_photo }   whether the owner's plan has AI meter reading (Plus and
 *            above) — a yes / no only, nothing about the owner's billing
 * Owner only:
 *   set_permissions { building_id, maid_id, permissions: ('room.create' | 'room.edit' | 'rates.update')[] }
 *            what this housekeeper may do with rooms (src/shared/housekeeperRooms.ts); audited with before and after.
 *            Read from the record on every call of /api/housekeeper-rooms, so a change takes effect at once.
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createHash, randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { admin, db } from './_firebase.js';
import { authorize, buildingExists, liveHousekeeper } from './_rbac.js';
import { ownerCanUseAi } from './_plan-gate.js';
import { writeAudit } from './_audit.js';
import { rateLimit, rateLimitBy } from './_abuse-guard.js';
import { accountRole, grantsOf, HOUSEKEEPER_GRANTS, isHousekeeperGrant } from '../src/shared/housekeeperRooms.js';
import { isStaffRole } from '../src/shared/workOrders.js';
import { setTeamLabel } from './_team-label.js';
import { placeNameOf } from './_place-name.js';

export const config = { maxDuration: 15 };

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

const PASSCODE_RE = /^\d{6,8}$/;
const PHONE_RE = /^0\d{8,9}$/;

export async function hashPasscode(passcode: string): Promise<string> {
    const salt = randomBytes(16);
    const hash = await scrypt(passcode, salt, 32);
    return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function checkPasscode(passcode: string, stored: unknown): Promise<boolean> {
    if (typeof stored !== 'string') return false;
    const [scheme, saltB64, hashB64] = stored.split('$');
    if (scheme !== 'scrypt' || !saltB64 || !hashB64) return false;
    const expected = Buffer.from(hashB64, 'base64');
    const actual = await scrypt(passcode, Buffer.from(saltB64, 'base64'), expected.length);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** The Firebase user id a housekeeper signs in as (stable per owner + building + record). */
export function housekeeperUid(ownerUid: string, buildingId: string, maidId: string): string {
    return `hk_${createHash('sha256').update(`${ownerUid}/${buildingId}/${maidId}`).digest('hex').slice(0, 40)}`;
}

const digits = (v: unknown) => (typeof v === 'string' ? v.replace(/\D/g, '') : '');
const maidPath = (owner: string, bld: string, id: string) => `users/${owner}/buildings/${bld}/housekeepers/${id}`;

interface MaidDoc { role?: unknown; name?: string; is_active?: boolean; session_version?: number }

/**
 * Sign-in records of a phone. `housekeepers_auth/{phone}` is the first branch and names the owner the phone belongs
 * to; each branch of that owner where the phone works also has `housekeepers_auth/{phone}/places/{owner~building}`
 * (records made before multi-branch sign-in have only the first).
 */
const placeKey = (a: Pick<AuthDoc, 'owner_uid' | 'building_id'>) => `${a.owner_uid}~${a.building_id}`;
const placeRef = (phone: string, owner: string, bld: string) => db.doc(`housekeepers_auth/${phone}/places/${owner}~${bld}`);

async function signInPlaces(phone: string): Promise<AuthDoc[]> {
    const top = await db.doc(`housekeepers_auth/${phone}`).get();
    const topDoc = top.exists ? (top.data() as AuthDoc) : null;
    const rest = (await db.collection(`housekeepers_auth/${phone}/places`).get()).docs.map(d => d.data() as AuthDoc);
    const out = topDoc?.owner_uid ? [topDoc] : [];
    for (const p of rest) {
        // only the owner the phone belongs to; the first branch is already in
        if (topDoc && p.owner_uid !== topDoc.owner_uid) continue;
        if (!out.some(o => placeKey(o) === placeKey(p))) out.push(p);
    }
    return out;
}

interface AuthDoc {
    owner_uid: string;
    building_id: string;
    building_name?: string;
    maid_id: string;
    name?: string;
    phone: string;
    passcode_hash?: string;
    passcode?: string;
    status?: string;
}

interface Body {
    action?: string;
    phone?: unknown;
    passcode?: unknown;
    owner_uid?: string;
    building_id?: string;
    building_name?: unknown;
    maid_id?: unknown;
    name?: unknown;
    notes?: unknown;
    is_active?: unknown;
    place?: unknown;
    permissions?: unknown;
    role?: unknown;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
    if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }
    const body = (req.body ?? {}) as Body;
    if (body.action === 'login') return login(req, res, body);
    if (body.action === 'features') return features(req, res, body);
    if (body.action === 'upsert' || body.action === 'delete' || body.action === 'migrate' || body.action === 'set_permissions' || body.action === 'set_role') return manage(req, res, body);
    res.status(400).json({ error: 'unknown_action' });
}

async function login(req: VercelRequest, res: VercelResponse, body: Body) {
    const phone = digits(body.phone);
    const passcode = typeof body.passcode === 'string' ? body.passcode.trim() : '';
    if (!phone || !passcode || passcode.length > 32) { res.status(400).json({ error: 'invalid_input' }); return; }

    // A 6-digit code has a million values: a handful of tries per phone per 15 minutes makes guessing it impractical.
    const perPhone = await rateLimitBy(`phone:${phone}`, 'hk_login', 5, 900);
    const perVisitor = await rateLimit(req, 'hk_login', 20, 900);
    if (!perPhone.ok || !perVisitor.ok) {
        res.status(429).json({ error: 'too_many_attempts', retry_after_sec: Math.max(perPhone.retryAfterSec, perVisitor.retryAfterSec) });
        return;
    }

    const places = await signInPlaces(phone);
    // same answer for "no such phone" and "wrong passcode", so the endpoint does not reveal who is registered
    if (places.length === 0) { res.status(401).json({ error: 'invalid_credentials' }); return; }
    if (!places.some(p => p.passcode_hash)) { res.status(401).json({ error: 'passcode_reset_required' }); return; }

    // a phone may work at several branches of one owner, each with its own passcode: every branch whose passcode matches
    const matched: { auth: AuthDoc; maid: MaidDoc }[] = [];
    let disabled = false;
    for (const auth of places) {
        if (!auth.passcode_hash || !(await checkPasscode(passcode, auth.passcode_hash))) continue;
        const maidSnap = await db.doc(maidPath(auth.owner_uid, auth.building_id, auth.maid_id)).get();
        const maid = maidSnap.exists ? (maidSnap.data() as MaidDoc) : null;
        if (!maid || maid.is_active === false) { disabled = true; continue; }
        matched.push({ auth, maid });
    }
    if (matched.length === 0) { res.status(disabled ? 403 : 401).json({ error: disabled ? 'account_disabled' : 'invalid_credentials' }); return; }

    const chosen = matched.length === 1 ? matched[0] : matched.find(m => placeKey(m.auth) === body.place);
    if (!chosen) {
        // works at several branches: the login page asks which one (the passcode was right, so the names may be shown)
        res.status(200).json({ places: await Promise.all(matched.map(async m => ({ key: placeKey(m.auth), name: await placeNameOf(m.auth.owner_uid, m.auth.building_id, m.auth.building_name) }))) });
        return;
    }
    const { auth, maid } = chosen;
    const uid = housekeeperUid(auth.owner_uid, auth.building_id, auth.maid_id);
    const token = await admin.auth().createCustomToken(uid, {
        hk_owner: auth.owner_uid, hk_building: auth.building_id, hk_maid: auth.maid_id, hk_ver: maid.session_version ?? 0,
    });
    res.status(200).json({
        token,
        session: {
            owner_uid: auth.owner_uid, building_id: auth.building_id, building_name: await placeNameOf(auth.owner_uid, auth.building_id, auth.building_name),
            maid_id: auth.maid_id, name: maid.name ?? auth.name ?? '', maid_name: maid.name ?? auth.name ?? '', phone, role: accountRole(maid),
        },
    });
}

async function manage(req: VercelRequest, res: VercelResponse, body: Body) {
    const buildingId = body.building_id;
    if (typeof buildingId !== 'string' || !buildingId) { res.status(400).json({ error: 'building_id is required' }); return; }
    const ctx = await authorize(req, res, { ownerUid: body.owner_uid, buildingId, permission: 'property.update', plan: 'paid' });
    if (!ctx) return;
    if (!(await buildingExists(ctx.ownerUid, buildingId))) { res.status(404).json({ error: 'property_not_found' }); return; }
    const owner = ctx.ownerUid;
    const nowIso = new Date().toISOString();
    const audit = (action: 'CREATE' | 'UPDATE' | 'DELETE', id: string, label: string, note?: string) => writeAudit({
        ownerUid: owner, propertyId: buildingId, userId: ctx.uid, userName: ctx.displayName, role: ctx.role,
        action, resourceType: 'housekeeper', resourceId: id, resourceLabel: label, note, req,
    });
    const signOut = (maidId: string) => admin.auth().revokeRefreshTokens(housekeeperUid(owner, buildingId, maidId)).catch(() => undefined);
    // the phone's sign-in records for this very housekeeper at this building (never another building's)
    const ownAuth = async (phone: string, maidId: string) => {
        if (!phone) return [];
        const refs = [];
        const top = db.doc(`housekeepers_auth/${phone}`);
        const t = (await top.get()).data() as AuthDoc | undefined;
        if (t && t.owner_uid === owner && t.building_id === buildingId && t.maid_id === maidId) refs.push(top);
        const pr = placeRef(phone, owner, buildingId);
        const p = (await pr.get()).data() as AuthDoc | undefined;
        if (p && p.maid_id === maidId) refs.push(pr);
        return refs;
    };
    // remove this branch's sign-in; when it was the first branch, another branch of the same owner takes its place
    const dropAuth = async (phone: string, maidId: string) => {
        const refs = await ownAuth(phone, maidId);
        const topPath = `housekeepers_auth/${phone}`;
        const wasTop = refs.some(r => r.path === topPath);
        for (const r of refs) await r.delete();
        if (wasTop) {
            const next = (await db.collection(`housekeepers_auth/${phone}/places`).get()).docs
                .map(d => d.data() as AuthDoc).find(d => d.owner_uid === owner);
            if (next) await db.doc(topPath).set(next);
        }
    };

    if (body.action === 'migrate') {
        const snap = await db.collection(`users/${owner}/buildings/${buildingId}/housekeepers`).get();
        let stripped = 0;
        for (const d of snap.docs) {
            const m = d.data() as { passcode?: string; phone?: string };
            if (m.passcode === undefined) continue;
            await d.ref.update({ passcode: admin.firestore.FieldValue.delete(), session_version: ((d.data() as { session_version?: number }).session_version ?? 0) + 1, needs_passcode: true });
            for (const authRef of await ownAuth(digits(m.phone), d.id)) await authRef.update({ passcode: admin.firestore.FieldValue.delete() });
            stripped++;
        }
        res.status(200).json({ ok: true, stripped });
        return;
    }

    const maidId = typeof body.maid_id === 'string' && body.maid_id ? body.maid_id : null;

    if (body.action === 'set_permissions') {
        // giving a housekeeper rights over rooms is the owner's decision alone, not staff's
        if (!ctx.isOwner) { res.status(403).json({ error: 'owner_only' }); return; }
        if (!maidId || maidId.includes('/') || !Array.isArray(body.permissions) || !body.permissions.every(isHousekeeperGrant)) {
            res.status(400).json({ error: 'invalid_input' });
            return;
        }
        const ref = db.doc(maidPath(owner, buildingId, maidId));
        const snap = await ref.get();
        if (!snap.exists) { res.status(404).json({ error: 'not_found' }); return; }
        const m = snap.data() as { name?: string; permissions?: unknown };
        const before = grantsOf(m);
        const after = HOUSEKEEPER_GRANTS.filter(g => (body.permissions as string[]).includes(g)); // known order, no repeats
        if (before.length !== after.length || before.some(g => !after.includes(g))) {
            await ref.update({ permissions: after, updated_at: nowIso });
            await writeAudit({
                ownerUid: owner, propertyId: buildingId, userId: ctx.uid, userName: ctx.displayName, role: ctx.role,
                action: 'UPDATE', resourceType: 'housekeeper', resourceId: maidId, resourceLabel: m.name ?? maidId,
                before: { permissions: before }, after: { permissions: after }, note: 'สิทธิ์ห้องของแม่บ้าน', req,
            });
        }
        res.status(200).json({ ok: true, permissions: after });
        return;
    }

    if (body.action === 'set_role') {
        const to = body.role;
        if (!maidId || maidId.includes('/') || !isStaffRole(to)) { res.status(400).json({ error: 'invalid_input' }); return; }
        const ref = db.doc(maidPath(owner, buildingId, maidId));
        const snap = await ref.get();
        if (!snap.exists) { res.status(404).json({ error: 'not_found' }); return; }
        const m = snap.data() as { name?: string; phone?: string; role?: unknown; via_line?: boolean; staff_id?: string };
        const from = accountRole(m);
        if (from !== to) {
            await ref.update({ role: to, updated_at: nowIso });
            await setTeamLabel(owner, buildingId, { phone: m.phone, ...(m.via_line && m.staff_id ? { staffId: m.staff_id } : {}) }, to);
            await writeAudit({
                ownerUid: owner, propertyId: buildingId, userId: ctx.uid, userName: ctx.displayName, role: ctx.role,
                action: 'UPDATE', resourceType: 'housekeeper', resourceId: maidId, resourceLabel: m.name ?? maidId,
                before: { role: from }, after: { role: to }, note: 'เปลี่ยนตำแหน่งทีมงาน', req,
            });
        }
        res.status(200).json({ ok: true, role: to });
        return;
    }

    if (body.action === 'delete') {
        if (!maidId) { res.status(400).json({ error: 'invalid_input' }); return; }
        const ref = db.doc(maidPath(owner, buildingId, maidId));
        const snap = await ref.get();
        if (!snap.exists) { res.status(404).json({ error: 'not_found' }); return; }
        const m = snap.data() as { name?: string; phone?: string };
        await dropAuth(digits(m.phone), maidId);
        await ref.delete();
        await signOut(maidId);
        await audit('DELETE', maidId, m.name ?? maidId);
        res.status(200).json({ ok: true });
        return;
    }

    // upsert
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const phone = digits(body.phone);
    const passcode = typeof body.passcode === 'string' ? body.passcode.trim() : '';
    const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : '';
    const isActive = body.is_active !== false;
    if (!name || name.length > 80 || !PHONE_RE.test(phone)) { res.status(400).json({ error: 'invalid_input' }); return; }
    if (body.role !== undefined && !isStaffRole(body.role)) { res.status(400).json({ error: 'invalid_input' }); return; }
    const role = isStaffRole(body.role) ? body.role : null;
    if (passcode && !PASSCODE_RE.test(passcode)) { res.status(400).json({ error: 'weak_passcode' }); return; }

    const id = maidId ?? `maid_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const ref = db.doc(maidPath(owner, buildingId, id));
    const snap = await ref.get();
    if (maidId && !snap.exists) { res.status(404).json({ error: 'not_found' }); return; }
    const prev = snap.exists ? (snap.data() as { phone?: string; is_active?: boolean; session_version?: number; created_at?: string; passcode?: string; needs_passcode?: boolean; role?: unknown }) : null;
    const prevPhone = digits(prev?.phone);
    // a new account, or one whose passcode was stripped, cannot exist without a passcode
    if (!passcode && (!prev || prev.needs_passcode || prev.passcode !== undefined || prevPhone !== phone)) {
        res.status(400).json({ error: 'passcode_required' });
        return;
    }

    // the phone is the sign-in name: it may not belong to another owner, nor to another housekeeper of this building.
    // The same person may work at several branches of this owner (each branch its own record and passcode).
    const phoneRef = db.doc(`housekeepers_auth/${phone}`);
    const phoneSnap = await phoneRef.get();
    const holder = phoneSnap.exists ? (phoneSnap.data() as AuthDoc) : null;
    const thisPlaceRef = placeRef(phone, owner, buildingId);
    const thisPlace = (await thisPlaceRef.get()).data() as AuthDoc | undefined;
    if ((holder && holder.owner_uid !== owner)
        || (holder && holder.building_id === buildingId && holder.maid_id !== id)
        || (thisPlace && thisPlace.maid_id !== id)) {
        res.status(409).json({ error: 'phone_in_use' });
        return;
    }
    const isFirstPlace = !holder || (holder.building_id === buildingId && holder.maid_id === id);

    // anything that changes who may sign in ends the sessions already open
    const endSessions = !!prev && (!!passcode || (!isActive && prev.is_active !== false) || prevPhone !== phone);
    const sessionVersion = (prev?.session_version ?? 0) + (endSessions ? 1 : 0);
    const buildingName = typeof body.building_name === 'string' ? body.building_name.trim().slice(0, 120) : '';

    await ref.set({
        id, name, phone, notes, is_active: isActive, status: isActive ? 'active' : 'off',
        session_version: sessionVersion, needs_passcode: false, role: role ?? accountRole(prev),
        created_at: prev?.created_at ?? nowIso, updated_at: nowIso,
        ...(prev?.passcode !== undefined ? { passcode: admin.firestore.FieldValue.delete() } : {}),
    }, { merge: true });

    if (prevPhone && prevPhone !== phone) await dropAuth(prevPhone, id);
    const authDoc: Record<string, unknown> = {
        owner_uid: owner, building_id: buildingId, maid_id: id, name, phone, status: isActive ? 'active' : 'off', updated_at: nowIso,
        ...(buildingName ? { building_name: buildingName } : {}),
    };
    if (passcode) authDoc.passcode_hash = await hashPasscode(passcode);
    // the branch record always; the first branch also keeps the phone's top record (older sign-ins read only that)
    const placeDoc = { ...authDoc };
    if (!passcode && isFirstPlace && holder?.passcode_hash && !thisPlace?.passcode_hash) placeDoc.passcode_hash = holder.passcode_hash;
    await thisPlaceRef.set(placeDoc, { merge: true });
    if (isFirstPlace) {
        if (phoneSnap.exists) authDoc.passcode = admin.firestore.FieldValue.delete();
        await phoneRef.set(authDoc, { merge: true });
    }

    if (role) await setTeamLabel(owner, buildingId, { phone }, role);
    if (endSessions) await signOut(id);
    const relabelled = !!prev && !!role && role !== accountRole(prev);
    await audit(prev ? 'UPDATE' : 'CREATE', id, name, [passcode && prev ? 'passcode changed' : '', relabelled ? `role: ${accountRole(prev)} → ${role}` : ''].filter(Boolean).join(', ') || undefined);
    res.status(200).json({ ok: true, id });
}

/** What the app may offer a housekeeper that depends on the owner's plan. Only yes / no answers leave here. */
async function features(req: VercelRequest, res: VercelResponse, body: Body) {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) { res.status(401).json({ error: 'unauthenticated' }); return; }
    let decoded: admin.auth.DecodedIdToken;
    try { decoded = await admin.auth().verifyIdToken(header.slice('Bearer '.length)); } catch { res.status(401).json({ error: 'unauthenticated' }); return; }
    const owner = typeof body.owner_uid === 'string' ? body.owner_uid : '';
    const building = typeof body.building_id === 'string' ? body.building_id : '';
    if (!owner || !building || owner.includes('/') || building.includes('/')) { res.status(400).json({ error: 'invalid_input' }); return; }
    if (!(await liveHousekeeper(decoded, owner, building))) { res.status(403).json({ error: 'forbidden' }); return; }
    res.status(200).json({ meter_photo: await ownerCanUseAi(owner) });
}
