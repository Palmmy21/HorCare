/**
 * Where a rich-menu button goes, for the person who tapped it (src/shared/menuOpen.ts).
 *
 * The same answers as the chat: the team-OA webhook (line-staff-webhook.ts) and the POS webhook (line-pos-webhook.ts)
 * turn a typed word into these answers too, so a button and a typed word always lead to the same place. Every link is
 * made for this person at this moment (a portal token, a single-use POS sign-in), and who they are is re-read each time,
 * so unlinking or switching someone off takes effect at once.
 */
import { appBaseUrl } from './_app-url.js';
import { issuePortalLink } from './_staff-portal.js';
import { staffIdentity, syncStaffMenu, type LineIdentity } from './_staff-menu.js';
import { staffHelp } from './_staff-registration.js';
import { issuePosSession, posBindingOf, posClosedToday, posDaySummaries } from './_pos.js';
import { getTenantLink } from './_line-inbox.js';
import { latestAnnouncementsText } from './_announcements.js';
import {
    ADMIN_ONLY, METER_HOUSEKEEPING_ONLY, NOT_LINKED, REGISTER_HELP, type StaffCommand, type StaffMenu,
} from '../src/shared/staffBot.js';
import { POS_HELP, POS_NOT_LINKED, formatPosDay } from '../src/shared/posCare.js';
import { notRegisteredText } from '../src/shared/tenantBot.js';
import type { MenuOpenResult, MenuTarget } from '../src/shared/menuOpen.js';

// ── HorCare Maintenance ──────────────────────────────────────────────────────

/** A page to open (the chat shows it as one sentence and one big button), or a short answer with reply buttons. */
export type StaffAnswer =
    | { kind: 'card'; title: string; body: string; label: string; url: string }
    | { kind: 'say'; text: string; menu: StaffMenu | null };

export type PageCommand = Exclude<StaffCommand, 'help' | 'guide' | 'register'>;

/** The answer to a team-OA button, by who is asking. */
export async function staffAnswer(cmd: PageCommand, lineUserId: string, who: LineIdentity): Promise<StaffAnswer> {
    const app = appBaseUrl();
    const isHousekeeper = who.staff.some(s => s.staff.role === 'housekeeping');
    const say = (text: string, withMenu = true): StaffAnswer => ({ kind: 'say', text, menu: withMenu ? who.menu : null });

    if (cmd === 'all_jobs' || cmd === 'team') {
        if (!who.admin) return say(who.staff.length > 0 ? ADMIN_ONLY : NOT_LINKED);
        return cmd === 'team'
            ? { kind: 'card', title: '👥 ทีมงาน', body: 'อนุมัติช่างและแม่บ้านที่ลงทะเบียน ดู QR ลงทะเบียน และรายชื่อทีมงาน', label: 'เปิดหน้าทีมงาน', url: `${app}/?view=operations&tab=team` }
            : { kind: 'card', title: '📋 งานทั้งหมด', body: 'ใบงานซ่อมและงานทำความสะอาดของทุกคน มอบหมายงานและตรวจรับงาน', label: 'เปิดหน้างาน', url: `${app}/?view=operations` };
    }

    if (cmd === 'meter') {
        if (who.admin) return { kind: 'card', title: '🔢 จดมิเตอร์', body: 'เปิดหน้าจดมิเตอร์น้ำ-ไฟในแอป HorCare', label: 'เปิดหน้าจดมิเตอร์', url: `${app}/?view=recording` };
        if (who.staff.length === 0) return say(NOT_LINKED);
        if (!isHousekeeper) return say(METER_HOUSEKEEPING_ONLY);
        // the staff portal signs the housekeeper in, and asks which place first when they work at more than one
        const url = await issuePortalLink(lineUserId);
        return url
            ? { kind: 'card', title: '🔢 จดมิเตอร์', body: 'กดปุ่มด้านล่าง เลือกห้อง แล้วพิมพ์เลขมิเตอร์หรือถ่ายรูปมิเตอร์', label: 'เปิดหน้าจดมิเตอร์', url: `${url}&go=meter` }
            : say(NOT_LINKED, false);
    }

    // jobs | submit
    if (who.staff.length === 0) {
        return who.admin
            ? { kind: 'card', title: '📋 งานทั้งหมด', body: 'ใบงานซ่อมและงานทำความสะอาดของทุกคน', label: 'เปิดหน้างาน', url: `${app}/?view=operations` }
            : say(NOT_LINKED);
    }
    const url = await issuePortalLink(lineUserId);
    if (!url) return say(NOT_LINKED, false);
    return cmd === 'submit'
        ? { kind: 'card', title: '📷 ส่งงาน', body: 'กดปุ่มด้านล่าง ถ่ายรูปงาน แล้วกด "งานเสร็จแล้ว"', label: 'เปิดงานถัดไป', url: `${url}&go=next` }
        : { kind: 'card', title: '📋 งานของฉัน', body: 'งานทั้งหมดที่คุณได้รับ กดที่งานเพื่อดูรายละเอียด', label: 'เปิดงานของฉัน', url };
}

