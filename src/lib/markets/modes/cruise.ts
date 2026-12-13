import type { Market, Position } from '../../hyperliquid';
import type { HlFill } from '../engine/ownership';
import type { ModePosition, OrderPlan } from '../engine/types';
import { clearsMinimum, isListedElsewhere, minMarginForLeg, type SizeSpec } from './debut';
import { modeShares } from './shares';

/**
 * Cruise (Markets plan §4.1, P1a): put dollars into a stock, index or metal at 1×. PURE: no React, no network.
 * tests/mode-cruise.test.ts covers it.
 *
 * - Markets: HIP-3 dexes only (trade.xyz `xyz:`, Entropy `io:`), Hyperliquid's own labels via loadMarkets → category.
 *   Stocks, indices (ETFs that track an index count as indices), metals. Left out: leveraged/inverse funds and
 *   volatility products (holding them "at 1×" would mislead), energy (plan: "stock, index or metal").
 * - Companies that listed after their pre-IPO market opened (debut.ts LISTED_ELSEWHERE: SpaceX 12 Jun 2026, Anthropic
 *   19 Nov 2026) count as stocks here even while Hyperliquid still tags them pre-IPO (io:ANTH, own unit scale).
 * - Same company on two dexes (NVDA on xyz and io; Anthropic as xyz:ANT and io:ANTH): the popular list keeps the more
 *   traded one (matched by plain name, so different tickers for one company collapse too).
 * - Universe = the app's HIP-3 dexes (lib/hyperliquid.ts HIP3_DEXES: xyz, io). para (Paragon) is live too but is not
 *   in that list, so its markets (some strictly isolated) are not offered until it is added there.
 * - Orders: 1× isolated long legs, the amount split across the chosen markets (cents add up exactly).
 * - "Since Friday's close": HIP-3 markets trade 24/7, so the "close" is the price HERE at 4 pm New York time on the last
 *   weekday (1-hour candles), not the exchange's official close. US holidays are not skipped (a holiday's 4 pm price
 *   stands in). DST: US rules (second Sunday of March → first Sunday of November).
 * - Holding cost = funding. Hyperliquid funding is per hour; positive means longs pay.
 */

export type CruiseKind = 'stock' | 'index' | 'metal';
export type CruiseFilter = 'all' | CruiseKind;

export type CruiseInput = Pick<Market, 'name' | 'dex' | 'markPx' | 'prevDayPx' | 'change24h' | 'maxLeverage' | 'volume24hUsd' | 'funding'> &
  Partial<Pick<Market, 'category' | 'szDecimals'>>;

export type CruiseMarket = {
  coin: string;
  ticker: string;
  /** Plain name ("Apple", "S&P 500", "Gold"): names only, never logos. Falls back to the ticker. */
  name: string;
  kind: CruiseKind;
  dex: string;
  price: number;
  change24h: number;
  changeKnown: boolean;
  /** Funding per hour (positive: longs pay). */
  funding: number;
  volume24hUsd: number;
  maxLeverage: number;
  /** Size step (Hyperliquid lot): 10^-szDecimals coins. Unknown: no rounding check. */
  szDecimals?: number;
};

export const CRUISE_FILTERS: ReadonlyArray<{ id: CruiseFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'stock', label: 'Stocks' },
  { id: 'index', label: 'Indices' },
  { id: 'metal', label: 'Metals' },
];

