/**
 * LINE webhook for HorCare's own service Official Account (ฝ่ายบริการ): dorm owners asking HorCare about the system.
 *
 * Separate from the tenant, team, market and POS OAs: its own channel secret (LINE_SUPPORT_CHANNEL_SECRET) and access
 * token (LINE_SUPPORT_ACCESS_TOKEN). Each event goes to api/_support-bot.ts, which does nothing unless SUPPORT_BOT_MODE is
 * shadow or on. LINE only needs a fast 200; a failed event is logged and never retried by us.
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { verifyLineSignature } from './_line.js';
import { handleSupportEvent } from './_support-bot.js';

export const config = {
    api: { bodyParser: false },   // the signature is computed over the raw body
    maxDuration: 30,
};

async function getRawBody(req: VercelRequest): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    return Buffer.concat(chunks);
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
    if (req.method !== 'POST') { res.status(405).send('Method not allowed'); return; }
    const secret = process.env.LINE_SUPPORT_CHANNEL_SECRET;
    if (!secret) { res.status(503).send('Support OA not configured'); return; }

    const raw = await getRawBody(req);
    const signature = req.headers['x-line-signature'];
    if (!verifyLineSignature(raw, secret, typeof signature === 'string' ? signature : '')) { res.status(401).send('Invalid signature'); return; }

    let events: unknown[] = [];
    try { events = (JSON.parse(raw.toString('utf8')) as { events?: unknown[] }).events ?? []; }
    catch { res.status(400).send('Bad JSON'); return; }

    for (const ev of events) {
        await handleSupportEvent(ev as Parameters<typeof handleSupportEvent>[0])
            .catch(err => console.error('[support-webhook] event failed:', (err as Error).message));
    }
    res.status(200).send('OK');
}
