/**
 * /api/room-tenancy — which rooms had a tenant in a month, for the meter page and the billing screen.
 *
 *   month      { owner_uid, building_id, month, stays? }
 *     → { month, keeps_tenants, rooms: { [room_id]: { state, why } }, stays?: { [room_id]: { from, to } } }
 *     No names, contracts or dates. A housekeeper records meters but may not read tenants, so this route is how her
 *     screen knows an empty room. Anyone who may see the property's rooms may ask.
 *     `stays` (asked for with stays: true) is the one exception, and only where the owner bills rent by the day
 *     (config.prorate_rent) and the caller records meters (or may read tenants anyway): for rooms lived in for part of this month, the first and last
 *     day to bill, cut to the month. It is what the bill itself then says (rent_prorate). Left out = not to be guessed.
 *
 *   to_reading { owner_uid, building_id, bill_ids }
 *     Bills saved for rooms that turned out to be empty: the bill becomes a meter reading only (src/shared/meterReading.ts)
 *     and leaves every total. A bill issued without meters is removed instead, since it holds no reading.
 *     The owner, or staff who may edit bills (payment.update). Refused, bill by bill, when it is paid, partly paid, has a
 *     slip waiting, belongs to a closed month, or the records say the room had a tenant. Each one is audited with the
 *     whole bill as it was.
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { admin, db } from './_firebase.js';
import { authorize, buildingExists, ownerLicenseActive } from './_rbac.js';
import { writeAudit } from './_audit.js';
import { supabase, SupabaseNotConfigured } from './_supabase.js';
import { errorInfo } from '../src/shared/errorInfo.js';
import { lateFeeFineId } from '../src/shared/lateFee.js';
import { ZERO_AMOUNTS } from '../src/shared/meterReading.js';
import { keepsTenants, monthTenancy, type MonthLease, type MonthTenancy, type MonthTenancyInput } from '../src/shared/monthTenancy.js';
import { stayInMonth } from '../src/shared/prorate.js';
import { postedSources, type JournalEntry, type Ledger } from '../src/shared/ledger.js';
import { todayTh } from '../src/shared/market.js';
import type { ProfileFacts } from '../src/shared/roomOccupancy.js';
import type { MonthlyBill } from '../src/types/index.js';

export const config = { maxDuration: 30 };

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const MAX_BILLS = 200;

type LeaseRow = MonthLease & { room_id: string };
type ReservationRow = { id: string; room_id: string; status: string; reserved_until: string };

/** Tables of a module this installation never set up: nothing is missing from the answer then. */
const NOT_SET_UP = new Set(['42P01', 'PGRST205', 'PGRST106']);

async function leasesOf(owner: string, buildingId: string): Promise<{ leases: LeaseRow[]; reservations: ReservationRow[]; checked: boolean }> {
    try {
        const sb = supabase();
        const [l, r] = await Promise.all([
            // ended ones too: a lease that ended during the month still counts for it
            sb.from('leases').select('id, room_id, status, start_date, end_date, ended_on').eq('owner_uid', owner).eq('building_id', buildingId),
            sb.from('leasing_reservations').select('id, room_id, status, reserved_until').eq('owner_uid', owner).eq('building_id', buildingId).eq('status', 'active'),
        ]);
        const failed = [l.error, r.error].filter(e => e && !NOT_SET_UP.has(String(e.code)));
        if (failed.length) console.warn('room-tenancy: leases unavailable:', failed[0]!.message);
        return { leases: (l.data ?? []) as LeaseRow[], reservations: (r.data ?? []) as ReservationRow[], checked: failed.length === 0 };
    } catch (err) {
        if (err instanceof SupabaseNotConfigured) return { leases: [], reservations: [], checked: true };
        console.warn('room-tenancy: leases unavailable:', errorInfo(err).message);
        return { leases: [], reservations: [], checked: false };
    }
}

