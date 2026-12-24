// DormUtility Pro - Core Calculation Logic
import type { DormConfig, BillCalculation, WaterConfig, Room, CommonFee, MonthlyBill } from '../types';
import { proratedAmount } from '../shared/prorate';

const PARKING_KIND_TH = { car: 'รถยนต์', motorcycle: 'มอเตอร์ไซค์', other: '' } as const;

/**
 * The fees billed to one room: the property's common fees plus the room's own parking spots.
 * Every bill calculation passes this to calculateFullBill, so recalculating a saved bill keeps its parking fees.
 */
export function roomFees(commonFees: CommonFee[], room: Pick<Room, 'parking'>): CommonFee[] {
    if (!room.parking?.length) return commonFees;
    return [
        ...commonFees,
        ...room.parking.filter(p => p.fee > 0).map(p => ({
            id: `parking_${p.spot_id}`,
            name: `ค่าที่จอด${PARKING_KIND_TH[p.kind] ?? ''} ${p.code}`.replace(/\s+/g, ' ').trim(),
            amount: p.fee,
            is_active: true,
            charge_cycle: 'monthly' as const,
            charge_type: 'per_room' as const,
            created_at: '',
        })),
    ];
}

/**
 * A rent-only bill (no meters: market stalls, offices, rooms with water / power included): rent plus the room's fees,
 * no electricity or water lines. Returns the fields to store; total_bill excludes hand-added adjustments.
 */
export function rentOnlyAmounts(rent: number, fees: CommonFee[], room: Pick<Room, 'common_fee_overrides' | 'tenant_count'>, month: string) {
    // common fees follow exactly the rules of a metered bill; with no readings the meter lines are simply left out
    const calc = calculateFullBill(0, 0, 0, 0, { electricity_rate: 0, water_config: { type: 'normal', unit_rate: 0 } } as DormConfig,
        rent, room.tenant_count ?? 1, 0, { type: 'normal', unit_rate: 0 }, fees, room.common_fee_overrides ?? {}, month);
    return {
        elec_units: 0, elec_bill: 0, water_units: 0, water_bill: 0, water_flat_amount: 0, water_excess_units: 0, water_excess_amount: 0,
        room_rent: rent, common_fee: calc.common_fee, applied_common_fees: calc.applied_common_fees, total_bill: rent + calc.common_fee,
    };
}

/** Rent when recalculating a saved bill: keeps the mid-month prorate it was saved with (applied to the new rent). */
export function rentForRecalc(fullRent: number, bill?: Pick<MonthlyBill, 'rent_prorate'> | null): number {
    return bill?.rent_prorate ? proratedAmount(fullRent, bill.rent_prorate) : fullRent;
}

/**
 * Calculate electricity bill
 * Formula: ค่าไฟ = (เลขเดือนนี้ - เลขเดือนก่อน) × ราคาต่อหน่วย
 */
export function calculateElectricity(
    prevReading: number,
    currReading: number,
    ratePerUnit: number
): { units: number; bill: number } {
    const units = Math.max(0, currReading - prevReading);
    const bill = units * ratePerUnit;
    return { units, bill };
}

/**
 * Calculate water bill with flat-rate tier system
 * Case 1: หน่วยที่ใช้ ≤ Limit → ค่าน้ำ = ราคาเหมาจ่าย
 * Case 2: หน่วยที่ใช้ > Limit → ค่าน้ำ = ราคาเหมาจ่าย + (ส่วนเกิน × ราคาต่อหน่วยส่วนเกิน)
 */
export function calculateWater(
    prevReading: number,
    currReading: number,
    waterConfig: WaterConfig,
    tenantCount: number = 1
): {
    units: number;
    bill: number;
    flatAmount: number;
    excessUnits: number;
    excessAmount: number;
} {
    const units = Math.max(0, currReading - prevReading);

    if (waterConfig.type === 'normal') {
        const bill = units * (waterConfig.unit_rate || 0);
        return {
            units,
            bill,
            flatAmount: 0,
            excessUnits: 0,
            excessAmount: 0
        };
    }

    // Flat rate tier calculation (Scaled by tenants)
    // Example: 1 person = 150B/5units -> 2 people = 300B/10units
    const tenants = Math.max(1, tenantCount);
    const flatPrice = (waterConfig.flat_price || 0) * tenants;
    const flatLimitUnit = (waterConfig.flat_limit_unit || 0) * tenants;
    const excessUnitRate = waterConfig.excess_unit_rate || 0;

    if (units <= flatLimitUnit) {
        // Case 1: Within limit
        return {
            units,
            bill: flatPrice,
            flatAmount: flatPrice,
            excessUnits: 0,
            excessAmount: 0
        };
    } else {
        // Case 2: Exceeding limit
        const excessUnits = units - flatLimitUnit;
        const excessAmount = excessUnits * excessUnitRate;
        const bill = flatPrice + excessAmount;
        return {
            units,
            bill,
            flatAmount: flatPrice,
            excessUnits,
            excessAmount
        };
    }
}

