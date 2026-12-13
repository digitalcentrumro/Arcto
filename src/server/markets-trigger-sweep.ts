import { database } from './db';
import { ensureModePositionsSchema, pgModePositionsStore, type Network } from './markets-positions';
import { LeaseLostError, serverCancel, serverOrder } from './server-key';
import { loadEngineMarkets, loadPositions, loadShares, networkDexes } from '../lib/markets/engine/execute';
import type { HlFill } from '../lib/markets/engine/ownership';
import { hip3Dex } from '../lib/markets/engine/plan';
import { makeCloid, parseCloid } from '../lib/markets/engine/tags';
import { planTriggerSweep, sweepLine, type SweepAction, type SweepOrder } from '../lib/markets/engine/trigger-sweep';
import type { ModePosition } from '../lib/markets/engine/types';
import type { EngineContext, WorkerEngine } from './worker/core';

/**
 * Trigger sweep on the worker (review 6 Dec 2026, finding 1; planner: lib/markets/engine/trigger-sweep.ts). For accounts
 * with Auto trading on (an active server key) and open share rows on this network, every SWEEP_EVERY_MS: read the
 * account's open orders on the dexes its shares are on; only when OUR tagged reduce-only orders are there, read its
 * positions, the fills of the held coins among them (engine loadShares: full paged read, so long-held trades are known)
 * and the markets; then cancel the orders whose share is gone and re-place (new first, then cancel the old) the ones bigger
 * than their share, signed with the account's server key (serverOrder / serverCancel: every action is a row in
 * arcto_server_key_log, purpose 'trigger-sweep'). At most SWEEP_ACCOUNTS_PER_TICK accounts per tick, in turn, and only
 * within the worker's weight budget (every Hyperliquid read takes its weight first; an empty budget ends the tick).
 * With the kill switch off nothing runs.
 */
export const SWEEP_EVERY_MS = 60_000;
export const SWEEP_ACCOUNTS_PER_TICK = 4;
/** Accounts with a fresh fill swept per tick at most (the rest wait for the next tick, a few seconds later). */
export const SWEEP_URGENT_PER_TICK = 8;

/** Hyperliquid info weights (per call; userFillsByTime adds 1 per 20 fills returned). */
const WEIGHTS: Record<string, number> = { clearinghouseState: 2, orderStatus: 2, activeAssetData: 2 };
const weightOf = (body: Record<string, unknown>) => WEIGHTS[String(body.type)] ?? 20;

class BudgetSpent extends Error { constructor() { super('Weight budget spent'); this.name = 'BudgetSpent'; } }

export type SweepPlace = { asset: number; isBuy: boolean; px: string; sz: string; tif: 'Gtc' | 'Alo'; cloid: `0x${string}`; trigger: { triggerPx: string; isMarket: boolean; tpsl: 'tp' | 'sl' } | null };
export type TriggerSweepDeps = {
  network: Network;
  /** Accounts with an active server key and open share rows on this network, in address order: at most `limit`
   *  after `after` (null = from the start). The engine pages through all of them with this cursor. */
  accounts: (after: string | null, limit: number) => Promise<string[]>;
  /** The account's open share rows (where its shares are; the fills read starts at the oldest). */
  rows: (address: string) => Promise<ModePosition[]>;
  /** Places one reduce-only order with the account's server key (throws when it isn't placed). */
  place: (address: string, order: SweepPlace) => Promise<void>;
  /** Cancels one order with the account's server key (throws unless it is gone). */
  cancel: (address: string, order: { asset: number; oid: number }) => Promise<void>;
  log?: (line: string) => void;
};

