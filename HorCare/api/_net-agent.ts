/**
 * /api/net-agent — called by a MikroTik router, never by a browser.
 *
 *   GET  X-HorCare-Code: <setup code>      → the install script, with a token of its own (the line the owner pastes)
 *   POST Authorization: Bearer <token>     → a report; answers the wanted state (src/shared/network.ts, wantedState)
 *
 * The answers are always 200 with JSON, because RouterOS only reads the body of a 200. A token that is not known gets 403.
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { db } from './_firebase.js';
import { appBaseUrl } from './_app-url.js';
import { installScript } from './_net-agent-script.js';
import { buildingPath, changeConfig, hashToken, newToken, readConfigDoc, readLive, writeLive, writeUsage, type GatewayDoc, type TokenDoc } from './_net-store.js';
import { effectiveLicense } from '../src/shared/trial.js';
import { isProOrAbove } from '../src/shared/plans.js';
import { IDLE_SECONDS, mergeReport, NOTHING_WANTED, parseReport, rememberDevices, wantedState, WATCHED_SECONDS, type LiveState } from '../src/shared/network.js';

export const config = { maxDuration: 15 };

export const agentUrl = () => `${appBaseUrl()}/api/net-agent`;
const header = (req: VercelRequest, name: string): string => { const v = req.headers[name]; return (Array.isArray(v) ? v[0] : v) ?? ''; };
const TOKEN_RE = /^[0-9a-f]{32,64}$/;

export default async function handler(req: VercelRequest, res: VercelResponse) {
    if (req.method === 'GET') return install(req, res);
    if (req.method === 'POST') return report(req, res);
    return res.status(405).json({ error: 'method_not_allowed' });
}

async function install(req: VercelRequest, res: VercelResponse) {
    const code = header(req, 'x-horcare-code').trim();
    const token = TOKEN_RE.test(code) ? (await db.doc(`net_tokens/${hashToken(code)}`).get()).data() as TokenDoc | undefined : undefined;
    if (!token || token.kind !== 'setup' || (token.expires_at ?? 0) < Date.now()) return res.status(403).json({ error: 'code_expired' });

    // Until it expires the code works again (a first try often stops at the router's own settings); each time makes a
    // new token and the one before it stops working.
    const gwRef = db.doc(`${buildingPath(token.owner_uid, token.building_id)}/net_gateways/${token.gateway_id}`);
    const gw = (await gwRef.get()).data() as GatewayDoc | undefined;
    if (!gw) return res.status(403).json({ error: 'code_expired' });
    const agent = newToken();
    const batch = db.batch();
    if (gw.agent_hash) batch.delete(db.doc(`net_tokens/${gw.agent_hash}`));
    const { owner_uid, building_id, gateway_id } = token;
    batch.set(db.doc(`net_tokens/${hashToken(agent)}`), { owner_uid, building_id, gateway_id, kind: 'agent' } satisfies TokenDoc);
    batch.update(gwRef, { agent_hash: hashToken(agent) });
    await batch.commit();
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).send(installScript(agentUrl(), agent));
}

async function report(req: VercelRequest, res: VercelResponse) {
    const raw = header(req, 'authorization').replace(/^Bearer /, '').trim();
    const token = TOKEN_RE.test(raw) ? (await db.doc(`net_tokens/${hashToken(raw)}`).get()).data() as TokenDoc | undefined : undefined;
    if (!token || token.kind !== 'agent') return res.status(403).json({ error: 'unknown_token' });

    const base = buildingPath(token.owner_uid, token.building_id);
    const id = token.gateway_id;
    const [ownerSnap, buildingSnap, gwSnap, liveSnap, cfgSnap] = await db.getAll(
        db.doc(`users/${token.owner_uid}`), db.doc(base), db.doc(`${base}/net_gateways/${id}`), db.doc(`${base}/net_live/${id}`), db.doc(`${base}/net_config/main`),
    );
    // removed in HorCare (or the property is gone): the script takes itself off the router
    if (!gwSnap.exists || !buildingSnap.exists) return res.status(200).json({ bye: true });
    // The plan ended: nothing is recorded, and nobody stays blocked by a screen the owner can no longer open.
    const owner = ownerSnap.data();
    if (owner?.status === 'banned' || !isProOrAbove(effectiveLicense(owner as Parameters<typeof effectiveLicense>[0]))) {
        return res.status(200).json({ ok: true, i: IDLE_SECONDS, ...NOTHING_WANTED });
    }

    let body: unknown;
    try { body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; } catch { body = null; }
    const parsed = parseReport(body);
    if (!parsed) return res.status(200).json({ error: 'bad_report' });

    const now = Date.now();
    const gw = gwSnap.data() as GatewayDoc;
    const { live, finished } = mergeReport(readLive(liveSnap.data()) as LiveState | null, parsed, now);
    let cfg = readConfigDoc(cfgSnap.data());
    if (rememberDevices(cfg, parsed.devices, now)) cfg = await changeConfig(base, c => rememberDevices(c, parsed.devices, now));
    if (finished) await writeUsage(base, id, finished);
    await writeLive(base, id, live);

    // a restart is handed over once: if the answer is lost, the person asks again rather than the router restarting twice
    const reboot = !!gw.reboot && !gw.reboot.sent_at && now - gw.reboot.at < 10 * 60_000;
    if (reboot) await gwSnap.ref.update({ reboot: { ...gw.reboot, sent_at: now } });

    const watched = (gw.watch_until ?? 0) > now;
    return res.status(200).json({ ok: true, i: watched ? WATCHED_SECONDS : IDLE_SECONDS, ...wantedState(cfg, parsed.devices, now), ...(reboot ? { reboot: true } : {}) });
}