/** Plain names by ticker. Unknown tickers show as the ticker. */
export const CRUISE_NAMES: Readonly<Record<string, string>> = {
  AAPL: 'Apple', NVDA: 'Nvidia', TSLA: 'Tesla', MSFT: 'Microsoft', GOOGL: 'Alphabet', AMZN: 'Amazon', META: 'Meta', PLTR: 'Palantir',
  COIN: 'Coinbase', ANT: 'Anthropic', ANTH: 'Anthropic', AMD: 'AMD', HOOD: 'Robinhood', MSTR: 'Strategy', NFLX: 'Netflix', INTC: 'Intel', MU: 'Micron', ORCL: 'Oracle',
  AVGO: 'Broadcom', TSM: 'TSMC', SKHX: 'SK Hynix', SNDK: 'Sandisk', CRCL: 'Circle', SPCX: 'SpaceX', BABA: 'Alibaba', UBER: 'Uber', SHOP: 'Shopify', NBIS: 'Nebius',
  SP500: 'S&P 500', US500: 'US 500', USA500: 'US 500', XYZ100: 'XYZ 100', USTECH: 'US Tech 100', JP225: 'Japan 225', KR200: 'Korea 200',
  NIFTY: 'Nifty 50', SPY: 'S&P 500 fund', QQQ: 'Nasdaq 100 fund', IWM: 'Russell 2000 fund', SMH: 'Chip stocks fund', GDX: 'Gold miners fund',
  GOLD: 'Gold', SILVER: 'Silver', COPPER: 'Copper', PLATINUM: 'Platinum', PALLADIUM: 'Palladium', ALUMINIUM: 'Aluminium',
};

/** Not for holding at 1×: leveraged / inverse funds and volatility products. */
export const CRUISE_EXCLUDED: ReadonlySet<string> = new Set(['SOXL', 'TQQQ', 'SQQQ', 'NVDL', 'KORU', 'MUU', 'SNXX', 'VIX', 'VOL']);
/**
 * Whole markets left out: io:ANTH (Entropy) still prices Anthropic on the deployer's own pre-IPO scale (about 2,216 vs
 * the listed share's about 126 on 5 Dec 2026), so it does not track the share. The listed share is xyz:ANT.
 */
export const CRUISE_EXCLUDED_COINS: ReadonlySet<string> = new Set(['io:ANTH']);

/** Most holdings in one Cruise order. */
export const CRUISE_MAX_PICKS = 5;
export const CRUISE_AMOUNTS = [25, 50, 100, 500] as const;

const tickerOf = (coin: string) => (coin.includes(':') ? coin.split(':')[1] : coin).toUpperCase();
const cents = (value: number) => Math.round(value * 100) / 100;

function kindOf(category: Market['category']): CruiseKind | null {
  switch (category) {
    case 'stocks': return 'stock';
    case 'indices': case 'etfs': return 'index';
    case 'metals': return 'metal';
    default: return null;
  }
}

/** Every Cruise market (HIP-3 stocks, indices, metals; priced; not excluded), most traded first. */
export function selectCruiseMarkets(markets: readonly CruiseInput[]): CruiseMarket[] {
  const out: CruiseMarket[] = [];
  for (const m of markets) {
    if (!m.dex || m.dex === 'spot' || !(m.markPx > 0)) continue;
    const kind = isListedElsewhere(m.name) ? 'stock' : kindOf(m.category);
    const ticker = tickerOf(m.name);
    if (!kind || CRUISE_EXCLUDED.has(ticker) || CRUISE_EXCLUDED_COINS.has(m.name)) continue;
    out.push({
      coin: m.name, ticker, name: CRUISE_NAMES[ticker] ?? ticker, kind, dex: m.dex, price: m.markPx, change24h: m.change24h,
      changeKnown: m.prevDayPx > 0, funding: m.funding, volume24hUsd: m.volume24hUsd, maxLeverage: m.maxLeverage, szDecimals: m.szDecimals,
    });
  }
  return out.sort((a, b) => b.volume24hUsd - a.volume24hUsd);
}

/** The popular list: one entry per company or asset (the more traded venue), filtered, most traded first. */
export function popularCruise(markets: readonly CruiseMarket[], filter: CruiseFilter = 'all', limit = 12): CruiseMarket[] {
  const best = new Map<string, CruiseMarket>();
  for (const m of markets) {
    const key = m.name.toLowerCase();
    const held = best.get(key);
    if (!held || m.volume24hUsd > held.volume24hUsd) best.set(key, m);
  }
  return [...best.values()]
    .filter((m) => filter === 'all' || m.kind === filter)
    .sort((a, b) => b.volume24hUsd - a.volume24hUsd)
    .slice(0, limit);
}

// ---------- The plan ----------

