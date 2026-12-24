// The billing screen says, per room, whether this month's bill went out, and counts what is still missing.
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../../firebase/config', () => ({ default: {}, db: {}, auth: {}, storage: {} }));
vi.mock('../../hooks/useBankAccounts', () => ({ useBankAccounts: () => ({ activeAccounts: [] }) }));
vi.mock('../../hooks/useTenantProfiles', () => ({ useTenantProfile: () => ({ profile: null }) }));
vi.mock('../../hooks/useRoomOccupancy', () => ({ useRoomOccupancy: () => ({ byRoom: {} }) }));

import Summary from './Summary';
import type { DormConfig, MonthlyBill, Room } from '../../types';

const room = (id: string, over: Partial<Room> = {}): Room => ({
    id, room_number: id, room_type: 'dormitory', current_meter_elec: 0, current_meter_water: 0, is_active: true,
    rent_amount: 3000, rent_type: 'monthly', ...over,
});
const bill = (roomId: string, over: Partial<MonthlyBill> = {}): MonthlyBill => ({
    id: `b_${roomId}`, room_id: roomId, room_number: roomId, month: '2026-12', prev_elec: 0, curr_elec: 10, elec_units: 10, elec_bill: 80,
    prev_water: 0, curr_water: 2, water_units: 2, water_bill: 36, water_flat_amount: 0, water_excess_units: 0, water_excess_amount: 0,
    common_fee: 0, room_rent: 3000, total_bill: 3116, is_saved: true, is_locked: false, is_notified: false,
    created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', ...over,
});
const config = { building_type: 'dormitory', electricity_rate: 8, water_config: { type: 'normal', unit_rate: 18 }, room_rent: 3000, dorm_code: 'ABC' } as DormConfig;

const rooms = [
    room('101', { line_user_id: 'U1' }),                      // sent
    room('102', { line_user_id: 'U2' }),                      // not sent yet
    room('103'),                                              // not on LINE
    room('104', { line_user_id: 'U4' }),                      // failed
    room('105', { line_user_id: 'U5' }),                      // changed after sending
    room('106', { line_user_id: 'U6' }),                      // no bill, metered
    room('107', { line_user_id: 'U7', elec_mode: 'flat_rate_tier', water_mode: 'flat_rate_tier' }), // no bill, flat
];
const bills = [
    bill('101', { is_notified: true, line_sent_at: '2026-12-02T02:00:00Z', line_sent_total: 3116 }),
    bill('102'),
    bill('103', { line_send_status: 'not_linked', line_send_attempted_at: '2026-12-02T02:00:00Z' }),
    bill('104', { line_send_status: 'failed', line_send_attempted_at: '2026-12-02T02:00:00Z', line_send_error: 'LINE push 400' }),
    bill('105', { total_bill: 3300, is_notified: false, line_sent_at: '2026-12-02T02:00:00Z', line_sent_total: 3116 }),
];

describe('Summary: who has this month\'s bill', () => {
    const html = renderToStaticMarkup(
        <Summary bills={bills} rooms={rooms} config={config} currentMonth="2026-12" uid="o1" buildingId="b1"
            stats={{ savedCount: 5, totalRooms: 7, totalRevenue: 15964, isAllSaved: false, progress: 71 }}
            onCloseMonth={() => undefined} onUnlockMonth={() => undefined} />,
    );

    it('counts sent out of the rooms due, and what is missing', () => {
        expect(html).toContain('สถานะส่งใบแจ้งหนี้เดือนนี้');
        expect(html).toMatch(/ส่งแล้ว <strong>1<\/strong> จาก 7/);
        expect(html).toMatch(/ยังไม่ได้รับ <strong[^>]*>6<\/strong>/);
    });

    it('labels every room', () => {
        for (const label of ['ส่งบิลแล้ว', 'ยังไม่ได้ส่ง', 'ยังไม่ผูก LINE', 'ส่งไม่สำเร็จ', 'ยอดเปลี่ยนหลังส่ง', 'ยังไม่ออกบิล']) expect(html).toContain(label);
        expect(html).toContain('LINE push 400');
        expect(html).toContain('รอจดมิเตอร์');
        expect(html).toContain('เหมาจ่าย ยังไม่ได้บันทึกบิลที่หน้าจดมิเตอร์');
    });

    it('offers to send only the rooms on LINE still waiting (102, 104, 105)', () => {
        expect(html).toContain('ส่งให้ห้องที่ยังไม่ได้รับ (3)');
        expect(html).toContain('ส่งบิลผ่าน LINE (3 ห้องที่เหลือ)');
    });
});
