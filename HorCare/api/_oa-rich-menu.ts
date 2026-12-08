/**
 * The HorCare rich menu on a team's OWN LINE OA (api/_line-oa.ts). A rich menu belongs to one OA, so connecting a team's
 * OA gives its tenants no menu until one is made there with that OA's token — this does it from a button in Settings.
 *
 * Same layout and picture as the shared OAs (scripts/setup-oa-rich-menus.mjs, pictures copied to public/line/):
 *   tenant   บิล · ส่งสลิป · พอร์ทัล / ประกาศ · แจ้งซ่อม · ช่วยเหลือ
 *   market   บิล · ส่งสลิป · แจ้งหยุด / ประกาศ · พอร์ทัล · ช่วยเหลือ
 * Every button sends a word the tenant bot understands (src/shared/tenantBot.ts), which the team webhook runs too.
 *
 * LINE's API only sees menus made through the API: a menu drawn in LINE Official Account Manager is invisible here, and
 * one set through the API is shown INSTEAD of it. So installing asks first (in the app), and removing hands the OA back
 * to whatever was set in OA Manager.
 */
import { appBaseUrl } from './_app-url.js';

export type OaMenuKind = 'tenant' | 'market';
export const isOaMenuKind = (v: unknown): v is OaMenuKind => v === 'tenant' || v === 'market';

const W = 2500, H = 1686, HALF = H / 2;
const col = (c: number) => Math.round((c * W) / 3);
const area = (c: number, row: number, label: string, text: string) => ({
    bounds: { x: col(c), y: row * HALF, width: col(c + 1) - col(c), height: HALF },
    action: { type: 'message', label, text },
});

/** The menus' names start with this, so HorCare's own (and only those) are found and replaced. */
export const MENU_PREFIX = 'horcare-team-';

const LAYOUT: Record<OaMenuKind, { chatBarText: string; buttons: [string, string][] }> = {
    tenant: {
        chatBarText: 'เมนูผู้เช่า',
        buttons: [['บิล', 'บิล'], ['ส่งสลิป', 'ส่งสลิป'], ['พอร์ทัล', 'พอร์ทัล'], ['ประกาศ', 'ประกาศ'], ['แจ้งซ่อม', 'แจ้งซ่อม'], ['ช่วยเหลือ', 'ขอความช่วยเหลือ']],
    },
    market: {
        chatBarText: 'เมนูผู้ค้า',
        buttons: [['บิล', 'บิล'], ['ส่งสลิป', 'ส่งสลิป'], ['แจ้งหยุด', 'แจ้งหยุด'], ['ประกาศ', 'ประกาศ'], ['พอร์ทัล', 'พอร์ทัล'], ['ช่วยเหลือ', 'ขอความช่วยเหลือ']],
    },
};

export function oaMenuPayload(kind: OaMenuKind) {
    const l = LAYOUT[kind];
    return {
        size: { width: W, height: H }, selected: true, name: `${MENU_PREFIX}${kind}`, chatBarText: l.chatBarText,
        areas: l.buttons.map(([label, text], i) => area(i % 3, Math.floor(i / 3), label, text)),
    };
}

export const oaMenuImageUrl = (kind: OaMenuKind) => `${appBaseUrl()}/line/oa-${kind}.png`;

const BOT = 'https://api.line.me/v2/bot';
const DATA = 'https://api-data.line.me/v2/bot';

export interface OaMenuState {
    /** 'horcare' = HorCare's menu is the default; 'other' = another API-made menu is; 'none' = no API default (OA Manager's own menu, if any, shows) */
    menu: 'horcare' | 'other' | 'none' | null;
    kind?: OaMenuKind | null;
}

async function lineJson<T>(token: string, method: string, url: string, body?: unknown): Promise<{ ok: boolean; status: number; data: T | null }> {
    const r = await fetch(url, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(8000),
    });
    const text = await r.text().catch(() => '');
    let data: T | null = null;
    try { data = text ? JSON.parse(text) as T : null; } catch { /* not json */ }
    return { ok: r.ok, status: r.status, data };
}

