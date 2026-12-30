import type { Fine, MonthlyBill } from '../src/types/index.js';
import * as crypto from 'crypto';
import { AsyncLocalStorage } from 'node:async_hooks';

export function verifyLineSignature(rawBody: Buffer | string, secret: string, signature: string): boolean {
    if (!signature) return false;
    const hmac = crypto.createHmac('sha256', secret);
    hmac.update(rawBody);
    const computed = Buffer.from(hmac.digest('base64'));
    try {
        return crypto.timingSafeEqual(computed, Buffer.from(signature));
    } catch {
        return false;
    }
}

/**
 * Staff (technician / housekeeping) use a separate LINE Official Account from tenants,
 * with its own channel credentials. Pass this as the 	oken of lineReply/linePush.
 */
export const staffLineToken = (): string | undefined => process.env.LINE_STAFF_CHANNEL_ACCESS_TOKEN;

/**
 * Residents talk to one of two Official Accounts: the tenant OA, or the vendor OA for market stalls
 * (LINE_MARKET_CHANNEL_SECRET / LINE_MARKET_CHANNEL_ACCESS_TOKEN, webhook /api/line-market-webhook). The same tenant code
 * serves both: the vendor webhook runs it inside runInLineChannel('market'), so every reply, push and image download
 * made while handling that event uses the vendor OA. Pushes made elsewhere (bills, reminders) pick the OA the room was
 * linked through — rooms remember it in `line_channel` — so rooms linked before the vendor OA existed keep working.
 */
export type LineChannel = 'tenant' | 'market' | `oa:${string}`;
/** A team's own OA (api/_line-oa.ts) brings its credentials with it; the shared OAs read theirs from the environment. */
interface TeamCredentials { token: string; secret: string; ownerUid: string }
const channelStore = new AsyncLocalStorage<{ channel: LineChannel; team?: TeamCredentials }>();
export const currentLineChannel = (): LineChannel => channelStore.getStore()?.channel ?? 'tenant';
export const runInLineChannel = <T>(channel: LineChannel, fn: () => T, team?: TeamCredentials): T => channelStore.run({ channel, team }, fn);
export const currentTeamSecret = (): string | undefined => channelStore.getStore()?.team?.secret;
/** A team's OA may only register that team's rooms: another team's tenant must never be billed through its bot. */
export const channelAllowsOwner = (ownerUid: string): boolean => {
    const team = channelStore.getStore()?.team;
    return !team || team.ownerUid === ownerUid;
};
/** The resident OA's access token: the given channel, else the one this request runs in. */
export const residentLineToken = (channel: LineChannel = currentLineChannel()): string | undefined => {
    if (channel.startsWith('oa:')) return channel === currentLineChannel() ? channelStore.getStore()?.team?.token : undefined;
    return channel === 'market' ? process.env.LINE_MARKET_CHANNEL_ACCESS_TOKEN : process.env.LINE_CHANNEL_ACCESS_TOKEN;
};
/** Like residentLineToken for any channel, from anywhere: a team's token outside its webhook comes from the database. */
export async function resolveLineToken(channel: LineChannel): Promise<string | undefined> {
    const known = residentLineToken(channel);
    if (known || !channel.startsWith('oa:')) return known;
    const { loadTeamOa } = await import('./_line-oa.js');
    return (await loadTeamOa(channel.slice(3)))?.token;
}
/** The OA a room's tenant / vendor linked LINE through (rooms linked before the vendor OA have none: tenant). */
export const roomLineChannel = (room: { line_channel?: unknown } | null | undefined): LineChannel => {
    const c = room?.line_channel;
    return c === 'market' || (typeof c === 'string' && c.startsWith('oa:')) ? c as LineChannel : 'tenant';
};
/** Access token for pushing to a room's tenant / vendor. */
export const roomLineToken = (room: { line_channel?: unknown } | null | undefined): Promise<string | undefined> => resolveLineToken(roomLineChannel(room));

/** 	oken defaults to the tenant OA's access token. */
/**
 * Answer a webhook event. False when LINE did not take it (reply token expired or already used, a malformed message,
 * LINE down) — logged with LINE's reason, so a reply that never arrived is never silent; callers may push instead.
 */
export async function lineReply(replyToken: string, messages: object[], token: string | undefined = residentLineToken()): Promise<boolean> {
    if (!token) { console.error('[line] reply not sent: no channel access token'); return false; }
    try {
        const res = await fetch('https://api.line.me/v2/bot/message/reply', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ replyToken, messages }),
        });
        if (res.ok) return true;
        const detail = await res.text().catch(() => '');
        console.error(`[line] reply rejected ${res.status}: ${detail.slice(0, 300)}`);
        return false;
    } catch (err) {
        console.error('[line] reply failed:', (err as Error).message);
        return false;
    }
}

