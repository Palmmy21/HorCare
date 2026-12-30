// Empty rooms on the billing screen: their usage shows, no money does, and a bill left on one is pointed out.
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../../firebase/config', () => ({ default: {}, db: {}, auth: {}, storage: {} }));
vi.mock('../../hooks/useBankAccounts', () => ({ useBankAccounts: () => ({ activeAccounts: [] }) }));
vi.mock('../../hooks/useTenantProfiles', () => ({ useTenantProfile: () => ({ profile: null }) }));
vi.mock('../../hooks/useRoomOccupancy', () => ({ useRoomOccupancy: () => ({ byRoom: {} }) }));
vi.mock('../../hooks/useMonthTenancy', () => ({
    useMonthTenancy: (_o: string, _b: string, _m: string, on: boolean) => ({
        status: on ? 'ready' : 'off', keepsTenants: true, reload: () => undefined,
        rooms: { '101': { state: 'tenant', why: 'tenant' }, '102': { state: 'none', why: 'none' }, '103': { state: 'none', why: 'none' }, '104': { state: 'tenant', why: 'tenant' } },
    }),
}));

import Summary from './Summary';
import { readingDoc } from '../../shared/meterReading';
import { monthStatsOf } from '../../shared/wings';
import type { DormConfig, MonthlyBill, Room } from '../../types';

const M = '2026-12';
const room = (id: string): Room => ({ id, room_number: id, room_type: 'dormitory', current_meter_elec: 0, current_meter_water: 0, is_active: true, rent_amount: 3000, rent_type: 'monthly' });
const reading = (id: string) => readingDoc(room(id), M, { prevElec: 0, currElec: 7, prevWater: 0, currWater: 1 }, '2026-12-28T00:00:00Z');
const bill = (id: string, over: Partial<MonthlyBill> = {}): MonthlyBill => ({ ...reading(id), is_saved: true, elec_bill: 56, water_bill: 18, room_rent: 3000, total_bill: 3074, ...over });
const rooms = ['101', '102', '103', '104'].map(room);
const html = (bills: MonthlyBill[], readings: MonthlyBill[], over: object = {}) => renderToStaticMarkup(
    <Summary bills={bills} readings={readings} rooms={rooms} currentMonth={M} uid="o1" buildingId="b1" canClearBills onRecordRoom={() => undefined}
        config={{ building_type: 'dormitory', electricity_rate: 8, water_config: { type: 'normal', unit_rate: 18 }, room_rent: 3000, dorm_code: 'ABC', ...over } as DormConfig}
        stats={monthStatsOf(rooms, [...bills, ...readings], M)} onCloseMonth={() => undefined} onUnlockMonth={() => undefined} />,
);

describe('Summary with empty rooms', () => {
    it('the total counts billed rooms only, and the empty room shows its usage without rent', () => {
        const h = html([bill('101')], [reading('103'), reading('104')]);
        expect(h).toContain('ยอดนี้นับเฉพาะห้องที่ออกบิล 1 ห้อง · ห้องว่างจดมิเตอร์แล้ว 2 ห้อง ไม่นับในยอด');
        expect(h).toContain('จดมิเตอร์แล้ว ไม่คิดเงิน');
        expect(h).toMatch(/ยังจดไม่ครบ \(3\/4/);
        expect(h).not.toContain('ไม่พบผู้เช่าเดือนนี้');
        // 104 was read as empty and has a tenant on file now
        expect(h).toContain('จดเลขไว้ตอนห้องว่าง ตอนนี้มีผู้เช่าแล้ว');
        expect(h).toContain('ไปออกบิล');
    });

    it('points out bills on rooms with no tenant, never a paid one or one with a slip waiting', () => {
        expect(html([bill('101'), bill('102')], [])).toContain('1 ห้องมีบิล แต่ไม่พบผู้เช่าเดือนนี้');
        expect(html([bill('102', { payment_status: 'paid' }), bill('103', { payment_status: 'pending' })], [])).not.toContain('ไม่พบผู้เช่าเดือนนี้');
        expect(html([bill('102', { is_locked: true })], [])).not.toContain('ไม่พบผู้เช่าเดือนนี้');
    });

    it('a market is left alone', () => {
        expect(html([bill('102')], [], { building_type: 'market' })).not.toContain('ไม่พบผู้เช่าเดือนนี้');
    });
});
