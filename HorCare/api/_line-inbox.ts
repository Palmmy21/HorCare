/**
 * LINE inbox — lets a property talk to its tenants over the tenant LINE OA from inside HorCare.
 *
 *  • recordInbound(): called by /api/line-webhook for free-text messages from REGISTERED
 *    tenants. The tenant's line_rooms entry says which owner/property/room they belong to,
 *    so a message can only ever land in that tenant's own property.
 *  • handler (/api/line-inbox): signed-in staff send replies (push) and mark threads read.
 *    Every call goes through authorize() with the property check.
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { randomUUID } from 'node:crypto';
import { db } from './_firebase.js';
import { authorize } from './_rbac.js';
import { writeAudit } from './_audit.js';
import { linePush, resolveLineToken, roomLineChannel, roomLineToken } from './_line.js';
import { requireLinePlan } from './_plan-gate.js';
import { walkInLinkOf } from './_walkin.js';
import { roomsOnThisOa } from './_line-binding.js';
import { roomsOfLink, sameRoom } from '../src/shared/lineRooms.js';
import { loadMediaDataUrl } from './_line-media.js';
import { raiseAlert } from './_alerts.js';
import {
    MAX_INCOMING_CHARS, MAX_OUTGOING_CHARS, personHandling,
    type LineMessage, type LineThread, type MessageKind, type MessageMedia,
} from '../src/shared/messages.js';

export const config = { maxDuration: 15 };

/** A burst of messages from one tenant is one alert: the next comes after this much quiet, or once the thread was read. */
export const CHAT_ALERT_QUIET_MS = 5 * 60 * 1000;

/** Don't re-send the automatic acknowledgement more often than this. */
export const ACK_EVERY_MS = 6 * 3600 * 1000;

const threadPath = (owner: string, bld: string, lid: string) => `users/${owner}/buildings/${bld}/line_threads/${lid}`;

export interface RecordResult {
    recorded: boolean;
    /** Send the tenant a one-off "received" reply (throttled; never while a person is handling the chat). */
    shouldAck: boolean;
    /** A person is talking with this tenant (messages.ts personHandling): the bot keeps out of the conversation. */
    personHandling: boolean;
}

const NOT_RECORDED: RecordResult = { recorded: false, shouldAck: false, personHandling: false };

export interface TenantLink { uid: string; building_id: string; room_id: string; room_number: string; slip_expected_until?: number }

/**
 * Which owner / property / room a LINE user is talking to right now (null if not a registered tenant).
 *
 * One LINE account may hold rooms in several places — a stall at a market and a room at a dorm. Each room remembers
 * the OA it was linked through (`line_channel`), so a message is filed with the room of the OA it was sent to: what is
 * typed to the vendor OA goes to the market, what is typed to the tenant OA goes to the dorm. The primary room when
 * none (or several) match.
 */
export async function getTenantLink(lineUserId: string): Promise<TenantLink | null> {
    const snap = await db.collection('line_rooms').doc(lineUserId).get();
    if (!snap.exists) return null;
    const data = snap.data() as TenantLink & Record<string, unknown>;
    if (roomsOfLink(data).length <= 1) return data;
    const r = (await roomsOnThisOa(lineUserId))[0];
    if (!r || sameRoom(r, data)) return data;
    return { ...data, uid: r.uid, building_id: r.building_id, room_id: r.room_id, room_number: r.room_number, ...(r.dorm_name ? { dorm_name: r.dorm_name } : {}), ...(r.due_day ? { due_day: r.due_day } : {}) };
}

/** A conversation's place in the inbox: a registered tenant's room, or a walk-in vendor (ขาจร) linked to a market. */
export interface InboxLink extends TenantLink { tenant_name?: string | null; walkin?: boolean }

/** Walk-in threads carry this prefix instead of a room id (they have no room). */
export const WALKIN_THREAD_PREFIX = 'walkin-';

/** Where this LINE user's messages are filed: their room on this OA, else the market their walk-in request is with. */
export async function inboxLinkOf(lineUserId: string): Promise<InboxLink | null> {
    const tenant = await getTenantLink(lineUserId);
    if (tenant) return tenant;
    const w = await walkInLinkOf(lineUserId);
    if (!w) return null;
    return { uid: w.owner_uid, building_id: w.building_id, room_id: `${WALKIN_THREAD_PREFIX}${w.walkin_id}`, room_number: 'ขาจร', tenant_name: `${w.name} (ขาจร)`, walkin: true };
}