/**
 * Can the OA message this person? LINE answers the profile lookup only for people who added it as a friend and have not
 * blocked it, so a 404 means bills pushed to them would not arrive. null = could not tell (no token, LINE down):
 * callers must not treat that as a problem with the person.
 */
export async function isLineFriend(lineUserId: string, token: string | undefined = residentLineToken()): Promise<boolean | null> {
    if (!token) return null;
    try {
        const res = await fetch(`https://api.line.me/v2/bot/profile/${encodeURIComponent(lineUserId)}`, { headers: { Authorization: `Bearer ${token}` } });
        if (res.ok) return true;
        return res.status === 404 ? false : null;
    } catch {
        return null;
    }
}

/** Download the binary content of an image/file message the user sent. */
export async function getLineImageContent(messageId: string): Promise<{ buffer: Buffer; contentType: string } | null> {
    const token = residentLineToken();
    if (!token) return null;
    const res = await fetch(`https://api-data.line.me/v2/bot/message/${messageId}/content`, {
        headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') || 'image/jpeg';
    const buffer = Buffer.from(await res.arrayBuffer());
    return { buffer, contentType };
}

export type LineContent =
    | { status: 'ok'; buffer: Buffer; contentType: string }
    | { status: 'too_large'; size: number }
    | { status: 'unavailable' };

/**
 * A file a person sent (video, document, …), refused before it is read into memory when LINE says it is larger than
 * `maxBytes`: a phone video can be hundreds of megabytes. `preview` asks for LINE's small still picture of a video.
 */
export async function getLineContent(messageId: string, maxBytes: number, opts: { preview?: boolean } = {}): Promise<LineContent> {
    const token = residentLineToken();
    if (!token) return { status: 'unavailable' };
    try {
        const res = await fetch(`https://api-data.line.me/v2/bot/message/${messageId}/content${opts.preview ? '/preview' : ''}`, {
            headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) return { status: 'unavailable' };   // also 202: LINE is still preparing a video
        const declared = Number(res.headers.get('content-length') ?? '');
        if (Number.isFinite(declared) && declared > maxBytes) return { status: 'too_large', size: declared };
        const buffer = Buffer.from(await res.arrayBuffer());
        if (buffer.length > maxBytes) return { status: 'too_large', size: buffer.length };
        return { status: 'ok', buffer, contentType: res.headers.get('content-type') || 'application/octet-stream' };
    } catch {
        return { status: 'unavailable' };
    }
}

/** opts.retryKey (a UUID): LINE delivers requests with the same key once in 24 hours and answers 409 to the rest. */
export async function linePush(to: string, messages: object[], token: string | undefined = residentLineToken(), opts: { retryKey?: string } = {}): Promise<void> {
    if (!token) return;

    // ยิงพร้อม retry สั้นๆ เมื่อโดน rate-limit (429) — ตอน 1000 หอบิลจะไม่หายเงียบ.
    // throw เมื่อส่งไม่สำเร็จ เพื่อให้ผู้เรียก (send-line-bills) ไม่ mark is_notified
    // และเจ้าของกดส่งซ้ำได้
    for (let attempt = 0; attempt < 3; attempt++) {
        const res = await fetch('https://api.line.me/v2/bot/message/push', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(opts.retryKey ? { 'X-Line-Retry-Key': opts.retryKey } : {}) },
            body: JSON.stringify({ to, messages }),
            // with a key a send that hangs can be given up and tried again safely
            ...(opts.retryKey ? { signal: AbortSignal.timeout(10_000) } : {}),
        });
        if (res.ok) return;
        if (res.status === 409 && opts.retryKey) return; // this very message was accepted before

        // 429 = rate-limit, 5xx = LINE ขัดข้องชั่วคราว → รอแล้วลองใหม่
        const retryable = res.status === 429 || res.status >= 500;
        if (!retryable || attempt === 2) {
            const detail = await res.text().catch(() => '');
            throw new Error(`LINE push ${res.status}${detail ? `: ${detail.slice(0, 120)}` : ''}`);
        }
        const wait = Number(res.headers.get('retry-after')) * 1000 || 400 * (attempt + 1);
        await new Promise(r => setTimeout(r, wait));
    }
}

/**
 * Give one person their own rich menu, found by its alias (created by scripts/setup-oa-rich-menus.mjs), on the OA this
 * request runs in. Best effort: false when the alias is not set up or LINE says no — the person keeps the default menu.
 */
export async function linkRichMenuAlias(lineUserId: string, alias: string, token: string | undefined = residentLineToken()): Promise<boolean> {
    if (!token) return false;
    try {
        const headers = { Authorization: `Bearer ${token}` };
        const a = await fetch(`https://api.line.me/v2/bot/richmenu/alias/${encodeURIComponent(alias)}`, { headers, signal: AbortSignal.timeout(5000) });
        if (!a.ok) { console.warn(`[line] rich menu alias ${alias} not found (${a.status})`); return false; }
        const { richMenuId } = await a.json() as { richMenuId?: string };
        if (!richMenuId) return false;
        const r = await fetch(`https://api.line.me/v2/bot/user/${encodeURIComponent(lineUserId)}/richmenu/${encodeURIComponent(richMenuId)}`, { method: 'POST', headers, signal: AbortSignal.timeout(5000) });
        if (!r.ok) console.warn(`[line] rich menu link failed ${r.status}`);
        return r.ok;
    } catch (err) {
        console.warn('[line] rich menu link failed:', (err as Error).message);
        return false;
    }
}

/** Back to the OA's default menu (a walk-in who became a regular vendor). Best effort. */
export async function unlinkRichMenu(lineUserId: string, token: string | undefined = residentLineToken()): Promise<boolean> {
    if (!token) return false;
    try {
        const r = await fetch(`https://api.line.me/v2/bot/user/${encodeURIComponent(lineUserId)}/richmenu`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) });
        return r.ok;
    } catch {
        return false;
    }
}

