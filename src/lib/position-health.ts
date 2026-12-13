/**
 * Position Health: how much room an open perps trade has before it is liquidated, in words a first-time trader reads
 * at a glance.
 *
 *  - Room = how far the price can move against the trade before it closes, as a share of today's price.
 *  - A "normal day" = the coin's typical daily range (median high-low over the last two weeks). Room divided by that
 *    says how many ordinary days of movement the trade can take: Safe (3+), Watch (1–3), Tight (under 1).
 *  - Adding money to an isolated trade moves its liquidation price away. On Hyperliquid the move per dollar
 *    is 1 / (size × (1 ∓ maintenance rate)), so the preview, the suggested amount and the exchange agree.
 */

/** Liquidation price of a new isolated position opened at `entry` (Hyperliquid's maintenance margin = half the
 *  initial margin at the market's max leverage). */
export function isolatedLiquidationPrice(entry: number, leverage: number, maxLeverage: number, isLong: boolean, maintenance = 1 / (2 * maxLeverage)) {
  const cushion = 1 / leverage - maintenance;
  return isLong ? entry * (1 - cushion / (1 - maintenance)) : entry * (1 + cushion / (1 + maintenance));
}

export type HealthBand = 'safe' | 'watch' | 'tight';

/** Without a daily range (no candles yet), fixed room thresholds stand in for "3 days" and "1 day". */
const FALLBACK_SAFE = 0.15;
const FALLBACK_WATCH = 0.07;
export const SAFE_DAYS = 3;
export const WATCH_DAYS = 1;

/** Room before liquidation, as a fraction of the current price (0.062 = 6.2%). Null without a liquidation price. */
export function roomFraction(mark: number, liquidationPx: number | null, isLong: boolean): number | null {
  if (!(mark > 0) || !liquidationPx || !(liquidationPx > 0)) return null;
  return Math.max(0, (isLong ? mark - liquidationPx : liquidationPx - mark) / mark);
}

/** How many normal days of movement the room covers (null without a daily range). */
export function roomDays(room: number, dailySwing: number | null): number | null {
  return dailySwing && dailySwing > 0 ? room / dailySwing : null;
}

export function bandFor(room: number, dailySwing: number | null): HealthBand {
  const days = roomDays(room, dailySwing);
  if (days != null) return days >= SAFE_DAYS ? 'safe' : days >= WATCH_DAYS ? 'watch' : 'tight';
  return room >= FALLBACK_SAFE ? 'safe' : room >= FALLBACK_WATCH ? 'watch' : 'tight';
}

/** The room a band starts at, for the zone marks on the runway and the "reach Safe" suggestion. */
export function bandStart(band: Exclude<HealthBand, 'tight'>, dailySwing: number | null) {
  if (dailySwing && dailySwing > 0) return (band === 'safe' ? SAFE_DAYS : WATCH_DAYS) * dailySwing;
  return band === 'safe' ? FALLBACK_SAFE : FALLBACK_WATCH;
}

/** Liquidation price after adding (positive) or taking out (negative) `deltaUsd` of margin on an isolated trade. */
export function liquidationAfter(liquidationPx: number, size: number, isLong: boolean, maintenance: number, deltaUsd: number) {
  const units = Math.abs(size);
  if (!(units > 0) || !deltaUsd) return liquidationPx;
  const next = isLong ? liquidationPx - deltaUsd / (units * (1 - maintenance)) : liquidationPx + deltaUsd / (units * (1 + maintenance));
  return Math.max(0, next);
}

/** Money to add so the room reaches `targetRoom` (0 when it already has that much). */
export function marginForRoom(mark: number, liquidationPx: number, size: number, isLong: boolean, maintenance: number, targetRoom: number) {
  const units = Math.abs(size);
  if (!(units > 0) || !(mark > 0)) return 0;
  const wanted = isLong ? mark * (1 - targetRoom) : mark * (1 + targetRoom);
  const need = isLong ? (liquidationPx - wanted) * units * (1 - maintenance) : (wanted - liquidationPx) * units * (1 + maintenance);
  return Math.max(0, need);
}

/** Margin that can come back out while the trade stays at or under the leverage it was opened with (5% kept spare). */
export function removableMargin(marginUsd: number, size: number, mark: number, leverage: number) {
  const required = (Math.abs(size) * mark) / Math.max(1, leverage);
  return Math.max(0, Math.floor((marginUsd - required) * 0.95 * 100) / 100);
}

/** A coin's normal daily move: the median of (high − low) / open over the last 14 full days. */
export function dailySwingFrom(candles: Array<{ open: number; high: number; low: number }>): number | null {
  const ranges = candles.slice(-15, -1)
    .filter((c) => c.open > 0 && c.high >= c.low)
    .map((c) => (c.high - c.low) / c.open)
    .sort((a, b) => a - b);
  if (ranges.length < 5) return null;
  const mid = Math.floor(ranges.length / 2);
  const median = ranges.length % 2 ? ranges[mid] : (ranges[mid - 1] + ranges[mid]) / 2;
  return median > 0 ? median : null;
}

/** "about 2.4 normal days", "less than a normal day". */
export function daysText(days: number | null) {
  if (days == null) return null;
  if (days < 1) return 'less than a normal day';
  const value = days < 10 ? days.toFixed(1).replace(/\.0$/, '') : String(Math.round(days));
  return `about ${value} normal day${value === '1' ? '' : 's'}`;
}
