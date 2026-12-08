import { describe, expect, it } from 'vitest';
import {
  fetchThbRates, formatCode, formatMoney, formatRate, fromThb, fxNote, invertRates,
  parseCurrencyApi, parseErApi, parseFrankfurter, roundIn, toThb,
} from './currency';

describe('conversion', () => {
  it('turns a foreign amount into baht to the satang', () => {
    expect(toThb(100, 35.2145)).toBe(3521.45);
    expect(toThb(3000, 0.2341)).toBe(702.3);
  });
  it('works out how much foreign money makes a baht amount, rounded the way the currency is written', () => {
    expect(fromThb(4676, 'USD', 35.2)).toBe(132.84);
    expect(fromThb(4676, 'JPY', 0.234)).toBe(19983);
    expect(fromThb(100, 'USD', 0)).toBe(0);
    expect(roundIn('LAK', 1234.6)).toBe(1235);
  });
});

describe('formatting', () => {
  it('writes money with its sign or code', () => {
    expect(formatMoney(120.5, 'USD')).toBe('$120.50');
    expect(formatMoney(3200, 'JPY')).toBe('¥3,200');
    expect(formatMoney(-50, 'THB')).toBe('-฿50.00');
    expect(formatCode(120.5, 'usd')).toBe('USD 120.50');
  });
  it('writes a rate with enough digits', () => {
    expect(formatRate(35.21449)).toBe('35.2145');
    expect(formatRate(0.00134567)).toBe('0.00134567');
    expect(formatRate(0)).toBe('-');
  });
  it('notes a foreign payment in one line, nothing for baht', () => {
    expect(fxNote({ paid_currency: 'USD', paid_foreign_amount: 100, fx_rate: 35.2, paid_amount: 3520 })).toBe('USD 100.00 @ 35.2 = ฿3,520.00');
    expect(fxNote({ paid_currency: 'THB', paid_foreign_amount: 100, fx_rate: 1 })).toBe('');
    expect(fxNote({})).toBe('');
  });
});

describe('rate sources', () => {
  it('inverts rates per baht into baht per unit and drops junk', () => {
    const r = invertRates({ USD: 0.028, jpy: 4, XX: 1, EUR: 0, THB: 1 });
    expect(r.THB).toBe(1);
    expect(r.USD).toBeCloseTo(35.714, 3);
    expect(r.JPY).toBe(0.25);
    expect(r.EUR).toBeUndefined();
    expect(r.XX).toBeUndefined();
  });
  it('reads each source format', () => {
    expect(parseErApi({ result: 'success', time_last_update_unix: 1765152000, rates: { USD: 0.03 } })?.updated_at).toBe('2025-12-08T00:00:00.000Z');
    expect(parseErApi({ result: 'error' })).toBeNull();
    expect(parseCurrencyApi({ date: '2026-12-08', thb: { usd: 0.03 } })).toEqual({ perThb: { usd: 0.03 }, updated_at: '2026-12-08T00:00:00Z' });
    expect(parseFrankfurter({ base: 'THB', date: '2026-12-08', rates: { USD: 0.03 } })?.perThb.USD).toBe(0.03);
    expect(parseFrankfurter({ base: 'EUR', rates: {} })).toBeNull();
  });
  it('falls through to the next source when one fails', async () => {
    const seen: string[] = [];
    const fake = (async (url: string) => {
      seen.push(url);
      if (url.includes('er-api')) return { ok: false, json: async () => ({}) };
      return { ok: true, json: async () => ({ date: '2026-12-08', thb: { usd: 0.0285, eur: 0.026 } }) };
    }) as unknown as typeof fetch;
    const s = await fetchThbRates({ force: true, fetchImpl: fake, now: Date.parse('2026-12-08T05:00:00Z') });
    expect(seen).toHaveLength(2);
    expect(s.source).toBe('Currency API');
    expect(s.rates.USD).toBeCloseTo(35.088, 3);
    expect(s.fetched_at).toBe('2026-12-08T05:00:00.000Z');
  });
  it('says so when no source answers and nothing is cached', async () => {
    const down = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    await expect(fetchThbRates({ force: true, fetchImpl: down })).rejects.toThrow('rates_unavailable');
  });
});
