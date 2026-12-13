/**
 * Copy trades (Mirror copy and Social follow, server/markets-mirror-copy.ts copyPlan): the skip rule, shared with the
 * screens so the line they show can't drift from what the worker does. Pure, safe in the browser.
 */

/** Hyperliquid's least order: no copied move opens under it. */
export const MIN_ORDER_USD = 10;
/** A move under this share of the budget is skipped too (so a big budget isn't nudged by tiny changes). */
export const SKIP_BUDGET_SHARE = 0.05;

/** Moves under this many dollars are skipped for a copy with this budget: max($10, 5% of the budget). */
export const copySkipUsd = (budgetUsd: number) => Math.max(MIN_ORDER_USD, (Number.isFinite(budgetUsd) ? budgetUsd : 0) * SKIP_BUDGET_SHARE);

/** "Moves under $25 are skipped." for the chosen budget ($12.50 when it isn't whole dollars). */
export function copySkipLine(budgetUsd: number): string {
  const usd = Math.round(copySkipUsd(budgetUsd) * 100) / 100;
  const shown = Number.isInteger(usd) ? usd.toLocaleString('en-US') : usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `Moves under $${shown} are skipped.`;
}
