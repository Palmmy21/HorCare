// Rent for a month the tenant only partly lived in (moved in or out mid-month). Pure.
import type { RentProrate } from '../types/index.js';

export interface Stay {
    /** move-in date 'YYYY-MM-DD' */
    from?: string | null;
    /** move-out date 'YYYY-MM-DD' (the last night stayed) */
    to?: string | null;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const daysIn = (month: string) => {
    const [y, m] = month.split('-').map(Number);
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

/**
 * The part of `month` ('YYYY-MM') a stay covers, when it is only part of it: the first and last day billed. null = the
 * whole month (no dates, dates outside this month, or dates that contradict each other). This is all a bill needs to
 * know about a tenant's dates, so it is what /api/room-tenancy gives people who may not read tenants.
 */
export function stayInMonth(month: string, stay: Stay | null | undefined): { from: string; to: string } | null {
    if (!stay) return null;
    const first = `${month}-01`;
    const last = `${month}-${String(daysIn(month)).padStart(2, '0')}`;
    const from = stay.from && ISO.test(stay.from) && stay.from > first && stay.from <= last ? stay.from : first;
    const to = stay.to && ISO.test(stay.to) && stay.to >= first && stay.to < last ? stay.to : last;
    if (from === first && to === last) return null;
    return from > to ? null : { from, to };
}

/**
 * Prorated rent for `month` ('YYYY-MM'), counting days stayed inclusively. Returns null when the full month is billed:
 * no dates, dates outside this month, or a stay that covers it. A move-in after the move-out, or a stay that does
 * not touch the month, is ignored (full rent) rather than billing zero by mistake.
 */
export function prorateRent(fullRent: number, month: string, stay: Stay | null | undefined): RentProrate | null {
    const part = fullRent > 0 ? stayInMonth(month, stay) : null;
    if (!part) return null;
    const days = Number(part.to.slice(8)) - Number(part.from.slice(8)) + 1;
    return { days, days_in_month: daysIn(month), full_rent: fullRent, ...part };
}

/** Rent to bill: the prorated amount (rounded to whole baht) when it applies, otherwise the full rent. */
export function proratedAmount(fullRent: number, p: RentProrate | null): number {
    return p ? Math.round((fullRent * p.days) / p.days_in_month) : fullRent;
}

/**
 * What a room's bill charges for rent this month. null = the property bills by days and the dates have not been read
 * (still loading, or the read failed): the bill has to wait, because the full rent could be wrong.
 */
export function monthRent(i: {
    fullRent: number; roomId: string; month: string;
    /** config.prorate_rent */
    byDays: boolean | undefined;
    /** Part-month stays per room; a room that is not listed stayed the whole month. undefined = not read. */
    stays: Record<string, Stay> | undefined;
}): { rent: number; prorate: RentProrate | null } | null {
    if (!i.byDays || !(i.fullRent > 0)) return { rent: i.fullRent, prorate: null };
    if (!i.stays) return null;
    const prorate = prorateRent(i.fullRent, i.month, i.stays[i.roomId]);
    return { rent: proratedAmount(i.fullRent, prorate), prorate };
}
