import type { DormConfig, Room, WaterConfig } from '../types';
import { defaultWaterConfigFor, getEffectiveRates } from './calculations';

/**
 * Rate editing on the meter page ("จดมิเตอร์").
 *
 * The meter page edits the very fields the settings page and billing read (config.electricity_rate,
 * electricity_config, water_config, commercial_water_config, and each room's elec_mode / water_mode), and saves them
 * in one press through /api/rates — one source of truth.
 *
 * Billing mode: each utility has a default mode (คิดตามจริง = 'normal' / เหมาจ่าย = 'flat_rate_tier'); a room follows it
 * unless it picked the other one. Both modes' numbers are always kept, so switching a room needs no other setting.
 */

export type Mode = WaterConfig['type'];
export const COMMERCIAL_BUILDING_TYPES: DormConfig['building_type'][] = ['commercial', 'resort', 'hotel', 'office', 'market'];
export const MODE_LABEL: Record<Mode, string> = { normal: 'คิดตามจริง', flat_rate_tier: 'เหมาจ่าย' };

export interface UtilityForm {
    type: Mode;
    unit_rate: string;
    flat_price: string;
    flat_limit_unit: string;
    excess_unit_rate: string;
}

/** '' = follow the default */
export interface RoomModeForm { elec_mode: Mode | ''; water_mode: Mode | '' }

export interface MeterRateForm {
    /** unit_rate here is config.electricity_rate */
    elec: UtilityForm;
    /** Water default for dormitory rooms (config.water_config). Absent when no room on this page uses it. */
    dorm_water?: UtilityForm;
    /** Water default for commercial rooms / commercial-type buildings (config.commercial_water_config). */
    comm_water?: UtilityForm;
    rooms: Record<string, RoomModeForm>;
}

export interface MeterRateScope {
    /** Some active room without its own water rate uses config.water_config */
    usesDormWater: boolean;
    /** Some active room without its own water rate uses config.commercial_water_config */
    usesCommWater: boolean;
    /** Active rooms with their own electricity or water rate (set in room management) */
    customRooms: Room[];
    activeRooms: Room[];
}

const isCommercialBuilding = (config: DormConfig) => COMMERCIAL_BUILDING_TYPES.includes(config.building_type);

/** Mirrors getEffectiveRates: which default water setting each active room falls back to. */
export function meterRateScope(config: DormConfig, rooms: Room[]): MeterRateScope {
    const commercialBuilding = isCommercialBuilding(config);
    const activeRooms = rooms.filter(r => r.is_active);
    let usesDormWater = false;
    let usesCommWater = false;
    for (const room of activeRooms) {
        if (room.custom_water_config) continue;
        const commercial = commercialBuilding || (room.room_type || 'dormitory') === 'commercial';
        if (commercial) usesCommWater = true; else usesDormWater = true;
    }
    // A page with no rooms yet still shows the setting new rooms will use
    if (!usesDormWater && !usesCommWater) {
        if (commercialBuilding) usesCommWater = true; else usesDormWater = true;
    }
    const customRooms = activeRooms.filter(r => r.custom_electricity_rate != null || r.custom_water_config != null);
    return { usesDormWater, usesCommWater, customRooms, activeRooms };
}

function utilityForm(cfg: Partial<WaterConfig> | undefined, unitRate: number, flatDefaults: { price: number; limit: number; excess: number }): UtilityForm {
    return {
        type: cfg?.type ?? 'normal',
        unit_rate: String(unitRate),
        flat_price: String(cfg?.flat_price ?? flatDefaults.price),
        flat_limit_unit: String(cfg?.flat_limit_unit ?? flatDefaults.limit),
        excess_unit_rate: String(cfg?.excess_unit_rate ?? flatDefaults.excess),
    };
}

/** The commercial water setting a room actually uses today (getEffectiveRates falls back to water_config). */
export function commWaterOf(config: DormConfig): WaterConfig {
    return config.commercial_water_config ?? config.water_config;
}

export function meterRateFormOf(config: DormConfig, scope: MeterRateScope): MeterRateForm {
    const waterFlat = { price: 250, limit: 10, excess: 25 };
    const rooms: Record<string, RoomModeForm> = {};
    for (const r of scope.activeRooms) rooms[r.id] = { elec_mode: r.elec_mode ?? '', water_mode: r.water_mode ?? '' };
    const comm = commWaterOf(config);
    return {
        elec: utilityForm(config.electricity_config, config.electricity_rate ?? 0,
            { price: 0, limit: 0, excess: config.electricity_rate ?? 0 }),
        ...(scope.usesDormWater ? { dorm_water: utilityForm(config.water_config, config.water_config?.unit_rate ?? 0, waterFlat) } : {}),
        ...(scope.usesCommWater ? { comm_water: utilityForm(comm, comm?.unit_rate ?? 0, waterFlat) } : {}),
        rooms,
    };
}

