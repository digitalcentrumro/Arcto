import { cached } from './redis';

/**
 * F7 FX rates (Markets plan §6.8): daily USD → EUR, GBP, … from the European Central Bank's euro foreign exchange
 * reference rates (free, keyless, public: the ECB Data Portal's SDMX API, series EXR.D.<CUR>.EUR.SP00.A). The ECB quotes
 * every currency per euro (1 EUR = x CUR), published once per TARGET business day around 16:00 CET; no rates on
 * weekends and TARGET holidays. A USD → CUR rate for a day is CUR-per-EUR ÷ USD-per-EUR of that day (EUR: 1 ÷ USD-per-EUR).
 *
 * `usdRates(currency, year)`: every published day of that year (plus the last days of the year before, so 1 January
 * has a rate), cached per currency and year (6 h for the current year, 7 days for past years; the last good copy is
 * served for 3 more days if the ECB is down). `rateOn(table, day)`: the rate of that day, or of the last earlier
 * published day (never later, never more than MAX_GAP_DAYS back): the statement shows which date it used.
 * Anything unreadable → an error (callers show USD only; no rate is ever made up).
 */

/** Currencies the ECB publishes daily that the Tax pack offers (plus EUR itself). Codes only, no country formats. */
export const FX_CURRENCIES = [
  'EUR', 'GBP', 'CHF', 'JPY', 'CAD', 'AUD', 'NZD', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'RON', 'ISK',
  'SGD', 'HKD', 'KRW', 'INR', 'CNY', 'BRL', 'MXN', 'ZAR', 'TRY', 'ILS',
] as const;
export type FxCurrency = typeof FX_CURRENCIES[number];
export const isFxCurrency = (value: unknown): value is FxCurrency => typeof value === 'string' && (FX_CURRENCIES as readonly string[]).includes(value);

export const FX_SOURCE = {
  name: 'ECB euro reference rates',
  url: 'https://data.ecb.europa.eu/data/datasets/EXR',
} as const;

/** A day's rate is used for later days only this far ahead (Easter, Christmas: at most 4–5 days without a rate). */
export const MAX_GAP_DAYS = 10;
/** Rows of the year before fetched too, so 1 January (no ECB rate) uses the last rate of December. */
const LOOKBACK_DAYS = 14;
const DAY_MS = 86_400_000;

/** USD → currency, per published day, oldest first. */
export type FxTable = { currency: FxCurrency; source: typeof FX_SOURCE.name; days: Array<[day: string, rate: number]> };
export type FxRate = { rate: number; date: string };

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Splits one CSV line (quoted fields with commas and "" escapes). */
function csvCells(line: string): string[] {
  const cells: string[] = [];
  let cell = ''; let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { cells.push(cell); cell = ''; } else cell += ch;
  }
  cells.push(cell);
  return cells;
}

/** Pure: the ECB's csvdata answer → currency → day → units per EUR. Rows with no value or a bad day are skipped. */
export function parseEcbCsv(text: string): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  if (!lines.length) return out;
  const head = csvCells(lines[0]).map((cell) => cell.trim().toUpperCase());
  const iCur = head.indexOf('CURRENCY'); const iDenom = head.indexOf('CURRENCY_DENOM');
  const iDay = head.indexOf('TIME_PERIOD'); const iValue = head.indexOf('OBS_VALUE');
  if (iCur < 0 || iDay < 0 || iValue < 0) return out;
  for (const line of lines.slice(1)) {
    const cells = csvCells(line);
    if (iDenom >= 0 && cells[iDenom] && cells[iDenom] !== 'EUR') continue;
    const currency = cells[iCur]?.trim(); const day = cells[iDay]?.trim(); const value = Number(cells[iValue]);
    if (!currency || !DAY_RE.test(day ?? '') || !(value > 0) || !Number.isFinite(value)) continue;
    if (!out.has(currency)) out.set(currency, new Map());
    out.get(currency)!.set(day, value);
  }
  return out;
}

