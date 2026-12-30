/**
 * Staff portal — one page where a technician or housekeeper sees every job assigned to them, at every property
 * they work for. Identity is their LINE account; there is no password. See docs/STAFF_LINE_ARCHITECTURE.md.
 *
 *   1. The person links LINE to their staff record(s) (HCS- code from the manager, or HCR- self-registration).
 *   2. In the team LINE OA they send "งานของฉัน" (or tap the rich-menu button): the webhook issues a portal token
 *      (30 days, stored as a hash) and replies with /?sp=<token>.
 *   3. The portal calls this route with the token. Every call re-reads who the token belongs to and which staff
 *      records carry that LINE id, so unlinking or deactivating someone closes their portal at once.
 *
 *   4. "จดมิเตอร์" opens the app's meter page for anyone on the team, ช่าง or แม่บ้าน: `housekeeper_session` signs them in as the
 *      property's `housekeepers` account with the same phone (the one Firestore rules already let record meters), creating
 *      a passcode-less one when the manager never made it. The account can record meters and nothing more until the
 *      owner switches on room or rate rights for it. Switching the staff record off, unlinking LINE or changing the
 *      phone ends it; changing the person's label does not.
 *
 * /api/staff-portal (public, token-authenticated): overview | cleaning_update | housekeeper_session
 * Work-order actions from the portal go to /api/work-orders with { portal, job } in place of the per-job link.
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { admin, db } from './_firebase.js';
import { housekeeperUid } from './_housekeepers.js';
import { writeAudit } from './_audit.js';
import { pushToLineStaff, raiseAlert } from './_alerts.js';
import { linkCard } from '../src/shared/staffBot.js';
import { appBaseUrl } from './_notify.js';
import { rateLimit } from './_abuse-guard.js';
import { STAFF_ROLE_LABELS_TH, type WorkOrder, type WorkStaff } from '../src/shared/workOrders.js';
import { isAccountOf, personKey, type AccountRecord } from './_team-label.js';
import { placeNameOf } from './_place-name.js';
import { CLOSED_CLEANING, OPEN_WORK, type PortalCleaningJob, type PortalDoneJob, type PortalOverview, type PortalWorkJob } from '../src/shared/staffPortal.js';

export const config = { maxDuration: 30 };

const TOKEN_TTL_MS = 30 * 24 * 3600 * 1000;
/** A compressed photo (900px JPEG) is ~100–250 KB as a data URL; documents must stay well under Firestore's 1 MiB. */
const MAX_PHOTO_CHARS = 700_000;
/** Finished cleaning jobs listed on the portal. */
const DONE_SHOWN = 20;
const IMAGE_DATA_URL = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Issue a portal link for a LINE user (called by the team-OA webhook). Null when they are not linked anywhere. */
export async function issuePortalLink(lineUserId: string): Promise<string | null> {
    if ((await linkedStaff(lineUserId)).length === 0) return null;
    const token = randomBytes(24).toString('base64url');
    await db.doc(`staff_portal_tokens/${sha256(token)}`).set({
        line_user_id: lineUserId, created_at: new Date().toISOString(), expires_at: Date.now() + TOKEN_TTL_MS,
    });
    return `${appBaseUrl()}/?sp=${token}`;
}

/** The LINE user a portal token belongs to, or null (unknown, malformed or expired). */
export async function resolvePortalToken(token: unknown): Promise<string | null> {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
    const t = (await db.doc(`staff_portal_tokens/${sha256(token)}`).get()).data() as { line_user_id?: string; expires_at?: number } | undefined;
    if (!t?.line_user_id || !t.expires_at || t.expires_at <= Date.now()) return null;
    return t.line_user_id;
}

export interface LinkedStaff { ownerUid: string; buildingId: string; staff: WorkStaff }

/** Every active staff record (any owner, any property) that carries this LINE id. */
export async function linkedStaff(lineUserId: string): Promise<LinkedStaff[]> {
    const snap = await db.collectionGroup('staff').where('line_user_id', '==', lineUserId).get();
    const out: LinkedStaff[] = [];
    for (const d of snap.docs) {
        const parts = d.ref.path.split('/'); // users/{owner}/buildings/{bld}/staff/{id}
        if (parts.length !== 6 || parts[0] !== 'users' || parts[2] !== 'buildings') continue;
        const staff = { ...(d.data() as WorkStaff), id: d.id };
        if (staff.active === false) continue;
        out.push({ ownerUid: parts[1], buildingId: parts[3], staff });
    }
    return out;
}