export async function recordInbound(
    lineUserId: string,
    input: {
        kind: MessageKind; text: string; media?: MessageMedia; messageId?: string; extra?: Pick<LineMessage, 'location' | 'sticker' | 'file_name' | 'duration_ms'>;
        /** A command the bot answers by itself (บิล, เมนู, ส่งสลิป…): kept in the thread, but no unread, no alert, no "received" reply. */
        quiet?: boolean;
    },
): Promise<RecordResult> {
    const link = await inboxLinkOf(lineUserId);
    if (!link) return NOT_RECORDED;
    const { uid, building_id, room_id, room_number } = link;

    const text = input.text.trim().slice(0, MAX_INCOMING_CHARS);
    if (!text) return NOT_RECORDED;

    const tenantName = link.walkin ? (link.tenant_name ?? null)
        : ((await db.doc(`users/${uid}/buildings/${building_id}/tenants/${room_id}`).get()).data()?.full_name as string | undefined) ?? null;

    const ref = db.doc(threadPath(uid, building_id, lineUserId));
    const now = new Date();
    const nowIso = now.toISOString();
    const msg: LineMessage = {
        id: input.messageId ?? randomUUID(), direction: 'in', kind: input.kind, text, at: nowIso, by: null,
        ...(input.media ? { media: input.media } : {}),
        ...(input.extra ?? {}),
    };

    // One transaction so two quick messages can't lose an unread increment.
    let alert = false;
    let person = false;
    const shouldAck = await db.runTransaction<boolean>(async tx => {
        const snap = await tx.get(ref);
        const prev = snap.exists ? (snap.data() as LineThread) : null;
        alert = !input.quiet && (!prev || prev.unread_count === 0 || prev.last_direction !== 'in'
            || now.getTime() - Date.parse(prev.last_message_at) > CHAT_ALERT_QUIET_MS);
        person = personHandling(prev, now.getTime());
        const ack = !input.quiet && !person && (!prev?.last_ack_at || now.getTime() - Date.parse(prev.last_ack_at) > ACK_EVERY_MS);
        const thread: LineThread = {
            line_user_id: lineUserId, room_id, room_number, tenant_name: tenantName,
            last_message_text: text.slice(0, 200), last_message_at: nowIso, last_direction: 'in',
            unread_count: (prev?.unread_count ?? 0) + (input.quiet ? 0 : 1),
            last_ack_at: ack ? nowIso : (prev?.last_ack_at ?? null),
        };
        tx.set(ref, thread, { merge: true });   // keeps what else the thread carries (help_requested_at)
        tx.set(db.doc(`${ref.path}/messages/${msg.id}`), msg);
        return ack;
    });
    if (alert) {
        await raiseAlert({
            ownerUid: uid, buildingId: building_id, type: 'chat',
            title: link.walkin ? `💬 ${tenantName}` : `💬 ห้อง ${room_number}${tenantName ? ` · ${tenantName}` : ''}`, body: text.slice(0, 140),
        });
    }
    return { recorded: true, shouldAck, personHandling: person };
}

/** Several photos in a row get one "is this a slip?" question, not one under each. */
export const SLIP_QUESTION_EVERY_MS = 30 * 60 * 1000;

/** True when the bot may ask this tenant whether a photo is a slip now (and notes that it did). */
export async function claimSlipQuestion(lineUserId: string): Promise<boolean> {
    const link = await inboxLinkOf(lineUserId);
    if (!link) return true;
    const ref = db.doc(threadPath(link.uid, link.building_id, lineUserId));
    return db.runTransaction(async tx => {
        const prev = (await tx.get(ref)).data()?.slip_question_at as string | undefined;
        if (prev && Date.now() - Date.parse(prev) < SLIP_QUESTION_EVERY_MS) return false;
        tx.set(ref, { slip_question_at: new Date().toISOString() }, { merge: true });
        return true;
    });
}

/** The bot just answered from the property's Q&A: a quick follow-up from the tenant goes to a person instead. */
export async function markFaqAnswered(lineUserId: string): Promise<void> {
    const link = await inboxLinkOf(lineUserId);
    if (!link) return;
    await db.doc(threadPath(link.uid, link.building_id, lineUserId)).set({ faq_answered_at: new Date().toISOString() }, { merge: true });
}

