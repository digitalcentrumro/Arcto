import { pgModePositionsStore, type ModePositionsStore, type Network } from './markets-positions';
import { crossMarginMessage } from '../lib/markets/engine/execute';
import { cancelOrdersFirst, coinLabel, legacyTpslMessage } from '../lib/markets/engine/ownership';
import { hip3Dex } from '../lib/markets/engine/plan';
import type { ModeId } from '../lib/markets/registry';
import { lossLimitBlock } from './safety';

type Info = <T>(body: Record<string, unknown>) => Promise<T>;
type Side = 'up' | 'down';
type HlLeverage = { type?: unknown; value?: unknown } | null | undefined;
type ClearinghouseState = { assetPositions?: Array<{ position: { coin: string; szi: string; leverage?: HlLeverage } }> };
type FrontendOrder = { coin: string; reduceOnly?: boolean; side?: string; isPositionTpsl?: boolean };

/** Hyperliquid weight of one claimFresh: clearinghouseState (2) + frontendOpenOrders (20) + activeAssetData (2, only
 *  when opening orders wait on the coin with no position). Workers take it from their budget before an automatic open. */
export const CLAIM_WEIGHT = 24;

/** The coin's trade (or waiting opening orders) an automatic open joins: its leverage (one per coin, isolated) and the
 *  position's signed size (0 when only orders wait). */
export type Joined = { leverage: number; size: number };

/** An automatic open against the coin's trade (phase 1: same direction only): "You’re Down on BTC. Skipped." */
export const skippedAgainst = (coin: string, trade: Side) => `You’re ${trade === 'up' ? 'Up' : 'Down'} on ${coinLabel(coin)}. Skipped.`;

function leverageOf(value: HlLeverage): { leverage: number; type: 'isolated' | 'cross' } | null {
  const leverage = Number(value?.value);
  const type = value?.type;
  if (!(Number.isFinite(leverage) && leverage >= 1) || (type !== 'isolated' && type !== 'cross')) return null;
  return { leverage, type };
}

/**
 * Before an automatic open (Autopilot, Moments, Ping one-tap, Mirror copy; phase 1 shares, decision 7). Reads the coin's
 * position and open orders on its dex (fails closed: an unreadable answer throws, nothing is opened):
 *  - the coin's trade, or an opening order waiting on it, points the other way → throws skippedAgainst ("You’re Down
 *    on BTC. Skipped."); an opening order whose direction can't be read → "Cancel the open orders on BTC first."; a held
 *    coin with a legacy whole-position target/stop (positionTpsl) → "Remove the old target/stop on BTC first.";
 *  - the coin holds a trade (or waiting opening orders) the same way → the open JOINS it (`joined`): it uses the coin's
 *    leverage (never changed under the other shares; cross margin is refused), and the caller adds isolated margin
 *    after the fill when that leverage is higher than its own (joinMarginUsd);
 *  - then the share (address, network, coin, mode, group) is claimed with its side: a NEW claim ('saved'); a claim this
 *    share already has is refused ("already open here": a second tap, a rule firing twice) unless `allowExisting`
 *    (Mirror copy adds to its own share); a fresh claim of another tab or product the other way is refused too;
 *  - Safety (step 6): a Space past its daily loss limit throws "Daily loss limit reached in this Space. Resets 00:00 UTC.".
 */
