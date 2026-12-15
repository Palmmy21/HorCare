/**
 * The HorCare service OA bot (LINE "ฝ่ายบริการ"), called by /api/line-support-webhook for each event.
 *
 * SUPPORT_BOT_MODE decides how far it goes (default off):
 *   • off    — nothing is read, kept or sent.
 *   • shadow — each message is classified and logged, and the answer the bot WOULD give is kept as a draft for the daily
 *              report. Nothing is sent to the customer. This is how the owner checks the bot before trusting it.
 *   • on     — the bot replies (Reply API only, never push) and logs the same way.
 *
 * What is kept (support_chat_log, server-only, deleted after SUPPORT_LOG_RETENTION_DAYS by /api/support-digest):
 * a keyed hash of the LINE user id, the time, the kind / route / flags and a short masked snippet. No names, no full
 * text, no LINE ids. Rules for what the bot may say live in src/shared/supportBot.ts.
 */
import { createHmac } from 'node:crypto';
import { db } from './_firebase.js';
import { lineReply } from './_line.js';
import { rateLimitBy } from './_abuse-guard.js';
import { aiGenerate } from './_ai.js';
import {
    acceptAiAnswer, bangkokDay, buildSupportPrompt, classifySupportMessage, findManualSections, fixedReplyFor, norm, redactSnippet,
    routeFor, SUPPORT_HANDOFF_QUIET_MS, SUPPORT_TEXTS,
    type SupportClassification, type SupportLogEntry, type SupportRoute,
} from '../src/shared/supportBot.js';

export type SupportBotMode = 'off' | 'shadow' | 'on';

export function supportBotMode(): SupportBotMode {
    const m = (process.env.SUPPORT_BOT_MODE ?? '').toLowerCase();
    return m === 'on' || m === 'shadow' ? m : 'off';
}

export const supportLineToken = () => process.env.LINE_SUPPORT_ACCESS_TOKEN;

/** AI answers per person per hour; past this a person answers (cost and abuse guard). */
const AI_PER_HOUR = 20;

export const LOG_COLLECTION = 'support_chat_log';
const USERS_COLLECTION = 'support_users';

/** Same person → same hash, but the LINE id cannot be read back from the log. */
export function hashUser(lineUserId: string): string {
    const key = process.env.LINE_SUPPORT_CHANNEL_SECRET || 'horcare-support';
    return createHmac('sha256', key).update(lineUserId).digest('hex').slice(0, 16);
}

interface LineEvent {
    type: string;
    replyToken?: string;
    source?: { type?: string; userId?: string };
    message?: { type?: string; text?: string };
    timestamp?: number;
}

/** Per person: when a hand-off quiet period ends, and hashes of today's texts (to spot the same message sent again and again). */
interface UserState { handoff_until?: number; recent?: { day: string; hashes: string[] } }

const textHash = (text: string) => createHmac('sha256', 'support-text').update(norm(text)).digest('hex').slice(0, 12);

/** Look up the manual and ask the model; null when it should go to a person. */
async function draftAnswer(text: string, userHash: string): Promise<string | null> {
    const sections = findManualSections(text);
    if (sections.length === 0) return null;
    if (!(await rateLimitBy(userHash, 'support-bot-ai', AI_PER_HOUR, 3600)).ok) return null;
    const { system, prompt } = buildSupportPrompt(text, sections);
    const raw = await aiGenerate({ kind: 'text', system, prompt, temperature: 0.2, maxTokens: 600 }).catch(err => {
        console.warn('[support-bot] ai failed:', (err as Error).message);
        return null;
    });
    return acceptAiAnswer(raw);
}

export interface HandledEvent { route: SupportRoute | null; replied: SupportLogEntry['replied']; logged: boolean }

/** Handle one webhook event. Never throws for a single bad event. */
export async function handleSupportEvent(ev: LineEvent, now = Date.now()): Promise<HandledEvent> {
    const mode = supportBotMode();
    const userId = ev.source?.userId;
    // one-to-one chats only: the service OA is not meant for groups
    if (mode === 'off' || ev.type !== 'message' || ev.source?.type !== 'user' || !userId) return { route: null, replied: 'none', logged: false };

    const userHash = hashUser(userId);
    const day = bangkokDay(now);
    const userRef = db.doc(`${USERS_COLLECTION}/${userHash}`);
    const state = ((await userRef.get()).data() ?? {}) as UserState;
    const handoffActive = (state.handoff_until ?? 0) > now;

    const isText = ev.message?.type === 'text' && typeof ev.message.text === 'string';
    const text = isText ? ev.message!.text!.trim() : '';
    const recent = state.recent?.day === day ? state.recent.hashes : [];
    const h = isText ? textHash(text) : '';
    const c: SupportClassification = isText ? classifySupportMessage(text, recent.filter(x => x === h).length) : { kind: 'media', flags: [] };

    // a picture or sticker while a person is already talking gets no reply (routeFor: silent); otherwise one hand-off note
    let route = routeFor(c, { handoffActive, manualHits: c.kind === 'how_to' ? findManualSections(text).length : 0 });

    let answer: string | null = null;
    if (route === 'answer') {
        answer = await draftAnswer(text, userHash);
        if (!answer) route = 'handoff';
    }
    const fixed = fixedReplyFor(route, c.kind);
    const outgoing = answer ? answer + SUPPORT_TEXTS.answerFooter : fixed;

    let replied: SupportLogEntry['replied'] = 'none';
    if (mode === 'on' && outgoing && ev.replyToken) {
        const ok = await lineReply(ev.replyToken, [{ type: 'text', text: outgoing.slice(0, 4900) }], supportLineToken());
        if (ok) replied = answer ? 'ai' : 'fixed';
    }

    const entry: SupportLogEntry = {
        day, at: new Date(ev.timestamp ?? now).toISOString(), user: userHash,
        kind: c.kind, route, flags: c.flags, snippet: isText ? redactSnippet(text) : `[${ev.message?.type ?? 'ข้อความ'}]`, replied,
        ...(mode === 'shadow' && outgoing ? { draft: redactSnippet(outgoing, 300) } : {}),
    };
    await db.collection(LOG_COLLECTION).add(entry);

    const nextState: UserState = {
        ...(route === 'handoff' ? { handoff_until: now + SUPPORT_HANDOFF_QUIET_MS } : state.handoff_until ? { handoff_until: state.handoff_until } : {}),
        ...(isText ? { recent: { day, hashes: [...recent, h].slice(-10) } } : state.recent ? { recent: state.recent } : {}),
    };
    await userRef.set(nextState);
    return { route, replied, logged: true };
}
