import { describe, it, expect } from 'vitest';
import type { DormConfig, Room } from '../types';
import { applyMeterRates, meterRateFormOf, meterRateScope, utilityLabel } from './meterRates';
import { calculateFullBill, getEffectiveRates } from './calculations';

const baseConfig = {
    building_type: 'dormitory',
    electricity_rate: 8,
    room_rent: 3000,
    water_config: { type: 'normal', unit_rate: 18 },
    bill_customization: { dorm_name: 'หอทดสอบ' },
} as unknown as DormConfig;

const room = (id: string, extra: Partial<Room> = {}): Room =>
    ({ id, room_number: id, is_active: true, room_type: 'dormitory', tenant_count: 1, ...extra } as unknown as Room);

const bill = (r: Room, cfg: DormConfig, prevE: number, currE: number, prevW: number, currW: number) => {
    const { electricityRate, waterConfig, electricityConfig } = getEffectiveRates(r, cfg);
    return calculateFullBill(prevE, currE, prevW, currW, cfg, 0, r.tenant_count, electricityRate, waterConfig, [], {}, '2026-12', electricityConfig);
};

describe('meterRateScope', () => {
    it('dorm rooms use water_config only', () => {
        const s = meterRateScope(baseConfig, [room('101'), room('102')]);
        expect(s).toMatchObject({ usesDormWater: true, usesCommWater: false });
        expect(s.customRooms).toHaveLength(0);
    });

    it('a commercial room adds the commercial water setting; custom-rate rooms are listed', () => {
        const s = meterRateScope(baseConfig, [
            room('101'),
            room('S1', { room_type: 'commercial' }),
            room('S2', { room_type: 'commercial', custom_water_config: { type: 'normal', unit_rate: 30 }, custom_electricity_rate: 9 }),
        ]);
        expect(s).toMatchObject({ usesDormWater: true, usesCommWater: true });
        expect(s.customRooms.map(r => r.id)).toEqual(['S2']);
    });

    it('commercial-type buildings use commercial_water_config for every room', () => {
        expect(meterRateScope({ ...baseConfig, building_type: 'hotel' }, [room('1')])).toMatchObject({ usesDormWater: false, usesCommWater: true });
    });
});

