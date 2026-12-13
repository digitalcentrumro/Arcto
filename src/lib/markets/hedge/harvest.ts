import { closePlan } from '../engine/plan';
import { normalizeGroupId, parseCloid } from '../engine/tags';
import type { HlFill } from '../engine/ownership';
import type { ModePosition, OrderPlan } from '../engine/types';
import { modeShares, pickShare } from '../modes/shares';
import type { SpotHedgeLink } from './coins';
import { floorSize, legDrift, shortFix, type LegFix } from './math';

/**
 * Harvest (Markets plan §4.1, P1b): a spot holding plus a matching 1× short on the perp; the price moves cancel out and
 * the short collects funding (when the rate is positive; it pays when it is negative). PURE.
 *
 *  - Amount: split in two halves — one buys the coin on Hyperliquid spot, the other backs the 1× short (its margin).
 *  - Before any order the USDC must cover BOTH legs (harvestFundsOk), so a purchase is never made that its short can't
 *    be paid for.
 *  - Order of legs: spot first, then a short sized to the coins actually received (fees are taken in the coin). If the
 *    short still doesn't open, the coins stay held and are NOT hedged: the result line says so ("ETH bought, not
 *    hedged"), and the page offers "Open the short" (rebalance) or Stop (sells them).
 *  - Stop: Harvest's short SHARE is closed first, then (only once it is gone) the spot is sold — never left net short.
 *    Another product's share of the same coin (Down too: same direction only) is never touched.
 *  - Harvest's spot leg = the coins its OWN tagged spot orders bought minus what they sold (cloid mode "harvest",
 *    address-checked), never more than the balance: coins the user already held are never sold by Harvest.
 *  - Builder fee: on the perp leg only (the engine adds it); the spot leg carries none.
 */

/** Smallest Harvest amount: two legs over $10 each after fees and slippage. */
export const HARVEST_MIN_USD = 25;
/**
 * Room on top of the amount, worst case: the spot buy's IOC slippage (1% on half), the short's margin at a perp price up
 * to 1% over spot (MAX_BASIS, on half), spot + perp taker fees and the builder fee on the perp (≈ 0.2%).
 */
export const HARVEST_FEE_ROOM = 0.012;
/** Spot bought by Harvest without a short (the short failed) is still shown for this long. */
export const ORPHAN_WINDOW_MS = 7 * 86_400_000;
/** How far back to look for the spot buys of a Harvest whose short opened at `openedAt`: the short may be opened later
 *  ("Open the short" after a failed one), up to the orphan window after its coins were bought. */
export const SPOT_LOOKBACK_MS = ORPHAN_WINDOW_MS;

/** One group per coin: every Harvest order on ETH (spot and perp) shares it. */
export const harvestGroupId = (perp: string) => normalizeGroupId(`harvest:${perp}`);

/** The amount split into the spot purchase and the short's margin (cents; the short gets any odd cent). */
export function harvestSplit(totalUsd: number): { spotUsd: number; marginUsd: number } {
  const total = Math.floor(Math.max(0, Number(totalUsd) || 0) * 100 + 1e-6) / 100;
  const spotUsd = Math.floor((total / 2) * 100 + 1e-6) / 100;
  return { spotUsd, marginUsd: Math.round((total - spotUsd) * 100) / 100 };
}

/** USDC the ticket needs free on Hyperliquid: both halves plus fee room. */
export const harvestNeedUsd = (totalUsd: number) => Math.max(0, Number(totalUsd) || 0) * (1 + HARVEST_FEE_ROOM);

/** Account modes where spot USDC is the one balance for spot and perps (Hyperliquid `userAbstraction`). */
export const UNIFIED_MODES: ReadonlySet<string> = new Set(['unifiedAccount', 'portfolioMargin']);

/** Shown in the ticket before the first Harvest that switches the account to one balance (plain line, never blocks). */
export const UNIFY_NOTE = 'Uses one balance for spot and trades.';

/**
 * Will starting a Harvest switch this account to Hyperliquid's unified account (actions.ts openHarvest → ensureHip3 →
 * lib/hyperliquid.ts ensureDexAbstraction)? No when it is already unified (or portfolio margin), or when dex abstraction
 * is on (ensureDexAbstraction stops there). A mode that couldn't be read → yes (say it rather than switch unannounced).
 */
export function harvestWillUnify(mode: unknown, dexAbstraction: unknown): boolean {
  if (typeof mode !== 'string' || !mode) return true;
  return !UNIFIED_MODES.has(mode) && dexAbstraction !== true;
}

/**
 * Can this account pay for BOTH legs before the coin is bought? Unified account: the free spot USDC covers the whole
 * need. Otherwise the spot side must cover the purchase (with its slippage) and the perp side the rest. Bad input → no.
 */
export function harvestFundsOk(input: { mode: string; spotFreeUsd: number; perpFreeUsd: number | null; totalUsd: number; spotSlippage: number }): boolean {
  const need = harvestNeedUsd(input.totalUsd);
  const spotFree = Number(input.spotFreeUsd);
  if (!(need > 0) || !Number.isFinite(spotFree)) return false;
  if (UNIFIED_MODES.has(input.mode)) return spotFree + 1e-9 >= need;
  const perpFree = Number(input.perpFreeUsd);
  if (input.perpFreeUsd === null || !Number.isFinite(perpFree)) return false;
  const spotNeed = harvestSplit(input.totalUsd).spotUsd * (1 + Math.max(0, input.spotSlippage));
  return spotFree + 1e-9 >= spotNeed && perpFree + 1e-9 >= need - spotNeed;
}

/** A fill as userFillsByTime returns it (spot fills: coin "@151", fee taken in the coin on buys). */
export type SpotFill = { coin: string; side: 'B' | 'A'; sz: string | number; time: number; cloid?: string | null; fee?: string | number; feeToken?: string };

