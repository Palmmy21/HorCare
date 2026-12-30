/**
 * ส่งบิลอัตโนมัติ (Vercel Cron, see vercel.json): twice every morning between 08:00 and 09:00 Thai time, before the
 * reminders (api/_remind-bills.ts). For each branch whose owner switched it on, on the day they picked:
 *
 *   • sends the month's bill on LINE to every room that has one and has not had it (src/shared/autoBill.ts autoBillOutcome)
 *   • tells the owner how many went out, and which rooms were left out and why
 *   • for LATE_DAYS mornings after it, sends the rooms recorded late (unless the owner switched that off)
 *
 * Safe to run any number of times: a bill is claimed before it is sent (api/_bill-push.ts), one run at a time goes through
 * a branch, and the owner hears again only when something new happened. The second run of the morning finishes what the
 * first could not (time ran out, LINE was down).
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { db } from './_firebase.js';
import { runPooled } from './_line.js';
import { lineGate } from './_plan-gate.js';
import { raiseAlert } from './_alerts.js';
import { autoPostSafe } from './_ledger-auto.js';
import { billPusher, claimBill, recordMiss } from './_bill-push.js';
import { autoBillRef, enabledAutoBills, type AutoBillDoc } from './_auto-bill-settings.js';
import { leasingFacts } from './_listing.js';
import { buildingTenancy } from './_room-tenancy.js';
import { isReadingOnly } from '../src/shared/meterReading.js';
import {
    autoBillAlert, autoBillOutcome, cycleFor, type AutoBillAttention, type AutoBillCycle, type AutoBillFacts, type AutoBillRun,
} from '../src/shared/autoBill.js';
import { resolveDueDate } from '../src/shared/billDue.js';
import { contractOccupancy, effectiveOccupancy, type ProfileFacts, type RoomStatus, type StatusOverride } from '../src/shared/roomOccupancy.js';
import { todayTh } from '../src/shared/market.js';
import { errorInfo } from '../src/shared/errorInfo.js';

export const config = { maxDuration: 60 };

const PUSH_CONCURRENCY = 8;
/** No new bill is started after this, so what was sent can still be recorded before the function is stopped. */
const TIME_BUDGET_MS = 40_000;
/** One run at a time per branch; an older mark was left by a run that was stopped. */
const RUN_LOCK_MS = 90_000;

interface RoomDoc {
    room_number?: string; is_active?: boolean; line_user_id?: string; building_name?: string; due_day?: number | null;
    room_status?: RoomStatus; status_override?: StatusOverride | null;
}

/**
 * Rooms whose meters were read as empty (src/shared/meterReading.ts): there is nothing to send, and nothing is said about
 * them, unless a tenant is on file for the month by now. Those still need a bill.
 */
async function readAsEmpty(ownerUid: string, buildingId: string, month: string, read: Set<string>, today: string): Promise<Set<string>> {
    if (read.size === 0) return read;
    const { rooms } = await buildingTenancy(ownerUid, buildingId, month, today);
    return new Set([...read].filter(id => { const t = rooms.get(id); return !(t?.state === 'tenant' && t.why !== 'line'); }));
}

/** Rooms with no bill that are empty on real evidence: the same rule as the billing screen (Summary.tsx). */
async function emptyRooms(ownerUid: string, buildingId: string, rooms: [string, RoomDoc][], today: string): Promise<Set<string>> {
    if (rooms.length === 0) return new Set();
    const [tenants, facts] = await Promise.all([
        db.collection(`users/${ownerUid}/buildings/${buildingId}/tenants`).get(),
        leasingFacts(ownerUid, buildingId),
    ]);
    const profiles = new Map(tenants.docs.map(d => [d.id, d.data() as ProfileFacts]));
    return new Set(rooms.filter(([id, r]) => {
        const occ = effectiveOccupancy(contractOccupancy({
            leases: facts.leases.filter(l => l.room_id === id), reservations: facts.reservations.filter(x => x.room_id === id),
            profile: profiles.get(id) ?? null, legacyStatus: r.room_status,
        }, today), r.status_override);
        return !r.line_user_id && occ.status === 'vacant' && occ.source !== 'none';
    }).map(([id]) => id));
}