function toNumber(value: string): number | null {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    const n = Number(trimmed);
    return Number.isFinite(n) && n >= 0 && n <= 1_000_000 ? n : null;
}

function utilityOf(form: UtilityForm, label: string): WaterConfig | string {
    const unit = toNumber(form.unit_rate);
    const flat = toNumber(form.flat_price);
    const limit = toNumber(form.flat_limit_unit);
    const excess = toNumber(form.excess_unit_rate);
    if (unit === null) return `ใส่${label}ต่อหน่วยเป็นตัวเลขตั้งแต่ 0 ขึ้นไป`;
    if (flat === null || limit === null || excess === null) return `ใส่${label}เหมาจ่าย (ราคาเหมา หน่วยที่รวม ราคาส่วนเกิน) เป็นตัวเลขตั้งแต่ 0 ขึ้นไป`;
    return { type: form.type, unit_rate: unit, flat_price: flat, flat_limit_unit: limit, excess_unit_rate: excess };
}

export interface RatesPatch {
    electricity_rate: number;
    electricity_config: WaterConfig;
    water_config?: WaterConfig;
    commercial_water_config?: WaterConfig;
}
export interface RoomModeChange { room_id: string; elec_mode: Mode | null; water_mode: Mode | null }

/**
 * What to save: the rate fields (always whole) and the rooms whose mode changed.
 * Returns an error message in Thai when a value is not a number ≥ 0.
 */
export function applyMeterRates(config: DormConfig, rooms: Room[], form: MeterRateForm):
    { rates: RatesPatch; roomModes: RoomModeChange[]; config: DormConfig } | { error: string } {
    const elec = utilityOf(form.elec, 'ค่าไฟ');
    if (typeof elec === 'string') return { error: elec };
    const rates: RatesPatch = {
        electricity_rate: elec.unit_rate ?? 0,
        // unit_rate is not stored here: the per-unit rate stays in electricity_rate
        electricity_config: { type: elec.type, flat_price: elec.flat_price, flat_limit_unit: elec.flat_limit_unit, excess_unit_rate: elec.excess_unit_rate },
    };
    if (form.dorm_water) {
        const w = utilityOf(form.dorm_water, 'ค่าน้ำ');
        if (typeof w === 'string') return { error: w };
        rates.water_config = w;
    }
    if (form.comm_water) {
        const w = utilityOf(form.comm_water, 'ค่าน้ำ');
        if (typeof w === 'string') return { error: w };
        rates.commercial_water_config = w;
    }
    const roomModes: RoomModeChange[] = [];
    for (const r of rooms) {
        const f = form.rooms[r.id];
        if (!f) continue;
        const elecMode = f.elec_mode || null;
        const waterMode = f.water_mode || null;
        if (elecMode !== (r.elec_mode ?? null) || waterMode !== (r.water_mode ?? null)) {
            roomModes.push({ room_id: r.id, elec_mode: elecMode, water_mode: waterMode });
        }
    }
    return { rates, roomModes, config: { ...config, ...rates } };
}

/** Short text for a rate, e.g. "18 ฿/หน่วย" or "เหมา 100 ฿ (10 หน่วย) + 25 ฿/หน่วย". */
export function utilityLabel(cfg: Partial<WaterConfig>, unitRate = cfg.unit_rate ?? 0): string {
    if (cfg.type !== 'flat_rate_tier') return `${unitRate} ฿/หน่วย`;
    const extra = (cfg.excess_unit_rate ?? 0) > 0 ? ` (${cfg.flat_limit_unit ?? 0} หน่วย) + ${cfg.excess_unit_rate} ฿/หน่วย` : '';
    return `เหมา ${cfg.flat_price ?? 0} ฿${extra}`;
}
/** @deprecated kept for callers of the first version; use utilityLabel */
export const waterRateLabel = (cfg: WaterConfig) => utilityLabel(cfg);

/** How a room is billed now, for the per-room list. */
export function roomModesNow(room: Room, config: DormConfig): { elec: Mode; water: Mode; waterCustom: boolean } {
    const r = getEffectiveRates(room, config);
    return { elec: r.electricityConfig.type, water: r.waterConfig.type, waterCustom: !!room.custom_water_config };
}

/** The default water mode a room follows (dorm or commercial default). */
export function defaultWaterModeFor(room: Room, config: DormConfig): Mode {
    return defaultWaterConfigFor(room, config).type;
}