describe('applyMeterRates', () => {
    it('writes the fields the settings page and billing read; billing picks the new rates up', () => {
        const rooms = [room('101')];
        const form = meterRateFormOf(baseConfig, meterRateScope(baseConfig, rooms));
        form.elec.unit_rate = '7.5';
        form.dorm_water!.unit_rate = '20';
        const result = applyMeterRates(baseConfig, rooms, form);
        if ('error' in result) throw new Error(result.error);
        expect(result.rates.electricity_rate).toBe(7.5);
        expect(result.rates.electricity_config.type).toBe('normal');
        expect(result.rates.water_config).toMatchObject({ type: 'normal', unit_rate: 20 });
        expect(result.roomModes).toEqual([]);
        expect(result.config.room_rent).toBe(3000);
        expect(bill(rooms[0], result.config, 0, 10, 0, 5)).toMatchObject({ elec_bill: 75, water_bill: 100 });
    });

    it('global เหมาจ่าย makes every room flat; a room can pick คิดตามจริง and follows the default again when cleared', () => {
        const rooms = [room('101'), room('102')];
        const form = meterRateFormOf(baseConfig, meterRateScope(baseConfig, rooms));
        form.elec = { type: 'flat_rate_tier', unit_rate: '8', flat_price: '300', flat_limit_unit: '0', excess_unit_rate: '0' };
        form.dorm_water = { type: 'flat_rate_tier', unit_rate: '18', flat_price: '100', flat_limit_unit: '0', excess_unit_rate: '0' };
        form.rooms['102'] = { elec_mode: 'normal', water_mode: 'normal' };
        const result = applyMeterRates(baseConfig, rooms, form);
        if ('error' in result) throw new Error(result.error);
        expect(result.roomModes).toEqual([{ room_id: '102', elec_mode: 'normal', water_mode: 'normal' }]);
        const r102 = { ...rooms[1], elec_mode: 'normal' as const, water_mode: 'normal' as const };
        // 101 follows the flat default whatever it used
        expect(bill(rooms[0], result.config, 0, 50, 0, 9)).toMatchObject({ elec_bill: 300, elec_flat_amount: 300, water_bill: 100 });
        // 102 is metered with the per-unit rates kept alongside
        expect(bill(r102, result.config, 0, 50, 0, 9)).toMatchObject({ elec_bill: 400, elec_flat_amount: null, water_bill: 162 });
        // back to the default
        form.rooms['102'] = { elec_mode: '', water_mode: '' };
        const back = applyMeterRates(baseConfig, [r102], form);
        if ('error' in back) throw new Error(back.error);
        expect(back.roomModes).toEqual([{ room_id: '102', elec_mode: null, water_mode: null }]);
    });

    it('a metered default with one flat room; flat electricity counts excess units', () => {
        const rooms = [room('101'), room('102')];
        const form = meterRateFormOf(baseConfig, meterRateScope(baseConfig, rooms));
        form.elec = { ...form.elec, flat_price: '200', flat_limit_unit: '20', excess_unit_rate: '10' };
        form.rooms['101'] = { elec_mode: 'flat_rate_tier', water_mode: '' };
        const result = applyMeterRates(baseConfig, rooms, form);
        if ('error' in result) throw new Error(result.error);
        const r101 = { ...rooms[0], elec_mode: 'flat_rate_tier' as const };
        expect(bill(r101, result.config, 0, 25, 0, 0)).toMatchObject({ elec_bill: 250, elec_flat_amount: 200, elec_excess_units: 5, elec_excess_amount: 50 });
        expect(bill(rooms[1], result.config, 0, 25, 0, 0)).toMatchObject({ elec_bill: 200, elec_flat_amount: null });
    });

    it('room rates of their own still win', () => {
        const custom = room('S2', { room_type: 'commercial', custom_electricity_rate: 6, custom_water_config: { type: 'normal', unit_rate: 30 } });
        const cfg = { ...baseConfig, electricity_config: { type: 'flat_rate_tier', flat_price: 300 } } as DormConfig;
        expect(getEffectiveRates(custom, cfg)).toMatchObject({ electricityRate: 6, waterConfig: { type: 'normal', unit_rate: 30 }, electricityConfig: { type: 'normal' } });
    });

    it('rejects empty, negative and non-number values', () => {
        const rooms = [room('101')];
        const form = meterRateFormOf(baseConfig, meterRateScope(baseConfig, rooms));
        expect(applyMeterRates(baseConfig, rooms, { ...form, elec: { ...form.elec, unit_rate: '' } })).toHaveProperty('error');
        expect(applyMeterRates(baseConfig, rooms, { ...form, elec: { ...form.elec, flat_price: '-1' } })).toHaveProperty('error');
        expect(applyMeterRates(baseConfig, rooms, { ...form, dorm_water: { ...form.dorm_water!, unit_rate: 'abc' } })).toHaveProperty('error');
        expect(applyMeterRates(baseConfig, rooms, { ...form, elec: { ...form.elec, unit_rate: '0' } })).not.toHaveProperty('error');
    });
});

describe('without the new settings nothing changes', () => {
    it('a config with no electricity_config and rooms with no mode bill exactly as before', () => {
        const r = room('101');
        expect(bill(r, baseConfig, 100, 110, 50, 55)).toMatchObject({ elec_bill: 80, water_bill: 90, elec_flat_amount: null });
    });
});

describe('utilityLabel', () => {
    it('shows unit and flat forms', () => {
        expect(utilityLabel({ type: 'normal', unit_rate: 18 })).toBe('18 ฿/หน่วย');
        expect(utilityLabel({ type: 'flat_rate_tier', flat_price: 100, flat_limit_unit: 10, excess_unit_rate: 25 })).toBe('เหมา 100 ฿ (10 หน่วย) + 25 ฿/หน่วย');
        expect(utilityLabel({ type: 'flat_rate_tier', flat_price: 300, flat_limit_unit: 0, excess_unit_rate: 0 })).toBe('เหมา 300 ฿');
    });
});

import { elecFlatFields } from './calculations';
describe('elecFlatFields', () => {
    it('leaves bills that never use flat electricity unchanged in shape, sets and clears the flat fields otherwise', () => {
        expect(elecFlatFields({ elec_flat_amount: null })).toEqual({});
        expect(elecFlatFields({ elec_flat_amount: 300, elec_excess_units: 0, elec_excess_amount: 0 })).toEqual({ elec_flat_amount: 300, elec_excess_units: 0, elec_excess_amount: 0 });
        expect(elecFlatFields({ elec_flat_amount: null }, { elec_flat_amount: 300 })).toEqual({ elec_flat_amount: null, elec_excess_units: null, elec_excess_amount: null });
    });
});