/**
 * Electricity billed flat (เหมาจ่าย): flat_price covers flat_limit_unit units, excess_unit_rate per unit above.
 * Unlike water, not scaled by the number of tenants.
 */
export function calculateElectricityFlat(
    prevReading: number,
    currReading: number,
    cfg: WaterConfig
): { units: number; bill: number; flatAmount: number; excessUnits: number; excessAmount: number } {
    const units = Math.max(0, currReading - prevReading);
    const flatAmount = cfg.flat_price || 0;
    const excessUnits = Math.max(0, units - (cfg.flat_limit_unit || 0));
    const excessAmount = excessUnits * (cfg.excess_unit_rate || 0);
    return { units, bill: flatAmount + excessAmount, flatAmount, excessUnits, excessAmount };
}

/** The default water setting a room falls back to when it has no rate of its own (dorm vs commercial). */
export function defaultWaterConfigFor(room: Pick<Room, 'room_type'>, config: DormConfig): WaterConfig {
    const isCommercial = (room.room_type || 'dormitory') === 'commercial';
    // Resort and hotel buildings reuse commercial_water_config as their default rate
    const isCommercialBuilding = ['commercial', 'resort', 'hotel', 'office', 'market'].includes(config.building_type);
    return (isCommercial || isCommercialBuilding)
        ? (config.commercial_water_config ?? config.water_config)
        : config.water_config;
}

/**
 * Get effective rates for a room (room override > room-type default > global config).
 * Billing mode (คิดตามจริง / เหมาจ่าย): the room's own elec_mode / water_mode, else the property default's type.
 * A room with its own water config (commercial custom rate) keeps it as is.
 */
export function getEffectiveRates(
    room: Room,
    config: DormConfig
): { electricityRate: number; waterConfig: WaterConfig; electricityConfig: WaterConfig } {
    const defaultWater = defaultWaterConfigFor(room, config);
    const waterConfig = room.custom_water_config
        ?? (room.water_mode && room.water_mode !== defaultWater.type ? { ...defaultWater, type: room.water_mode } : defaultWater);

    const electricityRate = room.custom_electricity_rate ?? config.electricity_rate;
    const elecDefault = config.electricity_config ?? { type: 'normal' as const };
    // a room with its own per-unit rate is metered unless it explicitly picked flat
    const elecMode = room.elec_mode ?? (room.custom_electricity_rate != null ? 'normal' : elecDefault.type);
    const electricityConfig: WaterConfig = { ...elecDefault, type: elecMode, unit_rate: electricityRate };

    return { electricityRate, waterConfig, electricityConfig };
}

/**
 * Calculate full bill for a room
 */
export function calculateFullBill(
    prevElec: number,
    currElec: number,
    prevWater: number,
    currWater: number,
    config: DormConfig,
    roomRent: number,
    tenantCount: number = 1,
    roomElecRate?: number,
    roomWaterConfig?: WaterConfig,
    globalCommonFees: CommonFee[] = [],
    roomCommonFeeOverrides: Record<string, { amount?: number; is_active?: boolean }> = {},
    billMonth?: string, // Format: 'YYYY-MM'
    /** The room's electricity mode and flat values (getEffectiveRates().electricityConfig). Absent = per unit. */
    roomElecConfig?: WaterConfig
): BillCalculation {
    const elecRate = roomElecRate ?? config.electricity_rate;
    const waterCfg = roomWaterConfig ?? config.water_config;

    const elecFlat = roomElecConfig?.type === 'flat_rate_tier' ? calculateElectricityFlat(prevElec, currElec, roomElecConfig) : null;
    const elec = elecFlat ?? calculateElectricity(prevElec, currElec, elecRate);
    const water = calculateWater(prevWater, currWater, waterCfg, tenantCount);

    let common_fee = 0;
    const applied_common_fees: { id: string; name: string; amount: number }[] = [];

    // Parse bill month (e.g., '2026-07' -> month 7)
    const currentMonthNum = billMonth ? parseInt(billMonth.split('-')[1], 10) : null;

    for (const fee of globalCommonFees) {
        const override = roomCommonFeeOverrides[fee.id];
        // Determine if active for this room
        const isActive = override?.is_active ?? fee.is_active;
        if (isActive) {
            // Check charge cycle for yearly fees
            if (fee.charge_cycle === 'yearly' && fee.charge_month && currentMonthNum) {
                if (fee.charge_month !== currentMonthNum) {
                    continue; // Skip this fee if it's not the designated charge month
                }
            }

            // Calculate amount based on per-room or per-person
            let baseAmount = override?.amount ?? fee.amount;
            if (fee.charge_type === 'per_person') {
                baseAmount = baseAmount * Math.max(1, tenantCount);
            }

            if (baseAmount > 0) {
                common_fee += baseAmount;
                applied_common_fees.push({ id: fee.id, name: fee.name, amount: baseAmount });
            }
        }
    }

    return {
        elec_units: elec.units,
        elec_bill: elec.bill,
        elec_flat_amount: elecFlat ? elecFlat.flatAmount : null,
        elec_excess_units: elecFlat ? elecFlat.excessUnits : null,
        elec_excess_amount: elecFlat ? elecFlat.excessAmount : null,
        water_units: water.units,
        water_bill: water.bill,
        water_flat_amount: water.flatAmount,
        water_excess_units: water.excessUnits,
        water_excess_amount: water.excessAmount,
        common_fee,
        applied_common_fees,
        total_bill: elec.bill + water.bill + roomRent + common_fee
    };
}

