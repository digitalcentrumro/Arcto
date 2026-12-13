/**
 * A ready-made basket's own line (owner, 9 Dec 2026: each basket card's background is its own 7-day line, so no two cards
 * look alike and the picture says how the theme did). The basket is an equal split, so its line is the average of its
 * coins' moves since the start of the window, in percent: one point per 4-hour candle, oldest first.
 */
export const BASKET_LINE_DAYS = 7;
export const BASKET_LINE_INTERVAL = '4h' as const;

const round = (value: number) => Math.round(value * 1000) / 1000;

/**
 * The basket's move (%) at each step, from each coin's closes (oldest first). Coins are lined up on their latest closes
 * (a coin listed later has fewer); null with fewer than two usable coins or two points.
 */
export function basketLine(closesByCoin: ReadonlyArray<ReadonlyArray<number>>): number[] | null {
  const usable = closesByCoin.filter((closes) => closes.length >= 2 && closes[0] > 0 && closes.every((close) => Number.isFinite(close)));
  if (usable.length < 2) return null;
  const length = Math.min(...usable.map((closes) => closes.length));
  if (length < 2) return null;
  const tails = usable.map((closes) => closes.slice(-length));
  return Array.from({ length }, (_, i) => round(tails.reduce((sum, closes) => sum + (closes[i] / closes[0] - 1) * 100, 0) / tails.length));
}
