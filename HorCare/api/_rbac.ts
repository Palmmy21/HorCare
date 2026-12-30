import type { VercelRequest, VercelResponse } from '@vercel/node';
import { admin, db } from './_firebase.js';
import { requirePlan, type PlanLevel } from './_plan-gate.js';
import {
    isRole, permissionsForRole,
    type MemberDoc, type Permission, type Role,
} from '../src/shared/permissions.js';
import { accountRole, grantsOf, type HousekeeperGrant } from '../src/shared/housekeeperRooms.js';
import { STAFF_ROLE_LABELS_TH, type StaffRole } from '../src/shared/workOrders.js';
import { memberPermissions, teamGrantsOf } from './_team-grants.js';

export interface AuthContext {
    uid: string;
    email: string;
    displayName: string;
    ownerUid: string;     // organization_id — the owner whose data is being accessed
    role: Role;
    permissions: Permission[];
    isOwner: boolean;
    /** Buildings this caller may open: ['*'] for the owner and members granted every property. */
    propertyIds: string[];
}

/**
 * Server-side permission gate. Every mutating/reading API route that touches
 * organization data must call this — hiding UI buttons is not a security control.
 *
 * Resolves the caller from the Firebase ID token, then:
 *   • the owner of `ownerUid` → all permissions on every property
 *   • an active member of `ownerUid` → role permissions, limited to their property_ids
 * Anyone else (including users from other organizations) gets 403.
 *
 * On failure it has already written the response and returns null.
 */
export async function authorize(
    req: VercelRequest,
    res: VercelResponse,
    opts: { ownerUid: unknown; buildingId?: unknown; permission: Permission; plan?: PlanLevel; housekeeper?: boolean },
): Promise<AuthContext | null> {
    const ctx = await authorizeCaller(req, res, opts);
    // A feature of a paid plan: the OWNER's plan decides (staff work under it). Checked after the caller, so a
    // stranger learns nothing about someone else's plan.
    if (ctx && opts.plan && !(await requirePlan(res, ctx.ownerUid, opts.plan))) return null;
    return ctx;
}

async function authorizeCaller(
    req: VercelRequest,
    res: VercelResponse,
    opts: { ownerUid: unknown; buildingId?: unknown; permission: Permission; housekeeper?: boolean },
): Promise<AuthContext | null> {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
        res.status(401).json({ error: 'unauthenticated' });
        return null;
    }

    let decoded: admin.auth.DecodedIdToken;
    try {
        decoded = await admin.auth().verifyIdToken(header.slice('Bearer '.length));
    } catch {
        res.status(401).json({ error: 'unauthenticated' });
        return null;
    }

    const ownerUid = typeof opts.ownerUid === 'string' ? opts.ownerUid : '';
    if (!ownerUid) {
        res.status(400).json({ error: 'owner_uid is required' });
        return null;
    }
    const buildingId = typeof opts.buildingId === 'string' ? opts.buildingId : '';

    // A housekeeper (แม่บ้าน, phone + passcode or LINE) has no member record. Routes that are part of her job — reading
    // meters — let a live housekeeper session of that very building in (opts.housekeeper); every other route refuses it.
    if (typeof decoded.hk_maid === 'string' && decoded.hk_maid) {
        const hk = opts.housekeeper && buildingId && HOUSEKEEPER_JOB.includes(opts.permission)
            ? await liveHousekeeper(decoded, ownerUid, buildingId) : null;
        if (!hk) { res.status(403).json({ error: 'forbidden' }); return null; }
        return {
            uid: hk.uid, email: '', displayName: hk.displayName, ownerUid, role: hk.role,
            permissions: [...HOUSEKEEPER_JOB], isOwner: false, propertyIds: [buildingId],
        };
    }

    // Banned accounts lose access everywhere.
    const callerProfile = await db.doc(`users/${decoded.uid}`).get();
    if (callerProfile.exists && callerProfile.data()?.status === 'banned') {
        res.status(403).json({ error: 'forbidden' });
        return null;
    }

    const base = {
        uid: decoded.uid,
        email: decoded.email ?? '',
        displayName: (decoded.name as string | undefined) ?? decoded.email ?? '',
        ownerUid,
    };

    if (decoded.uid === ownerUid) {
        const permissions = permissionsForRole('owner');
        if (!permissions.includes(opts.permission)) { res.status(403).json({ error: 'forbidden' }); return null; }
        return { ...base, role: 'owner', permissions, isOwner: true, propertyIds: ['*'] };
    }

    const memberSnap = await db.doc(`users/${ownerUid}/members/${decoded.uid}`).get();
    if (!memberSnap.exists) {
        res.status(403).json({ error: 'forbidden' });
        return null;
    }
    const member = memberSnap.data() as MemberDoc;
    if (member.status !== 'active' || !isRole(member.role)) {
        res.status(403).json({ error: 'forbidden' });
        return null;
    }
    // Recompute from the role and the owner's settings (api/_team-grants.ts) rather than trusting the denormalised copy.
    const permissions = memberPermissions(member, await teamGrantsOf(ownerUid));
    if (!permissions.includes(opts.permission)) {
        res.status(403).json({ error: 'forbidden' });
        return null;
    }
    // Multi-property isolation: a member may only touch properties they were granted.
    if (buildingId && !member.property_ids.includes('*') && !member.property_ids.includes(buildingId)) {
        res.status(403).json({ error: 'forbidden' });
        return null;
    }
    return { ...base, role: member.role, permissions, isOwner: false, propertyIds: Array.isArray(member.property_ids) ? member.property_ids : [] };
}

