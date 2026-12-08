/**
 * Money in another currency (ดอลลาร์ ยูโร หยวน จ๊าด กีบ ด่อง…) for tenants from abroad. The books stay in baht: a payment
 * in a foreign currency is recorded with the amount received, the rate used and its baht value (paid_amount), so the
 * ledger, the bank reconciliation and every report keep working in THB.
 *
 * Rates: free public sources, tried in order, cached for 30 minutes. They are mid-market rates the sources update about
 * once a day (not a bank's buying rate), so the owner can always type the rate the bank or money changer actually gave.
 * Pure except fetchThbRates (network + optional cache).
 */

export interface CurrencyInfo {
  code: string;
  /** Thai name */
  name: string;
  symbol: string;
  flag: string;
  /** decimals the currency is written with */
  decimals: number;
}

/** Currencies a Thai property is most likely to be paid in: neighbours' workers, tourists, expats. */
export const CURRENCIES: CurrencyInfo[] = [
  { code: 'THB', name: 'บาท', symbol: '฿', flag: '🇹🇭', decimals: 2 },
  { code: 'USD', name: 'ดอลลาร์สหรัฐ', symbol: '$', flag: '🇺🇸', decimals: 2 },
  { code: 'EUR', name: 'ยูโร', symbol: '€', flag: '🇪🇺', decimals: 2 },
  { code: 'GBP', name: 'ปอนด์สเตอร์ลิง', symbol: '£', flag: '🇬🇧', decimals: 2 },
  { code: 'CNY', name: 'หยวนจีน', symbol: '¥', flag: '🇨🇳', decimals: 2 },
  { code: 'JPY', name: 'เยนญี่ปุ่น', symbol: '¥', flag: '🇯🇵', decimals: 0 },
  { code: 'KRW', name: 'วอนเกาหลีใต้', symbol: '₩', flag: '🇰🇷', decimals: 0 },
  { code: 'SGD', name: 'ดอลลาร์สิงคโปร์', symbol: 'S$', flag: '🇸🇬', decimals: 2 },
  { code: 'MYR', name: 'ริงกิตมาเลเซีย', symbol: 'RM', flag: '🇲🇾', decimals: 2 },
  { code: 'HKD', name: 'ดอลลาร์ฮ่องกง', symbol: 'HK$', flag: '🇭🇰', decimals: 2 },
  { code: 'TWD', name: 'ดอลลาร์ไต้หวัน', symbol: 'NT$', flag: '🇹🇼', decimals: 0 },
  { code: 'AUD', name: 'ดอลลาร์ออสเตรเลีย', symbol: 'A$', flag: '🇦🇺', decimals: 2 },
  { code: 'INR', name: 'รูปีอินเดีย', symbol: '₹', flag: '🇮🇳', decimals: 2 },
  { code: 'MMK', name: 'จ๊าดเมียนมา', symbol: 'K', flag: '🇲🇲', decimals: 0 },
  { code: 'LAK', name: 'กีบลาว', symbol: '₭', flag: '🇱🇦', decimals: 0 },
  { code: 'KHR', name: 'เรียลกัมพูชา', symbol: '៛', flag: '🇰🇭', decimals: 0 },
  { code: 'VND', name: 'ด่องเวียดนาม', symbol: '₫', flag: '🇻🇳', decimals: 0 },
  { code: 'RUB', name: 'รูเบิลรัสเซีย', symbol: '₽', flag: '🇷🇺', decimals: 2 },
];

const BY_CODE = new Map(CURRENCIES.map(c => [c.code, c]));
export const currencyInfo = (code?: string | null): CurrencyInfo => BY_CODE.get((code || 'THB').toUpperCase()) ?? BY_CODE.get('THB')!;
export const isKnownCurrency = (code: unknown): code is string => typeof code === 'string' && BY_CODE.has(code.toUpperCase());

/** The currencies offered when taking a payment, before the owner picks their own. */
export const DEFAULT_ACCEPTED = ['USD', 'EUR', 'CNY', 'MMK', 'LAK'];

/** baht for one unit of each currency, e.g. { USD: 35.2, JPY: 0.234 } */
export type ThbRates = Record<string, number>;

export interface RateSnapshot {
  rates: ThbRates;
  /** when the source last updated its rates (ISO) */
  updated_at: string;
  /** when we fetched them (ISO) */
  fetched_at: string;
  source: string;
}

/** Amounts are rounded the way the currency is written (yen and kip have no decimals). */
export function roundIn(code: string, n: number): number {
  const d = currencyInfo(code).decimals;
  const f = 10 ** d;
  return Math.round(n * f) / f;
}

/** The baht value of an amount received in `code` at `rate` (baht per unit), to the satang. */
export const toThb = (amount: number, rate: number): number => Math.round(amount * rate * 100) / 100;

/** How much of `code` makes `thb` baht at `rate`. */
export const fromThb = (thb: number, code: string, rate: number): number => (rate > 0 ? roundIn(code, thb / rate) : 0);

/** "$120.50", "¥3,200", "฿4,676.00" */
export function formatMoney(amount: number, code = 'THB'): string {
  const c = currencyInfo(code);
  const n = Math.abs(Number(amount) || 0).toLocaleString('en-US', { minimumFractionDigits: c.decimals, maximumFractionDigits: c.decimals });
  return `${amount < 0 ? '-' : ''}${c.symbol}${n}`;
}

/** "USD 120.50" — unambiguous where several currencies share a sign (¥, $). */
export function formatCode(amount: number, code = 'THB'): string {
  const c = currencyInfo(code);
  return `${c.code} ${Math.abs(Number(amount) || 0).toLocaleString('en-US', { minimumFractionDigits: c.decimals, maximumFractionDigits: c.decimals })}`;
}

