import { bandStart, isolatedLiquidationPrice, roomFraction, SAFE_DAYS } from './position-health';

/**
 * Market Weather (perps newcomer plan, step 1): one word for how much a market moves on a normal day, a "crowded"
 * line when funding is strong, the highest leverage that still leaves 3 normal days of room, and what holding the
 * trade costs or earns a day in funding. Pure; the Simple ticket draws it.
 *
 * Thresholds come from the 30 Nov 2026 check of the top 50 Hyperliquid markets (scripts/hl-api-check.mjs): median
 * daily range p25 5.3%, median 7.3%, p75 9.8%. So about a quarter of markets read Calm and a quarter Wild.
 */
export type Weather = 'calm' | 'choppy' | 'wild';
export const CALM_BELOW = 0.05;
export const WILD_FROM = 0.10;

/** Hyperliquid's base funding: 0.00125% an hour, paid by longs. */
export const BASE_FUNDING = 0.0000125;
/** Funding this many times the base either way reads as a crowded side. */
const CROWD_X = 4;
/** The hold line shows from this many times the base. */
const HOLD_X = 2;

export type Candle = { t?: number; open: number; high: number; low: number };

/**
 * The normal daily move for Weather: the median of (high − low) / open over the last 14 full days. Stocks, indices
 * and commodities (anything not crypto) leave out Saturday and Sunday UTC, so a quiet weekend doesn't make them look
 * Calm before Monday. Null with fewer than 5 days.
 */
export function weatherSwing(candles: Candle[], category?: string | null): number | null {
  const weekdaysOnly = Boolean(category && category !== 'crypto');
  const ranges = candles.slice(-15, -1)
    .filter((c) => c.open > 0 && c.high >= c.low)
    .filter((c) => !weekdaysOnly || c.t == null || ![0, 6].includes(new Date(c.t).getUTCDay()))
    .map((c) => (c.high - c.low) / c.open)
    .sort((a, b) => a - b);
  if (ranges.length < 5) return null;
  const mid = Math.floor(ranges.length / 2);
  const median = ranges.length % 2 ? ranges[mid] : (ranges[mid - 1] + ranges[mid]) / 2;
  return median > 0 ? median : null;
}

export function weatherFor(swing: number | null): Weather | null {
  if (swing == null || !(swing > 0)) return null;
  return swing < CALM_BELOW ? 'calm' : swing < WILD_FROM ? 'choppy' : 'wild';
}

/**
 * The highest whole leverage (1 … `cap`) whose liquidation price leaves at least 3 normal days of room, using the
 * ticket's own liquidation maths so the mark and the runway agree. Without a swing, Position Health's fixed "Safe"
 * room (15%) stands in. Always at least 1.
 */
export function safeLeverage(entry: number, cap: number, maxLeverage: number, maintenance: number, swing: number | null, isLong: boolean): number {
  if (!(entry > 0)) return 1;
  const needed = bandStart('safe', swing && swing > 0 ? swing : null);
  for (let leverage = Math.max(1, Math.floor(cap)); leverage > 1; leverage -= 1) {
    const room = roomFraction(entry, isolatedLiquidationPrice(entry, leverage, maxLeverage, isLong, maintenance), isLong);
    if (room != null && room >= needed) return leverage;
  }
  return 1;
}

/** "Longs crowded" when funding is at least 4× the base, "Shorts crowded" at −4× base or lower. */
export function crowdedSide(funding: number): 'long' | 'short' | null {
  if (!Number.isFinite(funding)) return null;
  if (funding >= BASE_FUNDING * CROWD_X) return 'long';
  if (funding <= -BASE_FUNDING * CROWD_X) return 'short';
  return null;
}

/**
 * What holding the trade earns (+) or costs (−) a day in funding: positive funding means longs pay shorts. Null when
 * funding is within 2× the base either way (too small to be worth a line).
 */
export function holdPerDay(notional: number, funding: number, isLong: boolean): number | null {
  if (!Number.isFinite(funding) || Math.abs(funding) < BASE_FUNDING * HOLD_X || !(notional > 0)) return null;
  const perDay = notional * funding * 24;
  return isLong ? -perDay : perDay;
}

export { SAFE_DAYS };