/** Every active room's tenancy in the month. When the leases could not be read, "empty" is not certain: it is asked. */
export async function buildingTenancy(owner: string, buildingId: string, month: string, today = todayTh()): Promise<{ rooms: Map<string, MonthTenancy>; keepsTenants: boolean; stays: Map<string, { from: string; to: string }> }> {
    const base = `users/${owner}/buildings/${buildingId}`;
    const [roomsSnap, tenantsSnap, leasing] = await Promise.all([
        db.collection(`${base}/rooms`).get(), db.collection(`${base}/tenants`).get(), leasesOf(owner, buildingId),
    ]);
    const profiles = new Map(tenantsSnap.docs.map(d => [d.id, d.data() as ProfileFacts]));
    const rooms = new Map<string, MonthTenancy>();
    const stays = new Map<string, { from: string; to: string }>(); // rooms lived in for part of the month (shared/prorate.ts)
    for (const d of roomsSnap.docs) {
        const r = d.data() as MonthTenancyInput['room'] & { is_active?: boolean };
        if (r.is_active === false) continue;
        const p = profiles.get(d.id);
        const part = p && stayInMonth(month, { from: p.move_in_date, to: p.expected_move_out });
        if (part) stays.set(d.id, part);
        const t = monthTenancy({
            leases: leasing.leases.filter(l => l.room_id === d.id), reservations: leasing.reservations.filter(x => x.room_id === d.id),
            profile: p ?? null, room: r,
        }, month, today);
        rooms.set(d.id, !leasing.checked && (t.state === 'vacant' || t.state === 'none') ? { state: 'ask', why: 'unchecked' } : t);
    }
    return { rooms, keepsTenants: keepsTenants(rooms.values()), stays };
}

export type ToReadingError = 'not_found' | 'already_reading' | 'locked' | 'paid' | 'slip_pending' | 'fine_paid' | 'has_tenant' | 'failed';
export interface ToReadingResult { id: string; room_number: string; ok: boolean; removed?: boolean; error?: ToReadingError; /** the bill is in the books: its entry has to be reversed there */ in_books?: boolean }

class Refused extends Error { constructor(public code: ToReadingError, public roomNumber = '') { super(code); } }

type StoredBill = MonthlyBill & { allocated_satang?: number; payments_recorded?: boolean };

async function toReading(base: string, billId: string, tenancy: (month: string) => Promise<Map<string, MonthTenancy>>): Promise<{ before: StoredBill; removed: boolean }> {
    const ref = db.doc(`${base}/bills/${billId}`);
    const fineRef = db.doc(`${base}/fines/${lateFeeFineId(billId)}`);
    const seen = (await ref.get()).data() as StoredBill | undefined;
    if (!seen) throw new Refused('not_found');
    const t = (await tenancy(seen.month)).get(seen.room_id);
    if (t?.state === 'tenant') throw new Refused('has_tenant', seen.room_number);

    return db.runTransaction(async tx => {
        const [snap, fineSnap] = await Promise.all([tx.get(ref), tx.get(fineRef)]);
        if (!snap.exists) throw new Refused('not_found');
        const b = snap.data() as StoredBill;
        const no = b.room_number;
        if (b.is_saved === false) throw new Refused('already_reading', no);
        if (b.is_locked) throw new Refused('locked', no);
        if (b.payment_status === 'pending') throw new Refused('slip_pending', no);
        if (b.payment_status === 'paid' || b.payments_recorded || (b.allocated_satang ?? 0) > 0) throw new Refused('paid', no);
        const fine = fineSnap.data() as { status?: string } | undefined;
        if (fine && (fine.status === 'paid' || fine.status === 'pending')) throw new Refused('fine_paid', no);

        if (fine) tx.delete(fineRef); // the late fee was charged on a bill nobody owed
        if (b.rent_only) { tx.delete(ref); return { before: b, removed: true }; }
        const del = admin.firestore.FieldValue.delete();
        tx.update(ref, {
            ...ZERO_AMOUNTS, applied_common_fees: [], adjustments: [], is_saved: false, is_notified: false, updated_at: new Date().toISOString(),
            ...(b.elec_flat_amount != null ? { elec_flat_amount: null, elec_excess_units: null, elec_excess_amount: null } : {}),
            // what belonged to the bill, so a bill made from this reading later starts clean
            ...Object.fromEntries((['rent_prorate', 'due_date', 'bill_note', 'line_sent_at', 'line_sent_total', 'line_send_status', 'line_send_attempted_at', 'line_send_error'] as const)
                .filter(k => k in b).map(k => [k, del])),
        });
        return { before: b, removed: false };
    });
}