/** True if `buildingId` really belongs to `ownerUid`. Guards against forged ids. */
export async function buildingExists(ownerUid: string, buildingId: string): Promise<boolean> {
    const snap = await db.doc(`users/${ownerUid}/buildings/${buildingId}`).get();
    return snap.exists;
}

// ── Housekeepers (แม่บ้าน) ────────────────────────────────────────────────────

/** What every session of the property's team (ช่าง or แม่บ้าน) may do on her building, with no switch from the owner: read rooms and record meters. */
const HOUSEKEEPER_JOB: Permission[] = ['room.read', 'meter.read', 'meter.record'];

export interface HousekeeperContext {
    uid: string;
    ownerUid: string;
    buildingId: string;
    maidId: string;
    /** ช่าง or แม่บ้าน: what the owner or an admin labelled this person; it changes nothing they may do */
    role: StaffRole;
    /** "ป้าแดง (แม่บ้าน)" — how the audit log names her */
    displayName: string;
    /** what the owner allowed this housekeeper to do with rooms (src/shared/housekeeperRooms.ts) */
    grants: HousekeeperGrant[];
}

/**
 * A housekeeper's custom token (api/_housekeepers.ts) counts only for its own building, while the housekeeper record
 * is active and its session_version still matches the token — the same test as firestore.rules isHousekeeper.
 * Returns null for anything else (not a housekeeper token, another building, a switched-off or re-keyed account).
 */
export async function liveHousekeeper(
    decoded: admin.auth.DecodedIdToken, ownerUid: string, buildingId: string,
): Promise<HousekeeperContext | null> {
    if (typeof decoded.hk_maid !== 'string' || !decoded.hk_maid) return null;
    if (decoded.hk_owner !== ownerUid || decoded.hk_building !== buildingId) return null;
    const maid = (await db.doc(`users/${ownerUid}/buildings/${buildingId}/housekeepers/${decoded.hk_maid}`).get()).data() as
        { name?: string; is_active?: boolean; session_version?: number; permissions?: unknown; role?: unknown } | undefined;
    if (!maid || maid.is_active === false || (maid.session_version ?? 0) !== (decoded.hk_ver ?? -1)) return null;
    const role = accountRole(maid);
    const label = STAFF_ROLE_LABELS_TH[role];
    return {
        uid: decoded.uid, ownerUid, buildingId, maidId: decoded.hk_maid, role,
        displayName: maid.name ? `${maid.name} (${label})` : label,
        grants: grantsOf(maid),
    };
}

/**
 * Gate for routes a housekeeper calls: a live housekeeper session for this building whose record carries `grant`
 * ('any' = at least one room grant).
 * The grant is read from the record on every call, so the owner switching it off takes effect at once.
 * On failure it has already written the response and returns null.
 */
export async function authorizeHousekeeper(
    req: VercelRequest,
    res: VercelResponse,
    opts: { ownerUid: unknown; buildingId: unknown; grant: HousekeeperGrant | 'any' },
): Promise<HousekeeperContext | null> {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) { res.status(401).json({ error: 'unauthenticated' }); return null; }
    let decoded: admin.auth.DecodedIdToken;
    try {
        decoded = await admin.auth().verifyIdToken(header.slice('Bearer '.length));
    } catch {
        res.status(401).json({ error: 'unauthenticated' });
        return null;
    }
    const ownerUid = typeof opts.ownerUid === 'string' ? opts.ownerUid : '';
    const buildingId = typeof opts.buildingId === 'string' ? opts.buildingId : '';
    if (!ownerUid || !buildingId || ownerUid.includes('/') || buildingId.includes('/')) { res.status(400).json({ error: 'invalid_input' }); return null; }
    const hk = await liveHousekeeper(decoded, ownerUid, buildingId);
    if (!hk) { res.status(403).json({ error: 'forbidden' }); return null; }
    if (opts.grant === 'any' ? hk.grants.length === 0 : !hk.grants.includes(opts.grant)) { res.status(403).json({ error: 'not_allowed_by_owner' }); return null; }
    return hk;
}

/** Same as firestore.rules licenseActive: writes need a licence that has not run out. */
export async function ownerLicenseActive(ownerUid: string): Promise<boolean> {
    const u = (await db.doc(`users/${ownerUid}`).get()).data() as { license?: string; access_until?: number; status?: string } | undefined;
    if (!u || u.status === 'banned') return false;
    const until = u.access_until ?? 0;
    return u.license === 'active' || until === 0 || until > Date.now();
}