/**
 * Store an automatic answer in the thread so the property sees what the bot told the tenant.
 * Unlike a staff reply it leaves the unread count alone: a person may still want to follow up.
 */
export async function recordBotReply(lineUserId: string, text: string): Promise<void> {
    const link = await inboxLinkOf(lineUserId);
    if (!link) return;
    const ref = db.doc(threadPath(link.uid, link.building_id, lineUserId));
    const now = new Date().toISOString();
    const msg: LineMessage = { id: randomUUID(), direction: 'out', kind: 'text', text: text.slice(0, MAX_OUTGOING_CHARS), at: now, by: 'ตอบอัตโนมัติ' };
    await db.doc(`${ref.path}/messages/${msg.id}`).set(msg);
    const snap = await ref.get();
    // while the tenant's message waits for a person, the list keeps showing it (not the bot's "received" note)
    if (snap.exists) { if (!((snap.data() as LineThread).unread_count > 0)) await ref.update({ last_message_text: msg.text.slice(0, 200), last_message_at: now, last_direction: 'out' }); }
    else await ref.set({ line_user_id: lineUserId, room_id: link.room_id, room_number: link.room_number, tenant_name: link.tenant_name ?? null, last_message_text: msg.text.slice(0, 200), last_message_at: now, last_direction: 'out', unread_count: 0, last_ack_at: null } satisfies LineThread);
}

/** How a reply the bot sent reads in the inbox: its text, or what a card / picture was about. */
export function describeReply(messages: object[]): string {
    return messages.map(m => {
        const x = m as { type?: string; text?: string; altText?: string };
        if (x.type === 'text') return x.text ?? '';
        if (x.altText) return `[การ์ด] ${x.altText}`;
        if (x.type === 'image') return '[รูปภาพ]';
        if (x.type === 'sticker') return '[สติกเกอร์]';
        return '';
    }).filter(Boolean).join('\n\n');
}
interface Body {
    action?: 'send' | 'mark_read' | 'media';
    message_id?: string;
    owner_uid?: string;
    building_id?: string;
    line_user_id?: string;
    text?: string;
}

const LINE_ID_RE = /^U[0-9a-f]{32}$/;
const MESSAGE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export default async function handler(req: VercelRequest, res: VercelResponse) {
    if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }
    const body = (req.body ?? {}) as Body;
    const buildingId = body.building_id;
    if (!buildingId || typeof buildingId !== 'string') { res.status(400).json({ error: 'building_id is required' }); return; }
    if (body.action !== 'send' && body.action !== 'mark_read' && body.action !== 'media') { res.status(400).json({ error: 'unknown_action' }); return; }
    if (typeof body.line_user_id !== 'string' || !LINE_ID_RE.test(body.line_user_id)) { res.status(400).json({ error: 'invalid_input' }); return; }

    const ctx = await authorize(req, res, {
        ownerUid: body.owner_uid, buildingId, permission: body.action === 'send' ? 'message.send' : 'message.read',
    });
    if (!ctx) return;
    // reading the chat stays open (it is what tenants already sent); replying is a LINE push
    if (body.action === 'send' && !(await requireLinePlan(res, ctx.ownerUid))) return;

    try {
        await handleAuthorized(req, res, body as Body & { line_user_id: string }, buildingId, ctx);
    } catch (err) {
        // An uncaught throw becomes Vercel's opaque 500; log it and tell the (already authorized) caller why.
        console.error(`[line-inbox] ${body.action} failed:`, err);
        if (!res.headersSent) res.status(500).json({ error: 'internal_error', message: (err as Error)?.message ?? String(err) });
    }
}

