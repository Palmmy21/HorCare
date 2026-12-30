// Rich-menu buttons that open their page at once. A button is a LIFF link (https://liff.line.me/<id>?open=<target>):
// LINE opens HorCare's LIFF page (/portal, TenantGateway), the page proves who tapped with a LINE access token, and the
// server (api/_menu-open.ts) sends back where to go — the same place the chat's answer to that button's word links to,
// made for that person at that moment. No message is sent and nobody waits for the bot.
//
// The old words still work: anyone who types "งานของฉัน" or "จดมิเตอร์" gets the chat answer as before.
// Pure; shared by the API, the LIFF page and the rich-menu scripts.

/** Every button that can open directly, per Official Account. */
export const MENU_TARGETS = [
    // HorCare Maintenance (team OA): technicians, housekeepers, admins
    'jobs', 'submit', 'meter', 'all_jobs', 'team', 'guide', 'help', 'register',
    // HorCare Staff (POS Care)
    'pos_open', 'pos_today', 'pos_closed', 'pos_close', 'pos_help',
    // tenant / vendor OAs: the portal, and the latest notices
    'portal', 'news',
] as const;
export type MenuTarget = typeof MENU_TARGETS[number];

export const isMenuTarget = (v: unknown): v is MenuTarget => typeof v === 'string' && (MENU_TARGETS as readonly string[]).includes(v);

/** The address a rich-menu button opens. */
export const liffOpenUrl = (liffId: string, target: MenuTarget): string =>
    `https://liff.line.me/${liffId}?open=${encodeURIComponent(target)}`;

/**
 * What the LIFF page does after the server answered:
 *   url     go there at once (the staff portal, the meter page, POS Care, the app's work page …)
 *   portal  open the tenant portal the usual way (/api/portal liff), the room picker included
 *   text    nothing to open: show this short answer on the page, with a big button back to the chat
 */
export type MenuOpenResult =
    | { kind: 'url'; url: string }
    | { kind: 'portal' }
    | { kind: 'text'; title: string; text: string };
