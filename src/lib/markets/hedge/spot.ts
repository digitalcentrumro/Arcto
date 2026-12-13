import { assertNetwork, NOT_CONFIRMED, STATUS_RETRY_MS } from '../engine/execute';
import { makeCloid, type RandomBytes } from '../engine/tags';
import type { EngineDeps } from '../engine/types';
import { resolveSpotLinks, type SpotHedgeLink } from './coins';
import { floorSize, roundSpotPrice, sizeText } from './math';

/**
 * F4 hedge engine · spot leg (Harvest's coin purchase and sale). The F3 engine places perp orders only (its sizing,
 * leverage and ownership rules are perp rules), so this is the ONE place that sends a spot order, with the SAME guards:
 *
 *  - network first (engine assertNetwork): testnet only unless `allowMainnet` (engine-client ENGINE_MAINNET_ALLOWED);
 *    the signer and the info API must both state their network and match it, and talk to that network's host;
 *  - the signer is the engine's (sdkExchange: no vaults, no acting for others), the account is deps.address;
 *  - every order carries a mode-tagged, address-checked cloid (mode "harvest");
 *  - buys are opening orders: the region rule applies (deps.allowedCoin on the perp coin, a throw = not allowed);
 *    sells are exits and always go;
 *  - IOC limit at the live mid ± slippage (spot price rules: 5 significant figures, 8 − szDecimals decimals);
 *  - NO builder fee on spot (buys can't carry one; the owner chose the perp leg only for sells too);
 *  - Hyperliquid's spot minimum: 10 USDC per order (MinTradeSpotNtl);
 *  - an unknown outcome is looked up by cloid (orderStatus, again after 1.5 s) and otherwise reported as not confirmed;
 *  - anything unreadable throws (fail closed).
 */

/** Hyperliquid's smallest spot order: 10 units of the quote token (USDC). */
export const SPOT_MIN_USDC = 10;
/** Spot IOC slippage from the mid (1%, as the perp market orders). */
export const SPOT_SLIPPAGE = 0.01;

export type SpotOrderResult =
  | { status: 'filled'; size: number; avgPx: number; cloid: string }
  | { status: 'error'; message: string; cloid?: string };

type Status = { filled?: { totalSz: string; avgPx: string }; resting?: { oid: number }; error?: string } | string;

const statusesOf = (value: unknown): Status[] | null => {
  const statuses = (value as { response?: { data?: { statuses?: unknown } } })?.response?.data?.statuses;
  return Array.isArray(statuses) ? statuses as Status[] : null;
};
const refusalOf = (value: unknown): string | null => {
  const answer = value as { status?: unknown; response?: unknown } | null | undefined;
  return answer && answer.status === 'err' && typeof answer.response === 'string' ? answer.response : null;
};
const short = (text: string) => (text.length > 80 ? `${text.slice(0, 79)}…` : text);

/** Live prices for one hedge pair: re-resolved from this network's spot + perp meta (never a stale link), mids. */
export type HedgeQuote = { link: SpotHedgeLink; spotPx: number; perpPx: number };

/** Reads spotMeta + meta + allMids through `info` (one network) and returns the token's link and both mids. Throws when
 *  the token isn't hedgeable on this network or a price is missing. */
export async function readHedgeQuote(info: EngineDeps['info'], token: string): Promise<HedgeQuote> {
  const [spotMeta, perpMeta, mids] = await Promise.all([info({ type: 'spotMeta' }), info({ type: 'meta' }), info<Record<string, string>>({ type: 'allMids' })]);
  const link = resolveSpotLinks(spotMeta, perpMeta, [token])[0];
  if (!link) throw new Error(`${token} isn’t available on this network.`);
  if (!mids || typeof mids !== 'object') throw new Error('Couldn’t read prices from Hyperliquid. Try again.');
  const spotPx = Number(mids[link.pair]);
  const perpPx = Number(mids[link.perp]);
  if (!(spotPx > 0) || !(perpPx > 0)) throw new Error('No price right now. Try again.');
  return { link, spotPx, perpPx };
}

/** Spot balances of `user` (spotClearinghouseState). Throws on an unreadable answer. */
export async function readSpotBalances(info: EngineDeps['info'], user: string): Promise<Array<{ coin: string; token: number; total: number; hold: number }>> {
  const state = await info<{ balances?: unknown }>({ type: 'spotClearinghouseState', user });
  if (!state || !Array.isArray(state.balances)) throw new Error('Couldn’t read your balances. Try again.');
  return (state.balances as Array<{ coin: string; token: number; total: string; hold?: string }>).map((b) => ({ coin: String(b.coin), token: Number(b.token), total: Number(b.total) || 0, hold: Number(b.hold) || 0 }));
}

/** The account's mode (`userAbstraction`: unifiedAccount, portfolioMargin, disabled, default). Throws when unreadable. */
export async function readAccountMode(info: EngineDeps['info'], user: string): Promise<string> {
  const mode = await info<unknown>({ type: 'userAbstraction', user });
  if (typeof mode !== 'string' || !mode) throw new Error('Couldn’t read your balance. Try again.');
  return mode;
}

/** Free USDC on the perp side (main dex clearinghouseState.withdrawable). Throws when unreadable. */
export async function readPerpWithdrawable(info: EngineDeps['info'], user: string): Promise<number> {
  const state = await info<{ withdrawable?: unknown }>({ type: 'clearinghouseState', user });
  const value = Number(state?.withdrawable);
  if (state?.withdrawable == null || !Number.isFinite(value)) throw new Error('Couldn’t read your balance. Try again.');
  return Math.max(0, value);
}

