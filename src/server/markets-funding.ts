import { HARVEST_PERPS } from '../lib/markets/hedge/coins';
import { dailyFunding, DAY_MS, FUNDING_DAYS, FUNDING_PAGE, latestRate, negativeDays, PagedReadError, type FundingDay, type FundingRateRow } from '../lib/markets/hedge/funding';
import { HL_NETWORKS, type HlNetworkName } from '../lib/markets/network';
import { cached, cacheGet, cacheSet, sharedBudget } from './redis';

/**
 * F7 · funding-rate history for Harvest (Markets plan §4.1, §6.8): a coin's last 90 days of hourly funding from
 * Hyperliquid (`fundingHistory`), summed per UTC day.
 *
 *  - The summary is cached for an hour (Redis, else this process's memory) with a two-day stale copy served when a
 *    refresh fails.
 *  - The hourly rows themselves are kept (3 days) with `through`, the time they are complete up to, so a refresh reads
 *    only what is newer: about one call per coin per hour. Each call asks for at most FUNDING_SPAN_HOURS hours
 *    (`endTime`); the rows are SAVED AFTER EVERY CALL, so a cold start (90 days ≈ 8 calls) that runs out of budget keeps
 *    what it read and the next request goes on from there (warm-up makes progress across requests).
 *  - Only Harvest's perps (lib/markets/hedge/coins.ts HARVEST_PERPS) and the two networks are accepted, so the route
 *    can't be used to fan out reads.
 *
 * Weight budget (Hyperliquid: 1,200 REST weight a minute per IP, shared): fundingHistory costs 20 + 1 per 20 rows, and
 * a span of 300 hours answers at most 300 hourly rows → ≤ 35 weight a call. Every instance together makes at most
 * FUNDING_CALLS_PER_MIN call a minute (sharedBudget: fixed minute windows, so any 60 s stretch sees at most two) →
 * ≤ 70 weight a minute worst case. With the positions route (≤ 780, markets-positions.ts) and the archive (240,
 * markets-archive.ts) the server stays at ≤ 1,090 a minute. A call waits for the budget up to BUDGET_WAIT_MS, then the
 * refresh fails (rows read so far are kept) and the stale copy is served.
 */

export const FUNDING_TTL_SECONDS = 3600;
export const FUNDING_STALE_SECONDS = 2 * 86_400;
const ROWS_TTL_SECONDS = 3 * 86_400;
/** Hard cap on fundingHistory calls from this module, all instances (fixed windows: ≤ 2 in any 60 s stretch). */
export const FUNDING_CALLS_PER_MIN = 1;
/** Hours asked for per call (`endTime`): hourly funding → at most this many rows in one answer. */
export const FUNDING_SPAN_HOURS = 300;
const SPAN_MS = FUNDING_SPAN_HOURS * 3_600_000;
/** Hyperliquid weight of one fundingHistory call returning `rows` rows: 20 + 1 per 20 rows. */
export const fundingCallWeight = (rows: number) => 20 + Math.ceil(Math.max(0, rows) / 20);
/** This module's worst case in any 60 s: two fixed minute windows × calls × the largest answer (70). */
export const FUNDING_WORST_WEIGHT_PER_MIN = 2 * FUNDING_CALLS_PER_MIN * fundingCallWeight(FUNDING_SPAN_HOURS);
const BUDGET_WAIT_MS = 25_000;
/** Calls one refresh may make (the 90-day window is ≈ 8 spans; a full 500-row answer goes on from its last row). */
const MAX_CALLS = 12;
/** The newest stretch may still be settling: a span ending this close to now counts as complete only up to its newest row. */
const LATE_MS = 10 * 60_000;

export type FundingHistory = {
  coin: string;
  network: HlNetworkName;
  /** One entry per UTC day, oldest first: `rate` = sum of that day's hourly rates (positive: shorts were paid). */
  days: FundingDay[];
  /** The newest hourly rate. */
  nowRate: number | null;
  negativeDays: number;
  /** Hourly rows in the window. */
  hours: number;
  updatedAt: number;
};

export const isFundingCoin = (coin: unknown): coin is string => typeof coin === 'string' && HARVEST_PERPS.includes(coin);
export const isNetworkName = (value: unknown): value is HlNetworkName => value === 'mainnet' || value === 'testnet';

/** Compact rows as stored: [time, rate]. */
type Row = [number, number];
/** What is kept between refreshes: the rows and the time they are complete up to. */
export type FundingRowsState = { rows: Row[]; through: number };

export type FundingDeps = {
  /** POSTs one info request to the network's Hyperliquid info URL (raw JSON). */
  fetchInfo: (network: HlNetworkName, body: Record<string, unknown>) => Promise<unknown>;
  now?: () => number;
  /** Called after every call with the rows so far (a failing save never stops the read). */
  save?: (state: FundingRowsState) => Promise<void> | void;
};

const windowStart = (now: number) => Math.floor(now / DAY_MS) * DAY_MS - (FUNDING_DAYS - 1) * DAY_MS;