/**
 * Coins Harvest's own spot orders hold on this pair: tagged buys (net of a fee taken in the coin) minus tagged sells,
 * never below 0 nor above the account's balance of the token.
 */
export function harvestSpotHeld(fills: readonly SpotFill[], link: Pick<SpotHedgeLink, 'pair' | 'token'>, address: string, balance: number): number {
  let net = 0;
  for (const fill of fills) {
    if (!fill || fill.coin !== link.pair) continue;
    if (parseCloid(fill.cloid ?? null, address)?.mode !== 'harvest') continue;
    const size = Number(fill.sz);
    if (!(size > 0)) continue;
    if (fill.side === 'B') {
      const fee = fill.feeToken === link.token ? Math.max(0, Number(fill.fee) || 0) : 0;
      net += size - fee;
    } else if (fill.side === 'A') net -= size;
  }
  return Math.max(0, Math.min(Math.max(0, balance), Math.round(net * 1e10) / 1e10));
}

/** Where to start the fills read for Harvest's spot legs: 10 minutes before the oldest Harvest short, and at least the
 *  last 7 days (a spot leg whose short didn't open). */
export function harvestFillsSince(rows: readonly ModePosition[] | undefined, now: number): number {
  const opened = (rows ?? []).filter((row) => row.mode === 'harvest' && row.openedAt > 0).map((row) => row.openedAt - SPOT_LOOKBACK_MS);
  return Math.min(now - ORPHAN_WINDOW_MS, ...opened);
}

export type HarvestLegs = {
  perp: string;
  token: string;
  /** Harvest's spot coins. */
  spot: number;
  /** Harvest's short (coins, positive). */
  short: number;
  price: number | null;
  spotUsd: number | null;
  shortUsd: number | null;
  /** |spot − short| ÷ the bigger one. */
  drift: number;
  fix: LegFix;
  entryPx: number | null;
  liquidationPx: number | null;
  openedAt: number;
};

/**
 * Harvest's legs on each coin that has either (a tagged spot holding, or a Harvest short). The short is Harvest's SHARE
 * of the coin's short trade (modes/shares.ts: from the live fills when given, else the rows' sizes, else a coin whose
 * rows name Harvest alone): another product's share of the same coin is never counted.
 */
export function harvestLegs(input: {
  links: readonly SpotHedgeLink[];
  spotHeld: ReadonlyMap<string, number>;
  positions: ReadonlyArray<{ coin: string; size: number; entryPx: number; liquidationPx?: number | null; pnlUsd?: number; valueUsd?: number }>;
  rows: readonly ModePosition[] | undefined;
  prices: ReadonlyMap<string, number>;
  minOrderUsd: number;
  /** The live fills and the account: Harvest's share from the fills. */
  fills?: readonly HlFill[] | null;
  address?: string | null;
}): HarvestLegs[] {
  const shares = modeShares({ rows: input.rows, positions: input.positions, fills: input.fills, address: input.address }, 'harvest');
  const out: HarvestLegs[] = [];
  for (const link of input.links) {
    const share = pickShare(shares, link.perp, 'harvest', harvestGroupId(link.perp));
    const own = share && share.size < 0 ? share : null;
    const short = own ? Math.abs(own.size) : 0;
    const spot = Math.max(0, input.spotHeld.get(link.token) ?? 0);
    if (!(short > 0) && !(spot > 0)) continue;
    const live = input.prices.get(link.perp);
    const price = live !== undefined && live > 0 ? live : null;
    out.push({
      perp: link.perp, token: link.token, spot, short, price,
      spotUsd: price === null ? null : spot * price, shortUsd: price === null ? null : short * price,
      drift: legDrift(spot, short),
      fix: price === null ? { kind: 'none' } : shortFix({ target: spot, short, price, perpSzDecimals: link.perpSzDecimals, minOrderUsd: input.minOrderUsd }),
      entryPx: own ? own.entryPx || null : null, liquidationPx: own?.liquidationPx ?? null,
      openedAt: own?.openedAt || (input.rows ?? []).find((row) => row.mode === 'harvest' && row.coin === link.perp)?.openedAt || 0,
    });
  }
  return out;
}

/** The short leg after the spot buy: 1× isolated, sized to the coins received (rounded down to the perp's lot). */
export function harvestShortPlan(perp: string, coins: number, perpSzDecimals: number): OrderPlan | null {
  const size = floorSize(coins, perpSzDecimals);
  if (!(size > 0)) return null;
  return { mode: 'harvest', groupId: harvestGroupId(perp), legs: [{ coin: perp, side: 'down', size, leverage: 1, order: { type: 'market' } }] };
}

/** Stop, step 1: close Harvest's whole short SHARE (reduce-only market sized to it; the engine caps it at the share). */
export function harvestCloseShortPlan(perp: string, short: number): OrderPlan | null {
  const size = Math.abs(short);
  if (!(size > 0)) return null;
  return closePlan('harvest', [{ coin: perp, size: -size }], { groupId: harvestGroupId(perp) });
}

/** Coins of the spot buy that the short can match: what the balance grew by, kept between what filled less fee room
 *  (Hyperliquid's spot fee, taken in the coin, is under 0.1%) and what filled. A balance that couldn't be read, or a
 *  read that doesn't show the purchase yet (stale) → what filled less fee room (the drift prompt corrects the rest). */
export function receivedCoins(filled: number, before: number | null, after: number | null, feeRoom = 0.001): number {
  const gross = Math.max(0, Number(filled) || 0);
  const floor = gross * (1 - feeRoom);
  if (before !== null && after !== null && Number.isFinite(before) && Number.isFinite(after)) return Math.min(gross, Math.max(floor, after - before));
  return floor;
}
