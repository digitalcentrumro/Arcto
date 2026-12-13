/**
 * F4 hedge engine · maths (Markets plan §4.1 Shield / Harvest, §6.5). PURE: no network.
 *
 *  - Liquidation of an isolated short (Hyperliquid "Liquidations": equity = maintenance margin, maintenance margin =
 *    half the initial margin at the market's max leverage, i.e. rate 1 / (2 × maxLeverage)). A short of `size` at
 *    `entry` with isolated margin size × entry ÷ L ends at entry × (1 + 1/L) ÷ (1 + rate). At 1× on ETH (25× max):
 *    2 ÷ 1.02 ≈ +96%. Base margin tier only (very large positions use higher tiers); funding paid out of the isolated
 *    margin moves it over time, so a live position's own liquidationPx always wins over this preview.
 *  - Drift between two legs (Harvest spot vs short, Shield holding vs short): |a − b| ÷ max(a, b).
 *  - Spot prices: 5 significant figures and at most 8 − szDecimals decimals (perps: 6 − szDecimals).
 */

/** Legs further apart than this get the rebalance / resize prompt. */
export const DRIFT_LIMIT = 0.05;

/** Maintenance margin rate on Hyperliquid's base tier: half the initial margin at max leverage. */
export const maintenanceRate = (maxLeverage: number) => 1 / (2 * Math.max(1, Number(maxLeverage) || 1));

/** Liquidation price of an isolated short opened at `entryPx` with `leverage` (base tier). Null on bad input. */
export function isolatedShortLiquidationPx(entryPx: number, leverage: number, maxLeverage: number): number | null {
  if (!(entryPx > 0) || !(leverage >= 1) || !(maxLeverage >= 1)) return null;
  return (entryPx * (1 + 1 / leverage)) / (1 + maintenanceRate(maxLeverage));
}

/** How far the price must rise from `price` to reach `liquidationPx` (0.96 = +96%). Null when unknown or not above. */
export function riseToEnd(price: number, liquidationPx: number | null | undefined): number | null {
  if (!(price > 0) || !(Number(liquidationPx) > price)) return null;
  return Number(liquidationPx) / price - 1;
}

/** "Ends if ETH rises ~96%" — rounded DOWN (never promise more room than there is). Null without a figure. */
export function endsLine(ticker: string, rise: number | null): string | null {
  if (rise === null || !Number.isFinite(rise) || rise <= 0) return null;
  return `Ends if ${ticker} rises ~${Math.floor(rise * 100 + 1e-9)}%`;
}

/** How far two leg sizes are apart, as a share of the bigger one (0 when both are 0). */
export function legDrift(a: number, b: number): number {
  const x = Math.max(0, Number(a) || 0);
  const y = Math.max(0, Number(b) || 0);
  const big = Math.max(x, y);
  return big > 0 ? Math.abs(x - y) / big : 0;
}

/** Rounds a size DOWN to `szDecimals` (tiny epsilon for float error: 0.00113 × 1e5 is 112.999…). */
export function floorSize(size: number, szDecimals: number): number {
  if (!(size > 0)) return 0;
  const factor = 10 ** Math.max(0, Math.floor(szDecimals));
  return Math.floor(size * factor + 1e-6) / factor;
}

/** Size as Hyperliquid's wire wants it ("0.0420"). */
export const sizeText = (size: number, szDecimals: number) => floorSize(size, szDecimals).toFixed(Math.max(0, Math.floor(szDecimals)));

/** Spot price as Hyperliquid accepts it: ≤ 5 significant figures, ≤ 8 − szDecimals decimals (integers always fine). */
export function roundSpotPrice(px: number, szDecimals: number): string {
  if (!(px > 0)) return '0';
  const sig = Number(px.toPrecision(5));
  const decimals = Math.max(0, 8 - Math.floor(szDecimals));
  const text = sig.toFixed(decimals);
  return text.includes('.') ? text.replace(/\.?0+$/, '') : text;
}

export type LegFix =
  | { kind: 'none' }
  /** Open more of the short (an opening order, needs the minimum). */
  | { kind: 'add'; size: number }
  /** Close part of the short (reduce-only). */
  | { kind: 'reduce'; size: number }
  /** The legs drift, but the difference is under the minimum order. */
  | { kind: 'too-small'; size: number };

/**
 * What brings the short back in line with `target` (Harvest: the spot leg; Shield: the holding), when they drift more
 * than DRIFT_LIMIT. Sizes are rounded down to the perp's lot. The short never grows past the target.
 */
export function shortFix(input: { target: number; short: number; price: number; perpSzDecimals: number; minOrderUsd: number; limit?: number }): LegFix {
  const target = Math.max(0, input.target || 0);
  const short = Math.max(0, input.short || 0);
  if (legDrift(target, short) <= (input.limit ?? DRIFT_LIMIT)) return { kind: 'none' };
  const diff = floorSize(Math.abs(target - short), input.perpSzDecimals);
  if (!(diff > 0)) return { kind: 'none' };
  if (target > short) {
    return diff * input.price >= input.minOrderUsd ? { kind: 'add', size: diff } : { kind: 'too-small', size: diff };
  }
  // Closing the whole short (target 0) needs no minimum; a partial close follows the $10 rule like any order.
  if (target === 0 || diff * input.price >= input.minOrderUsd) return { kind: 'reduce', size: target === 0 ? short : diff };
  return { kind: 'too-small', size: diff };
}

/** Spot and perp prices this far apart (or more) mean the two legs don't cancel: Harvest refuses to open. */
export const MAX_BASIS = 0.01;
/** |spot ÷ perp − 1|, null when either price is missing. */
export function basis(spotPx: number | null | undefined, perpPx: number | null | undefined): number | null {
  const s = Number(spotPx);
  const p = Number(perpPx);
  return s > 0 && p > 0 ? Math.abs(s / p - 1) : null;
}
