import type { PerpsData } from '../../components/perps-app/use-perps-data';
import { cancelTwap, ensureDexAbstraction, placeTwap, setLeverage, type Market } from '../hyperliquid';
import { trackMode } from './analytics';
import { postPositions, ENGINE_MAINNET_ALLOWED } from './engine-client';
import { shareOf } from './engine/shares';
import { hlNetwork } from './network';
import { callGroupFor, claimTaggedOpen, rememberCallGroup } from './tagged-open';
import {
  TWAP_STORAGE_KEY, addTwapRecord, parseTwapRecords, pruneTwapRecords, twapAllowed, twapCancelled, twapIdOf, twapOrderParams, twapRecordBody,
  type TwapRecord,
} from './twap';

/**
 * Trade v2 "Over time" in the browser: Hyperliquid's TWAP sent with the trading key, as a Calls share.
 *
 *   wrong side? → join check (cross margin, legacy target/stop: the Calls rules) → claim (mode 'calls', its side, what
 *   is put in) → leverage (only on a free coin; then our tagged leftovers go first) → twapOrder → 'record' with the
 *   twapId (slices carry no cloid: the server ties fills with this twapId to the claim's share).
 *
 * A TWAP that never starts releases its claim. A record the server doesn't accept (an older server: it looks the cloid
 * up as an order and finds none) releases the claim too, so nothing waits on a share that never fills; the TWAP still
 * runs and its fills show as the coin's trade until the server records TWAPs.
 * Testnet-first: refused unless the build may trade on this network (the engine's guard, ENGINE_MAINNET_ALLOWED).
 */

export const TWAP_ALLOWED = twapAllowed(hlNetwork(), ENGINE_MAINNET_ALLOWED);
export const TWAP_TESTNET_ONLY = 'Testnet only for now.';

type Data = Pick<PerpsData, 'user' | 'wrongSide' | 'joinCheck' | 'coinFree' | 'clearLeftovers' | 'shares'>;

export type TwapOpenInput = { isLong: boolean; amountUsd: number; leverage: number; minutes: number; randomize?: boolean };

/* ---------- This browser's records ---------- */

export function readTwapRecords(): TwapRecord[] {
  try { return parseTwapRecords(JSON.parse(localStorage.getItem(TWAP_STORAGE_KEY) || '[]')); } catch { return []; }
}
function writeTwapRecords(list: TwapRecord[]) {
  try { localStorage.setItem(TWAP_STORAGE_KEY, JSON.stringify(pruneTwapRecords(list, Date.now()))); } catch { /* private mode: this visit only */ }
  try { window.dispatchEvent(new Event(TWAP_EVENT)); } catch { /* server render */ }
}
/** Fired after this browser starts or stops a TWAP (the Trade screen re-reads). */
export const TWAP_EVENT = 'arcto:twaps';

/* ---------- Start / stop ---------- */

export async function openTwap(data: Data, market: Market, input: TwapOpenInput): Promise<{ twapId: number; recorded: boolean; leverage: number }> {
  const user = data.user;
  if (!user) throw new Error('Sign in first.');
  if (!TWAP_ALLOWED) throw new Error(TWAP_TESTNET_ONLY);
  const side = input.isLong ? 'up' as const : 'down' as const;
  const against = data.wrongSide([{ coin: market.name, side }]);
  if (against) throw new Error(against);

  // Adding grows the coin's Calls share (its group); otherwise a new group.
  const before = shareOf(data.shares ?? [], market.name, 'calls');
  const groupId = before?.groupId ?? callGroupFor('calls', user, market.name, false);
  if (before?.groupId) rememberCallGroup('calls', user, market.name, before.groupId);
  const join = await data.joinCheck(market.name, before);
  if (join.problem) throw new Error(join.problem);

  // One leverage per coin: a TWAP on a held coin goes at the coin's (no margin top-up while slices fill over time).
  const free = data.coinFree(market.name);
  const leverage = !free && join.leverage >= 1 ? Math.round(join.leverage) : Math.max(1, Math.min(Math.round(input.leverage), Math.floor(market.maxLeverage)));
  const built = twapOrderParams({
    asset: market.index, isBuy: input.isLong, notionalUsd: input.amountUsd * leverage, markPx: market.markPx, szDecimals: market.szDecimals,
    minutes: input.minutes, randomize: input.randomize,
  });
  if (!built.ok) throw new Error(built.problem);

  const props = { coin: market.name, side: input.isLong ? 'long' : 'short', leverage, minutes: input.minutes, twap: true };
  trackMode('calls', 'mode_order_submit', props);
  const claim = await claimTaggedOpen('calls', user, [{ coin: market.name, side, marginUsd: input.amountUsd, leverage, twap: true }], groupId);
  let twapId: number;
  try {
    if (market.dex) await ensureDexAbstraction(user);
    if (free) {
      await data.clearLeftovers(market);
      await setLeverage(user, market, leverage, false);
    }
    twapId = twapIdOf(await placeTwap(user, built.params));
  } catch (cause) {
    await claim.release();
    trackMode('calls', 'mode_order_failed', { ...props, reason: 'twap' });
    throw cause;
  }

  const network = hlNetwork().name;
  let recorded = false;
  try {
    const answer = await postPositions<{ ok?: boolean }>(network, twapRecordBody(claim.cloids[0], twapId, market.name));
    recorded = answer?.ok !== false;
  } catch { recorded = false; }
  if (!recorded) await claim.release();

  writeTwapRecords(addTwapRecord(readTwapRecords(), {
    twapId, coin: market.name, isBuy: input.isLong, size: built.size, minutes: built.params.twap.m, startedAt: Date.now(),
    address: user.toLowerCase(), network, cloid: claim.cloids[0], groupId,
  }));
  trackMode('calls', 'mode_order_filled', { ...props, recorded });
  return { twapId, recorded, leverage };
}

/** Stops a running TWAP; what already filled stays in the trade. */
export async function stopTwap(user: string, market: Pick<Market, 'index'>, twapId: number): Promise<void> {
  twapCancelled(await cancelTwap(user, market.index, twapId));
  writeTwapRecords(readTwapRecords().filter((record) => record.twapId !== twapId));
}
