import type { Pool } from 'pg';
import { database } from '../db';
import { hlInfo, inBackoff, type Network } from '../markets-positions';
import { randomBytes } from 'node:crypto';
import { holdLease } from '../redis';
import { serverKeyEnabled, signingFenceLost, withSigningFence } from '../server-key';
import { hlNetwork } from '../../lib/markets/network';
import { HlStream } from './hl-stream';
import { invalidatePositions } from '../markets-positions';

/**
 * F2 worker (P3, plan §6.4). The same build runs as a second always-on service with ARCTO_ROLE=worker; web instances
 * never trade. One instance at a time holds the lease (Redis lock renewed every tick). Every few seconds it reads one
 * allMids per dex the rules need (shared price feed), then gives each mode engine a tick with those prices, a written
 * Hyperliquid weight budget and the clock. Engines read a user's account only when a price nears that user's trigger.
 * Kill switch: the auto key's switch (ARCTO_SERVER_KEY_ENABLED); with it off the feed runs but nothing trades.
 */
export const WORKER_TICK_MS = 3_000;
/** Hyperliquid REST weight a minute this worker may use (of 1,200 per IP): the feed takes ~40 (2 per allMids × dexes). */
export const WORKER_WEIGHT_PER_MIN = 600;
export const LEASE_S = 15;

export type Mids = ReadonlyMap<string, number>;

/** A weight budget for one minute window; engines call take() before each Hyperliquid read or action. */
export class WeightBudget {
  private window = 0;
  private used = 0;
  constructor(readonly perMinute: number, private readonly now: () => number = Date.now) {}
  take(weight: number): boolean {
    const w = Math.floor(this.now() / 60_000);
    if (w !== this.window) { this.window = w; this.used = 0; }
    if (this.used + weight > this.perMinute) return false;
    this.used += weight;
    return true;
  }
  get spent() { return this.used; }
}

export type EngineContext = {
  network: Network;
  now: number;
  mids: Mids;
  budget: WeightBudget;
  /** False when the kill switch is off: engines may read and plan but must not trade. */
  canTrade: boolean;
  info: <T>(body: Record<string, unknown>) => Promise<T>;
};

export type WorkerEngine = {
  id: string;
  /** Dexes whose prices this engine needs now ('' = main). */
  dexes(now: number): Promise<string[]>;
  tick(context: EngineContext): Promise<{ acted: number; checked: number }>;
  /** How often to tick (ms); default every tick of its loop. */
  everyMs?: number;
  /** Price-triggered engines run in the fast loop (FAST_TICK_MS, on live prices); the rest in the slow loop. */
  fast?: boolean;
  /**
   * The worker saw a fill by `address` (fill detector, Hyperliquid's trades stream). True = run this engine on its
   * loop's next tick instead of waiting for `everyMs`.
   */
  onFill?(address: string): boolean;
  /** Addresses whose fills this engine wants to hear about (besides every Auto trading account). */
  watched?(): Iterable<string>;
};

/** The fast loop: Lifeline, Moments and price alerts, on live prices (no REST weight while the stream is up). */
export const FAST_TICK_MS = 1_000;
/** REST prices (stream down) are reused this long, so the fast loop never polls Hyperliquid every second. */
export const REST_MIDS_MS = 2_500;
export type TickOptions = {
  /** This loop's default interval (engines without everyMs run every tick of their loop). */
  everyMs?: number;
  /** Live prices; a dex whose prices are current is read from it instead of REST. */
  stream?: Pick<HlStream, 'freshDex' | 'mids'> | null;
  /** REST prices per dex, shared by both loops. */
  restMids?: Map<string, { at: number; mids: Map<string, number> }>;
};

export type WorkerDeps = {
  network: Network;
  now: () => number;
  lease: () => Promise<boolean>;
  info: <T>(body: Record<string, unknown>) => Promise<T>;
  canTrade: () => boolean;
  beat: (state: Heartbeat) => Promise<void>;
  backoff: () => Promise<boolean>;
};

export type Heartbeat = { at: number; ticks: number; weight: number; engines: Record<string, { acted: number; checked: number; error: string | null; at: number }>; feedOk: boolean;
  /** The live line to Hyperliquid (hl-stream.ts): open, subscriptions, messages so far, addresses watched for fills. */
  stream?: { open: boolean; subscriptions: number; messages: number; watched: number; reconnects?: number } };

