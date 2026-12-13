import { database } from './db';
import type { Network } from './markets-positions';
import { effectiveLimit, lossLimitBlock, safetyStore, sendAlert, todaysLoss, utcDay, type LimitRow, type NetInfo, type SafetyStore } from './safety';
import type { EngineContext, WorkerEngine } from './worker/core';

/**
 * Safety: a Space past its daily loss limit stops OPENING. Claims are refused on the server (lossLimitBlock), but orders
 * already working keep opening: a running TWAP sends a slice every 30 s, a resting limit order may still fill. Each
 * worker tick this engine reads the Spaces with a limit and, for one that reached it:
 *  - notifies the account once a day (lossLimitBlock's own notification);
 *  - with Auto trading on for the Space: cancels its running TWAPs (not reduce-only) and resting OPENING orders through
 *    the server key (reduce-only orders, targets and stops stay), then tells the account how many were stopped;
 *  - without Auto trading: tells the account once a day that working orders still run (they are cancelled on Trade).
 * Every Hyperliquid read takes its weight from the worker budget; a read that fails skips the Space this tick.
 */

export type WorkingOpens = { twaps: Array<{ coin: string; twapId: number }>; orders: Array<{ coin: string; oid: number }> };

export type GuardDeps = {
  store: SafetyStore;
  /** Spaces with a limit set (now or from the next 00:00 UTC). */
  limited: () => Promise<LimitRow[]>;
  /** Today's loss in a Space. Throws when unreadable. */
  loss: (wallet: string, info: NetInfo, now: number) => Promise<number>;
  /** The Space's working opens (running TWAPs, resting opening orders). Throws when unreadable. */
  working: (wallet: string, info: NetInfo) => Promise<WorkingOpens>;
  /** Auto trading (server key) active for the Space. */
  autoKey: (wallet: string) => Promise<boolean>;
  cancelTwap: (wallet: string, coin: string, twapId: number, info: NetInfo) => Promise<void>;
  cancelOrder: (wallet: string, coin: string, oid: number, info: NetInfo) => Promise<void>;
  alert: (account: string, title: string, lines: string[], tag: string) => Promise<unknown>;
  log?: (line: string) => void;
};

export const GUARD_EVERY_MS = 60_000;
export const GUARD_SPACES_PER_TICK = 25;
export const STOPPED_TITLE = 'Working orders stopped';
export const STILL_WORKING_TITLE = 'Working orders still run';

/** Pure: Hyperliquid's twapHistory → the TWAPs still running that OPEN (latest status 'activated', not reduce-only). */
export function runningOpeningTwaps(raw: unknown): Array<{ coin: string; twapId: number }> {
  if (!Array.isArray(raw)) throw new Error('hyperliquid twapHistory: unexpected answer');
  const latest = new Map<number, { time: number; coin: string; running: boolean }>();
  for (const item of raw) {
    const row = item as { time?: unknown; twapId?: unknown; state?: Record<string, unknown>; status?: { status?: unknown } } | null;
    const state = row?.state;
    const twapId = Number(row?.twapId ?? state?.twapId);
    if (!state || !Number.isSafeInteger(twapId) || twapId < 0 || typeof state.coin !== 'string') continue;
    const time = Number(row?.time) || 0;
    const known = latest.get(twapId);
    if (known && known.time > time) continue;
    latest.set(twapId, { time, coin: state.coin, running: row?.status?.status === 'activated' && !state.reduceOnly });
  }
  return [...latest.entries()].filter(([, v]) => v.running).map(([twapId, v]) => ({ coin: v.coin, twapId }));
}

/** Pure: frontendOpenOrders answers → the resting orders that OPEN (not reduce-only; targets and stops are reduce-only). */
export function openingOrders(lists: readonly unknown[]): Array<{ coin: string; oid: number }> {
  const out: Array<{ coin: string; oid: number }> = [];
  for (const list of lists) {
    if (!Array.isArray(list)) throw new Error('hyperliquid frontendOpenOrders: unexpected answer');
    for (const order of list as Array<{ coin?: unknown; oid?: unknown; reduceOnly?: unknown }>) {
      const oid = Number(order?.oid);
      if (typeof order?.coin !== 'string' || !Number.isSafeInteger(oid) || order.reduceOnly === true) continue;
      out.push({ coin: order.coin, oid });
    }
  }
  return out;
}

/** "Still working" told once per Space per UTC day (this worker process; the worker holds a lease). */
const toldStillWorking = new Set<string>();
export const resetGuardForTests = () => toldStillWorking.clear();