/**
 * The window's hourly rows: `known` rows still inside it, plus whatever Hyperliquid has after the time they are
 * complete up to (`through`; with plain rows, the newest one; all of the window when nothing is known). Read in spans
 * of FUNDING_SPAN_HOURS, saved after each (`deps.save`). Throws when the read can't be completed — what was read
 * before the failure is saved.
 */
export async function fundingRows(coin: string, network: HlNetworkName, deps: FundingDeps, known: readonly Row[] | FundingRowsState = []): Promise<Row[]> {
  if (!isFundingCoin(coin)) throw new Error('Unknown coin');
  const now = (deps.now ?? Date.now)();
  const start = windowStart(now);
  const list: readonly Row[] = Array.isArray(known) ? known : Array.isArray((known as FundingRowsState)?.rows) ? (known as FundingRowsState).rows : [];
  const kept = list.filter((row) => Array.isArray(row) && Number.isFinite(row[0]) && Number.isFinite(row[1]) && row[0] >= start && row[0] <= now);
  const byTime = new Map<number, number>(kept.map((row) => [row[0], row[1]]));
  const marked = Array.isArray(known) ? Number.NaN : Number((known as FundingRowsState)?.through);
  let through = Math.min(now, Math.max(start - 1, ...kept.map((row) => row[0]), Number.isFinite(marked) ? marked : start - 1));
  const sorted = () => [...byTime].sort((a, b) => a[0] - b[0]);

  let from = through + 1;
  for (let call = 0; from <= now; call += 1) {
    if (call >= MAX_CALLS) throw new PagedReadError();
    const end = Math.min(now, from + SPAN_MS - 1);
    const answer = await deps.fetchInfo(network, { type: 'fundingHistory', coin, startTime: from, endTime: end });
    if (!Array.isArray(answer)) throw new PagedReadError();
    let last = Number.NEGATIVE_INFINITY;
    for (const row of answer as FundingRateRow[]) {
      const time = Number(row?.time);
      const rate = Number(row?.fundingRate);
      if (!Number.isFinite(time) || !Number.isFinite(rate)) continue;
      if (time >= start && time <= now) byTime.set(time, rate);
      if (time >= from && time <= end) last = Math.max(last, time);
    }
    if (answer.length >= FUNDING_PAGE) {
      // A full answer may be cut short: go on from its newest row.
      if (!(last >= from)) throw new PagedReadError();
      through = last;
      from = last + 1;
    } else {
      if (end <= now - LATE_MS) through = end;
      else if (last >= from) through = Math.max(through, last);
      from = end + 1;
    }
    try { await deps.save?.({ rows: sorted(), through }); } catch { /* the next refresh reads it again */ }
  }
  return sorted();
}

/** The day summary of a window's rows. */
export function summarize(coin: string, network: HlNetworkName, rows: readonly Row[], now: number): FundingHistory {
  const list = rows.map(([time, rate]) => ({ time, fundingRate: rate }));
  const days = dailyFunding(list, now);
  return { coin, network, days, nowRate: latestRate(list), negativeDays: negativeDays(days), hours: rows.length, updatedAt: now };
}

/** Reads and builds a coin's 90-day history (no cache). */
export async function buildFundingHistory(coin: string, network: HlNetworkName, deps: FundingDeps, known: readonly Row[] | FundingRowsState = []): Promise<FundingHistory> {
  const rows = await fundingRows(coin, network, deps, known);
  return summarize(coin, network, rows, (deps.now ?? Date.now)());
}

async function hlInfo(network: HlNetworkName, body: Record<string, unknown>): Promise<unknown> {
  const deadline = Date.now() + BUDGET_WAIT_MS;
  for (;;) {
    const wait = await sharedBudget('markets-funding-hl', FUNDING_CALLS_PER_MIN, 60).catch(() => 0);
    if (!wait) break;
    if (Date.now() + wait * 1000 > deadline) throw new Error(`Hyperliquid budget: wait ${wait}s`);
    await new Promise((resolve) => setTimeout(resolve, wait * 1000));
  }
  const response = await fetch(HL_NETWORKS[network].infoUrl, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(6_000),
  });
  if (!response.ok) throw new Error(`Hyperliquid ${response.status}`);
  return response.json();
}

/** Where a coin's rows are kept between refreshes (v2: rows + `through`). */
export const fundingRowsKey = (network: HlNetworkName, coin: string) => `markets-funding:rows:v2:${network}:${coin}`;

/** A coin's history, cached (one hour; a two-day stale copy when Hyperliquid can't be read). */
export function fundingHistory(coin: string, network: HlNetworkName, deps: FundingDeps = { fetchInfo: hlInfo }): Promise<FundingHistory> {
  return cached(`markets-funding:v1:${network}:${coin}`, FUNDING_TTL_SECONDS, async () => {
    const rowsKey = fundingRowsKey(network, coin);
    const known = await cacheGet<FundingRowsState>(rowsKey);
    const save = async (state: FundingRowsState) => { await deps.save?.(state); await cacheSet(rowsKey, state, ROWS_TTL_SECONDS); };
    const rows = await fundingRows(coin, network, { ...deps, save }, known && Array.isArray(known.rows) ? known : []);
    return summarize(coin, network, rows, (deps.now ?? Date.now)());
  }, { staleSeconds: FUNDING_STALE_SECONDS });
}