/** One account's sweep: what it planned and what went through. Reads go through `info` (budgeted by the caller). */
export async function sweepAccount(address: string, info: <T>(body: Record<string, unknown>) => Promise<T>, deps: Pick<TriggerSweepDeps, 'rows' | 'place' | 'cancel' | 'log'>, now: number) {
  const user = address.toLowerCase() as `0x${string}`;
  const rows = await deps.rows(user);
  const hip3 = await networkDexes(info, rows.map((row) => hip3Dex(row.coin)));
  const dexes = ['', ...hip3];
  const lists = await Promise.all(dexes.map((dex) => info<SweepOrder[]>(dex ? { type: 'frontendOpenOrders', user, dex } : { type: 'frontendOpenOrders', user })));
  if (lists.some((list) => !Array.isArray(list))) throw new Error('Couldn’t read open orders');
  const orders = lists.flat();
  const candidates = orders.filter((order) => order?.reduceOnly && !order.isPositionTpsl && parseCloid(order.cloid ?? null, user));
  if (!candidates.length) return { planned: [] as SweepAction[], done: [] as SweepAction[] };
  const coins = [...new Set(candidates.map((order) => order.coin))];
  const positions = await loadPositions(info, user, hip3);
  const { shares, fills } = await loadShares(info, user, { coins, positions, rows, now });
  const markets = await loadEngineMarkets(info, coins);
  const lastFillAt = new Map<string, number>();
  for (const fill of fills as HlFill[]) lastFillAt.set(fill.coin, Math.max(lastFillAt.get(fill.coin) ?? 0, Number(fill.time) || 0));
  const planned = planTriggerSweep({
    address: user, held: new Map(positions.map((p) => [p.coin, p.size])), shares, orders, now, lastFillAt,
    szDecimals: (coin) => markets.get(coin)?.szDecimals,
  });
  const done: SweepAction[] = [];
  for (const action of planned) {
    const market = markets.get(action.coin);
    if (!market) continue;
    try {
      if (action.type === 'resize') {
        const sz = (Math.floor(action.size * 10 ** market.szDecimals + 1e-6) / 10 ** market.szDecimals).toFixed(market.szDecimals);
        await deps.place(user, {
          asset: market.asset, isBuy: action.isBuy, px: action.limitPx, sz, tif: action.tif, trigger: action.trigger,
          cloid: makeCloid({ mode: action.mode, groupId: action.groupId, leg: action.leg, address: user }),
        });
      }
      await deps.cancel(user, { asset: market.asset, oid: action.oid });
      done.push(action);
      deps.log?.(`[trigger-sweep] ${user.slice(0, 8)}… ${sweepLine(action)}`);
    } catch (error) {
      // Lost the worker lease: nothing more is signed this tick.
      if (error instanceof LeaseLostError) throw error;
      deps.log?.(`[trigger-sweep] ${user.slice(0, 8)}… failed: ${sweepLine(action)} · ${error instanceof Error ? error.message.slice(0, 120) : 'unknown'}`);
    }
  }
  return { planned, done };
}

