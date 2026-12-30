import { describe, expect, it } from 'vitest';
import { linkCard, menuFor, parseStaffCommand, quickLabels, staffHelpText, staffMenuName } from './staffBot';

describe('parseStaffCommand', () => {
    it('reads every word a rich-menu button sends', () => {
        expect(parseStaffCommand('งานของฉัน')).toBe('jobs');
        expect(parseStaffCommand('ส่งงาน')).toBe('submit');
        expect(parseStaffCommand('จดมิเตอร์')).toBe('meter');
        expect(parseStaffCommand('ลงทะเบียน')).toBe('register');
        expect(parseStaffCommand('คู่มือ')).toBe('guide');
        expect(parseStaffCommand(' ช่วยเหลือ ')).toBe('help');
        expect(parseStaffCommand('งานทั้งหมด')).toBe('all_jobs');
        expect(parseStaffCommand('ทีมงาน')).toBe('team');
    });

    it('leaves codes, names and registration answers alone', () => {
        for (const t of ['HCR-ABCDEFGH', 'HCS-ABCDEFGH', 'สมชาย ใจดี', '0812345678', 'ช่าง', 'แม่บ้าน', 'ใช่', '#ยอด', '']) {
            expect(parseStaffCommand(t)).toBeNull();
        }
    });
});

describe('menuFor', () => {
    it('gives the registration menu to anyone not linked', () => {
        expect(menuFor({ admin: false, roles: [] })).toBe('register');
    });
    it('gives everyone on the team the same menu, whatever their label', () => {
        expect(menuFor({ admin: false, roles: ['technician'] })).toBe('staff');
        expect(menuFor({ admin: false, roles: ['housekeeping'] })).toBe('staff');
        expect(menuFor({ admin: false, roles: ['technician', 'housekeeping'] })).toBe('staff');
    });
    it('gives a linked HorCare account the admin menu', () => {
        expect(menuFor({ admin: true, roles: [] })).toBe('admin');
        expect(menuFor({ admin: true, roles: ['technician'] })).toBe('admin');
    });
    it('names menus the way the setup script creates them, so a menu already on the OA keeps working', () => {
        expect(staffMenuName('staff')).toBe('horcare-staff-housekeeping');
        expect(staffMenuName('register')).toBe('horcare-staff-register');
        expect(staffMenuName('admin')).toBe('horcare-staff-admin');
    });
});

describe('wording', () => {
    it('offers only what each menu holds, and never the owner figures', () => {
        expect(quickLabels('register')).not.toContain('จดมิเตอร์');
        expect(quickLabels('staff')).toEqual(['งานของฉัน', 'ส่งงาน', 'จดมิเตอร์']);
        for (const menu of ['register', 'staff', 'admin'] as const) {
            expect(quickLabels(menu).some(l => l.startsWith('#'))).toBe(false);
        }
    });
    it('tells everyone on the team about meters', () => {
        expect(staffHelpText({ name: 'สมศักดิ์' })).toContain('จดมิเตอร์');
    });
    it('builds a card LINE accepts: a short button label and the link as fallback text', () => {
        const card = linkCard('งาน', 'รายละเอียด', 'ป้ายปุ่มที่ยาวเกินยี่สิบตัวอักษรแน่นอน', 'https://app.example/?sp=abc');
        expect(card.contents.footer.contents[0].action.label.length).toBeLessThanOrEqual(20);
        expect(card.altText).toContain('https://app.example/?sp=abc');
    });
});