/** One worker tick: lease → prices for the needed dexes → each due engine. Never throws. */
export async function workerTick(engines: readonly WorkerEngine[], deps: WorkerDeps, state: { ticks: number; last: Map<string, number>; budget: WeightBudget; beat: Heartbeat }, options: TickOptions = {}) {
  const now = deps.now();
  if (!(await deps.lease().catch(() => false))) return { leader: false };
  state.ticks += 1;
  if (await deps.backoff().catch(() => false)) { state.beat.feedOk = false; await deps.beat({ ...state.beat, at: now, ticks: state.ticks, weight: state.budget.spent }).catch(() => undefined); return { leader: true, backoff: true }; }
  const due = engines.filter((e) => now - (state.last.get(e.id) ?? 0) >= (e.everyMs ?? options.everyMs ?? WORKER_TICK_MS));
  const dexes = new Set<string>();
  for (const engine of due) for (const dex of await engine.dexes(now).catch(() => [])) dexes.add(dex);
  const mids = new Map<string, number>();
  let feedOk = true;
  for (const dex of dexes) {
    // Live prices first (no weight); REST only while the stream is down for this dex, reused for REST_MIDS_MS.
    if (options.stream?.freshDex(dex)) {
      for (const [coin, px] of options.stream.mids) if (dex ? coin.startsWith(`${dex}:`) : !coin.includes(':')) mids.set(coin, px);
      continue;
    }
    const kept = options.restMids?.get(dex);
    if (kept && now - kept.at < REST_MIDS_MS) { for (const [coin, px] of kept.mids) mids.set(coin, px); continue; }
    if (!state.budget.take(2)) { feedOk = false; break; }
    try {
      const raw = await deps.info<Record<string, string>>(dex ? { type: 'allMids', dex } : { type: 'allMids' });
      const read = new Map<string, number>();
      for (const [coin, px] of Object.entries(raw ?? {})) { const n = Number(px); if (n > 0) { mids.set(coin, n); read.set(coin, n); } }
      options.restMids?.set(dex, { at: now, mids: read });
    } catch { feedOk = false; }
  }
  state.beat.feedOk = feedOk;
  const context: EngineContext = { network: deps.network, now, mids, budget: state.budget, canTrade: deps.canTrade(), info: deps.info };
  // Fencing: the lease was checked once above, but a tick can outlast it (slow reads, a stall). Every signed action
  // re-confirms it right before signing (server-key.ts withSigningFence); once it is lost the tick stops here.
  return withSigningFence(deps.lease, async () => {
    for (const engine of due) {
      state.last.set(engine.id, now);
      try {
        const result = await engine.tick(context);
        state.beat.engines[engine.id] = { ...result, error: null, at: now };
      } catch (error) {
        state.beat.engines[engine.id] = { acted: 0, checked: 0, error: error instanceof Error ? error.message.slice(0, 120) : 'unknown', at: now };
      }
      if (signingFenceLost()) return { leader: false, leaseLost: true, engines: due.map((e) => e.id) };
    }
    await deps.beat({ ...state.beat, at: now, ticks: state.ticks, weight: state.budget.spent }).catch(() => undefined);
    return { leader: true, engines: due.map((e) => e.id) };
  });
}

/* ---------- Live ---------- */

export const HEARTBEAT_SQL = `CREATE TABLE IF NOT EXISTS arcto_worker_heartbeat (id text PRIMARY KEY, at bigint NOT NULL, state jsonb NOT NULL)`;

let ensured: Promise<unknown> | null = null;
async function beatTo(db: Pool, state: Heartbeat) {
  ensured ??= db.query(HEARTBEAT_SQL).catch((e) => { ensured = null; throw e; });
  await ensured;
  await db.query(`INSERT INTO arcto_worker_heartbeat (id, at, state) VALUES ('main', $1, $2) ON CONFLICT (id) DO UPDATE SET at = $1, state = $2`, [state.at, JSON.stringify(state)]);
}

/** The last heartbeat (for /api/health or an admin check). */
export async function lastHeartbeat(): Promise<Heartbeat | null> {
  const db = database();
  if (!db) return null;
  try { await db.query(HEARTBEAT_SQL); const { rows } = await db.query(`SELECT state FROM arcto_worker_heartbeat WHERE id = 'main'`); return rows[0]?.state ?? null; } catch { return null; }
}

export const isWorkerRole = () => (process.env.ARCTO_ROLE || (import.meta.env as Record<string, string | undefined>)?.ARCTO_ROLE || '').trim() === 'worker';

const registered: WorkerEngine[] = [];
/** Engines register themselves (worker/engines.ts) before startWorker(). */
export function registerEngine(engine: WorkerEngine) { if (!registered.some((e) => e.id === engine.id)) registered.push(engine); }