/** Pure: USD → currency per day from the per-EUR rates (only days with both values). */
export function usdTableFrom(perEur: Map<string, Map<string, number>>, currency: FxCurrency): FxTable {
  const usd = perEur.get('USD') ?? new Map<string, number>();
  const cur = currency === 'EUR' ? null : perEur.get(currency) ?? new Map<string, number>();
  const days: Array<[string, number]> = [];
  for (const [day, usdPerEur] of usd) {
    const curPerEur = cur ? cur.get(day) : 1;
    if (!curPerEur || !(usdPerEur > 0)) continue;
    days.push([day, curPerEur / usdPerEur]);
  }
  days.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return { currency, source: FX_SOURCE.name, days };
}

/** The rate for `day` (YYYY-MM-DD): that day's, else the last earlier published day within MAX_GAP_DAYS; null otherwise. */
export function rateOn(table: FxTable, day: string): FxRate | null {
  const { days } = table;
  let lo = 0; let hi = days.length - 1; let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (days[mid][0] <= day) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (found < 0) return null;
  const [date, rate] = days[found];
  const gap = (Date.parse(`${day}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / DAY_MS;
  return gap <= MAX_GAP_DAYS ? { rate, date } : null;
}

/** The ECB request for a currency and a day range (the series key carries only codes from FX_CURRENCIES). */
export function ecbUrl(currency: FxCurrency, from: string, to: string): string {
  const key = currency === 'EUR' ? 'USD' : `USD+${currency}`;
  return `https://data-api.ecb.europa.eu/service/data/EXR/D.${key}.EUR.SP00.A?startPeriod=${from}&endPeriod=${to}&format=csvdata&detail=dataonly`;
}

export type FxDeps = {
  /** Returns the CSV text of an ECB answer (throws on a failed request). */
  fetchText: (url: string) => Promise<string>;
  now: () => number;
  /** Read-through cache (Redis + memory by default). */
  cache: <T>(key: string, ttlSeconds: number, load: () => Promise<T>) => Promise<T>;
};

/** A year of two daily series is ≈ 100 KB; anything far larger is not a rates answer. */
export const ECB_MAX_BYTES = 2_000_000;
const httpText = async (url: string) => {
  const response = await fetch(url, { headers: { accept: 'text/csv' }, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`ECB rates returned ${response.status}`);
  if (Number(response.headers.get('content-length') || 0) > ECB_MAX_BYTES) throw new Error('ECB rates: answer too large.');
  const text = await response.text();
  if (text.length > ECB_MAX_BYTES) throw new Error('ECB rates: answer too large.');
  return text;
};

let depsOverride: Partial<FxDeps> | null = null;
/** Tests: replace the fetch, clock or cache. */
export function setFxDepsForTests(deps: Partial<FxDeps> | null) { depsOverride = deps; }

function fxDeps(): FxDeps {
  return {
    fetchText: depsOverride?.fetchText ?? httpText,
    now: depsOverride?.now ?? Date.now,
    cache: depsOverride?.cache ?? (<T>(key: string, ttl: number, load: () => Promise<T>) => cached<T>(key, ttl, load, { staleSeconds: 3 * 86_400 })),
  };
}

/**
 * USD → currency for every published day of `year` (and the last two weeks of the year before). Throws when the ECB
 * can't be read or answers nothing usable.
 */
export async function usdRates(currency: FxCurrency, year: number, deps: FxDeps = fxDeps()): Promise<FxTable> {
  if (!isFxCurrency(currency)) throw new Error('Unknown currency.');
  if (!Number.isInteger(year) || year < 1999) throw new Error('Invalid year.');
  const nowYear = new Date(deps.now()).getUTCFullYear();
  if (year > nowYear) throw new Error('Invalid year.');
  const from = utcDay(Date.UTC(year, 0, 1) - LOOKBACK_DAYS * DAY_MS);
  const to = year === nowYear ? utcDay(deps.now()) : `${year}-12-31`;
  const ttl = year === nowYear ? 6 * 3_600 : 7 * 86_400;
  return deps.cache<FxTable>(`fx:ecb:v1:${currency}:${year}`, ttl, async () => {
    const table = usdTableFrom(parseEcbCsv(await deps.fetchText(ecbUrl(currency, from, to))), currency);
    if (!table.days.length) throw new Error('ECB rates: nothing usable.');
    return table;
  });
}
