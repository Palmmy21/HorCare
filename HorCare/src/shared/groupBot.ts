// The HorCare bot in a LINE group of the people who run a property (owner, admins, technicians, housekeepers), on the
// team OA "HorCare Staff". A group is linked to one HorCare account with a one-time HCG- code typed in the group; it then
// hears the alerts the owner picks for it and answers a few exact commands. Everything else said in the group is
// ignored, so the bot never talks over people. Pure: shared by the server and the settings page.
import type { AlertType } from './alerts.js';
import { ALERT_INFO } from './alerts.js';

export const GROUP_LINK_CODE_RE = /^HCG-[A-HJ-NP-Z2-9]{8}$/;
export const isGroupLinkCode = (t: string): boolean => GROUP_LINK_CODE_RE.test(t.trim().toUpperCase());

export type GroupCommand = 'summary' | 'unpaid' | 'vacant' | 'repairs' | 'help';

/** Whole-message matches only: a word inside a sentence ("ยอดวันนี้เท่าไรนะ") is people talking, not a command. */
const WORDS: Record<string, GroupCommand> = {
    'ยอดวันนี้': 'summary', 'ยอด': 'summary', 'สรุปยอด': 'summary', '#ยอด': 'summary', '#สรุป': 'summary',
    'ค้างชำระ': 'unpaid', '#ค้าง': 'unpaid', '#ค้างชำระ': 'unpaid',
    'ห้องว่าง': 'vacant', '#ห้องว่าง': 'vacant', '#ว่าง': 'vacant',
    'งานซ่อม': 'repairs', '#งานซ่อม': 'repairs', '#ซ่อม': 'repairs', '#งาน': 'repairs',
    'คำสั่งบอท': 'help', '#คำสั่ง': 'help', '#ช่วย': 'help', '#help': 'help', '@horcare': 'help',
};

export function parseGroupCommand(text: string): GroupCommand | null {
    const t = text.trim().replace(/\s+/g, ' ').toLowerCase();
    if (t.length > 30) return null;
    return WORDS[t] ?? null;
}

/** What the bot may tell a group. Chat from tenants stays out: it is private, and would flood the group. */
export const GROUP_ALERT_TYPES = [
    'payment', 'maintenance', 'help_request', 'cleaning', 'job_status', 'line_request', 'booking', 'monthly_summary', 'shop_closure', 'walk_in',
] as const satisfies readonly AlertType[];
export type GroupAlertType = (typeof GROUP_ALERT_TYPES)[number];

/** A new group hears these until the owner changes it. */
export const DEFAULT_GROUP_ALERTS: GroupAlertType[] = ['payment', 'maintenance', 'help_request'];

export const groupAlertLabel = (t: GroupAlertType): string => ALERT_INFO[t].label;

export function cleanGroupAlerts(raw: unknown): GroupAlertType[] {
    if (!Array.isArray(raw)) return [];
    return GROUP_ALERT_TYPES.filter(t => raw.includes(t));
}

/** `'*'` = every property of the account; otherwise the chosen ids (at least one). */
export function cleanGroupProperties(raw: unknown): '*' | string[] | null {
    if (raw === '*') return '*';
    if (!Array.isArray(raw)) return null;
    const ids = [...new Set(raw.filter((v): v is string => typeof v === 'string' && /^[\w-]{1,80}$/.test(v)))].slice(0, 50);
    return ids.length ? ids : null;
}

export const groupCovers = (properties: '*' | string[] | undefined, buildingId: string): boolean =>
    properties === '*' || properties === undefined || properties.includes(buildingId);

export const GROUP_HELP =
    'คำสั่งบอท HorCare ในกลุ่ม 📋\n' +
    'พิมพ์คำเดียวเต็มข้อความ:\n\n' +
    'ยอดวันนี้ — สรุปยอดเก็บเงินเดือนนี้ และที่เข้าวันนี้\n' +
    'ค้างชำระ — ห้องที่ยังไม่จ่ายเดือนนี้\n' +
    'ห้องว่าง — ห้องที่ว่างตอนนี้\n' +
    'งานซ่อม — งานแจ้งซ่อมที่ยังไม่เสร็จ\n' +
    'คำสั่งบอท — ดูคำสั่งทั้งหมด\n\n' +
    'แจ้งเตือนที่กลุ่มนี้ได้รับ เลือกได้ในแอป HorCare → ตั้งค่า → การเชื่อมต่อ → บอทในกลุ่ม LINE';

export const GROUP_GREETING =
    'สวัสดีค่ะ บอท HorCare พร้อมช่วยทีมงานในกลุ่มนี้ 🙌\n\n' +
    'ให้เจ้าของที่พักเชื่อมกลุ่มก่อน:\n' +
    '1. เปิดแอป HorCare → ตั้งค่า → การเชื่อมต่อ → "บอทในกลุ่ม LINE"\n' +
    '2. กด "สร้างรหัสเชื่อมกลุ่ม"\n' +
    '3. พิมพ์รหัส HCG-… ในกลุ่มนี้\n\n' +
    'บอทจะตอบเฉพาะคำสั่งและแจ้งเตือนที่เลือกไว้ ไม่ตอบแชทปกติของกลุ่ม';

export const GROUP_NOT_LINKED = 'กลุ่มนี้ยังไม่ได้เชื่อมกับบัญชี HorCare\nเจ้าของที่พักเปิดแอป → ตั้งค่า → การเชื่อมต่อ → "บอทในกลุ่ม LINE" แล้วพิมพ์รหัส HCG-… ในกลุ่มนี้';

export interface RepairFacts { room_number?: string; description?: string; urgency?: string; status?: string; created_at?: string }

export function formatRepairs(name: string, open: RepairFacts[], max = 20): string {
    if (open.length === 0) return `🏢 ${name}\nไม่มีงานแจ้งซ่อมค้าง 🎉`;
    const sorted = [...open].sort((a, b) => (a.urgency === 'urgent' ? 0 : 1) - (b.urgency === 'urgent' ? 0 : 1) || String(a.created_at).localeCompare(String(b.created_at)));
    const lines = sorted.slice(0, max).map(r =>
        `• ${r.room_number ?? '-'} ${(r.description ?? '').replace(/\s+/g, ' ').slice(0, 40)}${r.urgency === 'urgent' ? ' 🔴ด่วน' : ''}${r.status === 'in_progress' ? ' (กำลังซ่อม)' : ''}`);
    return [`🏢 ${name} · งานซ่อมค้าง ${open.length} งาน`, ...lines, ...(open.length > max ? [`…และอีก ${open.length - max} งาน`] : [])].join('\n');
}

/** One alert as the group sees it. */
export function groupAlertText(title: string, body: string, url: string): string {
    return `🔔 ${title}\n${body}\n\n${url}`.slice(0, 4900);
}
