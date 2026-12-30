// A vacant room's meters are read every month like any other room's, but nobody is billed for them.
//
// The reading is kept in the same place as the month's bill (bill_<room>_<month>) with `is_saved: false` and every
// amount 0: next month's opening readings, "recorded x of y" and the month's lock work as for a bill, while every total,
// reminder, LINE send, ledger entry and tenant page already leaves out a bill that is not saved. It has no field of its
// own on purpose: firestore.rules lists the fields meter recording may write, and housekeepers write this directly.
import type { MonthlyBill } from '../types/index.js';

type SavedFlag = { is_saved?: boolean } | null | undefined;

/** Only a meter reading: recorded, never billed. (`is_saved` missing = a bill from before the flag: it counts.) */
export const isReadingOnly = (b: SavedFlag): boolean => !!b && b.is_saved === false;

/** A bill that counts in totals. */
export const isBilled = (b: SavedFlag): boolean => !!b && b.is_saved !== false;

/** The room's meters are done for the month: billed, or a vacant room's reading. */
export const isRecorded = (b: SavedFlag): boolean => !!b && (b.is_saved === true || b.is_saved === false);

/** Every amount of a bill at zero; readings and units stay. */
export const ZERO_AMOUNTS = {
    elec_bill: 0, water_bill: 0, water_flat_amount: 0, water_excess_units: 0, water_excess_amount: 0,
    common_fee: 0, room_rent: 0, total_bill: 0,
} as const;

/** Units used between two readings (never negative, as on a bill). */
export const unitsBetween = (prev: number, curr: number): number => Math.max(0, (Number(curr) || 0) - (Number(prev) || 0));

/** The document of a vacant room's reading. */
export function readingDoc(
    room: { id: string; room_number: string }, month: string,
    r: { prevElec: number; currElec: number; prevWater: number; currWater: number }, now: string,
): MonthlyBill {
    return {
        id: `bill_${room.id}_${month}`, room_id: room.id, room_number: room.room_number, month,
        prev_elec: r.prevElec, curr_elec: r.currElec, elec_units: unitsBetween(r.prevElec, r.currElec),
        prev_water: r.prevWater, curr_water: r.currWater, water_units: unitsBetween(r.prevWater, r.currWater),
        ...ZERO_AMOUNTS, applied_common_fees: [],
        is_saved: false, is_locked: false, is_notified: false, created_at: now, updated_at: now,
    };
}

/** Next month's reading when this month's closing readings change: only where it starts, and the units. */
export function readingFollows(closing: { curr_elec: number; curr_water: number }, next: { curr_elec: number; curr_water: number }) {
    return {
        prev_elec: closing.curr_elec, prev_water: closing.curr_water,
        elec_units: unitsBetween(closing.curr_elec, next.curr_elec), water_units: unitsBetween(closing.curr_water, next.curr_water),
    };
}