/** Splits an amount by weights into cents that add up exactly (the rounding remainder goes to the biggest share). */
export function splitAmount(amountUsd: number, weights: readonly number[]): number[] {
  const total = cents(amountUsd);
  const clean = weights.map((w) => (Number.isFinite(w) && w > 0 ? w : 0));
  const sum = clean.reduce((a, b) => a + b, 0);
  if (!(total > 0) || !(sum > 0)) return weights.map(() => 0);
  const parts = clean.map((w) => Math.floor((total * w) / sum * 100 + 1e-6) / 100);
  const rest = cents(total - parts.reduce((a, b) => a + b, 0));
  const biggest = clean.indexOf(Math.max(...clean));
  parts[biggest] = cents(parts[biggest] + rest);
  return parts;
}

export type CruisePlanResult =
  | { ok: true; plan: OrderPlan; legs: Array<{ coin: string; amountUsd: number; share: number }> }
  | { ok: false; reason: 'no-picks' | 'too-many' | 'no-amount' | 'below-minimum'; minAmountUsd?: number };

/**
 * 1× isolated long legs (plan §4.1 "HL: 1× isolated long on HIP-3"), the amount split across the chosen markets
 * (equal by default). Every leg must clear the per-leg minimum (registry, Hyperliquid's $10): at 1× the leg's margin IS
 * its position value.
 */
export function buildCruisePlan(input: {
  coins: readonly string[];
  amountUsd: number;
  weights?: readonly number[];
  minOrderUsd?: number;
  groupId?: string;
  /** coin → price + szDecimals, so the minimum is checked on the rounded size. Missing: margin = position value. */
  specs?: Readonly<Record<string, SizeSpec>>;
}): CruisePlanResult {
  const coins = [...new Set(input.coins)];
  const minOrderUsd = input.minOrderUsd ?? 10;
  if (coins.length === 0) return { ok: false, reason: 'no-picks' };
  if (coins.length > CRUISE_MAX_PICKS) return { ok: false, reason: 'too-many' };
  const amountUsd = cents(input.amountUsd);
  if (!(amountUsd > 0)) return { ok: false, reason: 'no-amount' };
  const weights = input.weights && input.weights.length === coins.length ? input.weights : coins.map(() => 1);
  const parts = splitAmount(amountUsd, weights);
  // Each leg's value AFTER its size is rounded down to the lot must clear the minimum (as the exchange checks it), with
  // Debut's drift room (debut.ts legFloorUsd 'up'): the engine sizes at its own mark, a moment later.
  const specs = input.specs ?? {};
  const legOk = (split: readonly number[]) => coins.every((coin, i) => clearsMinimum(split[i], 1, minOrderUsd, specs[coin], 'up'));
  if (!legOk(parts)) {
    const sum = weights.reduce((a, b) => a + Math.max(0, b), 0) || 1;
    // The total that gives every leg its own smallest margin, then nudged up a cent at a time for the split's rounding.
    let total = Math.max(...coins.map((coin, i) => {
      const share = Math.max(0, weights[i]) / sum;
      return share > 0 ? minMarginForLeg(minOrderUsd, 1, specs[coin], 'up') / share : 0;
    }));
    total = Math.ceil(total * 100 - 1e-6) / 100;
    for (let i = 0; i < 500 && !legOk(splitAmount(total, weights)); i++) total = cents(total + 0.01);
    // The split's leftover cent goes to the biggest share, so a cent less can still clear: the smallest that does.
    for (let i = 0; i < 100 && total > 0.01 && legOk(splitAmount(cents(total - 0.01), weights)); i++) total = cents(total - 0.01);
    return { ok: false, reason: 'below-minimum', minAmountUsd: total };
  }
  const plan: OrderPlan = {
    mode: 'cruise',
    ...(input.groupId ? { groupId: input.groupId } : {}),
    legs: coins.map((coin, i) => ({ coin, side: 'up' as const, marginUsd: parts[i], leverage: 1, order: { type: 'market' as const } })),
  };
  return { ok: true, plan, legs: coins.map((coin, i) => ({ coin, amountUsd: parts[i], share: parts[i] / amountUsd })) };
}

/** Sell a whole holding: one reduce-only market leg sized to Cruise's own SHARE of the coin (never the whole trade: the
 *  engine caps it at the share anyway). `groupId`: the share's group when known. */