async function horcareMenus(token: string): Promise<{ richMenuId: string; name: string }[]> {
    const r = await lineJson<{ richmenus?: { richMenuId: string; name: string }[] }>(token, 'GET', `${BOT}/richmenu/list`);
    return (r.data?.richmenus ?? []).filter(m => m.name?.startsWith(MENU_PREFIX));
}

/** Which menu the OA shows to everyone right now, as far as the API can tell. null = LINE could not be asked. */
export async function oaMenuState(token: string): Promise<OaMenuState> {
    try {
        const def = await lineJson<{ richMenuId?: string }>(token, 'GET', `${BOT}/user/all/richmenu`);
        if (def.status === 404) return { menu: 'none' };
        if (!def.ok || !def.data?.richMenuId) return { menu: null };
        const mine = (await horcareMenus(token)).find(m => m.richMenuId === def.data!.richMenuId);
        if (!mine) return { menu: 'other' };
        const kind = mine.name.slice(MENU_PREFIX.length);
        return { menu: 'horcare', kind: isOaMenuKind(kind) ? kind : null };
    } catch {
        return { menu: null };
    }
}

export class OaMenuError extends Error {
    constructor(public code: 'menu_invalid' | 'menu_image' | 'menu_failed', public status?: number) { super(code); }
}

/**
 * Make HorCare's menu the OA's default: create it, upload its picture, set it for everyone, then delete HorCare's older
 * copies (never anyone else's menus). A half-made menu is deleted again, so a failure leaves the OA as it was.
 */
export async function installOaMenu(token: string, kind: OaMenuKind, fetchImage: (url: string) => Promise<Response> = u => fetch(u)): Promise<string> {
    const payload = oaMenuPayload(kind);
    const valid = await lineJson(token, 'POST', `${BOT}/richmenu/validate`, payload);
    if (!valid.ok) throw new OaMenuError('menu_invalid', valid.status);

    const img = await fetchImage(oaMenuImageUrl(kind)).catch(() => null);
    const bytes = img?.ok ? Buffer.from(await img.arrayBuffer()) : null;
    if (!bytes || bytes.length < 1000 || bytes.length > 1024 * 1024) throw new OaMenuError('menu_image');

    const before = await horcareMenus(token);
    const made = await lineJson<{ richMenuId?: string }>(token, 'POST', `${BOT}/richmenu`, payload);
    const id = made.data?.richMenuId;
    if (!made.ok || !id) throw new OaMenuError('menu_failed', made.status);
    const drop = () => lineJson(token, 'DELETE', `${BOT}/richmenu/${id}`).catch(() => undefined);

    const up = await fetch(`${DATA}/richmenu/${id}/content`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/png' }, body: bytes, signal: AbortSignal.timeout(15000),
    }).catch(() => null);
    if (!up?.ok) { await drop(); throw new OaMenuError('menu_failed', up?.status); }

    const set = await lineJson(token, 'POST', `${BOT}/user/all/richmenu/${id}`);
    if (!set.ok) { await drop(); throw new OaMenuError('menu_failed', set.status); }

    await Promise.all(before.filter(m => m.richMenuId !== id).map(m => lineJson(token, 'DELETE', `${BOT}/richmenu/${m.richMenuId}`).catch(() => undefined)));
    return id;
}

/** Take HorCare's menu off the OA: the default is cleared only if it is HorCare's, and HorCare's menus are deleted. */
export async function removeOaMenu(token: string): Promise<void> {
    const state = await oaMenuState(token);
    if (state.menu === 'horcare') await lineJson(token, 'DELETE', `${BOT}/user/all/richmenu`);
    await Promise.all((await horcareMenus(token)).map(m => lineJson(token, 'DELETE', `${BOT}/richmenu/${m.richMenuId}`).catch(() => undefined)));
}