// ── sign-in from LINE (the meter page) ────────────────────────────────────────

const hkCol = (owner: string, bld: string) => `users/${owner}/buildings/${bld}/housekeepers`;
interface HkAccount { id: string; name: string; phone: string; session_version: number }

/**
 * The places a person works at, once each. Someone with two records at one property (registered as ช่าง and again as
 * แม่บ้าน, before both could record meters) is one person there: the record that matches a sign-in account by phone counts.
 */
function onePerPlace(records: LinkedStaff[]): LinkedStaff[] {
    const rank = (s: LinkedStaff) => (personKey(s.staff.phone) ? 0 : 2) + (s.staff.role === 'housekeeping' ? 0 : 1);
    const best = new Map<string, LinkedStaff>();
    for (const s of records) {
        const key = `${s.ownerUid}~${s.buildingId}`;
        const have = best.get(key);
        if (!have || rank(s) < rank(have)) best.set(key, s);
    }
    return [...best.values()];
}

/**
 * The account a staff record signs in as: the property's account with the same phone, or a new
 * one made for LINE sign-in only (it has no passcode, so nobody can sign in to it from the login page).
 * Null when the manager switched that account off: LINE is not a way around it.
 */
async function housekeeperAccountFor(s: LinkedStaff): Promise<HkAccount | null> {
    const all = (await db.collection(hkCol(s.ownerUid, s.buildingId)).get()).docs;
    const phone = (s.staff.phone ?? '').replace(/\D/g, '');
    let docs = all.filter(d => isAccountOf(d.data() as AccountRecord, s.staff));
    if (docs.length === 0 && personKey(phone)) {
        // made while this person had no phone on file: still theirs now that they have one
        docs = all.filter(d => d.data().via_line === true && d.data().staff_id === s.staff.id && !personKey(d.data().phone));
        for (const d of docs) await d.ref.update({ phone });
    }
    const now = new Date().toISOString();
    const pick = async (d: (typeof docs)[number], version?: number): Promise<HkAccount> => {
        // the staff record carries the label (accounts from before the one team have none, or an older one)
        if (d.data().role !== s.staff.role) await d.ref.update({ role: s.staff.role });
        return { id: d.id, name: String(d.data().name ?? s.staff.name), phone: String(d.data().phone || phone), session_version: version ?? Number(d.data().session_version ?? 0) };
    };

    const active = docs.find(d => d.data().is_active !== false);
    if (active) return pick(active);
    // switched off because the staff record was (endTeamSessions); that record is active again, so is this
    const paused = docs.find(d => d.data().via_line === true && d.data().off_by_staff === true);
    if (paused) {
        const version = Number(paused.data().session_version ?? 0) + 1;
        await paused.ref.update({ is_active: true, status: 'active', off_by_staff: false, session_version: version, updated_at: now });
        return pick(paused, version);
    }
    if (docs.length > 0) return null;

    const id = `maid_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    await db.doc(`${hkCol(s.ownerUid, s.buildingId)}/${id}`).set({
        id, name: s.staff.name, phone, role: s.staff.role, notes: 'สร้างอัตโนมัติจากการลงทะเบียนทาง LINE (เข้าใช้ผ่าน LINE เท่านั้น ไม่มีรหัสผ่าน)',
        is_active: true, status: 'active', session_version: 0, needs_passcode: true, via_line: true, staff_id: s.staff.id,
        created_at: now, updated_at: now,
    });
    await writeAudit({
        ownerUid: s.ownerUid, propertyId: s.buildingId, userId: `line:${s.staff.line_user_id ?? ''}`, userName: s.staff.name, role: s.staff.role,
        action: 'CREATE', resourceType: 'housekeeper', resourceId: id, resourceLabel: s.staff.name, note: 'meter sign-in created from LINE registration',
    });
    return { id, name: s.staff.name, phone, session_version: 0 };
}

/**
 * A staff record was switched off, unlinked from LINE, or given another phone: end the sessions opened for it, and
 * switch off the account when it was made for LINE sign-in (`disable`). `staff` is the record as it was before the change.
 * Someone still on the team through another record (same LINE, same phone) keeps their session: only the spare record went.
 */
export async function endTeamSessions(ownerUid: string, buildingId: string, staff: Pick<WorkStaff, 'id' | 'phone' | 'line_user_id'>, disable: boolean): Promise<void> {
    const key = personKey(staff.phone);
    if (key && staff.line_user_id) {
        const others = (await db.collection(`users/${ownerUid}/buildings/${buildingId}/staff`).get()).docs;
        if (others.some(d => {
            const o = d.data() as WorkStaff;
            return d.id !== staff.id && o.active !== false && o.line_user_id === staff.line_user_id && personKey(o.phone) === key;
        })) return;
    }
    const docs = (await db.collection(hkCol(ownerUid, buildingId)).get()).docs.filter(d => isAccountOf(d.data() as AccountRecord, staff));
    for (const d of docs) {
        const off = disable && d.data().via_line === true && d.data().is_active !== false;
        await d.ref.update({
            session_version: Number(d.data().session_version ?? 0) + 1, updated_at: new Date().toISOString(),
            ...(off ? { is_active: false, status: 'off', off_by_staff: true } : {}),
        });
        await admin.auth().revokeRefreshTokens(housekeeperUid(ownerUid, buildingId, d.id)).catch(() => undefined);
    }
}

const SERVICE_TH: Record<string, string> = {
    general: 'ทำความสะอาดทั่วไป', general_cleaning: 'ทำความสะอาดทั่วไป', bathroom: 'ล้างห้องน้ำ', bathroom_cleaning: 'ล้างห้องน้ำ',
    balcony: 'ล้างระเบียง', bed_linen: 'เปลี่ยนผ้าปู / ซักรีด', deep: 'บิ๊กคลีนนิ่ง', deep_cleaning: 'บิ๊กคลีนนิ่ง',
    checkout: 'ทำความสะอาดก่อนย้ายออก', move_out_cleaning: 'ทำความสะอาดก่อนย้ายออก', other: 'อื่นๆ',
};

/**
 * A housekeeping request just came in: every housekeeper of the property who linked LINE gets it at once on the team
 * OA, with a button that opens their own job list (where the request waits to be taken). Returns how many were told.
 */
export async function notifyHousekeepersOfCleaning(
    ownerUid: string, buildingId: string,
    job: { roomNumber: string; serviceType?: string; date?: string | null; slot?: string | null; note?: string | null; urgent?: boolean },
): Promise<number> {
    const dorm = await placeNameOf(ownerUid, buildingId);
    const when = [job.date, job.slot].filter(Boolean).join(' ');
    const lines = [
        `${dorm} · ห้อง ${job.roomNumber}`,
        SERVICE_TH[job.serviceType ?? ''] ?? job.serviceType ?? '',
        when ? `เวลาที่สะดวก: ${when}` : '',
        job.note ? String(job.note).slice(0, 120) : '',
    ].filter(Boolean);
    return pushToLineStaff(ownerUid, buildingId, 'housekeeping', async staff => {
        const url = await issuePortalLink(staff.line_user_id!);
        return url ? linkCard(`🧹 งานแม่บ้านใหม่${job.urgent ? ' (ด่วน)' : ''}`, lines.join('\n'), 'เปิดงานของฉัน', url) : null;
    });
}

/** 'owner~building~id' — how the portal names a job; the server re-checks it belongs to the caller. */
export function parseJobKey(v: unknown): { ownerUid: string; buildingId: string; id: string } | null {
    if (typeof v !== 'string' || v.length > 300) return null;
    const p = v.split('~');
    return p.length === 3 && p.every(x => x && !x.includes('/')) ? { ownerUid: p[0], buildingId: p[1], id: p[2] } : null;
}

const jobKey = (ownerUid: string, buildingId: string, id: string) => `${ownerUid}~${buildingId}~${id}`;

async function overview(lineUserId: string): Promise<PortalOverview> {
    const records = await linkedStaff(lineUserId);
    const work: PortalWorkJob[] = [];
    const cleaning: PortalCleaningJob[] = [];
    const done = new Map<string, PortalDoneJob>();
    const names = new Map<string, string>();
    for (const { ownerUid, buildingId, staff } of records) {
        const base = `users/${ownerUid}/buildings/${buildingId}`;
        const dorm = await placeNameOf(ownerUid, buildingId);
        names.set(staff.name, staff.name);

        const orders = await db.collection(`${base}/work_orders`).where('assigned_staff_id', '==', staff.id).get();
        for (const d of orders.docs) {
            const o = d.data() as WorkOrder;
            if (!OPEN_WORK.includes(o.status)) continue;
            work.push({
                key: jobKey(ownerUid, buildingId, d.id), dorm_name: dorm, area: o.area, work_type: o.work_type, description: o.description,
                priority: o.priority, due_date: o.due_date, status: o.status, reopen_note: o.reopen_note,
            });
        }

        const add = (id: string, r: FirebaseFirestore.DocumentData, unassigned: boolean) => {
            const key = jobKey(ownerUid, buildingId, id);
            if (cleaning.some(c => c.key === key)) return;   // seen through this person's other record here
            cleaning.push({
                key, dorm_name: dorm, room_number: String(r.room_number ?? ''),
                service_type: String(r.service_type ?? 'general'), description: r.description ?? null,
                preferred_date: r.preferred_date ?? null, preferred_time_slot: r.preferred_time_slot ?? null,
                status: r.status, urgent: r.urgency === 'urgent', ...(unassigned ? { unassigned: true } : {}),
            });
        };
        // requests nobody has taken yet are offered to everyone labelled แม่บ้าน at the property
        if (staff.role === 'housekeeping') {
            const open = await db.collection(`${base}/cleaning`).where('status', '==', 'pending').get();
            for (const d of open.docs) if (!d.data().assigned_maid_id) add(d.id, d.data(), true);
        }
        // …and one given to this person is theirs, whatever their label (requests are assigned to sign-in accounts)
        const accounts = (await db.collection(`${base}/housekeepers`).get()).docs
            .filter(m => m.data().is_active !== false && isAccountOf(m.data() as AccountRecord, staff));
        for (const m of accounts) {
            const reqs = await db.collection(`${base}/cleaning`).where('assigned_maid_id', '==', m.id).get();
            for (const d of reqs.docs) {
                const r = d.data();
                if (!CLOSED_CLEANING.includes(r.status)) { add(d.id, r, false); continue; }
                if (r.status === 'cancelled' || !r.completed_at) continue;
                const key = jobKey(ownerUid, buildingId, d.id);
                done.set(key, { key, dorm_name: dorm, room_number: String(r.room_number ?? ''), completed_at: String(r.completed_at) });
            }
        }
    }
    const places = onePerPlace(records);
    return {
        name: [...names.keys()][0] ?? '', properties: places.length, work, cleaning,
        roles: [...new Set(records.map(r => r.staff.role))],
        can_meter: places.length > 0,
        done: [...done.values()].sort((a, b) => b.completed_at.localeCompare(a.completed_at)).slice(0, DONE_SHOWN),
    };
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
    if (req.method !== 'POST') { res.status(405).json({ error: 'method_not_allowed' }); return; }
    const body = (req.body ?? {}) as { action?: string; token?: unknown; job?: unknown; status?: unknown; note?: unknown; place?: unknown; photo?: unknown };
    const limited = await rateLimit(req, `staff-portal:${body.action ?? ''}`, 240, 3600);
    if (!limited.ok) { res.status(429).json({ error: 'too_many_requests' }); return; }

    const lineUserId = await resolvePortalToken(body.token);
    if (!lineUserId) { res.status(401).json({ error: 'invalid_link' }); return; }

    if (body.action === 'overview') {
        const view = await overview(lineUserId);
        if (view.properties === 0) { res.status(401).json({ error: 'not_linked' }); return; }
        res.status(200).json(view);
        return;
    }

    if (body.action === 'cleaning_update') {
        const job = parseJobKey(body.job);
        const to = body.status;
        if (!job || (to !== 'in_progress' && to !== 'completed')) { res.status(400).json({ error: 'invalid_input' }); return; }
        const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';
        // the "after" photo sent with a finished job (optional)
        const photo = body.photo === undefined || body.photo === null ? null
            : typeof body.photo === 'string' && body.photo.length <= MAX_PHOTO_CHARS && IMAGE_DATA_URL.test(body.photo) ? body.photo : undefined;
        if (photo === undefined || (photo && to !== 'completed')) { res.status(400).json({ error: 'invalid_input' }); return; }
        // the request must be assigned to this person's own account, at a property they work for
        const mine = (await linkedStaff(lineUserId)).filter(s => s.ownerUid === job.ownerUid && s.buildingId === job.buildingId);
        const housekeeping = mine.filter(s => s.staff.role === 'housekeeping');
        const base = `users/${job.ownerUid}/buildings/${job.buildingId}`;
        const ref = db.doc(`${base}/cleaning/${job.id}`);
        const r = (await ref.get()).data();
        const maid = r?.assigned_maid_id ? (await db.doc(`${base}/housekeepers/${r.assigned_maid_id}`).get()).data() : undefined;
        const owns = !!maid && mine.some(s => isAccountOf(maid as AccountRecord, s.staff));
        // a request nobody has taken: someone labelled แม่บ้าน at this property takes it by acting on it
        const taking = !!r && !r.assigned_maid_id && housekeeping.length > 0;
        if (!r || (!owns && !taking) || CLOSED_CLEANING.includes(r.status)) { res.status(404).json({ error: 'not_found' }); return; }
        const now = new Date().toISOString();
        const me = (housekeeping[0] ?? mine[0])?.staff;
        if (taking) {
            const account = await housekeeperAccountFor(onePerPlace(housekeeping)[0]);
            if (!account) { res.status(403).json({ error: 'account_disabled' }); return; }
            await ref.update({ assigned_maid_id: account.id, assigned_maid_name: account.name, assigned_maid_phone: account.phone, assigned_at: now });
        }
        // kept beside the request, not in it, so listing requests stays light
        if (photo) await db.doc(`${base}/cleaning_images/${job.id}__done`).set({ data: photo, created_at: now });
        await ref.update(to === 'in_progress'
            ? { status: 'in_progress', accepted_at: r.accepted_at ?? now, updated_at: now }
            : {
                status: 'completed', completed_at: now, completed_by: 'maid', updated_at: now,
                ...(note ? { completion_notes: note, completed_note: note } : {}),
                ...(photo ? { completion_has_photo: true } : {}),
            });
        await raiseAlert({
            ownerUid: job.ownerUid, buildingId: job.buildingId, type: 'job_status', kind: 'cleaning',
            title: `${to === 'completed' ? '✅' : '🧹'} ${me?.name ?? STAFF_ROLE_LABELS_TH.housekeeping}: ${to === 'completed' ? 'ทำเสร็จแล้ว' : 'เริ่มทำ'} ห้อง ${r.room_number ?? ''}`,
            body: to === 'completed' ? `${note || 'งานทำความสะอาดเสร็จแล้ว'}${photo ? ' · มีรูปหลังทำ' : ''}` : 'รับงานและกำลังทำความสะอาด',
            url: '/?view=operations&tab=cleaning',
        });
        res.status(200).json({ ok: true });
        return;
    }

    if (body.action === 'housekeeper_session') {
        const places = onePerPlace(await linkedStaff(lineUserId));
        if (places.length === 0) { res.status(401).json({ error: 'not_linked' }); return; }
        const keyOf = (s: LinkedStaff) => `${s.ownerUid}~${s.buildingId}`;
        const chosen = places.length === 1 ? places[0] : places.find(s => keyOf(s) === body.place);
        if (!chosen) {
            // works at several properties: the page asks which one
            res.status(200).json({ places: await Promise.all(places.map(async s => ({ key: keyOf(s), name: await placeNameOf(s.ownerUid, s.buildingId) }))) });
            return;
        }
        const account = await housekeeperAccountFor(chosen);
        if (!account) { res.status(403).json({ error: 'account_disabled' }); return; }
        const token = await admin.auth().createCustomToken(housekeeperUid(chosen.ownerUid, chosen.buildingId, account.id), {
            hk_owner: chosen.ownerUid, hk_building: chosen.buildingId, hk_maid: account.id, hk_ver: account.session_version,
        });
        res.status(200).json({
            token,
            session: {
                owner_uid: chosen.ownerUid, building_id: chosen.buildingId, building_name: await placeNameOf(chosen.ownerUid, chosen.buildingId),
                maid_id: account.id, name: account.name, maid_name: account.name, phone: account.phone, role: chosen.staff.role,
                // the way back to "งานของฉัน", and to the choice of property when there is one
                portal: String(body.token), several_places: places.length > 1,
            },
        });
        return;
    }

    res.status(400).json({ error: 'unknown_action' });
}
