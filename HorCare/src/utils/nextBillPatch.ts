// Next month's bill after a month's closing meter readings change. Pure (no Firebase), so the tests can import it;
// useFirestore re-exports it and uses it inside its transaction.
import type { CommonFee, DormConfig, MonthlyBill, Room } from '../types';
import { calculateFullBill, elecFlatFields, getEffectiveRates, rentForRecalc, roomFees } from './calculations';
import { adjustmentsTotal } from '../shared/billAdjustments';
import { isReadingOnly, readingFollows } from '../shared/meterReading';

/** Next month's bill recalculated from `bill`'s closing readings as its opening readings (its own closing readings unchanged). */
export function nextBillPatch(
    bill: MonthlyBill, nextMonthBill: MonthlyBill, room: Room, nextMonth: string, config: DormConfig, commonFees: CommonFee[],
): Partial<MonthlyBill> {
    // a vacant room's reading is never priced
    if (isReadingOnly(nextMonthBill)) return { ...readingFollows(bill, nextMonthBill), updated_at: new Date().toISOString() };
    // a rent-only bill has no meter charges: only its opening readings follow
    if (nextMonthBill.rent_only) return { prev_elec: bill.curr_elec, prev_water: bill.curr_water };
    const effectiveRent = rentForRecalc(['semester', 'yearly', 'daily'].includes(room.rent_type) ? 0 : (room.rent_amount ?? config.room_rent), nextMonthBill);
    const { electricityRate, waterConfig, electricityConfig } = getEffectiveRates(room, config);

    const calculation = calculateFullBill(
        bill.curr_elec, // New prev for next month
        nextMonthBill.curr_elec,
        bill.curr_water, // New prev for next month
        nextMonthBill.curr_water,
        config,
        effectiveRent,
        room.tenant_count,
        electricityRate,
        waterConfig,
        roomFees(commonFees, room),
        room.common_fee_overrides,
        nextMonth,
        electricityConfig
    );

    return {
        prev_elec: bill.curr_elec,
        prev_water: bill.curr_water,
        elec_units: calculation.elec_units,
        elec_bill: calculation.elec_bill,
        ...elecFlatFields(calculation, nextMonthBill),
        water_units: calculation.water_units,
        water_bill: calculation.water_bill,
        water_flat_amount: calculation.water_flat_amount,
        water_excess_units: calculation.water_excess_units,
        water_excess_amount: calculation.water_excess_amount,
        total_bill: calculation.total_bill + adjustmentsTotal(nextMonthBill),
        updated_at: new Date().toISOString()
    };
}
