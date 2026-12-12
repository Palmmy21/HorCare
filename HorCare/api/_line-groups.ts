/**
 * The HorCare bot in LINE groups of the team that runs a property (src/shared/groupBot.ts), on the team OA
 * "HorCare Staff" (api/line-staff-webhook.ts hands it every group event).
 *
 *   • Someone invites the OA into a group: it greets once and explains how to link.
 *   • The owner makes a one-time code in the app (HCG-XXXXXXXX, 30 minutes) and types it in the group:
 *     `line_groups/{groupId}` = { owner_uid, properties, alerts, name, linked_at, linked_by }.
 *   • A linked group hears the alerts picked for it (raiseAlert → pushToGroups) and answers exact commands only.
 *   • The bot is removed from the group, or the owner unlinks it in the app (the bot then leaves): the binding is deleted.
 *
 * A push into a group costs one message per member on LINE's quota (a reply costs nothing), so a group hears only the
 * kinds the owner ticked, and figures are only ever answers to a command.
 *
 * Owner only: a group sees money and every room. Codes and bindings are server-only (the rules' catch-all denies clients).
 * /api/line-groups: code | list | update | unlink
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createHash, randomInt } from 'node:crypto';
import { db } from './_firebase.js';
import { authorize } from './_rbac.js';
import { writeAudit } from './_audit.js';
import { rateLimitBy } from './_abuse-guard.js';
import { lineReply, linePush, staffLineToken } from './_line.js';
import { ownerCanSendLine, requireLinePlan } from './_plan-gate.js';
import { appBaseUrl } from './_app-url.js';
import { figureTexts, propertiesOf } from './_owner-line.js';
import { ALERT_INFO, type AlertType } from '../src/shared/alerts.js';
import {
    cleanGroupAlerts, cleanGroupProperties, DEFAULT_GROUP_ALERTS, formatRepairs, GROUP_ALERT_TYPES, GROUP_GREETING, GROUP_HELP,
    GROUP_NOT_LINKED, groupAlertText, groupCovers, isGroupLinkCode, parseGroupCommand, type GroupAlertType, type RepairFacts,
} from '../src/shared/groupBot.js';

export const config = { maxDuration: 20 };

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_TTL_MS = 30 * 60 * 1000;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const BOT = 'https://api.line.me/v2/bot';

export interface GroupBinding {
    owner_uid: string;
    /** 'group' or a multi-person chat ('room' in LINE's words) */
    kind: 'group' | 'room';
    properties: '*' | string[];
    alerts: GroupAlertType[];
    name: string;
    linked_at: string;
    linked_by: string;
}

const QUICK = ['ยอดวันนี้', 'ค้างชำระ', 'งานซ่อม'];
const quickReply = { items: QUICK.map(label => ({ type: 'action', action: { type: 'message', label, text: label } })) };
const say = (t: string, quick = false) => ({ type: 'text', text: t.slice(0, 4900), ...(quick ? { quickReply } : {}) });

async function groupName(kind: 'group' | 'room', id: string, token: string | undefined): Promise<string> {
    if (kind !== 'group' || !token) return kind === 'group' ? 'กลุ่ม LINE' : 'แชทกลุ่ม';
    try {
        const r = await fetch(`${BOT}/group/${encodeURIComponent(id)}/summary`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) });
        if (r.ok) return String(((await r.json()) as { groupName?: string }).groupName ?? 'กลุ่ม LINE').slice(0, 80);
    } catch { /* a name is nice to have */ }
    return 'กลุ่ม LINE';
}

async function leaveChat(kind: 'group' | 'room', id: string, token: string): Promise<void> {
    await fetch(`${BOT}/${kind}/${encodeURIComponent(id)}/leave`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) }).catch(() => undefined);
}