let running = false;
const LEASE_TOKEN = `${process.pid}-${randomBytes(8).toString('hex')}`;
export function startWorker() {
  if (running || !isWorkerRole()) return;
  running = true;
  const network = hlNetwork().name as Network;
  const db = database();
  const deps: WorkerDeps = {
    network, now: Date.now,
    // Token lease, renewed each tick by its holder (another instance waits until it lapses).
    lease: () => holdLease('arcto-worker', LEASE_TOKEN, LEASE_S),
    info: (body) => hlInfo(network, body),
    canTrade: () => serverKeyEnabled(),
    beat: async (state) => { if (db) await beatTo(db, state); },
    backoff: () => inBackoff(),
  };
  const state = { ticks: 0, last: new Map<string, number>(), budget: new WeightBudget(WORKER_WEIGHT_PER_MIN), beat: { at: 0, ticks: 0, weight: 0, engines: {}, feedOk: true } as Heartbeat };
  console.info(`[worker] started (${network}, ${registered.map((e) => `${e.id}${e.fast ? '*' : ''}`).join(', ') || 'no engines'})`);

  // Live prices and the fill detector (hl-stream.ts): the main dex and the app's HIP-3 dexes, then every perp coin's
  // trades once its price has been seen (the coin list comes from the prices themselves).
  const hip3 = String(process.env.PUBLIC_HIP3_DEXES || (import.meta.env as Record<string, string | undefined>)?.PUBLIC_HIP3_DEXES || 'xyz,io').split(',').map((d) => d.trim()).filter(Boolean);
  const watched = new Set<string>();
  const lastFill = new Map<string, number>();
  const fillSeen = (address: string) => {
    const now = Date.now();
    if (now - (lastFill.get(address) ?? 0) < FILL_DEBOUNCE_MS) return;
    lastFill.set(address, now);
    if (lastFill.size > 20_000) lastFill.clear();
    for (const engine of registered) {
      try { if (engine.onFill?.(address)) state.last.set(engine.id, 0); } catch { /* one engine's hook never stops the rest */ }
    }
    // Share rows and the positions view of that account read again (and its open pages hear it: live channel).
    void invalidatePositions(address, network).catch(() => undefined);
  };
  const stream = new HlStream({
    url: hlNetwork().wsUrl,
    onTrade: (trade) => { for (const user of trade.users) if (watched.has(user)) fillSeen(user); },
    log: (line) => console.info(line),
  });
  stream.setDexes(['', ...hip3]);
  stream.start();
  const refreshWatch = async () => {
    stream.setTradeCoins([...stream.mids.keys()]);
    const next = new Set<string>();
    if (db) {
      const { rows } = await db.query(`SELECT DISTINCT user_address FROM arcto_server_agents WHERE network=$1 AND status='active' AND valid_until > now()`, [network]).catch(() => ({ rows: [] as Array<{ user_address: string }> }));
      for (const row of rows) next.add(String(row.user_address).toLowerCase());
    }
    for (const engine of registered) for (const address of engine.watched?.() ?? []) next.add(String(address).toLowerCase());
    watched.clear();
    for (const address of next) watched.add(address);
  };
  setTimeout(() => { void refreshWatch(); }, 5_000).unref?.();
  setInterval(() => { void refreshWatch(); }, WATCH_REFRESH_MS).unref?.();

  // Two loops (one slow engine never holds up a price trigger): fast engines every second, the rest every 3 s. Both
  // share the lease, the weight budget, the heartbeat and the REST prices kept for when the stream is down.
  const restMids = new Map<string, { at: number; mids: Map<string, number> }>();
  const fast = registered.filter((e) => e.fast);
  const slow = registered.filter((e) => !e.fast);
  const loop = (engines: WorkerEngine[], everyMs: number) => {
    let busy = false;
    setInterval(() => {
      if (busy || !engines.length) return;
      busy = true;
      state.beat.stream = { open: stream.open, subscriptions: stream.subscriptions, messages: stream.messages, watched: watched.size, reconnects: stream.reconnects };
      void workerTick(engines, deps, state, { everyMs, stream, restMids }).finally(() => { busy = false; });
    }, everyMs).unref?.();
  };
  loop(fast, FAST_TICK_MS);
  loop(slow, WORKER_TICK_MS);
}

/** One account's fills wake its engines at most this often (a big order fills in many pieces). */
export const FILL_DEBOUNCE_MS = 1_000;
/** The watched addresses (Auto accounts, copy leaders) and the coins' trade streams are refreshed this often. */
export const WATCH_REFRESH_MS = 30_000;