/** รันงาน async เป็นชุดละ `limit` ตัว — กัน fan-out ระเบิดตอนหอใหญ่ */
export async function runPooled<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
    for (let i = 0; i < items.length; i += limit) {
        await Promise.all(items.slice(i, i + limit).map(worker));
    }
}

const THAI_MONTHS = ['', 'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.',
    'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];

/** '2026-06' → 'มิ.ย. 2569' */
export function thaiMonthLabel(month: string): string {
    const [year, mon] = (month || '').split('-');
    if (!year || !mon) return month || '';
    return `${THAI_MONTHS[parseInt(mon)]} ${parseInt(year) + 543}`;
}

import { BillLanguage, t, tBilingual, formatMonthLabel, type TranslationKey } from './_translations.js';
import type { InvoicePay } from './_payment-qr.js';
import { resolveDueDate } from '../src/shared/billDue.js';

interface BillFlexOptions {
    portalUrl?: string;
    lang?: BillLanguage;
    bilingual?: boolean;
    secLang?: BillLanguage;
    /** Where to pay; the QR and the account go inside the invoice instead of in separate messages. */
    pay?: InvoicePay;
    /** The bill's due date ('YYYY-MM-DD') by the property's settings and the room's own; else worked out from the due day. */
    dueDate?: string;
}

/** LINE postback data for "แบ่งจ่าย" on a bill / fine; parsed by parseSplitModePostback. */
export const splitModePostbackData = (kind: 'bill' | 'fine', itemId: string) => `splitmode|${kind}|${itemId}`;

export function parseSplitModePostback(data: string | undefined): { kind: 'bill' | 'fine'; itemId: string } | null {
    const [tag, kind, itemId] = (data ?? '').split('|');
    if (tag !== 'splitmode' || (kind !== 'bill' && kind !== 'fine') || !itemId) return null;
    return { kind, itemId };
}

/** "แบ่งจ่าย" on an invoice: the tenant says the next slip pays only part of it. */
const splitPayButton = (kind: 'bill' | 'fine', itemId: string, label: string) => ({
    type: 'button', style: 'secondary', height: 'sm', margin: 'sm',
    action: { type: 'postback', label: label.slice(0, 40), data: splitModePostbackData(kind, itemId), displayText: label.replace(/^\S+\s/, '') },
});

// Invoice palette — the app's navy / blue on white, one accent per state.
const INK = '#102A43';
const MUTED = '#7B8FA6';
const LINE_C = '#E4EAF1';
const BRAND = '#0A6CC2';
const STATUS: Record<'unpaid' | 'pending' | 'paid', { fg: string; bg: string; key: TranslationKey }> = {
    unpaid: { fg: '#C2410C', bg: '#FFF1E6', key: 'flex_status_unpaid' },
    pending: { fg: '#0A6CC2', bg: '#E8F1FA', key: 'flex_status_pending' },
    paid: { fg: '#15803D', bg: '#E7F5EC', key: 'flex_status_paid' },
};

/** Labels without the emoji the older cards used ("📋 ใบแจ้งค่าบริการ" → "ใบแจ้งค่าบริการ"). */
const plain = (s: string) => s.replace(/^[^\p{L}\p{N}]+/u, '').replace(/[\s\p{Extended_Pictographic}\u{FE0F}]+$/u, '').trim();
/** "฿1,250"; a discount reads "-฿200". */
const baht = (n: number, decimals = false) =>
    `${Number(n) < 0 ? '-' : ''}฿${Math.abs(Number(n) || 0).toLocaleString('th-TH', decimals ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 2 })}`;

/** One line of the invoice: name (+ a small detail line such as the meter readings) and its amount. */
const itemRow = (name: string, amount: number, detail?: string) => ({
    type: 'box', layout: 'horizontal', spacing: 'md',
    contents: [
        {
            type: 'box', layout: 'vertical', flex: 5,
            contents: [
                { type: 'text', text: name, size: 'sm', color: INK, wrap: true },
                ...(detail ? [{ type: 'text', text: detail, size: 'xxs', color: MUTED, wrap: true, margin: 'xs' }] : []),
            ],
        },
        { type: 'text', text: baht(amount), size: 'sm', color: INK, align: 'end', flex: 3, gravity: 'top' },
    ],
});

const reading = (prev: unknown, curr: unknown, units: number, unit: string) =>
    typeof prev === 'number' && typeof curr === 'number'
        ? `${prev.toLocaleString('th-TH')} → ${curr.toLocaleString('th-TH')} · ${units.toLocaleString('th-TH')} ${unit}`
        : `${(units ?? 0).toLocaleString('th-TH')} ${unit}`;

type PayState = 'unpaid' | 'pending' | 'paid';
const payState = (s?: string): PayState => (s === 'paid' ? 'paid' : s === 'pending' ? 'pending' : 'unpaid');

/**
 * The one invoice layout every LINE bill uses (monthly bill, fine): dorm + status, room, the amount and when it is
 * due, every line item, the total, then where to pay with the QR — all in a single bubble.
 */
function invoiceCard(o: {
    lang: BillLanguage;
    L: (key: TranslationKey) => string;
    altText: string;
    dormName: string;
    state: PayState;
    room: string;
    subtitle: string;
    total: number;
    /** e.g. "กำหนดชำระ 5 ต.ค. 2569"; orange while unpaid. */
    when: string;
    items: object[];
    pay?: InvoicePay;
    portalUrl?: string;
    portalLabel: string;
    split?: { kind: 'bill' | 'fine'; id: string };
}): object {
    const st = STATUS[o.state];
    const open = o.state !== 'paid';
    const pay = open ? o.pay : undefined;
    const payBlock = pay ? [{
        type: 'box', layout: 'vertical', margin: 'xl', paddingAll: '16px', cornerRadius: '14px', backgroundColor: '#F4F7FB', spacing: 'xs',
        contents: [
            { type: 'text', text: o.L('flex_pay_to'), size: 'xxs', color: MUTED, align: 'center' },
            ...(pay.qrUrl ? [
                { type: 'image', url: pay.qrUrl, size: '190px', aspectRatio: '1:1', aspectMode: 'fit', margin: 'md', backgroundColor: '#FFFFFF' },
                { type: 'text', text: plain(t('scan_promptpay', o.lang)), size: 'xxs', color: MUTED, align: 'center', margin: 'sm', wrap: true },
            ] : []),
            { type: 'text', text: pay.bank, size: 'sm', weight: 'bold', color: INK, align: 'center', margin: 'md', wrap: true },
            { type: 'text', text: pay.accountName, size: 'xs', color: INK, align: 'center', wrap: true },
            { type: 'text', text: pay.accountNumber, size: 'sm', color: BRAND, weight: 'bold', align: 'center' },
        ],
    }] : [];

    const footerContents: object[] = [
        ...(o.portalUrl ? [{
            type: 'button', style: 'primary', color: BRAND, height: 'sm',
            action: { type: 'uri', label: o.portalLabel.slice(0, 40), uri: o.portalUrl },
        }] : []),
        ...(o.split && open ? [splitPayButton(o.split.kind, o.split.id, t('flex_split_pay', o.lang))] : []),
    ];

    return {
        type: 'flex',
        altText: o.altText,
        contents: {
            type: 'bubble',
            size: 'mega',
            body: {
                type: 'box', layout: 'vertical', paddingAll: '20px',
                contents: [
                    // dorm + status
                    {
                        type: 'box', layout: 'horizontal', alignItems: 'center',
                        contents: [
                            { type: 'text', text: o.dormName || '-', size: 'xs', color: MUTED, flex: 1, wrap: true },
                            {
                                type: 'box', layout: 'vertical', flex: 0, cornerRadius: '20px', backgroundColor: st.bg,
                                paddingStart: '10px', paddingEnd: '10px', paddingTop: '3px', paddingBottom: '3px',
                                contents: [{ type: 'text', text: plain(t(st.key, o.lang)), size: 'xxs', color: st.fg, weight: 'bold' }],
                            },
                        ],
                    },
                    { type: 'text', text: `${o.L('room')} ${o.room}`, size: 'xl', weight: 'bold', color: INK, margin: 'md', wrap: true },
                    { type: 'text', text: o.subtitle, size: 'xs', color: MUTED, wrap: true },

                    // the amount to pay
                    { type: 'text', text: o.L('flex_amount_due'), size: 'xs', color: MUTED, margin: 'xl' },
                    { type: 'text', text: baht(o.total, true), size: '3xl', weight: 'bold', color: open ? INK : STATUS.paid.fg },
                    { type: 'text', text: o.when, size: 'xs', margin: 'xs', color: o.state === 'unpaid' ? STATUS.unpaid.fg : MUTED, wrap: true },

                    { type: 'separator', margin: 'xl', color: LINE_C },
                    { type: 'box', layout: 'vertical', spacing: 'md', margin: 'lg', contents: o.items },
                    { type: 'separator', margin: 'lg', color: LINE_C },
                    {
                        type: 'box', layout: 'horizontal', margin: 'lg',
                        contents: [
                            { type: 'text', text: o.L('total_amount'), size: 'sm', weight: 'bold', color: INK, flex: 5, wrap: true },
                            { type: 'text', text: baht(o.total, true), size: 'sm', weight: 'bold', color: INK, align: 'end', flex: 3 },
                        ],
                    },

                    ...payBlock,
                    ...(open ? [{ type: 'text', text: plain(t('flex_send_slip', o.lang)), size: 'xxs', color: MUTED, align: 'center', wrap: true, margin: 'lg' }] : []),
                ],
            },
            ...(footerContents.length > 0 ? {
                footer: { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '16px', paddingTop: '0px', contents: footerContents },
            } : {}),
        },
    };
}

const labeler = (opts: BillFlexOptions) => {
    const lang: BillLanguage = opts.lang || 'th';
    const bilingual = !!opts.bilingual;
    const sec: BillLanguage = opts.secLang || 'en';
    return { lang, L: (key: TranslationKey) => plain(tBilingual(key, lang, bilingual, sec)) };
};

export function buildBillFlex(
    bill: MonthlyBill,
    dormName: string,
    dueDay: number,
    month: string,
    opts: BillFlexOptions = {}
): object {
    const { lang, L } = labeler(opts);
    const monthFormatted = formatMonthLabel(month, lang);
    // the due date counts from the day the bill was issued; callers that know the property's settings and the room pass it
    const due = opts.dueDate || resolveDueDate(bill, { due_day: dueDay }) || `${month}-01`;
    const total = Number(bill.total_bill) || 0;
    const unit = t('unit_label', lang);
    const serviceTitle = L('flex_service_bill');

    // every charge on the bill, in the order of the printed invoice
    const items: object[] = [];
    if (Number(bill.room_rent) > 0) items.push(itemRow(L('room_rent'), bill.room_rent));
    if (bill.rent_only) { /* rent-only bill: no meter lines */ } else {
    items.push(itemRow(L('electricity'), bill.elec_bill, reading(bill.prev_elec, bill.curr_elec, bill.elec_units, unit)));
    if (Number(bill.water_flat_amount) > 0) {
        items.push(itemRow(L('water_flat'), bill.water_flat_amount, reading(bill.prev_water, bill.curr_water, bill.water_units, unit)));
        if (Number(bill.water_excess_amount) > 0) {
            items.push(itemRow(L('water_excess'), bill.water_excess_amount, `${(bill.water_excess_units ?? 0).toLocaleString('th-TH')} ${unit}`));
        }
    } else {
        items.push(itemRow(L('water'), bill.water_bill, reading(bill.prev_water, bill.curr_water, bill.water_units, unit)));
    }
    }
    const fees = (bill.applied_common_fees ?? []).filter(f => Number(f.amount) > 0);
    if (fees.length) fees.forEach(f => items.push(itemRow(f.name, f.amount)));
    else if (Number(bill.common_fee) > 0) items.push(itemRow(L('common_fee'), bill.common_fee));
    // charges / discounts the owner added to this bill by hand (a discount shows as a negative amount)
    for (const a of bill.adjustments ?? []) if (Number(a.amount)) items.push(itemRow(a.label, a.amount));

    return invoiceCard({
        lang, L,
        altText: `${serviceTitle} ${bill.room_number} (${monthFormatted}) ${baht(total)}`,
        dormName,
        state: payState(bill.payment_status),
        room: bill.room_number,
        subtitle: `${serviceTitle} · ${monthFormatted}`,
        total,
        when: `${L('due_date')} ${Number(due.slice(8, 10))} ${formatMonthLabel(due.slice(0, 7), lang)}`,
        items,
        pay: opts.pay,
        portalUrl: opts.portalUrl,
        portalLabel: L('flex_open_portal'),
        split: bill.id ? { kind: 'bill', id: bill.id } : undefined,
    });
}

/** The receipt card's own words, per language (the rest come from _translations.ts). */
const RECEIPT_TEXT: Record<BillLanguage, {
    done: string; no: string; paid_on: string; method: string; received_in: string; rate: string; save: string; thanks: string;
    methods: Record<'cash' | 'bank_transfer' | 'qr_gateway' | 'other', string>;
}> = {
    th: { done: 'ชำระเงินเรียบร้อย', no: 'เลขที่ใบเสร็จ', paid_on: 'วันที่ชำระ', method: 'ช่องทาง', received_in: 'รับเป็น', rate: 'อัตรา', save: 'บันทึกใบเสร็จรับเงิน', thanks: 'ขอบคุณที่ชำระตรงเวลา',
        methods: { cash: 'เงินสด', bank_transfer: 'โอนเงิน', qr_gateway: 'QR / Payment', other: 'อื่นๆ' } },
    en: { done: 'Payment received', no: 'Receipt no.', paid_on: 'Paid on', method: 'Method', received_in: 'Received as', rate: 'Rate', save: 'Save receipt', thanks: 'Thank you for your payment',
        methods: { cash: 'Cash', bank_transfer: 'Bank transfer', qr_gateway: 'QR / Payment', other: 'Other' } },
    my: { done: 'ငွေပေးချေပြီးပါပြီ', no: 'ဖြတ်ပိုင်းအမှတ်', paid_on: 'ပေးချေသည့်ရက်', method: 'နည်းလမ်း', received_in: 'လက်ခံငွေ', rate: 'နှုန်း', save: 'ဖြတ်ပိုင်း သိမ်းရန်', thanks: 'ကျေးဇူးတင်ပါသည်',
        methods: { cash: 'ငွေသား', bank_transfer: 'ဘဏ်လွှဲ', qr_gateway: 'QR', other: 'အခြား' } },
    zh: { done: '付款成功', no: '收据编号', paid_on: '付款日期', method: '付款方式', received_in: '实收', rate: '汇率', save: '保存收据', thanks: '感谢您的付款',
        methods: { cash: '现金', bank_transfer: '银行转账', qr_gateway: '二维码支付', other: '其他' } },
    lo: { done: 'ຊຳລະເງິນສຳເລັດ', no: 'ເລກທີໃບຮັບເງິນ', paid_on: 'ວັນທີຊຳລະ', method: 'ຊ່ອງທາງ', received_in: 'ຮັບເປັນ', rate: 'ອັດຕາ', save: 'ບັນທຶກໃບຮັບເງິນ', thanks: 'ຂອບໃຈທີ່ຊຳລະ',
        methods: { cash: 'ເງິນສົດ', bank_transfer: 'ໂອນເງິນ', qr_gateway: 'QR', other: 'ອື່ນໆ' } },
    vi: { done: 'Đã thanh toán', no: 'Số biên lai', paid_on: 'Ngày thanh toán', method: 'Hình thức', received_in: 'Nhận bằng', rate: 'Tỷ giá', save: 'Lưu biên lai', thanks: 'Cảm ơn bạn đã thanh toán',
        methods: { cash: 'Tiền mặt', bank_transfer: 'Chuyển khoản', qr_gateway: 'QR', other: 'Khác' } },
};

const PAID = '#15803D';
const PAID_WASH = '#E7F5EC';

/** "USD 132.84" — decimals as the currency is written (no decimals for yen, kip, dong…). */
function foreignAmount(code: string, amount: number): string {
    const noDecimals = ['JPY', 'KRW', 'TWD', 'MMK', 'LAK', 'KHR', 'VND'].includes(code);
    return `${code} ${amount.toLocaleString('en-US', noDecimals ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * ใบเสร็จรับเงิน — sent to the tenant when a payment is confirmed. The same clean card as the bill (white, one accent),
 * in green: "paid" at a glance, the amount, the receipt number, when and how it was paid (and in which currency, at
 * what rate), every line, and a button that opens the A4 receipt to save as a picture or PDF.
 */
export function buildReceiptFlex(
    bill: MonthlyBill,
    dormName: string,
    paidAt: Date,
    opts: { lang?: BillLanguage; bilingual?: boolean; secLang?: BillLanguage; receiptUrl?: string } = {},
): object {
    const { lang, L } = labeler(opts);
    const R = RECEIPT_TEXT[lang] ?? RECEIPT_TEXT.th;
    const monthFormatted = formatMonthLabel(bill.month as string, lang);
    // the day it was paid, Thai time
    const ict = new Date(paidAt.getTime() + 7 * 3600_000);
    const paidDate = `${ict.getUTCDate()} ${formatMonthLabel(`${ict.getUTCFullYear()}-${String(ict.getUTCMonth() + 1).padStart(2, '0')}`, lang)} · ${String(ict.getUTCHours()).padStart(2, '0')}:${String(ict.getUTCMinutes()).padStart(2, '0')}`;
    const received = Number(bill.paid_amount ?? bill.total_bill) || 0;
    const receiptNo = `RCT-${String(bill.month ?? '').replace('-', '')}-${String(bill.room_number ?? '').replace(/\s+/g, '')}`;
    const method = (bill.payment_method ?? (bill.paid_method === 'auto' || bill.slip_image ? 'bank_transfer' : 'other')) as keyof typeof R.methods;
    const fx = bill.paid_currency && bill.paid_currency !== 'THB' && Number(bill.paid_foreign_amount) > 0 && Number(bill.fx_rate) > 0
        ? { code: String(bill.paid_currency), amount: Number(bill.paid_foreign_amount), rate: Number(bill.fx_rate) } : null;
    const unit = t('unit_label', lang);

    const items: object[] = [];
    if (Number(bill.room_rent) > 0) items.push(itemRow(L('room_rent'), bill.room_rent));
    if (!bill.rent_only) {
        items.push(itemRow(L('electricity'), bill.elec_bill, `${(bill.elec_units ?? 0).toLocaleString('th-TH')} ${unit}`));
        if (Number(bill.water_flat_amount) > 0) {
            items.push(itemRow(L('water_flat'), bill.water_flat_amount));
            if (Number(bill.water_excess_amount) > 0) items.push(itemRow(L('water_excess'), bill.water_excess_amount));
        } else {
            items.push(itemRow(L('water'), bill.water_bill, `${(bill.water_units ?? 0).toLocaleString('th-TH')} ${unit}`));
        }
    }
    const fees = (bill.applied_common_fees ?? []).filter(f => Number(f.amount) > 0);
    if (fees.length) fees.forEach(f => items.push(itemRow(f.name, f.amount)));
    else if (Number(bill.common_fee) > 0) items.push(itemRow(L('common_fee'), bill.common_fee));
    for (const a of bill.adjustments ?? []) if (Number(a.amount)) items.push(itemRow(a.label, a.amount));

    /** label | value, small and quiet */
    const info = (label: string, value: string, strong = false) => ({
        type: 'box', layout: 'horizontal', spacing: 'md',
        contents: [
            { type: 'text', text: label, size: 'xs', color: MUTED, flex: 4, wrap: true },
            { type: 'text', text: value, size: 'xs', color: INK, align: 'end', flex: 6, wrap: true, ...(strong ? { weight: 'bold' } : {}) },
        ],
    });

    return {
        type: 'flex',
        altText: `${L('receipt_title')} ${L('room')} ${bill.room_number} · ${monthFormatted} · ${baht(received, true)}`,
        contents: {
            type: 'bubble',
            size: 'mega',
            body: {
                type: 'box', layout: 'vertical', paddingAll: '20px',
                contents: [
                    // dorm + paid pill
                    {
                        type: 'box', layout: 'horizontal', alignItems: 'center',
                        contents: [
                            { type: 'text', text: dormName || '-', size: 'xs', color: MUTED, flex: 1, wrap: true },
                            {
                                type: 'box', layout: 'vertical', flex: 0, cornerRadius: '20px', backgroundColor: PAID_WASH,
                                paddingStart: '10px', paddingEnd: '10px', paddingTop: '3px', paddingBottom: '3px',
                                contents: [{ type: 'text', text: plain(t('flex_status_paid', lang)), size: 'xxs', color: PAID, weight: 'bold' }],
                            },
                        ],
                    },
                    // the check mark and what this is
                    {
                        type: 'box', layout: 'horizontal', alignItems: 'center', spacing: 'md', margin: 'lg',
                        contents: [
                            {
                                type: 'box', layout: 'vertical', flex: 0, width: '40px', height: '40px', cornerRadius: '20px',
                                backgroundColor: PAID, justifyContent: 'center', alignItems: 'center',
                                contents: [{ type: 'text', text: '✓', color: '#FFFFFF', size: 'lg', weight: 'bold', align: 'center' }],
                            },
                            {
                                type: 'box', layout: 'vertical', flex: 1,
                                contents: [
                                    { type: 'text', text: R.done, size: 'md', weight: 'bold', color: INK, wrap: true },
                                    { type: 'text', text: `${L('receipt_title')} · ${L('room')} ${bill.room_number}`, size: 'xs', color: MUTED, wrap: true },
                                ],
                            },
                        ],
                    },
                    // the amount
                    { type: 'text', text: baht(received, true), size: '3xl', weight: 'bold', color: PAID, margin: 'xl' },
                    ...(fx ? [{ type: 'text', text: `${R.received_in} ${foreignAmount(fx.code, fx.amount)}`, size: 'sm', color: INK, margin: 'xs', wrap: true }] : []),
                    { type: 'text', text: monthFormatted, size: 'xs', color: MUTED, margin: 'xs', wrap: true },

                    // receipt details
                    {
                        type: 'box', layout: 'vertical', spacing: 'sm', margin: 'xl', paddingAll: '14px', cornerRadius: '12px', backgroundColor: '#F4F7FB',
                        contents: [
                            info(R.no, receiptNo, true),
                            info(R.paid_on, paidDate),
                            info(R.method, R.methods[method] ?? R.methods.other),
                            ...(fx ? [info(R.rate, `1 ${fx.code} = ${Number(fx.rate.toPrecision(6))} THB`)] : []),
                        ],
                    },

                    { type: 'box', layout: 'vertical', spacing: 'md', margin: 'xl', contents: items },
                    { type: 'separator', margin: 'lg', color: LINE_C },
                    {
                        type: 'box', layout: 'horizontal', margin: 'lg',
                        contents: [
                            { type: 'text', text: L('total_amount'), size: 'sm', weight: 'bold', color: INK, flex: 5, wrap: true },
                            { type: 'text', text: baht(Number(bill.total_bill) || 0, true), size: 'sm', weight: 'bold', color: INK, align: 'end', flex: 3 },
                        ],
                    },
                    { type: 'text', text: R.thanks, size: 'xxs', color: MUTED, align: 'center', wrap: true, margin: 'xl' },
                ],
            },
            ...(opts.receiptUrl ? {
                footer: {
                    type: 'box', layout: 'vertical', paddingAll: '16px', paddingTop: '0px',
                    contents: [{
                        type: 'button', style: 'primary', color: PAID, height: 'sm',
                        action: { type: 'uri', label: R.save.slice(0, 40), uri: opts.receiptUrl },
                    }],
                },
            } : {}),
        },
    };
}

/**
 * แจ้งยอดค่าปรับ
 */
/** '2026-10-03' → '3 ต.ค. 2569' in the room's language (the date stays as written when it cannot be read). */
function dayLabel(date: string | undefined, lang: BillLanguage): string {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date ?? '');
    return m ? `${parseInt(m[3], 10)} ${formatMonthLabel(`${m[1]}-${m[2]}`, lang)}` : date || '-';
}

/** A fine as the same invoice card as a monthly bill: the reason (and note) is its line item. */
export function buildFineFlex(
    fine: Fine,
    dormName: string,
    opts: BillFlexOptions = {}
): object {
    const { lang, L } = labeler(opts);
    const total = Number(fine.amount) || 0;
    const title = L('flex_fine_notice');
    const date = dayLabel(fine.date, lang);
    const reason = fine.reason || title;

    return invoiceCard({
        lang, L,
        altText: `${title} ${fine.room_number} ${baht(total)}`,
        dormName,
        state: payState(fine.status),
        room: String(fine.room_number ?? '-'),
        subtitle: `${title} · ${date}`,
        total,
        when: `${L('flex_fine_date')} ${date}`,
        items: [itemRow(reason, total, fine.note ? `${L('flex_note')}: ${fine.note}` : undefined)],
        pay: opts.pay,
        portalUrl: opts.portalUrl,
        portalLabel: L('flex_open_portal'),
        split: fine.id ? { kind: 'fine', id: fine.id } : undefined,
    });
}
