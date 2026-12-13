/**
 * F4 / F7 · funding (Markets plan §4.1 Harvest, §6.8). PURE apart from the injected readers.
 *
 *  - Hyperliquid pays funding every hour. A positive rate means longs pay shorts, so a short (Harvest, Shield)
 *    RECEIVES it; a negative rate means the short pays.
 *  - `fundingHistory` (a coin's hourly rates) and `userFunding` (what one account was paid or charged) both answer at
 *    most 500 rows per call, oldest first: readTimePaged pages them and fails closed when it can't finish.
 *  - The 90-day chart is per UTC day: the sum of that day's hourly rates (a day of +0.001% every hour is +0.024%).
 *    Partial days (today, the first day of the window) are kept and carry their hour count.
 */

export const FUNDING_PAGE = 500;
export const DAY_MS = 86_400_000;
export const FUNDING_DAYS = 90;

/** A read that could not be completed (too many rows, no progress, an unreadable answer). */
export class PagedReadError extends Error {
  constructor(message = 'Couldn’t read the funding history. Try again.') { super(message); this.name = 'PagedReadError'; }
}

/**
 * Rows since `startTime`, paged by `time` (each page starts 1 ms after the last row seen). Rows at the same time as the
 * page boundary are de-duplicated by `key`. Throws past `maxPages` or on an answer that isn't a list.
 */
export async function readTimePaged<T extends { time: number }>(
  read: (startTime: number) => Promise<unknown>,
  startTime: number,
  options: { maxPages?: number; pageSize?: number; key?: (row: T) => string } = {},
): Promise<T[]> {
  const maxPages = options.maxPages ?? 10;
  const pageSize = options.pageSize ?? FUNDING_PAGE;
  const key = options.key ?? ((row: T) => `${row.time}|${JSON.stringify(row)}`);
  const seen = new Set<string>();
  const out: T[] = [];
  let from = Math.max(0, Math.floor(startTime));
  for (let page = 0; page < maxPages; page += 1) {
    const answer = await read(from);
    if (!Array.isArray(answer)) throw new PagedReadError();
    for (const row of answer as T[]) {
      if (!row || !Number.isFinite(Number(row.time))) continue;
      const id = key(row);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(row);
    }
    if (answer.length < pageSize) return out.sort((a, b) => a.time - b.time);
    const last = Math.max(...(answer as T[]).map((row) => Number(row?.time) || 0));
    if (!(last >= from)) throw new PagedReadError();
    from = last + 1;
  }
  throw new PagedReadError();
}

/** One hourly row of `fundingHistory`. */
export type FundingRateRow = { coin?: string; fundingRate: string | number; premium?: string | number; time: number };
/** One day on the chart: `rate` = the sum of its hourly rates (0.00024 = 0.024%), `hours` = rows that day. */
export type FundingDay = { day: string; t: number; rate: number; hours: number };

const dayStart = (ms: number) => Math.floor(ms / DAY_MS) * DAY_MS;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Hourly rows → one entry per UTC day over the last `days` days (oldest first). Bad rows are skipped. */
export function dailyFunding(rows: readonly FundingRateRow[], now: number, days = FUNDING_DAYS): FundingDay[] {
  const from = dayStart(now) - (days - 1) * DAY_MS;
  const byDay = new Map<number, FundingDay>();
  for (const row of rows) {
    const time = Number(row?.time);
    const rate = Number(row?.fundingRate);
    if (!Number.isFinite(time) || !Number.isFinite(rate) || time < from || time > now) continue;
    const t = dayStart(time);
    const entry = byDay.get(t) ?? { day: isoDay(t), t, rate: 0, hours: 0 };
    entry.rate += rate;
    entry.hours += 1;
    byDay.set(t, entry);
  }
  return [...byDay.values()].sort((a, b) => a.t - b.t);
}

/** Days on which shorts paid (the rate was negative). */
export const negativeDays = (days: readonly FundingDay[]) => days.filter((day) => day.rate < 0).length;

/** The newest hourly rate (null with none). */
export function latestRate(rows: readonly FundingRateRow[]): number | null {
  let best: FundingRateRow | null = null;
  for (const row of rows) if (Number.isFinite(Number(row?.fundingRate)) && (!best || row.time > best.time)) best = row;
  return best ? Number(best.fundingRate) : null;
}

/** One `userFunding` entry: `usdc` is what the account received (+) or paid (−) that hour on `coin`. */
export type UserFundingEntry = { time: number; hash?: string; delta: { type: string; coin: string; usdc: string | number; szi?: string | number; fundingRate?: string | number } };

/** userFunding rows: the hash + coin + time identify a payment (several coins settle in one hash). */
export const userFundingKey = (row: UserFundingEntry) => `${row.time}|${row.hash ?? ''}|${row.delta?.coin ?? ''}`;

/**
 * Funding actually paid to (+) or by (−) the account on `coin` from `since` on, only while it was SHORT there
 * (a long paid before on the same coin is not Harvest's or Shield's). `payments` = hours counted (0: nothing yet).
 */
export function fundingPaidUsd(entries: readonly UserFundingEntry[], coin: string, since: number): { usd: number; payments: number } {
  let usd = 0;
  let payments = 0;
  for (const entry of entries) {
    if (!entry || entry.delta?.type !== 'funding' || entry.delta.coin !== coin || !(Number(entry.time) >= since)) continue;
    const szi = Number(entry.delta.szi);
    if (Number.isFinite(szi) && szi > 0) continue;
    const value = Number(entry.delta.usdc);
    if (!Number.isFinite(value)) continue;
    usd += value;
    payments += 1;
  }
  return { usd: Math.round(usd * 1e6) / 1e6, payments };
}

/** Hourly rate as a percent with 4 decimals: 0.0000125 → "+0.0013%". */
export function fmtRate(rate: number | null, digits = 4): string {
  if (rate === null || !Number.isFinite(rate)) return '–';
  const pct = rate * 100;
  const rounded = Number(pct.toFixed(digits));
  const body = Math.abs(rounded).toFixed(digits);
  return rounded > 0 ? `+${body}%` : rounded < 0 ? `−${body}%` : `${body}%`;
}