/** Balance of one spot token (by index; 0 when not held). */
export const tokenBalance = (balances: ReadonlyArray<{ token: number; total: number }>, tokenIndex: number) =>
  balances.filter((b) => b.token === tokenIndex).reduce((sum, b) => sum + Math.max(0, b.total), 0);

/** Free spot USDC (total − held by orders/trades). */
export const freeUsdc = (balances: ReadonlyArray<{ coin: string; total: number; hold: number }>) =>
  balances.filter((b) => b.coin === 'USDC').reduce((sum, b) => sum + Math.max(0, b.total - b.hold), 0);

type OrderStatusAnswer = { status: 'order'; order: { order: { origSz?: string; sz?: string }; status: string } } | { status: 'unknownOid' };

async function lookup(deps: EngineDeps, cloid: string, refPx: number, sleep: (ms: number) => Promise<void>): Promise<SpotOrderResult> {
  try {
    const ask = () => deps.info<OrderStatusAnswer>({ type: 'orderStatus', user: deps.address, oid: cloid });
    let answer = await ask();
    if (answer?.status !== 'order') { await sleep(STATUS_RETRY_MS); answer = await ask(); }
    if (answer?.status !== 'order') return { status: 'error', message: 'Not placed.', cloid };
    const filled = Math.max(0, Number(answer.order.order.origSz) - Number(answer.order.order.sz ?? 0));
    // The fill price isn't in an order status: the reference price stands in (the page re-reads the balances).
    if (filled > 0) return { status: 'filled', size: filled, avgPx: refPx, cloid };
    return { status: 'error', message: answer.order.status === 'filled' ? NOT_CONFIRMED : 'Not filled.', cloid };
  } catch {
    return { status: 'error', message: NOT_CONFIRMED, cloid };
  }
}

export type SpotOrderInput = {
  link: SpotHedgeLink;
  side: 'buy' | 'sell';
  /** Coins (rounded down to the token's lot here). */
  size: number;
  /** Reference price (the live spot mid). */
  refPx: number;
  /** Group for the cloid (Harvest: harvestGroupId(coin)). */
  groupId: string;
  slippage?: number;
};

export type SpotSendOptions = { allowMainnet?: boolean; random?: RandomBytes; sleep?: (ms: number) => Promise<void> };

/**
 * Sends ONE spot IOC order for the signed-in account (see the top of this file for every guard). Never throws for an
 * exchange refusal (it is the result's message); throws for a refused network or bad input.
 */
export async function sendSpotOrder(deps: EngineDeps, input: SpotOrderInput, options: SpotSendOptions = {}): Promise<SpotOrderResult> {
  assertNetwork(deps, { allowMainnet: options.allowMainnet });
  const { link } = input;
  if (!(input.refPx > 0)) throw new Error('No price right now. Try again.');
  const isBuy = input.side === 'buy';
  if (isBuy) {
    let allowed = true;
    if (deps.allowedCoin) { try { allowed = Boolean(deps.allowedCoin(link.perp)); } catch { allowed = false; } }
    if (!allowed) return { status: 'error', message: 'Not available where you are.' };
  }
  const size = floorSize(input.size, link.spotSzDecimals);
  if (!(size > 0)) return { status: 'error', message: 'Too small to trade.' };
  const slip = Math.min(0.05, Math.max(0.001, input.slippage ?? SPOT_SLIPPAGE));
  const px = roundSpotPrice(input.refPx * (isBuy ? 1 + slip : 1 - slip), link.spotSzDecimals);
  if (!(Number(px) > 0)) return { status: 'error', message: 'No valid price for this coin.' };
  // The minimum is checked on the lower of the mid and the order's own price (a sell's limit sits under the mid).
  if (size * Math.min(input.refPx, Number(px)) < SPOT_MIN_USDC) return { status: 'error', message: `Under the $${SPOT_MIN_USDC} minimum.` };
  const cloid = makeCloid({ mode: 'harvest', groupId: input.groupId, leg: isBuy ? 0 : 1, address: deps.address, random: options.random });
  const action = {
    type: 'order',
    orders: [{ a: link.asset, b: isBuy, p: px, s: sizeText(size, link.spotSzDecimals), r: false, t: { limit: { tif: 'Ioc' } }, c: cloid }],
    grouping: 'na',
  };
  let statuses: Status[] | null = null;
  let refusal: string | null = null;
  try {
    const answer = await deps.exchange(action);
    statuses = statusesOf(answer);
    refusal = statuses ? null : refusalOf(answer);
  } catch (error) {
    const response = (error as { response?: unknown })?.response;
    statuses = statusesOf(response);
    refusal = statuses ? null : refusalOf(response);
  }
  if (refusal != null) return { status: 'error', message: short(refusal), cloid };
  const status = statuses?.[0];
  if (status && typeof status === 'object') {
    if (status.filled) return { status: 'filled', size: Number(status.filled.totalSz), avgPx: Number(status.filled.avgPx), cloid };
    if (status.error) return { status: 'error', message: short(status.error), cloid };
    // An IOC never rests; a resting answer would be a surprise: treat it as unknown and look it up.
  }
  return lookup(deps, cloid, input.refPx, options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))));
}