export async function claimFresh(
  info: Info,
  row: { address: string; network: Network; coin: string; mode: ModeId; groupId: string; cloid: `0x${string}`; side: Side },
  options: {
    allowExisting?: boolean; store?: ModePositionsStore | null;
    /** Safety (step 6): the Space's daily loss limit (default server/safety.ts lossLimitBlock; null = no check, tests). */
    lossLimit?: null | ((address: string, network: Network, info: Info) => Promise<string | null>);
  } = {},
) {
  const dex = hip3Dex(row.coin);
  const on = (body: Record<string, unknown>) => (dex ? { ...body, dex } : body);
  const [state, orders] = await Promise.all([
    info<ClearinghouseState>(on({ type: 'clearinghouseState', user: row.address })),
    info<FrontendOrder[]>(on({ type: 'frontendOpenOrders', user: row.address })),
  ]);
  if (!state || !Array.isArray(state.assetPositions)) throw new Error('Couldn’t check your positions. Nothing was opened.');
  if (!Array.isArray(orders)) throw new Error('Couldn’t check your open orders. Nothing was opened.');
  const position = state.assetPositions.map((p) => p?.position).find((p) => p?.coin === row.coin && Number(p.szi));
  const size = Number(position?.szi ?? 0);
  if (!Number.isFinite(size)) throw new Error('Couldn’t check your positions. Nothing was opened.');
  if (size && (size > 0) !== (row.side === 'up')) throw new Error(skippedAgainst(row.coin, size > 0 ? 'up' : 'down'));
  // A legacy whole-position target/stop (positionTpsl) would close this share too (review 6 Dec, finding 5): refused.
  if (size && orders.some((order) => order?.coin === row.coin && order.isPositionTpsl)) throw new Error(legacyTpslMessage(row.coin));
  const waiting = orders.filter((order) => order?.coin === row.coin && !order.reduceOnly);
  for (const order of waiting) {
    if (order.side !== 'B' && order.side !== 'A') throw new Error(cancelOrdersFirst(row.coin));
    if ((order.side === 'B') !== (row.side === 'up')) throw new Error(skippedAgainst(row.coin, order.side === 'B' ? 'up' : 'down'));
  }
  let joined: Joined | null = null;
  if (size || waiting.length) {
    const current = size ? leverageOf(position?.leverage) : leverageOf((await info<{ leverage?: HlLeverage }>({ type: 'activeAssetData', user: row.address, coin: row.coin }))?.leverage);
    if (!current) throw new Error(`Couldn’t read the ${coinLabel(row.coin)} leverage. Nothing was opened.`);
    if (current.type !== 'isolated') throw new Error(crossMarginMessage(row.coin));
    joined = { leverage: current.leverage, size };
  }
  const store = options.store === undefined ? pgModePositionsStore() : options.store;
  if (!store) throw new Error('Unavailable right now.');
  // Safety (step 6): a Space past its daily loss limit opens nothing ("Daily loss limit reached in this Space. Resets
  // 00:00 UTC."); a check that can't be made throws too (fail closed). Before the claim, so a refusal leaves no row.
  const check = options.lossLimit === undefined ? lossLimitBlock : options.lossLimit;
  const blocked = check ? await check(row.address, row.network, info) : null;
  if (blocked) throw new Error(blocked);
  const share = { address: row.address, network: row.network, coin: row.coin, mode: row.mode, groupId: row.groupId, cloid: row.cloid };
  const claim = await store.insert({ ...share, openedAt: Date.now(), source: 'claim', side: row.side });
  if (claim.result === 'conflict') throw new Error(claim.reason === 'side' && claim.ownerSide ? skippedAgainst(row.coin, claim.ownerSide) : `${coinLabel(row.coin)} is busy right now. Nothing was opened.`);
  if (claim.result === 'exists' && !options.allowExisting) throw new Error(`${coinLabel(row.coin)} is already open here. Nothing was opened.`);
  return {
    joined,
    /** Releases the claim (only a claim row: once confirmed it stays until reconcile). */
    release: () => store.releaseClaims(row.address, row.network, [row.cloid]).catch(() => 0),
    /** After the order filled: the claim row becomes a confirmed share row ('fill'), as a client's record does. Never
     *  throws (reconcile keeps the claim row while the share is in the fills anyway). */
    confirm: (filled: number | null) => (filled === 0 ? Promise.resolve() : store.insert({ ...share, openedAt: Date.now(), source: 'fill' }).then(() => undefined, () => undefined)),
  };
}

/**
 * USD of isolated margin to add after an open joined a coin whose leverage is higher than its own (engine rule, phase 1
 * decision 6): the share's margin is then what the user chose (value ÷ own leverage), not value ÷ the coin's leverage.
 * 0 when nothing to add.
 */
export function joinMarginUsd(notionalUsd: number, ownLeverage: number, joined: Joined | null): number {
  if (!joined || !(notionalUsd > 0) || !(ownLeverage >= 1) || !(joined.leverage > ownLeverage)) return 0;
  return Math.floor(notionalUsd * (1 / ownLeverage - 1 / joined.leverage) * 100) / 100;
}

/** The size (coins) an order filled, from Hyperliquid's order answer; null when the answer doesn't say. An automatic
 *  call sizes its exits (and any undo) to what filled, so they never take more than its own share. */
export function filledSize(result: unknown): number | null {
  const status = (result as { response?: { data?: { statuses?: Array<{ filled?: { totalSz?: unknown } }> } } } | null)?.response?.data?.statuses?.[0];
  if (!status?.filled) return null;
  const size = Number(status.filled.totalSz);
  return Number.isFinite(size) && size >= 0 ? size : null;
}

/** The average price an order filled at, from Hyperliquid's order answer; null when the answer doesn't say (e.g. an
 *  order settled by its cloid after a lost answer). Exits are priced from it, not from the price before the order. */
export function fillPrice(result: unknown): number | null {
  const status = (result as { response?: { data?: { statuses?: Array<{ filled?: { avgPx?: unknown } }> } } } | null)?.response?.data?.statuses?.[0];
  const price = Number(status?.filled?.avgPx);
  return Number.isFinite(price) && price > 0 ? price : null;
}