export function buildCruiseSellPlan(holding: { coin: string; size: number; groupId?: string | null }): OrderPlan | null {
  const size = Math.abs(holding.size);
  if (!(size > 0)) return null;
  return { mode: 'cruise', ...(holding.groupId ? { groupId: holding.groupId } : {}), legs: [{ coin: holding.coin, side: 'down', size, reduceOnly: true, order: { type: 'market' } }] };
}

// ---------- Holdings ----------

export type CruiseHolding = {
  coin: string;
  ticker: string;
  name: string;
  /** Cruise's SHARE of the coin's trade, in coins. */
  size: number;
  /** Live price; null when the market data has none (shown as "–", never the entry price). */
  price: number | null;
  /** At the live price; without one, Hyperliquid's own position value × Cruise's part. */
  valueUsd: number;
  /** Profit or loss of Cruise's share since its own entry. */
  pnlUsd: number;
  /** Change since the reference close (or since entry when bought after it); null while the close is unknown. */
  sinceCloseUsd: number | null;
  sinceClosePct: number | null;
  /** Share of the total value (0..1). */
  share: number;
  /** The share's group (its sell targets exactly it). */
  groupId?: string | null;
};

/**
 * Cruise's holdings: its SHARES of the account's long trades (modes/shares.ts: from the live fills when given, else the
 * rows' sizes, else a coin whose rows name Cruise alone). Another product's share of the same coin is never counted.
 * Longs only (Cruise never opens shorts). `closes` maps coin → price at the reference close.
 */
export function cruiseHoldings(
  positions: ReadonlyArray<Pick<Position, 'coin' | 'size' | 'entryPx' | 'pnlUsd'> & Partial<Pick<Position, 'valueUsd' | 'leverage' | 'liquidationPx' | 'marginUsd'>>>,
  owned: readonly ModePosition[] | undefined,
  prices: ReadonlyMap<string, number>,
  closes: ReadonlyMap<string, number> = new Map(),
  reference: { at: number } | null = null,
  live: { fills?: readonly HlFill[] | null; address?: string | null } = {},
): CruiseHolding[] {
  const rows = modeShares({ rows: owned, positions, fills: live.fills, address: live.address }, 'cruise')
    .filter((held) => held.size > 0)
    .map((held) => {
      const quote = prices.get(held.coin);
      const price = quote !== undefined && quote > 0 ? quote : null;
      const ticker = tickerOf(held.coin);
      const entryPx = held.entryPx > 0 ? held.entryPx : positions.find((p) => p.coin === held.coin)?.entryPx ?? 0;
      const close = closes.get(held.coin);
      const base = reference && held.openedAt > reference.at ? entryPx : close;
      const known = price !== null && base !== undefined && base > 0;
      const valueUsd = cents(price !== null ? held.size * price : held.valueUsd);
      return {
        coin: held.coin, ticker, name: CRUISE_NAMES[ticker] ?? ticker, size: held.size, price, valueUsd, pnlUsd: held.pnlUsd,
        sinceCloseUsd: known ? cents(held.size * (price - base)) : null, sinceClosePct: known ? (price / base - 1) * 100 : null, share: 0, groupId: held.groupId,
      };
    })
    .sort((a, b) => b.valueUsd - a.valueUsd);
  const total = rows.reduce((a, r) => a + r.valueUsd, 0);
  for (const row of rows) row.share = total > 0 ? row.valueUsd / total : 0;
  return rows;
}

/** Totals for the stage figure: value, and change since the close (null when no holding has a known close). */
export function holdingsTotal(rows: readonly CruiseHolding[]): { valueUsd: number; sinceCloseUsd: number | null; sinceClosePct: number | null } {
  const valueUsd = cents(rows.reduce((a, r) => a + r.valueUsd, 0));
  const known = rows.filter((r) => r.sinceCloseUsd !== null);
  if (known.length === 0) return { valueUsd, sinceCloseUsd: null, sinceClosePct: null };
  const sinceCloseUsd = cents(known.reduce((a, r) => a + (r.sinceCloseUsd ?? 0), 0));
  const start = known.reduce((a, r) => a + r.valueUsd, 0) - sinceCloseUsd;
  return { valueUsd, sinceCloseUsd, sinceClosePct: start > 0 ? (sinceCloseUsd / start) * 100 : null };
}