/** Which of these bills already have an invoice entry in the books of the ledger this property posts into. */
async function inBooks(owner: string, buildingId: string, bills: StoredBill[]): Promise<Set<string>> {
    try {
        const ledger = (await db.collection(`users/${owner}/ledgers`).get()).docs.map(d => d.data() as Ledger).find(l => l.property_ids?.includes(buildingId));
        if (!ledger || bills.length === 0) return new Set();
        const from = bills.map(b => String(b.created_at ?? '').slice(0, 7)).sort()[0];
        const entries = (await db.collection(`users/${owner}/ledgers/${ledger.id}/entries`).where('date', '>=', `${from}-01`).get()).docs.map(d => d.data() as JournalEntry);
        const posted = postedSources(entries);
        return new Set(bills.filter(b => posted.has(`invoice:bill:${b.id}`)).map(b => b.id));
    } catch (err) {
        console.error('room-tenancy: ledger check failed:', errorInfo(err).message);
        return new Set();
    }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
    if (req.method !== 'POST') { res.status(405).json({ error: 'method_not_allowed' }); return; }
    const body = (req.body ?? {}) as { action?: unknown; owner_uid?: unknown; building_id?: unknown; month?: unknown; stays?: unknown; bill_ids?: unknown };
    const ownerUid = typeof body.owner_uid === 'string' ? body.owner_uid : '';
    const buildingId = typeof body.building_id === 'string' ? body.building_id : '';
    if (!ownerUid || !buildingId || ownerUid.includes('/') || buildingId.includes('/')) { res.status(400).json({ error: 'invalid_input' }); return; }

    if (body.action === 'month') {
        if (typeof body.month !== 'string' || !MONTH_RE.test(body.month)) { res.status(400).json({ error: 'invalid_input' }); return; }
        const caller = await authorize(req, res, { ownerUid, buildingId, permission: 'room.read', housekeeper: true });
        if (!caller) return;
        const wantsStays = body.stays === true && (caller.permissions.includes('meter.record') || caller.permissions.includes('tenant.read'));
        const [t, cfg] = await Promise.all([
            buildingTenancy(ownerUid, buildingId, body.month),
            wantsStays ? db.doc(`users/${ownerUid}/buildings/${buildingId}/data/config`).get() : null,
        ]);
        const byDays = (cfg?.data() as { prorate_rent?: boolean } | undefined)?.prorate_rent === true;
        res.status(200).json({
            month: body.month, keeps_tenants: t.keepsTenants, rooms: Object.fromEntries(t.rooms),
            ...(byDays ? { stays: Object.fromEntries(t.stays) } : {}),
        });
        return;
    }

    if (body.action !== 'to_reading') { res.status(400).json({ error: 'unknown_action' }); return; }
    const ctx = await authorize(req, res, { ownerUid, buildingId, permission: 'payment.update' });
    if (!ctx) return;
    const ids = body.bill_ids;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_BILLS || !ids.every(x => typeof x === 'string' && x && !x.includes('/'))) {
        res.status(400).json({ error: 'invalid_input' }); return;
    }
    if (!(await buildingExists(ownerUid, buildingId))) { res.status(404).json({ error: 'property_not_found' }); return; }
    if (!(await ownerLicenseActive(ownerUid))) { res.status(402).json({ error: 'license_expired' }); return; }

    const base = `users/${ownerUid}/buildings/${buildingId}`;
    const months = new Map<string, Promise<Map<string, MonthTenancy>>>();
    const tenancy = (m: string) => {
        if (!months.has(m)) months.set(m, buildingTenancy(ownerUid, buildingId, m).then(t => t.rooms));
        return months.get(m)!;
    };
    const results: ToReadingResult[] = [];
    const changed: StoredBill[] = [];
    for (const id of [...new Set(ids as string[])]) {
        try {
            const { before, removed } = await toReading(base, id, tenancy);
            changed.push({ ...before, id });
            results.push({ id, room_number: before.room_number, ok: true, ...(removed ? { removed } : {}) });
            await writeAudit({
                ownerUid, propertyId: buildingId, userId: ctx.uid, userName: ctx.displayName, role: ctx.role,
                action: removed ? 'DELETE' : 'UPDATE', resourceType: 'bill', resourceId: id, resourceLabel: `Room ${before.room_number} ${before.month}`,
                before, after: removed ? null : { is_saved: false, total_bill: 0, curr_elec: before.curr_elec, curr_water: before.curr_water },
                note: removed ? 'ห้องว่าง: ยกเลิกบิลค่าเช่า' : 'ห้องว่าง: ยกเลิกบิล เก็บไว้แค่เลขมิเตอร์', req,
            });
        } catch (err) {
            if (!(err instanceof Refused)) console.error(`room-tenancy to_reading ${id} failed:`, errorInfo(err).message);
            results.push({ id, room_number: err instanceof Refused ? err.roomNumber : '', ok: false, error: err instanceof Refused ? err.code : 'failed' });
        }
    }
    const books = await inBooks(ownerUid, buildingId, changed);
    res.status(200).json({ results: results.map(r => (books.has(r.id) ? { ...r, in_books: true } : r)) });
}