/** Take the branch for this run; null when another run has it, or there is nothing (more) to do today. */
async function takeBranch(s: AutoBillDoc, today: string): Promise<{ cycle: AutoBillCycle; before: AutoBillRun | null } | null> {
    const ref = autoBillRef(s.owner_uid, s.building_id);
    return db.runTransaction(async tx => {
        const now = (await tx.get(ref)).data() as AutoBillDoc | undefined; // as it is now: the owner may just have switched it off
        if (!now?.enabled) return null;
        const last = now.last_run ?? null;
        const cycle = cycleFor(now, today, date => last?.date === date && last.completed);
        if (!cycle) return null;
        if (Date.now() - Date.parse(String(now.running_at ?? '')) < RUN_LOCK_MS) return null;
        tx.update(ref, { running_at: new Date().toISOString() });
        return { cycle, before: last?.date === cycle.date ? last : null };
    });
}

export interface BranchResult { sent: number; failed: number; completed: boolean }

async function runBranch(s: AutoBillDoc, cycle: AutoBillCycle, before: AutoBillRun | null, lineAllowed: boolean, deadline: number): Promise<BranchResult> {
    const { owner_uid: uid, building_id: bid } = s;
    const base = `users/${uid}/buildings/${bid}`;
    const today = todayTh();
    const building = await db.doc(base).get();
    const owner = (await db.doc(`users/${uid}`).get()).data();
    const finish = (run: AutoBillRun | null) => autoBillRef(uid, bid).update({ running_at: null, ...(run ? { last_run: run } : {}) });
    if (!building.exists || !owner || owner.status === 'banned') { await finish(null); return { sent: 0, failed: 0, completed: true }; }

    const cfg = (await db.doc(`${base}/data/config`).get()).data() ?? {};
    const name = cfg.bill_customization?.dorm_name || (building.data() as { name?: string }).name || 'ที่พัก';
    const run: AutoBillRun = { date: cycle.date, month: cycle.month, at: '', completed: false, sent: before?.sent ?? 0, rooms: {}, already: 0, blocked: null };
    const tell = async (newly: number) => {
        const msg = autoBillAlert(name, cycle, run, newly, s.late_rooms);
        if (msg) await raiseAlert({ ownerUid: uid, buildingId: bid, type: 'auto_bills', ...msg, line: true, lineLabel: 'เปิดดู' });
    };

    if (!lineAllowed) {
        Object.assign(run, { at: new Date().toISOString(), completed: true, blocked: 'plan' });
        await finish(run);
        if (before?.blocked !== 'plan') await tell(0);
        return { sent: 0, failed: 0, completed: true };
    }

    const [roomsSnap, billsSnap] = await Promise.all([
        db.collection(`${base}/rooms`).get(),
        db.collection(`${base}/bills`).where('month', '==', cycle.month).get(),
    ]);
    const rooms = roomsSnap.docs.map(d => [d.id, d.data() as RoomDoc] as [string, RoomDoc]).filter(([, r]) => r.is_active !== false);
    const bills = new Map(billsSnap.docs.filter(d => d.data().is_saved === true).map(d => [String(d.data().room_id), d]));

    const note = (why: AutoBillAttention, room: [string, RoomDoc]) => { (run.rooms[why] ??= []).push(String(room[1].room_number ?? room[0])); };
    const outcomeOf = (bill: FirebaseFirestore.DocumentData, room: RoomDoc) => autoBillOutcome(bill as AutoBillFacts, room, {
        now: Date.now(), today, dueDate: resolveDueDate(bill, cfg.bill_customization, room),
    });

    const withoutBill = rooms.filter(([id]) => !bills.has(id));
    const read = new Set(billsSnap.docs.filter(d => isReadingOnly(d.data())).map(d => String(d.data().room_id)));
    const [empty, readEmpty] = await Promise.all([
        emptyRooms(uid, bid, withoutBill.filter(([id]) => !read.has(id)), today), readAsEmpty(uid, bid, cycle.month, read, today),
    ]);
    for (const r of withoutBill) if (!empty.has(r[0]) && !readEmpty.has(r[0])) note('no_bill', r);

    const queue: [string, RoomDoc][] = [];
    for (const r of rooms) {
        const doc = bills.get(r[0]);
        if (!doc) continue;
        const outcome = outcomeOf(doc.data(), r[1]);
        if (outcome === 'send') queue.push(r);
        else if (outcome === 'sent' || outcome === 'paid') run.already++;
        else {
            note(outcome, r);
            if (outcome === 'changed') run.already++;
        }
        if (outcome === 'not_linked' && doc.data().line_send_status !== 'not_linked') await recordMiss(doc.ref, 'not_linked');
    }

    let newly = 0, failed = 0, left = 0;
    const push = queue.length ? await billPusher(uid, bid, cfg) : null;
    await runPooled(queue, PUSH_CONCURRENCY, async r => {
        if (Date.now() > deadline) { left++; return; }
        const ref = bills.get(r[0])!.ref;
        // decided again on the bill as it is this second: the owner may be pressing send right now
        const claim = await claimBill(ref, b => outcomeOf(b, r[1]) === 'send');
        if ('skip' in claim) { if (claim.skip === 'busy') left++; return; }
        try {
            await push!(ref, claim.bill, r[1]);
            newly++;
        } catch (err) {
            failed++;
            note('failed', r);
            console.error(`auto-send-bills push failed (${ref.path}):`, errorInfo(err).message);
            await recordMiss(ref, 'failed', errorInfo(err).message);
        }
    });

    run.sent += newly;
    run.at = new Date().toISOString();
    run.completed = left === 0 || !!before?.completed;
    await finish(run);
    if (newly > 0) await autoPostSafe(uid, bid); // the bills just issued become receivables in the books

    // told once when the day's bills are out; after that only about something new, and on the last morning about who is left
    const newFailures = (run.rooms.failed ?? []).some(n => !before?.rooms.failed?.includes(n));
    const lastCall = cycle.last && !!run.rooms.no_bill?.length && before?.at?.slice(0, 10) !== run.at.slice(0, 10);
    if (run.completed && (!before?.completed || newly > 0 || newFailures || lastCall)) {
        await tell(before?.completed ? newly : run.sent);
    }
    return { sent: newly, failed, completed: left === 0 };
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
    // fail closed, like remind-bills: no secret = every request is refused
    const secret = process.env.CRON_SECRET;
    if (!secret || req.headers['authorization'] !== `Bearer ${secret}`) { res.status(401).send('Unauthorized'); return; }

    const deadline = Date.now() + TIME_BUDGET_MS;
    const today = todayTh();
    const canSendLine = lineGate();
    let branches = 0, sent = 0, failed = 0, unfinished = 0;
    try {
        for (const s of await enabledAutoBills()) {
            if (Date.now() > deadline) { unfinished++; continue; }
            try {
                const taken = await takeBranch(s, today);
                if (!taken) continue;
                branches++;
                const r = await runBranch(s, taken.cycle, taken.before, await canSendLine(s.owner_uid), deadline);
                sent += r.sent;
                failed += r.failed;
                if (!r.completed) unfinished++;
            } catch (err) {
                unfinished++; // one branch's trouble never stops the others; the next run takes it up again
                console.error(`auto-send-bills ${s.owner_uid}/${s.building_id} failed:`, errorInfo(err).message);
            }
        }
        console.log(`auto-send-bills: branches=${branches} sent=${sent} failed=${failed} unfinished=${unfinished}`);
        res.status(200).json({ ok: true, branches, sent, failed, unfinished });
    } catch (err) {
        console.error('auto-send-bills failed:', errorInfo(err).message);
        res.status(500).json({ ok: false, error: errorInfo(err).message });
    }
}