// ---------- "Since Friday's close" ----------

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** nth Sunday of a month (UTC date number). */
function nthSunday(year: number, month: number, n: number): number {
  const first = new Date(Date.UTC(year, month, 1)).getUTCDay();
  return 1 + ((7 - first) % 7) + (n - 1) * 7;
}

/** New York's offset from UTC in hours at an instant (−4 summer, −5 winter; US rules since 2007). */
export function nyOffsetHours(ms: number): number {
  const year = new Date(ms).getUTCFullYear();
  const start = Date.UTC(year, 2, nthSunday(year, 2, 2), 7); // 2:00 EST = 07:00 UTC
  const end = Date.UTC(year, 10, nthSunday(year, 10, 1), 6); // 2:00 EDT = 06:00 UTC
  return ms >= start && ms < end ? -4 : -5;
}

/** 4 pm New York on a New York calendar date, as UTC ms. */
function nyCloseUtc(year: number, month: number, date: number): number {
  const guess = Date.UTC(year, month, date, 21);
  return Date.UTC(year, month, date, 16) - nyOffsetHours(guess) * HOUR;
}

export type ReferenceClose = { at: number; label: string; weekday: string };

/**
 * The last weekday 4 pm New York close at or before `now`. Label: "since Friday's close" (weekends and Mondays before
 * the close), "since today's close", "since yesterday's close", else "since <weekday>'s close".
 */
export function referenceClose(now: number): ReferenceClose {
  const nyNow = new Date(now + nyOffsetHours(now) * HOUR);
  const today = Date.UTC(nyNow.getUTCFullYear(), nyNow.getUTCMonth(), nyNow.getUTCDate());
  for (let back = 0; back < 8; back++) {
    const day = new Date(today - back * DAY);
    const weekday = day.getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    const at = nyCloseUtc(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate());
    if (at > now) continue;
    const name = WEEKDAYS[weekday];
    const label = weekday === 5 ? 'since Friday’s close' : back === 0 ? 'since today’s close' : back === 1 ? 'since yesterday’s close' : `since ${name}’s close`;
    return { at, label, weekday: name };
  }
  // Unreachable (a weekday close is always within 8 days), kept for the type.
  return { at: now - DAY, label: 'since yesterday’s close', weekday: '' };
}

/** The price at `at`: the close of the last candle that ended at or before it (null when none). */
export function closeAt(candles: ReadonlyArray<{ t: number; c: number }>, at: number, intervalMs = HOUR): number | null {
  let best: { t: number; c: number } | null = null;
  for (const candle of candles) {
    if (candle.t + intervalMs <= at && Number.isFinite(candle.c) && candle.c > 0 && (!best || candle.t > best.t)) best = candle;
  }
  return best ? best.c : null;
}

/** % change from a close (null when unknown). */
export const changeSince = (price: number, close: number | null): number | null => (close && close > 0 && price > 0 ? (price / close - 1) * 100 : null);

// ---------- Ticket figures ----------

/** Holding cost per day in USD for a long of this value (funding × 24; negative = it pays you). */
export const holdingCostPerDay = (valueUsd: number, fundingPerHour: number) => valueUsd * fundingPerHour * 24;
/** Funding as a yearly % (positive: longs pay). */
export const holdingCostYearPct = (fundingPerHour: number) => fundingPerHour * 24 * 365 * 100;

/** "Buy Apple" / "Buy all 3" (a split). */
export const cruiseButtonLabel = (names: readonly string[]) => (names.length === 1 ? `Buy ${names[0]}` : `Buy all ${names.length}`);

/** Wall Street's regular session (9:30 am–4 pm New York, weekdays; holidays not skipped). Cruise markets trade 24/7. */
export function wallStreetOpen(now: number): boolean {
  const ny = new Date(now + nyOffsetHours(now) * HOUR);
  const weekday = ny.getUTCDay();
  if (weekday === 0 || weekday === 6) return false;
  const minutes = ny.getUTCHours() * 60 + ny.getUTCMinutes();
  return minutes >= 9 * 60 + 30 && minutes < 16 * 60;
}
