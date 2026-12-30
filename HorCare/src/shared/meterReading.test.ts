// An empty room's reading: counted as recorded, never as money, and next month starts from it.
import { describe, expect, it } from 'vitest';
import { isBilled, isReadingOnly, isRecorded, readingDoc } from './meterReading';
import { monthStatsOf } from './wings';
import { billedLines, openItems } from './finance';
import { monthFigures } from './ownerCommands';
import { needsSending, billSendState } from './billSendStatus';
import { monthRevenue } from './branchSummary';
import { nextBillPatch } from '../utils/nextBillPatch';
import type { DormConfig, MonthlyBill, Room } from '../types';

const NOW = '2026-12-30T03:00:00.000Z';
const reading = readingDoc({ id: 'r2', room_number: '2' }, '2026-12', { prevElec: 100, currElec: 103, prevWater: 50, currWater: 51 }, NOW);
const bill: MonthlyBill = { ...readingDoc({ id: 'r1', room_number: '1' }, '2026-12', { prevElec: 0, currElec: 10, prevWater: 0, currWater: 2 }, NOW), elec_bill: 80, water_bill: 36, room_rent: 3000, total_bill: 3116, is_saved: true };
const rooms = [{ id: 'r1', is_active: true }, { id: 'r2', is_active: true }, { id: 'r3', is_active: true }];

describe('a vacant room\'s reading', () => {
    it('keeps the readings and the usage, with every amount zero', () => {
        expect(reading).toMatchObject({ id: 'bill_r2_2026-12', prev_elec: 100, curr_elec: 103, elec_units: 3, water_units: 1, room_rent: 0, common_fee: 0, total_bill: 0, is_saved: false });
        expect([isReadingOnly(reading), isBilled(reading), isRecorded(reading)]).toEqual([true, false, true]);
        expect([isReadingOnly(bill), isBilled(bill), isRecorded(bill)]).toEqual([false, true, true]);
        expect([isReadingOnly(undefined), isBilled(undefined), isRecorded(undefined)]).toEqual([false, false, false]);
        expect(isBilled({})).toBe(true); // a bill from before the flag
    });

    it('writes only fields firestore.rules lets a housekeeper write', async () => {
        const { readFileSync } = await import('node:fs');
        const rules = readFileSync('firestore.rules', 'utf8');
        const list = /function billMeterFields\(\) \{\s*return \[([^\]]+)\]/.exec(rules)![1];
        const allowed = [...list.matchAll(/'([a-z_]+)'/g)].map(m => m[1]).concat('is_locked');
        expect(Object.keys(reading).filter(k => !allowed.includes(k))).toEqual([]);
    });

    it('counts in "recorded x of y" and in no money figure', () => {
        const s = monthStatsOf(rooms, [bill, reading], '2026-12');
        expect(s).toMatchObject({ savedCount: 2, totalRooms: 3, totalRevenue: 3116, isAllSaved: false });
        // even if an old tab repriced it
        const priced = { ...reading, room_rent: 3000, total_bill: 3030 };
        expect(monthStatsOf(rooms, [bill, priced], '2026-12').totalRevenue).toBe(3116);
        const input = { bills: [bill, priced], fines: [], payments: [], charges: [], chargePayments: [] };
        expect(billedLines(input).reduce((t, l) => t + l.satang, 0)).toBe(311600);
        expect(openItems(input)).toHaveLength(1);
        expect(monthFigures([bill, priced], '2026-12-30')).toMatchObject({ billed: 3116, bills: 1, unpaid: 1 });
        expect(monthRevenue([bill, priced], '2026-12').expected).toBe(3116);
        expect(needsSending(reading)).toBe(false);
        expect(billSendState(reading, {}, { vacant: true })).toBe('vacant');
    });

    it('next month opens from it, and a next-month reading is never priced', () => {
        const room = { id: 'r2', room_number: '2', rent_type: 'monthly', rent_amount: 3000 } as Room;
        const config = { building_type: 'dormitory', electricity_rate: 8, water_config: { type: 'normal', unit_rate: 18 }, room_rent: 3000 } as DormConfig;
        const next = readingDoc(room, '2027-01', { prevElec: 0, currElec: 110, prevWater: 0, currWater: 55 }, NOW);
        expect(nextBillPatch(reading, next, room, '2027-01', config, [])).toMatchObject({ prev_elec: 103, prev_water: 51, elec_units: 7, water_units: 4 });
        expect(nextBillPatch(reading, next, room, '2027-01', config, [])).not.toHaveProperty('total_bill');
        const billed = { ...next, is_saved: true, room_rent: 3000 };
        expect(nextBillPatch(reading, billed, room, '2027-01', config, [])).toMatchObject({ prev_elec: 103, elec_bill: 56, water_bill: 72, total_bill: 3128 });
    });
});