/** Typed in the group: link it to the account that made the code. */
async function redeem(kind: 'group' | 'room', chatId: string, raw: string, token: string | undefined): Promise<string> {
    if (!(await rateLimitBy(`linegroup:${chatId}`, 'group-code', 10, 3600)).ok) return '⚠️ ลองรหัสบ่อยเกินไป กรุณารอ 1 ชั่วโมงแล้วลองใหม่';
    const ref = db.doc(`line_group_codes/${sha256(raw.trim().toUpperCase())}`);
    const code = (await ref.get()).data() as { owner_uid: string; account_uid: string; expires_at: number; used?: boolean } | undefined;
    if (!code) return '❌ ไม่พบรหัสนี้ กรุณาสร้างรหัสใหม่ในแอป HorCare';
    if (code.used) return '⚠️ รหัสนี้ถูกใช้ไปแล้ว กรุณาสร้างรหัสใหม่ในแอป';
    if (code.expires_at <= Date.now()) return '⌛ รหัสหมดอายุแล้ว (ใช้ได้ 30 นาที) กรุณาสร้างรหัสใหม่ในแอป';
    if ((await db.doc(`users/${code.owner_uid}`).get()).data()?.status === 'banned') return '⚠️ บัญชีนี้ใช้งานไม่ได้';

    const existing = (await db.doc(`line_groups/${chatId}`).get()).data() as GroupBinding | undefined;
    if (existing && existing.owner_uid !== code.owner_uid) return '⚠️ กลุ่มนี้เชื่อมกับบัญชี HorCare อื่นอยู่ ให้บัญชีนั้นเลิกเชื่อมก่อน';
    const name = await groupName(kind, chatId, token);
    await ref.update({ used: true, used_in: chatId });
    const binding: GroupBinding = {
        owner_uid: code.owner_uid, kind, properties: existing?.properties ?? '*', alerts: existing?.alerts ?? DEFAULT_GROUP_ALERTS,
        name, linked_at: new Date().toISOString(), linked_by: code.account_uid,
    };
    await db.doc(`line_groups/${chatId}`).set(binding);
    await writeAudit({
        ownerUid: code.owner_uid, propertyId: null, userId: code.account_uid, role: 'owner',
        action: 'UPDATE', resourceType: 'line_link', resourceId: chatId, resourceLabel: name, note: 'LINE group linked',
    });
    const told = binding.alerts.map(t => `• ${ALERT_INFO[t].label}`).join('\n');
    return `✅ เชื่อมกลุ่ม "${name}" กับ HorCare แล้ว\n\nกลุ่มนี้จะได้รับแจ้งเตือน:\n${told}\n(เปลี่ยนได้ในแอป)\n\n${GROUP_HELP}`;
}

async function answer(binding: GroupBinding, cmd: ReturnType<typeof parseGroupCommand>): Promise<object[]> {
    if (cmd === 'help') return [say(GROUP_HELP, true)];
    const props = await propertiesOf(binding.owner_uid, binding.properties);
    if (props.length === 0) return [say('ไม่พบที่พักที่กลุ่มนี้ดูแล กรุณาตรวจการตั้งค่าในแอป HorCare')];
    let parts: string[];
    if (cmd === 'repairs') {
        parts = await Promise.all(props.slice(0, 10).map(async p => {
            const open = (await db.collection(`users/${binding.owner_uid}/buildings/${p.id}/maintenance`).where('status', 'in', ['open', 'in_progress']).get())
                .docs.map(d => d.data() as RepairFacts);
            return formatRepairs(p.name, open);
        }));
    } else {
        parts = await figureTexts(binding.owner_uid, props, cmd as 'summary' | 'unpaid' | 'vacant');
    }
    const shown = parts.slice(0, 5);
    return shown.map((p, i) => say(p, i === shown.length - 1));
}

export interface GroupEvent {
    type?: string;
    replyToken?: string;
    source?: { type?: string; groupId?: string; roomId?: string; userId?: string };
    message?: { type?: string; text?: string };
}

/** Everything that happens in a group or multi-person chat. Never throws. */
export async function handleGroupEvent(event: GroupEvent, token = staffLineToken()): Promise<void> {
    const kind = event.source?.type === 'room' ? 'room' : 'group';
    const chatId = kind === 'room' ? event.source?.roomId : event.source?.groupId;
    if (!chatId) return;
    const reply = (msgs: object[]) => (event.replyToken ? lineReply(event.replyToken, msgs, token).catch(() => undefined) : Promise.resolve());
    try {
        if (event.type === 'join') { await reply([say(GROUP_GREETING)]); return; }
        if (event.type === 'leave') { await db.doc(`line_groups/${chatId}`).delete(); return; }
        if (event.type !== 'message' || event.message?.type !== 'text') return;
        const text = (event.message.text ?? '').trim();

        if (isGroupLinkCode(text)) { await reply([say(await redeem(kind, chatId, text, token))]); return; }
        const cmd = parseGroupCommand(text);
        if (!cmd) return;   // people talking: not for the bot
        const binding = (await db.doc(`line_groups/${chatId}`).get()).data() as GroupBinding | undefined;
        if (!binding) { await reply([say(cmd === 'help' ? GROUP_GREETING : GROUP_NOT_LINKED)]); return; }
        await reply(await answer(binding, cmd));
    } catch (err) {
        console.error('[line-groups] event failed:', (err as Error).message);
        await reply([say('ขออภัยค่ะ ระบบขัดข้องชั่วคราว กรุณาลองใหม่อีกครั้ง')]);
    }
}

