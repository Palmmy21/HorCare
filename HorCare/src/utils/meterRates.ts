import type { DormConfig, Room, WaterConfig } from '../types';

/**
 * Rate editing on the meter page ("จดมิเตอร์").
 *
 * The meter page edits the very same fields the settings page edits
 * (config.electricity_rate, config.water_config, config.commercial_water_config),
 * and saves them through the same saveConfig — there is one source of truth.
 * These helpers decide which water default applies here and build the new config.
 */

export const COMMERCIAL_BUILDING_TYPES: DormConfig['building_type'][] = ['commercial', 'resort', 'hotel', 'office', 'market'];

export interface WaterRateForm {
    type: WaterConfig['type'];
    unit_rate: string;
    flat_price: string;
    flat_limit_unit: string;
    excess_unit_rate: string;
}

export interface MeterRateForm {
    electricity_rate: string;
    /** Water default for dormitory rooms (config.water_config). Absent when no room on this page uses it. */
    dorm_water?: WaterRateForm;
    /** Water default for commercial rooms / commercial-type buildings (config.commercial_water_config). */
    comm_water?: WaterRateForm;
}

export interface MeterRateScope {
    /** Some active room without its own water rate uses config.water_config */
    usesDormWater: boolean;
    /** Some active room without its own water rate uses config.commercial_water_config */
    usesCommWater: boolean;
    /** Active rooms with their own electricity or water rate (set in room management) */
    customRooms: Room[];
}

/** Mirrors getEffectiveRates: which default water setting each active room falls back to. */
export function meterRateScope(config: DormConfig, rooms: Room[]): MeterRateScope {
    const commercialBuilding = COMMERCIAL_BUILDING_TYPES.includes(config.building_type);
    const active = rooms.filter(r => r.is_active);
    let usesDormWater = false;
    let usesCommWater = false;
    for (const room of active) {
        if (room.custom_water_config) continue;
        const commercial = commercialBuilding || (room.room_type || 'dormitory') === 'commercial';
        if (commercial) usesCommWater = true; else usesDormWater = true;
    }
    // A page with no rooms yet still shows the setting new rooms will use
    if (!usesDormWater && !usesCommWater) {
        if (commercialBuilding) usesCommWater = true; else usesDormWater = true;
    }
    const customRooms = active.filter(r => r.custom_electricity_rate != null || r.custom_water_config != null);
    return { usesDormWater, usesCommWater, customRooms };
}

function waterForm(cfg: WaterConfig | undefined, fallbackUnitRate: number): WaterRateForm {
    return {
        type: cfg?.type ?? 'normal',
        unit_rate: String(cfg?.unit_rate ?? fallbackUnitRate),
        flat_price: String(cfg?.flat_price ?? 250),
        flat_limit_unit: String(cfg?.flat_limit_unit ?? 10),
        excess_unit_rate: String(cfg?.excess_unit_rate ?? 25),
    };
}

/** The commercial water setting a room actually uses today (getEffectiveRates falls back to water_config). */
function effectiveCommWater(config: DormConfig): WaterConfig {
    return config.commercial_water_config ?? config.water_config;
}

export function meterRateFormOf(config: DormConfig, scope: MeterRateScope): MeterRateForm {
    return {
        electricity_rate: String(config.electricity_rate ?? 0),
        ...(scope.usesDormWater ? { dorm_water: waterForm(config.water_config, 0) } : {}),
        ...(scope.usesCommWater ? { comm_water: waterForm(effectiveCommWater(config), 0) } : {}),
    };
}

function toNumber(value: string): number | null {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    const n = Number(trimmed);
    return Number.isFinite(n) && n >= 0 ? n : null;
}

function waterConfigOf(form: WaterRateForm): WaterConfig | string {
    if (form.type === 'normal') {
        const unit = toNumber(form.unit_rate);
        if (unit === null) return 'ใส่ค่าน้ำต่อหน่วยเป็นตัวเลขตั้งแต่ 0 ขึ้นไป';
        return { type: 'normal', unit_rate: unit };
    }
    const flat = toNumber(form.flat_price);
    const limit = toNumber(form.flat_limit_unit);
    const excess = toNumber(form.excess_unit_rate);
    if (flat === null || limit === null || excess === null) return 'ใส่ราคาเหมาจ่าย หน่วยที่รวม และราคาส่วนเกินเป็นตัวเลขตั้งแต่ 0 ขึ้นไป';
    return { type: 'flat_rate_tier', flat_price: flat, flat_limit_unit: limit, excess_unit_rate: excess };
}

/**
 * Build the whole new config (saveConfig replaces the document), changing only the rate fields.
 * Returns an error message in Thai when a value is not a number ≥ 0.
 */
export function applyMeterRates(config: DormConfig, form: MeterRateForm): { config: DormConfig } | { error: string } {
    const elec = toNumber(form.electricity_rate);
    if (elec === null) return { error: 'ใส่ค่าไฟต่อหน่วยเป็นตัวเลขตั้งแต่ 0 ขึ้นไป' };
    const next: DormConfig = { ...config, electricity_rate: elec };
    if (form.dorm_water) {
        const w = waterConfigOf(form.dorm_water);
        if (typeof w === 'string') return { error: w };
        next.water_config = w;
    }
    if (form.comm_water) {
        const w = waterConfigOf(form.comm_water);
        if (typeof w === 'string') return { error: w };
        next.commercial_water_config = w;
    }
    return { config: next };
}

/** Short text for the rate line, e.g. "18 ฿/หน่วย" or "เหมา 100 ฿ (10 หน่วย) + 25 ฿/หน่วย". */
export function waterRateLabel(cfg: WaterConfig): string {
    if (cfg.type === 'normal') return `${cfg.unit_rate ?? 0} ฿/หน่วย`;
    return `เหมา ${cfg.flat_price ?? 0} ฿ (${cfg.flat_limit_unit ?? 0} หน่วย) + ${cfg.excess_unit_rate ?? 0} ฿/หน่วย`;
}

export function commWaterOf(config: DormConfig): WaterConfig {
    return effectiveCommWater(config);
}
