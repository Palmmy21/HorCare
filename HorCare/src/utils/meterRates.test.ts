import { describe, it, expect } from 'vitest';
import type { DormConfig, Room } from '../types';
import { applyMeterRates, meterRateFormOf, meterRateScope, waterRateLabel } from './meterRates';
import { getEffectiveRates } from './calculations';

const baseConfig = {
    building_type: 'dormitory',
    electricity_rate: 8,
    room_rent: 3000,
    water_config: { type: 'normal', unit_rate: 18 },
    bill_customization: { dorm_name: 'หอทดสอบ' },
} as unknown as DormConfig;

const room = (id: string, extra: Partial<Room> = {}): Room =>
    ({ id, room_number: id, is_active: true, room_type: 'dormitory', ...extra } as unknown as Room);

describe('meterRateScope', () => {
    it('dorm rooms use water_config only', () => {
        const s = meterRateScope(baseConfig, [room('101'), room('102')]);
        expect(s).toMatchObject({ usesDormWater: true, usesCommWater: false });
        expect(s.customRooms).toHaveLength(0);
    });

    it('a commercial room adds the commercial water setting; custom rooms are listed, not edited', () => {
        const s = meterRateScope(baseConfig, [
            room('101'),
            room('S1', { room_type: 'commercial' }),
            room('S2', { room_type: 'commercial', custom_water_config: { type: 'normal', unit_rate: 30 }, custom_electricity_rate: 9 }),
        ]);
        expect(s).toMatchObject({ usesDormWater: true, usesCommWater: true });
        expect(s.customRooms.map(r => r.id)).toEqual(['S2']);
    });

    it('commercial-type buildings use commercial_water_config for every room', () => {
        const s = meterRateScope({ ...baseConfig, building_type: 'hotel' }, [room('1')]);
        expect(s).toMatchObject({ usesDormWater: false, usesCommWater: true });
    });

    it('inactive rooms do not count', () => {
        const s = meterRateScope(baseConfig, [room('101'), room('S1', { room_type: 'commercial', is_active: false })]);
        expect(s.usesCommWater).toBe(false);
    });
});

describe('applyMeterRates', () => {
    it('writes the same fields the settings page and billing read, keeping everything else', () => {
        const scope = meterRateScope(baseConfig, [room('101')]);
        const form = meterRateFormOf(baseConfig, scope);
        form.electricity_rate = '7.5';
        form.dorm_water!.unit_rate = '20';
        const result = applyMeterRates(baseConfig, form);
        if ('error' in result) throw new Error(result.error);
        expect(result.config.electricity_rate).toBe(7.5);
        expect(result.config.water_config).toEqual({ type: 'normal', unit_rate: 20 });
        expect(result.config.room_rent).toBe(3000);
        expect(result.config.bill_customization).toEqual(baseConfig.bill_customization);
        expect(result.config.commercial_water_config).toBeUndefined();
        // billing picks the new rate up through the shared getEffectiveRates
        expect(getEffectiveRates(room('101'), result.config)).toEqual({
            electricityRate: 7.5, waterConfig: { type: 'normal', unit_rate: 20 },
        });
    });

    it('room overrides still win after a change', () => {
        const scope = meterRateScope(baseConfig, [room('S2')]);
        const form = meterRateFormOf(baseConfig, scope);
        form.electricity_rate = '10';
        const result = applyMeterRates(baseConfig, form);
        if ('error' in result) throw new Error(result.error);
        const custom = room('S2', { room_type: 'commercial', custom_electricity_rate: 6, custom_water_config: { type: 'normal', unit_rate: 30 } });
        expect(getEffectiveRates(custom, result.config)).toEqual({ electricityRate: 6, waterConfig: { type: 'normal', unit_rate: 30 } });
    });

    it('saves a flat-rate water tier and the commercial default', () => {
        const cfg = { ...baseConfig, building_type: 'commercial' } as DormConfig;
        const form = meterRateFormOf(cfg, meterRateScope(cfg, [room('1')]));
        // commercial building with no commercial setting yet starts from the water_config it uses today
        expect(form.comm_water).toMatchObject({ type: 'normal', unit_rate: '18' });
        form.comm_water = { ...form.comm_water!, type: 'flat_rate_tier', flat_price: '100', flat_limit_unit: '5', excess_unit_rate: '22' };
        const result = applyMeterRates(cfg, form);
        if ('error' in result) throw new Error(result.error);
        expect(result.config.commercial_water_config).toEqual({ type: 'flat_rate_tier', flat_price: 100, flat_limit_unit: 5, excess_unit_rate: 22 });
        expect(result.config.water_config).toEqual(baseConfig.water_config);
    });

    it('rejects empty, negative and non-number values', () => {
        const form = meterRateFormOf(baseConfig, meterRateScope(baseConfig, [room('101')]));
        expect(applyMeterRates(baseConfig, { ...form, electricity_rate: '' })).toHaveProperty('error');
        expect(applyMeterRates(baseConfig, { ...form, electricity_rate: '-1' })).toHaveProperty('error');
        expect(applyMeterRates(baseConfig, { ...form, dorm_water: { ...form.dorm_water!, unit_rate: 'abc' } })).toHaveProperty('error');
        expect(applyMeterRates(baseConfig, { ...form, electricity_rate: '0' })).not.toHaveProperty('error');
    });
});

describe('waterRateLabel', () => {
    it('shows unit and flat forms', () => {
        expect(waterRateLabel({ type: 'normal', unit_rate: 18 })).toBe('18 ฿/หน่วย');
        expect(waterRateLabel({ type: 'flat_rate_tier', flat_price: 100, flat_limit_unit: 10, excess_unit_rate: 25 }))
            .toBe('เหมา 100 ฿ (10 หน่วย) + 25 ฿/หน่วย');
    });
});
