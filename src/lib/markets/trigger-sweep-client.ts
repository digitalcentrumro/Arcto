import { cancelOrders, loadMarkets, replaceReduceOnly, storedTradingAgent, type Market } from '../hyperliquid';
import { planTriggerSweep, sweepLine, SWEEP_SETTLE_MS, type SweepAction } from './engine/trigger-sweep';
import { makeCloid, parseCloid } from './engine/tags';
import { getLive, liveActivityKey, resyncLive, subscribeLive } from './live-account';
import { liveShares } from './live-account-state';

/**
 * Trigger sweep in the browser (review 6 Dec, finding 1; planner: engine/trigger-sweep.ts). Runs only while this browser
 * holds the account's trading key (storedTradingAgent), on the live feed's activity (a fill, a coin opened or closed):
 * one sweep at a time, at most one per SWEEP_GAP_MS, each started SWEEP_SETTLE_MS after the activity so the feed shows
 * the fill and the orders that came with it. Shares come from the feed's fills only (never the server's rows): a coin
 * whose trade start is older than the feed's fills is left to the server sweep (Auto trading) or a later visit.
 * Logs each action to the console ("[trigger-sweep] …"). Started once by the app shell (use-trigger-sweep.ts).
 */

export const SWEEP_GAP_MS = 15_000;

let running = false;
let lastRun = 0;

const dexOf = (coin: string) => (/^[a-z0-9]+:/i.test(coin) ? coin.split(':')[0] : '');

async function act(user: `0x${string}`, market: Market, action: SweepAction) {
  if (action.type === 'cancel') return cancelOrders(user, market, [action.oid]);
  return replaceReduceOnly(user, market, {
    oid: action.oid, isBuy: action.isBuy, limitPx: action.limitPx, size: action.size, tif: action.tif, trigger: action.trigger,
    cloid: makeCloid({ mode: action.mode, groupId: action.groupId, leg: action.leg, address: user }),
  });
}

/** One sweep now (skipped while another runs or without the trading key). Returns what it did. */
export async function sweepTriggersNow(address: string): Promise<SweepAction[]> {
  const user = address.toLowerCase() as `0x${string}`;
  if (running || !/^0x[0-9a-f]{40}$/.test(user) || !storedTradingAgent(user)) return [];
  running = true;
  lastRun = Date.now();
  try {
    const live = getLive(user);
    if (live.address !== user || !live.held || !live.openOrders) return [];
    const candidates = live.openOrders.filter((order) => order.reduceOnly && !order.isPositionTpsl && parseCloid(order.cloid ?? null, user));
    if (!candidates.length) return [];
    const dexes = [...new Set(candidates.map((order) => dexOf(order.coin)))];
    const markets = new Map((await Promise.all(dexes.map((dex) => loadMarkets(dex).catch(() => [] as Market[])))).flat().map((market) => [market.name, market]));
    const shares = liveShares({ address: user, held: live.held, fills: live.fills, positions: live.account?.positions ?? null }) ?? new Map();
    const lastFillAt = new Map<string, number>();
    for (const fill of live.fills) lastFillAt.set(fill.coin, Math.max(lastFillAt.get(fill.coin) ?? 0, Number(fill.time) || 0));
    const actions = planTriggerSweep({
      address: user, held: live.held, shares, orders: live.openOrders, now: Date.now(), lastFillAt,
      szDecimals: (coin) => markets.get(coin)?.szDecimals,
    });
    const done: SweepAction[] = [];
    for (const action of actions) {
      const market = markets.get(action.coin);
      if (!market) continue;
      try {
        await act(user, market, action);
        done.push(action);
        console.info(`[trigger-sweep] ${sweepLine(action)}`);
      } catch (error) {
        console.warn(`[trigger-sweep] failed: ${sweepLine(action)} · ${error instanceof Error ? error.message.slice(0, 120) : 'unknown'}`);
      }
    }
    if (actions.length) await resyncLive(user).catch(() => undefined);
    return done;
  } finally {
    running = false;
  }
}

/** Pure: how long to wait before the next sweep after activity at `now` (settled, and SWEEP_GAP_MS after the last one). */
export const sweepDelay = (now: number, last: number) => Math.max(SWEEP_SETTLE_MS + 2_000, last + SWEEP_GAP_MS - now);

/**
 * Keeps the sweep running for `address` in this tab: once when started (leftovers from before this visit), then after
 * each new fill or coin opened/closed on the live feed (one pending sweep at a time). Returns the stop.
 */
export function startTriggerSweeper(address: string): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let lastKey: string | null = null;
  const schedule = () => {
    if (stopped || timer) return;
    timer = setTimeout(() => {
      timer = null;
      if (stopped) return;
      if (running) { schedule(); return; }
      void sweepTriggersNow(address).catch(() => undefined);
    }, sweepDelay(Date.now(), lastRun));
  };
  const off = subscribeLive(address, () => {
    const live = getLive(address);
    if (live.address !== address.toLowerCase()) return;
    const key = liveActivityKey(live, ['fills', 'positions']);
    // The first snapshot also gets a sweep (old leftovers); after that only real activity.
    if (key !== lastKey) { lastKey = key; schedule(); }
  });
  return () => { stopped = true; if (timer) clearTimeout(timer); timer = null; off(); };
}

/** True when this browser holds `address`'s trading key (the sweep signs with it). */
export const hasTradingKey = (address: string) => Boolean(storedTradingAgent(address));