export const staffGuideUrl = () => `${appBaseUrl()}/?guide=staff`;

/** The words of the chat's text replies (the page shows them without the chat's reply buttons). */
const textOf = (messages: object[]): string =>
    messages.map(m => (m as { type?: string; text?: string }).type === 'text' ? (m as { text?: string }).text ?? '' : '').filter(Boolean).join('\n\n');

const pageTitle = (text: string): string =>
    text === NOT_LINKED ? 'ยังไม่ได้ลงทะเบียน' : 'เปิดเมนูนี้ไม่ได้';

// ── the page's answer, for any button ────────────────────────────────────────

export async function menuOpen(target: MenuTarget, lineUserId: string): Promise<MenuOpenResult> {
    switch (target) {
        case 'jobs': case 'submit': case 'meter': case 'all_jobs': case 'team': case 'help': case 'register': {
            const who = await staffIdentity(lineUserId);
            // a button opens no chat, so the webhook never sees it: keep the person on the menu for their job from here
            // (after a menu reinstall, or once a manager approved them, they would otherwise stay on the old one)
            await syncStaffMenu(lineUserId, who);
            if (target === 'help') return { kind: 'text', title: 'วิธีใช้', text: textOf(await staffHelp(lineUserId)) };
            if (target === 'register') {
                // already linked: nothing to register, show what they can do (as the chat does)
                return who.menu === 'register'
                    ? { kind: 'text', title: 'ลงทะเบียน', text: REGISTER_HELP }
                    : { kind: 'text', title: 'ลงทะเบียนแล้ว', text: textOf(await staffHelp(lineUserId)) };
            }
            const a = await staffAnswer(target, lineUserId, who);
            return a.kind === 'card' ? { kind: 'url', url: a.url } : { kind: 'text', title: pageTitle(a.text), text: a.text };
        }
        case 'guide':
            return { kind: 'url', url: staffGuideUrl() };

        case 'pos_open': case 'pos_close': case 'pos_today': case 'pos_closed': case 'pos_help': {
            const linked = await posBindingOf(lineUserId);
            if (!linked) return { kind: 'text', title: 'ยังไม่ได้เชื่อม LINE', text: POS_NOT_LINKED };
            if (target === 'pos_open' || target === 'pos_close') return { kind: 'url', url: await issuePosSession(linked.binding, target === 'pos_close' ? 'close' : undefined) };
            if (target === 'pos_today') {
                const days = await posDaySummaries(linked.places);
                return { kind: 'text', title: 'ยอดวันนี้', text: days.slice(0, 5).map(formatPosDay).join('\n\n') || 'ยังไม่มีข้อมูลวันนี้' };
            }
            if (target === 'pos_closed') return { kind: 'text', title: 'ร้านหยุดวันนี้', text: await posClosedToday(linked.places) };
            return { kind: 'text', title: 'วิธีใช้', text: `${POS_HELP}\n\nเชื่อมกับ: ${linked.places.map(p => p.name).join(', ')}` };
        }

        case 'portal':
            return { kind: 'portal' };
        case 'news': {
            const link = await getTenantLink(lineUserId);
            if (!link) return { kind: 'text', title: 'ยังไม่ได้ลงทะเบียน', text: notRegisteredText(false) };
            const msg = await latestAnnouncementsText(link).catch(() => null);
            return { kind: 'text', title: 'ประกาศ', text: msg ?? 'ตอนนี้ยังไม่มีประกาศค่ะ' };
        }
    }
}