export function triggerSweepEngine(deps: TriggerSweepDeps): WorkerEngine {
  // The last account swept (address order): the next tick starts after it, and wraps to the start at the end.
  let cursor: string | null = null;
  let lastTimed = 0;
  let context: EngineContext | null = null;
  // ONE info function for the engine (networkDexes caches perpDexs per info function): every read takes its weight.
  const info = async <T>(body: Record<string, unknown>): Promise<T> => {
    const ctx = context;
    if (!ctx || !ctx.budget.take(weightOf(body))) throw new BudgetSpent();
    const answer = await ctx.info<T>(body);
    if (body.type === 'userFillsByTime' && Array.isArray(answer)) ctx.budget.take(Math.ceil(answer.length / 20));
    return answer;
  };
  // Accounts that just got a fill (worker fill detector, core.ts): swept on the next tick, ahead of the turn order, so a
  // share's targets and stops are fixed in seconds instead of when the account's turn comes round.
  const urgent = new Set<string>();
  return {
    id: 'trigger-sweep', everyMs: SWEEP_EVERY_MS,
    async dexes() { return []; },
    onFill(address) { urgent.add(address.toLowerCase()); return true; },
    async tick(ctx) {
      if (!ctx.canTrade) { urgent.clear(); return { acted: 0, checked: 0 }; }
      const first = [...urgent].slice(0, SWEEP_URGENT_PER_TICK);
      for (const address of first) urgent.delete(address);
      // A woken tick sweeps only the accounts that traded; the timed one also takes the next page in turn.
      const timed = !first.length || ctx.now - lastTimed >= SWEEP_EVERY_MS;
      // One page after the cursor; at the end of the list the rest of the page comes from the start (every account gets
      // its turn, however many there are).
      const page = timed ? (await deps.accounts(cursor, SWEEP_ACCOUNTS_PER_TICK)).slice(0, SWEEP_ACCOUNTS_PER_TICK) : [];
      if (timed) {
        lastTimed = ctx.now;
        if (page.length < SWEEP_ACCOUNTS_PER_TICK && cursor !== null) {
          for (const address of await deps.accounts(null, SWEEP_ACCOUNTS_PER_TICK - page.length)) if (!page.includes(address) && page.length < SWEEP_ACCOUNTS_PER_TICK) page.push(address);
        }
        if (!page.length) cursor = null;
      }
      const cursorPage = new Set(page);
      for (const address of first) if (!cursorPage.has(address)) page.unshift(address);
      if (!page.length) return { acted: 0, checked: 0 };
      context = ctx;
      let acted = 0;
      let checked = 0;
      try {
        for (const address of page) {
          try {
            const { done } = await sweepAccount(address, info, deps, ctx.now);
            acted += done.length;
            checked += 1;
          } catch (error) {
            if (error instanceof BudgetSpent) break;
            if (error instanceof LeaseLostError) throw error;
            deps.log?.(`[trigger-sweep] ${address.slice(0, 8)}… skipped: ${error instanceof Error ? error.message.slice(0, 120) : 'unknown'}`);
            checked += 1;
          }
          if (cursorPage.has(address)) cursor = address;
        }
      } finally {
        context = null;
      }
      return { acted, checked };
    },
  };
}

/* ---------- Live ---------- */

/** A cancel answer that means the order is gone (cancelled now, or already cancelled / filled / never there). */
const GONE = /never placed|already cancel|filled/i;
function cancelled(result: unknown) {
  const statuses = (result as { response?: { data?: { statuses?: Array<string | { error?: string }> } } })?.response?.data?.statuses;
  if (!Array.isArray(statuses) || !statuses.length) return false;
  return statuses.every((status) => status === 'success' || (typeof status === 'object' && typeof status?.error === 'string' && GONE.test(status.error)));
}

export function liveTriggerSweepDeps(network: Network): TriggerSweepDeps | null {
  const db = database();
  const store = pgModePositionsStore();
  if (!db || !store) return null;
  return {
    network,
    accounts: async (after, limit) => {
      await ensureModePositionsSchema();
      // Paged by address (keyset cursor), so every account is reached, not only the first few hundred.
      const { rows } = await db.query<{ address: string }>(`SELECT DISTINCT a.user_address AS address FROM arcto_server_agents a
        WHERE a.status='active' AND a.network = $1 AND a.valid_until > now() AND a.sealed IS NOT NULL
          AND ($2::text IS NULL OR a.user_address > $2)
          AND EXISTS (SELECT 1 FROM arcto_mode_positions p WHERE p.address = a.user_address AND p.network = $1 AND p.closed_at IS NULL)
        ORDER BY 1 LIMIT $3`, [network, after, limit]);
      return rows.map((row) => String(row.address));
    },
    rows: (address) => store.open(address, network),
    place: async (address, order) => {
      await serverOrder(address, {
        asset: order.asset, isBuy: order.isBuy, px: order.px, sz: order.sz, reduceOnly: true, tif: order.tif, notionalUsd: 0,
        purpose: 'trigger-sweep', cloid: order.cloid, ...(order.trigger ? { trigger: order.trigger } : {}),
      });
    },
    cancel: async (address, order) => {
      let result: unknown;
      try { result = await serverCancel(address, { asset: order.asset, oid: order.oid, purpose: 'trigger-sweep' }); }
      catch (error) { if (GONE.test(error instanceof Error ? error.message : String(error))) return; throw error; }
      if (!cancelled(result)) throw new Error('Not cancelled');
    },
    log: (line) => console.info(line),
  };
}