/** A rate written so it reads well: 35.2145 for USD, 0.0012 for VND. */
export function formatRate(rate: number): string {
  if (!(rate > 0)) return '-';
  const digits = rate >= 1 ? 6 : rate >= 0.01 ? 5 : 7;
  return Number(rate.toPrecision(digits)).toLocaleString('en-US', { maximumFractionDigits: 8 });
}

/** "USD 100.00 @ 35.2145 = ฿3,521.45" — one line for notes, the ledger and the receipt. */
export function fxNote(p: { paid_currency?: string | null; paid_foreign_amount?: number | null; fx_rate?: number | null; paid_amount?: number | null }): string {
  if (!p.paid_currency || p.paid_currency === 'THB' || !p.paid_foreign_amount || !p.fx_rate) return '';
  const thb = p.paid_amount ?? toThb(p.paid_foreign_amount, p.fx_rate);
  return `${formatCode(p.paid_foreign_amount, p.paid_currency)} @ ${formatRate(p.fx_rate)} = ${formatMoney(thb, 'THB')}`;
}

// ── sources ──────────────────────────────────────────────────────────────────

type Parser = (json: unknown) => { perThb: Record<string, number>; updated_at: string } | null;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** {rates per 1 THB} → {baht per 1 unit}; drops zeros and junk. */
export function invertRates(perThb: Record<string, unknown>): ThbRates {
  const out: ThbRates = { THB: 1 };
  for (const [k, v] of Object.entries(perThb)) {
    const code = k.toUpperCase();
    const n = Number(v);
    if (code !== 'THB' && /^[A-Z]{3}$/.test(code) && Number.isFinite(n) && n > 0) out[code] = 1 / n;
  }
  return out;
}

/** open.er-api.com/v6/latest/THB — { result: 'success', time_last_update_unix, rates: { USD: 0.029 } } */
export const parseErApi: Parser = j => {
  if (!isObj(j) || j.result !== 'success' || !isObj(j.rates)) return null;
  const t = Number(j.time_last_update_unix);
  return { perThb: j.rates as Record<string, number>, updated_at: t > 0 ? new Date(t * 1000).toISOString() : new Date().toISOString() };
};

/** currency-api (fawazahmed0) — { date: '2026-12-08', thb: { usd: 0.029 } } */
export const parseCurrencyApi: Parser = j => {
  if (!isObj(j) || !isObj(j.thb)) return null;
  const d = typeof j.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(j.date) ? `${j.date}T00:00:00Z` : new Date().toISOString();
  return { perThb: j.thb as Record<string, number>, updated_at: d };
};

/** frankfurter (ECB) — { base: 'THB', date: '2026-12-08', rates: { USD: 0.029 } } */
export const parseFrankfurter: Parser = j => {
  if (!isObj(j) || j.base !== 'THB' || !isObj(j.rates)) return null;
  const d = typeof j.date === 'string' ? `${j.date}T00:00:00Z` : new Date().toISOString();
  return { perThb: j.rates as Record<string, number>, updated_at: d };
};

export const RATE_SOURCES: { name: string; url: string; parse: Parser }[] = [
  { name: 'ExchangeRate-API', url: 'https://open.er-api.com/v6/latest/THB', parse: parseErApi },
  { name: 'Currency API', url: 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/thb.json', parse: parseCurrencyApi },
  { name: 'Currency API (สำรอง)', url: 'https://latest.currency-api.pages.dev/v1/currencies/thb.json', parse: parseCurrencyApi },
  { name: 'Frankfurter (ECB)', url: 'https://api.frankfurter.app/latest?from=THB', parse: parseFrankfurter },
];

export const RATE_CACHE_MS = 30 * 60_000;
const CACHE_KEY = 'horcare_fx_rates_v1';

function readCache(): RateSnapshot | null {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(CACHE_KEY) : null;
    const s = raw ? (JSON.parse(raw) as RateSnapshot) : null;
    return s && isObj(s.rates) && typeof s.fetched_at === 'string' ? s : null;
  } catch { return null; }
}
function writeCache(s: RateSnapshot) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(s)); } catch { /* storage blocked: fetch again next time */ }
}

/**
 * Baht per unit of every currency, from the first source that answers. A cached copy younger than 30 minutes is used
 * unless `force`; when every source fails, the last cached copy (any age) is returned so the owner still sees a rate.
 */
export async function fetchThbRates(opts: { force?: boolean; fetchImpl?: typeof fetch; now?: number } = {}): Promise<RateSnapshot> {
  const now = opts.now ?? Date.now();
  const cached = readCache();
  if (!opts.force && cached && now - Date.parse(cached.fetched_at) < RATE_CACHE_MS) return cached;
  const f = opts.fetchImpl ?? fetch;
  for (const s of RATE_SOURCES) {
    try {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 8000) : undefined;
      const res = await f(s.url, { signal: ctrl?.signal, cache: 'no-store' });
      if (timer) clearTimeout(timer);
      if (!res.ok) continue;
      const parsed = s.parse(await res.json());
      if (!parsed) continue;
      const rates = invertRates(parsed.perThb);
      if (!rates.USD) continue;
      const snap: RateSnapshot = { rates, updated_at: parsed.updated_at, fetched_at: new Date(now).toISOString(), source: s.name };
      writeCache(snap);
      return snap;
    } catch { /* next source */ }
  }
  if (cached) return cached;
  throw new Error('rates_unavailable');
}
