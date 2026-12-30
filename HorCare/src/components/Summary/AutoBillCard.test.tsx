import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../../utils/api', () => ({ apiPost: vi.fn() }));
import { AutoBillView, type AutoBillState } from './AutoBillCard';

const html = (state: Partial<AutoBillState>, over: object = {}) => renderToStaticMarkup(
    <AutoBillView state={{ settings: null, last_run: null, today: '2026-12-30', ...state }} due={{ due_day: 5 }} canSendLine onLocked={() => undefined} onSave={async () => undefined} {...over} />,
).replace(/<!-- -->/g, '');
const on = { enabled: true, day: 31, bill_month: 'same' as const, late_rooms: true, starts_on: '2026-12-20' };

describe('ส่งบิลอัตโนมัติ', () => {
    it('is off and asks for nothing until the owner opens it', () => {
        expect(html({})).toContain('ปิดอยู่');
        expect(html({})).not.toContain('<select');
        const form = html({}, { startOpen: true });
        expect(form).toContain('aria-checked="false"');
        expect(form).not.toContain('<select');                          // the rest shows once it is switched on
    });
    it('says when it goes next and what for', () => {
        const h = html({ settings: on }, { startOpen: true });
        expect(h).toContain('ส่งทุกวันสุดท้ายของเดือน');
        expect(h).toContain('31 ธ.ค. 2569');
        expect(h).toContain('ครบกำหนด 5 ม.ค. 2570 (มีเวลาจ่าย 5 วัน)');
        expect(h).not.toContain('auto-bill-warn');
    });
    it('warns when the day is after the due date', () => {
        expect(html({ settings: { ...on, day: 10 } }, { startOpen: true })).toContain('จะครบกำหนดก่อนถึงวันส่ง');
    });
    it('shows the last send day with the rooms to look at, and moves on once today is done', () => {
        const h = html({ settings: { ...on, day: 30 }, last_run: { date: '2026-12-30', month: '2026-12', at: '', completed: true, sent: 30, already: 0, rooms: { no_bill: ['102', '101'] } } });
        expect(h).toContain('ส่งแล้ว 30 ห้อง');
        expect(h).toContain('ยังไม่ได้จดมิเตอร์/ออกบิล: 101, 102');
        expect(h).toContain('30 ม.ค. 2570');
    });
    it('a plan without LINE is said plainly', () => {
        expect(html({ settings: on }, { canSendLine: false })).toContain('จนกว่าจะต่ออายุ');
    });
});
