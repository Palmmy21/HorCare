/**
 * The owner's permission settings for the team, on top of each role (src/shared/permissions.ts effectivePermissions):
 *
 *   users/{owner}/data/team_grants          { roles: { property_manager: ['room.edit'], … } }  per role
 *   users/{owner}/members/{uid}.personal_grants  { 'rates.update': 'on' | 'off', … }           per person, wins
 *
 * Only GRANTABLE_PERMISSIONS (add rooms, edit rooms and rent, water and electricity rates) can be switched on; deleting
 * rooms never can. The API recomputes a member's permissions from these on every call; the copy stored on the member
 * record (which firestore.rules reads) is rewritten here whenever a setting changes.
 */
import { db } from './_firebase.js';
import {
    cleanPersonalGrants, cleanTeamGrants, effectivePermissions, isRole, type MemberDoc, type Permission, type TeamGrants,
} from '../src/shared/permissions.js';

const grantsRef = (ownerUid: string) => db.doc(`users/${ownerUid}/data/team_grants`);

export async function teamGrantsOf(ownerUid: string): Promise<TeamGrants> {
    return cleanTeamGrants((await grantsRef(ownerUid).get()).data());
}

export async function saveTeamGrants(ownerUid: string, grants: TeamGrants): Promise<void> {
    await grantsRef(ownerUid).set({ roles: grants.roles, updated_at: new Date().toISOString() });
}

/** A member's permissions now: role + the owner's settings for the role and for this person. */
export function memberPermissions(m: Pick<MemberDoc, 'role' | 'personal_grants'>, grants: TeamGrants): Permission[] {
    if (!isRole(m.role)) return [];
    return effectivePermissions(m.role, grants.roles[m.role], cleanPersonalGrants(m.personal_grants));
}

/** Rewrite the stored copy of every member's permissions that differs (firestore.rules reads it). Returns how many. */
export async function syncStoredPermissions(ownerUid: string, grants?: TeamGrants): Promise<number> {
    const g = grants ?? await teamGrantsOf(ownerUid);
    const snap = await db.collection(`users/${ownerUid}/members`).get();
    let changed = 0;
    for (const d of snap.docs) {
        const m = d.data() as MemberDoc;
        const want = memberPermissions(m, g);
        const have = Array.isArray(m.permissions) ? m.permissions : [];
        if (want.length === have.length && want.every(p => have.includes(p))) continue;
        await d.ref.update({ permissions: want });
        changed++;
    }
    return changed;
}