/**
 * The flat-electricity fields to store on a bill: set when billed flat, cleared (null) when it was flat before and is
 * not any more, and left out otherwise — so bills of rooms that never use flat electricity keep their old shape
 * (Firestore rules list the fields meter recording may write).
 */
export function elecFlatFields(calc: Pick<BillCalculation, 'elec_flat_amount' | 'elec_excess_units' | 'elec_excess_amount'>,
    existing?: Pick<MonthlyBill, 'elec_flat_amount'> | null): Partial<Pick<MonthlyBill, 'elec_flat_amount' | 'elec_excess_units' | 'elec_excess_amount'>> {
    if (calc.elec_flat_amount != null) {
        return { elec_flat_amount: calc.elec_flat_amount, elec_excess_units: calc.elec_excess_units ?? 0, elec_excess_amount: calc.elec_excess_amount ?? 0 };
    }
    if (existing?.elec_flat_amount != null) return { elec_flat_amount: null, elec_excess_units: null, elec_excess_amount: null };
    return {};
}

/**
 * Format currency in Thai Baht
 */
export function formatCurrency(amount: number): string {
    return new Intl.NumberFormat('th-TH', {
        style: 'currency',
        currency: 'THB',
        minimumFractionDigits: 0,
        maximumFractionDigits: 0
    }).format(amount);
}

/**
 * Format month string (YYYY-MM) to Thai display
 */
export function formatMonthThai(monthStr: string): string {
    const [year, month] = monthStr.split('-');
    const thaiMonths = [
        'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.',
        'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'
    ];
    const thaiYear = parseInt(year) + 543;
    const monthIndex = parseInt(month) - 1;
    return `${thaiMonths[monthIndex]} ${thaiYear % 100}`;
}

/**
 * Get current month in YYYY-MM format
 */
export function getCurrentMonth(): string {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    return `${year}-${month}`;
}

/**
 * Get previous month in YYYY-MM format
 */
export function getPreviousMonth(monthStr: string): string {
    const [year, month] = monthStr.split('-').map(Number);
    if (month === 1) {
        return `${year - 1}-12`;
    }
    return `${year}-${String(month - 1).padStart(2, '0')}`;
}

/**
 * Get next month in YYYY-MM format
 */
export function getNextMonth(monthStr: string): string {
    const [year, month] = monthStr.split('-').map(Number);
    if (month === 12) {
        return `${year + 1}-01`;
    }
    return `${year}-${String(month + 1).padStart(2, '0')}`;
}

/**
 * Generate a unique dormitory code for LINE registration (e.g. HC-K7MN2P)
 * Excludes O, 0, I, 1 to avoid confusion
 */
export function generateDormCode(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = 'HC-';
    for (let i = 0; i < 6; i++) {
        code += chars[Math.floor(Math.random() * chars.length)];
    }
    return code;
}

/**
 * Validate meter reading
 */
export function validateReading(
    prevReading: number,
    currReading: number
): { valid: boolean; warning?: string } {
    if (currReading < prevReading) {
        return {
            valid: false,
            warning: 'เลขมิเตอร์ปัจจุบันน้อยกว่าเดือนก่อน (ยกเว้นกรณีมิเตอร์วนรอบใหม่)'
        };
    }
    if (currReading - prevReading > 500) {
        return {
            valid: true,
            warning: 'หน่วยการใช้สูงผิดปกติ กรุณาตรวจสอบอีกครั้ง'
        };
    }
    return { valid: true };
}
