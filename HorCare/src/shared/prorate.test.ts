import { describe, expect, it } from 'vitest';
import { monthRent, prorateRent, proratedAmount, stayInMonth } from './prorate';

describe('prorateRent', () => {
  it('bills the days from a mid-month move-in', () => {
    const p = prorateRent(3100, '2026-10', { from: '2026-10-21' });
    expect(p).toMatchObject({ days: 11, days_in_month: 31, from: '2026-10-21', to: '2026-10-31' });
    expect(proratedAmount(3100, p)).toBe(1100);
  });
  it('bills the days up to a mid-month move-out', () => {
    const p = prorateRent(3000, '2026-11', { from: '2025-06-01', to: '2026-11-10' });
    expect(p).toMatchObject({ days: 10, days_in_month: 30, from: '2026-11-01', to: '2026-11-10' });
    expect(proratedAmount(3000, p)).toBe(1000);
  });
  it('handles moving in and out in the same month', () => {
    expect(prorateRent(2800, '2026-02', { from: '2026-02-10', to: '2026-02-16' })).toMatchObject({ days: 7, days_in_month: 28 });
  });
  it('bills the full month when the dates do not cut into it', () => {
    expect(prorateRent(3500, '2026-10', null)).toBeNull();
    expect(prorateRent(3500, '2026-10', { from: '2026-10-01' })).toBeNull();
    expect(prorateRent(3500, '2026-10', { from: '2026-03-15', to: '2027-01-31' })).toBeNull();
    expect(prorateRent(3500, '2026-10', { to: '2026-10-31' })).toBeNull();
    expect(prorateRent(3500, '2026-10', { from: '2026-10-20', to: '2026-10-05' })).toBeNull(); // inconsistent dates
    expect(prorateRent(0, '2026-10', { from: '2026-10-20' })).toBeNull();
    expect(proratedAmount(3500, null)).toBe(3500);
  });
});

describe('stayInMonth', () => {
  it('gives only the days of a part-month stay, cut to the month, and the same rent as the full dates', () => {
    expect(stayInMonth('2026-12', { from: '2026-12-15' })).toEqual({ from: '2026-12-15', to: '2026-12-31' });
    expect(stayInMonth('2026-12', { from: '2025-03-02', to: '2026-12-10' })).toEqual({ from: '2026-12-01', to: '2026-12-10' });
    for (const stay of [null, {}, { from: '2026-12-01' }, { from: '2025-01-09', to: '2027-02-01' }, { from: '2027-01-15' }, { from: '2026-12-20', to: '2026-12-05' }]) {
      expect(stayInMonth('2026-12', stay)).toBeNull();
    }
    const full = { from: '2025-03-02', to: '2026-12-10' };
    expect(prorateRent(3100, '2026-12', stayInMonth('2026-12', full))).toEqual(prorateRent(3100, '2026-12', full));
  });
});

describe('monthRent', () => {
  const of = (over: object) => monthRent({ fullRent: 3100, roomId: 'r1', month: '2026-12', byDays: true, stays: { r1: { from: '2026-12-15', to: '2026-12-31' } }, ...over });
  it('bills the days stayed, and the whole month for a room that is not listed', () => {
    expect(of({})).toMatchObject({ rent: 1700, prorate: { days: 17, days_in_month: 31, full_rent: 3100 } });
    expect(of({ roomId: 'r2' })).toEqual({ rent: 3100, prorate: null });
  });
  it('is not known while the days have not been read, never the full rent', () => {
    expect(of({ stays: undefined })).toBeNull();
    expect(of({ stays: undefined, fullRent: 0 })).toEqual({ rent: 0, prorate: null }); // no rent on this bill: nothing to wait for
  });
  it('with the setting off it is the full rent, whatever is known', () => {
    for (const byDays of [false, undefined]) for (const stays of [undefined, { r1: { from: '2026-12-15' } }]) expect(of({ byDays, stays })).toEqual({ rent: 3100, prorate: null });
  });
});
