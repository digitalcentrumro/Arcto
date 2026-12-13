/**
 * Hyperliquid accepts a user's builder-fee approval (and pays a builder its fees) only while the builder account holds at
 * least 100 USDC. Under it, "Set up trading" still works but the approval is refused, so that user trades with no Arcto
 * fee (lib/hyperliquid.ts approveTrading) until a later session asks again. Found by the live test suite, 8 Dec 2026
 * (a builder holding $100.80 on mainnet had only $0.80 of margin).
 */
export const BUILDER_MIN_USDC = 100;
/** Under this the builder is still fine but close to the edge: Admin shows it as a warning. */
export const BUILDER_COMFORT_USDC = 110;

/** What counts toward the minimum: the perps account value, plus free spot USDC when the account is unified (one balance). */
export function builderStanding(input: { perpsValue: number; spotUsdcFree: number; unified: boolean }) {
  const value = (Number(input.perpsValue) || 0) + (input.unified ? Math.max(0, Number(input.spotUsdcFree) || 0) : 0);
  return { value, ok: value >= BUILDER_MIN_USDC, tight: value < BUILDER_COMFORT_USDC, short: Math.max(0, BUILDER_MIN_USDC - value) };
}