/** An alert into every linked group of the account that asked for this kind, at this property. Returns how many were sent. */
export async function pushToGroups(input: { ownerUid: string; buildingId: string; type: AlertType; title: string; body: string; url?: string }): Promise<number> {
    if (!(GROUP_ALERT_TYPES as readonly string[]).includes(input.type)) return 0;
    const token = staffLineToken();
    if (!token) return 0;
    let sent = 0;
    try {
        const groups = (await db.collection('line_groups').where('owner_uid', '==', input.ownerUid).get()).docs
            .filter(d => {
                const g = d.data() as GroupBinding;
                return (g.alerts ?? []).includes(input.type as GroupAlertType) && groupCovers(g.properties, input.buildingId);
            });
        if (!groups.length) return 0;
        if (!(await ownerCanSendLine(input.ownerUid))) return 0; // group alerts are pushes: paid plans only
        const url = `${appBaseUrl()}${input.url ?? ALERT_INFO[input.type].url}`;
        const msg = say(groupAlertText(input.title, input.body, url));
        await Promise.all(groups.map(async d => {
            try { await linePush(d.id, [msg], token); sent++; }
            catch (err) { console.error('[line-groups] push failed:', (err as Error).message); }
        }));
    } catch (err) {
        console.error('[line-groups] push failed:', (err as Error).message);
    }
    return sent;
}

// ── /api/line-groups ─────────────────────────────────────────────────────────

export default async function handler(req: VercelRequest, res: VercelResponse) {
    if (req.method !== 'POST') { res.status(405).json({ error: 'method_not_allowed' }); return; }
    const body = (req.body ?? {}) as { action?: string; owner_uid?: unknown; group_id?: unknown; alerts?: unknown; properties?: unknown };
    const ctx = await authorize(req, res, { ownerUid: body.owner_uid, permission: 'property.update' });
    if (!ctx) return;
    if (ctx.uid !== ctx.ownerUid) { res.status(403).json({ error: 'forbidden' }); return; }

    if (body.action === 'code') {
        if (!(await requireLinePlan(res, ctx.ownerUid))) return;
        let code = 'HCG-';
        for (let i = 0; i < 8; i++) code += ALPHABET[randomInt(ALPHABET.length)];
        const expires = Date.now() + CODE_TTL_MS;
        await db.doc(`line_group_codes/${sha256(code)}`).set({ owner_uid: ctx.ownerUid, account_uid: ctx.uid, expires_at: expires, created_at: new Date().toISOString() });
        res.status(200).json({ code, expires_at: expires, oa_id: process.env.VITE_LINE_STAFF_OA_ID ?? null });
        return;
    }

    if (body.action === 'list') {
        const [snap, properties] = await Promise.all([
            db.collection('line_groups').where('owner_uid', '==', ctx.ownerUid).get(),
            propertiesOf(ctx.ownerUid, '*'),
        ]);
        res.status(200).json({
            properties,
            groups: snap.docs.map(d => {
                const g = d.data() as GroupBinding;
                return { id: d.id, name: g.name, kind: g.kind, properties: g.properties ?? '*', alerts: g.alerts ?? [], linked_at: g.linked_at };
            }).sort((a, b) => String(a.linked_at).localeCompare(String(b.linked_at))),
        });
        return;
    }

    const id = typeof body.group_id === 'string' && /^[CR][0-9a-f]{32}$/.test(body.group_id) ? body.group_id : '';
    const ref = id ? db.doc(`line_groups/${id}`) : null;
    const g = ref ? (await ref.get()).data() as GroupBinding | undefined : undefined;
    if (!ref || !g || g.owner_uid !== ctx.ownerUid) { res.status(404).json({ error: 'not_found' }); return; }

    if (body.action === 'update') {
        const patch: Partial<GroupBinding> = {};
        if (body.alerts !== undefined) patch.alerts = cleanGroupAlerts(body.alerts);
        if (body.properties !== undefined) {
            const p = cleanGroupProperties(body.properties);
            if (!p) { res.status(400).json({ error: 'invalid_input' }); return; }
            patch.properties = p;
        }
        await ref.update(patch);
        res.status(200).json({ ok: true, ...patch });
        return;
    }

    if (body.action === 'unlink') {
        await ref.delete();
        const token = staffLineToken();
        if (token) {
            await linePush(id, [say('เลิกเชื่อมกลุ่มนี้กับ HorCare แล้ว บอทจะออกจากกลุ่ม ขอบคุณค่ะ 🙏')], token).catch(() => undefined);
            await leaveChat(g.kind ?? 'group', id, token);
        }
        await writeAudit({
            ownerUid: ctx.ownerUid, propertyId: null, userId: ctx.uid, userName: ctx.displayName, role: ctx.role,
            action: 'UPDATE', resourceType: 'line_link', resourceId: id, resourceLabel: g.name, note: 'LINE group unlinked', req,
        });
        res.status(200).json({ ok: true });
        return;
    }

    res.status(400).json({ error: 'unknown_action' });
}