async function handleAuthorized(
    req: VercelRequest, res: VercelResponse, body: Body & { line_user_id: string }, buildingId: string,
    ctx: NonNullable<Awaited<ReturnType<typeof authorize>>>,
) {
    // The thread lives under this property's path, so another property's thread can't be reached.
    const ref = db.doc(threadPath(ctx.ownerUid, buildingId, body.line_user_id));
    const snap = await ref.get();
    if (!snap.exists) { res.status(404).json({ error: 'not_found' }); return; }
    const thread = snap.data() as LineThread;

    if (body.action === 'media') {
        const id = body.message_id;
        if (typeof id !== 'string' || !MESSAGE_ID_RE.test(id)) { res.status(400).json({ error: 'invalid_input' }); return; }
        // The file's chunks live under this message, inside this property's thread, so another
        // property's (or tenant's) file can't be reached by any id the caller supplies.
        const msgSnap = await db.doc(`${ref.path}/messages/${id}`).get();
        const media = msgSnap.exists ? (msgSnap.data() as LineMessage).media : undefined;
        if (!media) { res.status(404).json({ error: 'not_found' }); return; }
        try {
            const dataUrl = await loadMediaDataUrl(`${ref.path}/messages/${id}`, media);
            if (!dataUrl) { res.status(404).json({ error: 'not_found' }); return; }
            res.status(200).json({ data_url: dataUrl, content_type: media.content_type });
        } catch (err) {
            console.error('[line-inbox] media load failed:', (err as Error).message);
            res.status(502).json({ error: 'media_unavailable', message: 'เปิดไฟล์ไม่สำเร็จ กรุณาลองใหม่' });
        }
        return;
    }

    if (body.action === 'mark_read') {
        if (thread.unread_count > 0) await ref.update({ unread_count: 0 });
        res.status(200).json({ ok: true });
        return;
    }

    // ── send ──
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text || text.length > MAX_OUTGOING_CHARS) { res.status(400).json({ error: 'invalid_input' }); return; }

    // The tenant may have moved out / been re-registered since the thread started; a walk-in's request must still be
    // linked to this LINE account. Either way the reply goes out through the OA they linked through.
    const walkInId = thread.room_id.startsWith(WALKIN_THREAD_PREFIX) ? thread.room_id.slice(WALKIN_THREAD_PREFIX.length) : null;
    const linked = walkInId
        ? (await db.doc(`users/${ctx.ownerUid}/buildings/${buildingId}/walk_ins/${walkInId}`).get()).data()
        : (await db.doc(`users/${ctx.ownerUid}/buildings/${buildingId}/rooms/${thread.room_id}`).get()).data();
    if (!linked || linked.line_user_id !== body.line_user_id) {
        res.status(409).json({ error: 'tenant_unlinked', message: walkInId ? 'ขาจรคนนี้ไม่ได้เชื่อม LINE กับคำขอนี้แล้ว จึงส่งข้อความไม่ได้' : 'ผู้เช่าคนนี้ไม่ได้เชื่อม LINE กับห้องนี้แล้ว จึงส่งข้อความไม่ได้' });
        return;
    }
    // the OA this tenant / vendor linked through must be set up on the server
    const token = walkInId ? await resolveLineToken(roomLineChannel(linked)) : await roomLineToken(linked);
    if (!token) {
        res.status(503).json({ error: 'line_not_configured', message: 'ยังไม่ได้ตั้งค่า LINE บนเซิร์ฟเวอร์' });
        return;
    }

    try {
        await linePush(body.line_user_id, [{ type: 'text', text }], token);
    } catch (err) {
        console.error('[line-inbox] push failed:', (err as Error).message);
        res.status(502).json({ error: 'send_failed', message: 'ส่งข้อความทาง LINE ไม่สำเร็จ กรุณาลองใหม่' });
        return;
    }

    const now = new Date().toISOString();
    const msg: LineMessage = { id: randomUUID(), direction: 'out', kind: 'text', text, at: now, by: ctx.displayName };
    await db.doc(`${ref.path}/messages/${msg.id}`).set(msg);
    // staff_replied_at: for a while the bot leaves this conversation to the person (messages.ts personHandling)
    await ref.update({ last_message_text: text.slice(0, 200), last_message_at: now, last_direction: 'out', unread_count: 0, staff_replied_at: now });
    // Log that a message was sent and to whom — not its content.
    await writeAudit({
        ownerUid: ctx.ownerUid, propertyId: buildingId, userId: ctx.uid, userName: ctx.displayName, role: ctx.role,
        action: 'CREATE', resourceType: 'message', resourceId: msg.id, resourceLabel: `Room ${thread.room_number}`,
        note: `LINE message (${text.length} chars)`, req,
    });
    res.status(200).json({ message: msg });
}