/** One Space: { reached, stopped } (see the rules above). Throws when a read fails (the Space is skipped this tick). */
export async function guardSpace(row: LimitRow, deps: GuardDeps, ctx: { network: Network; now: number; canTrade: boolean; info: NetInfo }): Promise<{ reached: boolean; stopped: number }> {
  const limit = effectiveLimit(row, ctx.now);
  if (limit === null) return { reached: false, stopped: 0 };
  const loss = await deps.loss(row.wallet, ctx.info, ctx.now);
  if (loss < limit) return { reached: false, stopped: 0 };
  // The once-a-day "limit reached" notification (and event), as on the claim path.
  await lossLimitBlock(row.wallet, ctx.network, ctx.info, { store: deps.store, loss: async () => loss, now: () => ctx.now });
  const working = await deps.working(row.wallet, ctx.info);
  const count = working.twaps.length + working.orders.length;
  if (!count) return { reached: true, stopped: 0 };
  const auto = ctx.canTrade && await deps.autoKey(row.wallet).catch(() => false);
  if (!auto) {
    const key = `${row.wallet}|${utcDay(ctx.now)}`;
    if (!toldStillWorking.has(key)) {
      toldStillWorking.add(key);
      await deps.alert(row.account, STILL_WORKING_TITLE, ['Daily loss limit reached. Orders already working in this Space can still open trades. Cancel them on Trade.'], `space-limit-working-${row.wallet}`).catch(() => undefined);
    }
    return { reached: true, stopped: 0 };
  }
  let stopped = 0;
  for (const twap of working.twaps) {
    try { await deps.cancelTwap(row.wallet, twap.coin, twap.twapId, ctx.info); stopped += 1; } catch (error) { deps.log?.(`[loss-guard] twap cancel failed: ${error instanceof Error ? error.message.slice(0, 80) : 'unknown'}`); }
  }
  for (const order of working.orders) {
    try { await deps.cancelOrder(row.wallet, order.coin, order.oid, ctx.info); stopped += 1; } catch (error) { deps.log?.(`[loss-guard] cancel failed: ${error instanceof Error ? error.message.slice(0, 80) : 'unknown'}`); }
  }
  if (stopped) {
    await deps.alert(row.account, STOPPED_TITLE, [`Daily loss limit reached. Stopped ${stopped} working ${stopped === 1 ? 'order' : 'orders'} in this Space. Targets and stops stay.`], `space-limit-stopped-${row.wallet}`).catch(() => undefined);
  }
  return { reached: true, stopped };
}

class BudgetSpent extends Error {}
/** Hyperliquid info weights (clearinghouseState 2; the rest of what this engine reads 20). */
const weightOf = (body: Record<string, unknown>) => (body.type === 'clearinghouseState' ? 2 : 20);

export function lossGuardEngine(deps: GuardDeps): WorkerEngine {
  let cursor = 0;
  return {
    id: 'loss-limit-guard', everyMs: GUARD_EVERY_MS,
    async dexes() { return []; },
    async tick(ctx: EngineContext) {
      const rows = await deps.limited();
      if (!rows.length) return { acted: 0, checked: 0 };
      const info: NetInfo = async <T>(body: Record<string, unknown>) => {
        if (!ctx.budget.take(weightOf(body))) throw new BudgetSpent();
        return ctx.info<T>(body);
      };
      let acted = 0;
      let checked = 0;
      for (let i = 0; i < Math.min(GUARD_SPACES_PER_TICK, rows.length); i += 1) {
        const row = rows[(cursor + i) % rows.length];
        try {
          const { stopped } = await guardSpace(row, deps, { network: ctx.network, now: ctx.now, canTrade: ctx.canTrade, info });
          acted += stopped;
          checked += 1;
        } catch (error) {
          if (error instanceof BudgetSpent) break;
          deps.log?.(`[loss-guard] ${row.wallet.slice(0, 8)}… skipped: ${error instanceof Error ? error.message.slice(0, 120) : 'unknown'}`);
          checked += 1;
        }
      }
      cursor = (cursor + Math.max(1, checked)) % rows.length;
      return { acted, checked };
    },
  };
}

/** The live wiring (worker only); null without a database. */
export function liveLossGuardDeps(): GuardDeps | null {
  const db = database();
  const store = safetyStore();
  if (!db || !store) return null;
  const dexes = () => ['', ...String(process.env.PUBLIC_HIP3_DEXES || 'xyz,io').split(',').map((d) => d.trim()).filter(Boolean)];
  const asset = async (info: NetInfo, coin: string) => {
    const { loadEngineMarkets } = await import('../lib/markets/engine/execute');
    const market = (await loadEngineMarkets(info as never, [coin])).get(coin);
    if (!market) throw new Error(`no market ${coin}`);
    return market.asset;
  };
  return {
    store,
    limited: async () => {
      const { rows } = await db.query(`SELECT * FROM arcto_loss_limits WHERE limit_usd IS NOT NULL OR next_limit_usd IS NOT NULL ORDER BY wallet_address LIMIT 2000`)
        .catch(() => ({ rows: [] as Record<string, unknown>[] }));
      return rows.map((r: Record<string, unknown>) => ({
        wallet: String(r.wallet_address), account: String(r.account_address), limitUsd: r.limit_usd == null ? null : Number(r.limit_usd),
        nextLimitUsd: r.next_limit_usd == null ? null : Number(r.next_limit_usd), nextFrom: r.next_from == null ? null : new Date(r.next_from as string),
        notifiedDay: r.notified_day == null ? null : String(r.notified_day),
      }));
    },
    loss: (wallet, info, now) => todaysLoss(info, wallet, now),
    working: async (wallet, info) => {
      const twaps = runningOpeningTwaps(await info({ type: 'twapHistory', user: wallet }));
      const { networkDexes } = await import('../lib/markets/engine/execute');
      const onNetwork = ['', ...await networkDexes(info as never, dexes().filter(Boolean))];
      const lists = await Promise.all(onNetwork.map((dex) => info(dex ? { type: 'frontendOpenOrders', user: wallet, dex } : { type: 'frontendOpenOrders', user: wallet })));
      return { twaps, orders: openingOrders(lists) };
    },
    autoKey: async (wallet) => {
      const { serverKeyStatus } = await import('./server-key');
      return Boolean((await serverKeyStatus(wallet)).active);
    },
    cancelTwap: async (wallet, coin, twapId, info) => {
      const { serverTwapCancel } = await import('./server-key');
      await serverTwapCancel(wallet, { asset: await asset(info, coin), twapId, purpose: 'loss-limit' });
    },
    cancelOrder: async (wallet, coin, oid, info) => {
      const { serverCancel } = await import('./server-key');
      await serverCancel(wallet, { asset: await asset(info, coin), oid, purpose: 'loss-limit' });
    },
    alert: (account, title, lines, tag) => sendAlert(account, title, lines, tag),
    log: (line) => console.warn(line),
  };
}
