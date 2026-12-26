/**
 * Where แอดมินเน็ต keeps its data. Server only: firestore.rules has no entry for these paths, so no browser can read or
 * write them, and the plan check in the API cannot be skipped.
 *
 *   net_tokens/{sha256 of the token}              → which router a token belongs to (the token itself is never stored)
 *   users/{o}/buildings/{b}/net_gateways/{id}     → one connected MikroTik
 *   users/{o}/buildings/{b}/net_live/{id}         → its latest report, today's usage, 24 h of history
 *   users/{o}/buildings/{b}/net_usage/{id}_{day}  → a finished day
 *   users/{o}/buildings/{b}/net_config/main       → known devices, rooms, settings
 *   users/{o}/buildings/{b}/net_wifi/{id}         → Wi-Fi names and passwords for the QR cards
 *
 * Big maps are stored as one JSON string: Firestore would otherwise index every field of every device.
 */
import { createHash, randomBytes } from 'node:crypto';
import { admin, db } from './_firebase.js';
import { emptyNetConfig, type DayUsage, type LiveState, type NetConfig } from '../src/shared/network.js';

export const buildingPath = (ownerUid: string, buildingId: string) => `users/${ownerUid}/buildings/${buildingId}`;
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
export const newToken = () => randomBytes(32).toString('hex');

export interface TokenDoc { owner_uid: string; building_id: string; gateway_id: string; kind: 'setup' | 'agent'; expires_at?: number }
export interface GatewayDoc {
    name: string;
    created_at: number;
    created_by: string;
    setup_hash?: string;
    agent_hash?: string;
    /** someone has the screen open until then: report faster */
    watch_until?: number;
    reboot?: { at: number; sent_at?: number } | null;
}

function parse<T>(raw: unknown, fallback: T): T {
    if (typeof raw !== 'string') return fallback;
    try { return JSON.parse(raw) as T; } catch { return fallback; }
}

export const readConfigDoc = (data: unknown): NetConfig => ({ ...emptyNetConfig(), ...parse<Partial<NetConfig>>((data as { json?: unknown } | undefined)?.json, {}) });

export async function readConfig(base: string): Promise<NetConfig> {
    return readConfigDoc((await db.doc(`${base}/net_config/main`).get()).data());
}

/** Read, change, write in one transaction: the router's report and a person's click never overwrite each other. */
export async function changeConfig(base: string, change: (cfg: NetConfig) => NetConfig | null): Promise<NetConfig> {
    const ref = db.doc(`${base}/net_config/main`);
    return db.runTransaction(async tx => {
        const cfg = readConfigDoc((await tx.get(ref)).data());
        const next = change(cfg);
        if (!next) return cfg;
        tx.set(ref, { json: JSON.stringify(next), updated_at: admin.firestore.FieldValue.serverTimestamp() });
        return next;
    });
}

export const readLive = (data: unknown): LiveState | null => parse<LiveState | null>((data as { json?: unknown } | undefined)?.json, null);
export const writeLive = (base: string, gatewayId: string, live: LiveState) =>
    db.doc(`${base}/net_live/${gatewayId}`).set({ at: live.at, json: JSON.stringify(live) });

export const usageId = (gatewayId: string, day: string) => `${gatewayId}_${day}`;
export const readUsage = (data: unknown): DayUsage | null => parse<DayUsage | null>((data as { json?: unknown } | undefined)?.json, null);
export const writeUsage = (base: string, gatewayId: string, day: DayUsage) =>
    db.doc(`${base}/net_usage/${usageId(gatewayId, day.date)}`).set({ gateway_id: gatewayId, date: day.date, json: JSON.stringify(day) });
