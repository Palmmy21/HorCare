/**
 * /api/support-digest — Vercel Cron, once a day: the service OA report for the owner, then cleanup.
 *
 *  1. Reads yesterday's support_chat_log (Bangkok day) and builds the summary (src/shared/supportBot.ts).
 *  2. Pushes it to SUPPORT_REPORT_LINE_USER_ID (the owner's own LINE id on the service OA) when set — one push a day.
 *  3. Deletes log entries older than SUPPORT_LOG_RETENTION_DAYS (the days just past the limit, so a missed run catches up).
 *
 * Protected by CRON_SECRET and fails closed without it. Returns the report text too, so a scheduled check can read it.
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { db } from './_firebase.js';
import { linePush } from './_line.js';
import { LOG_COLLECTION, supportBotMode, supportLineToken } from './_support-bot.js';
import { bangkokDay, buildSupportDigest, SUPPORT_LOG_RETENTION_DAYS, type SupportLogEntry } from '../src/shared/supportBot.js';

const CATCH_UP_DAYS = 7;

export async function pruneSupportLog(now: number): Promise<number> {
    let deleted = 0;
    for (let d = SUPPORT_LOG_RETENTION_DAYS + 1; d <= SUPPORT_LOG_RETENTION_DAYS + CATCH_UP_DAYS; d++) {
        const snap = await db.collection(LOG_COLLECTION).where('day', '==', bangkokDay(now, -d)).get();
        if (snap.empty) continue;
        const batch = db.batch();
        snap.docs.forEach(doc => batch.delete(doc.ref));
        await batch.commit();
        deleted += snap.docs.length;
    }
    return deleted;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
    const secret = process.env.CRON_SECRET;
    if (!secret || req.headers['authorization'] !== `Bearer ${secret}`) { res.status(401).send('Unauthorized'); return; }

    const now = Date.now();
    const day = bangkokDay(now, -1);
    const snap = await db.collection(LOG_COLLECTION).where('day', '==', day).get();
    const entries = snap.docs.map(d => d.data() as SupportLogEntry);
    const report = buildSupportDigest(day, entries, supportBotMode() === 'shadow');

    let pushed = false;
    const to = process.env.SUPPORT_REPORT_LINE_USER_ID;
    if (to && entries.length > 0) {
        await linePush(to, [{ type: 'text', text: report }], supportLineToken())
            .then(() => { pushed = true; })
            .catch(err => console.error('[support-digest] push failed:', (err as Error).message));
    }
    const pruned = await pruneSupportLog(now);
    res.status(200).json({ day, messages: entries.length, pushed, pruned, report });
}
