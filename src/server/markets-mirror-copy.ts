import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { database } from './db';
import { pgModePositionsStore, type Network } from './markets-positions';
import { claimFresh, CLAIM_WEIGHT, filledSize, joinMarginUsd } from './auto-open';
import { LeaseLostError, OrderUnknownError, serverAddMargin, serverOrder, serverSetLeverage } from './server-key';
import { loadEngineMarkets, loadFillsSince, loadShares } from '../lib/markets/engine/execute';
import { orderFills, shareOf, type Share } from '../lib/markets/engine/shares';
import { makeCloid, newGroupId, normalizeGroupId, parseCloid } from '../lib/markets/engine/tags';
import type { HlFill } from '../lib/markets/engine/ownership';
import { roundPrice, roundSize } from '../lib/hyperliquid';
import { MIN_ORDER_USD, copySkipUsd } from '../lib/markets/copy-rules';
import type { EngineContext, WorkerEngine } from './worker/core';

/**
 * Mirror copy (P3, plan §4.1): follow a listed vault's trades at your own size. Every 30 s the worker reads the vault's
 * positions (main dex), turns each into a share of the vault's value, and moves your copy toward the same share of
 * your budget: IOC orders tagged 'mirror' (one copy per Space across vault copies and trader follows, its own group
 * id). Caps: at most 1× your budget in any one market and 5× in all; only liquid markets (LIQUID_MIN_VOLUME_USD); moves
 * under $10 (or 5% of budget) are skipped. When your copy's loss (closed, from its own fills, + open) reaches your loss
 * limit, everything is closed and the follow stops. Anything unknown (leader, liquid list, closed P&L) never opens; a
 * refused Auto trading key stops the follow once. "Their trades can lose. So can yours."
 */
export const COPY_BUDGETS = [100, 250, 500, 1000] as const;
export const LOSS_LIMITS = [10, 20, 30] as const;
export const MAX_FOLLOWS = 1;
/** At most this many × the budget in any one market (security review: was 3×). */
export const PER_COIN_CAP = 1;
export const TOTAL_CAP = 5;
export const MAX_LEVERAGE = 5;
/** The skip rule lives in lib/markets/copy-rules.ts so the screens say the same thing (copySkipLine). */
export { MIN_ORDER_USD, copySkipUsd };
export const ACTIONS_PER_TICK = 3;
export const SLIPPAGE = 0.01;

export type FollowStatus = 'active' | 'stopping' | 'stopped';
export type Follow = {
  id: string; network: string; address: string; vault: string; vaultName: string; budgetUsd: number; lossLimitPct: number;
  status: FollowStatus; groupId: string; realizedUsd: number; note: string | null; createdAt: number;
};
export type CopyEvent = { at: number; coin: string; usd: number; ok: boolean; note: string };

export type LeaderPos = { coin: string; frac: number; leverage: number };
/** My copy on one coin: its SHARE of the coin (mode 'mirror' + the follow's group; phase 1 shares), never the whole
 *  position when other products hold the coin too. `size`: the share in coins (signed), when known. */
export type MyPos = { coin: string; notional: number; upnl: number; size?: number };
export type CopyAction = { coin: string; deltaUsd: number; reduceOnly: boolean; leverage: number };

/** Pure: a vault's clearinghouseState → each main-dex position as signed notional / account value. */
export function leaderWeights(state: unknown): LeaderPos[] {
  const s = state as { marginSummary?: { accountValue?: string }; assetPositions?: Array<{ position: { coin: string; szi: string; positionValue: string; leverage?: { value?: number } } }> };
  const value = Number(s?.marginSummary?.accountValue);
  if (!(value > 0)) return [];
  return (s.assetPositions ?? []).flatMap((p) => {
    const size = Number(p.position.szi);
    const notional = Number(p.position.positionValue);
    if (!size || !(notional > 0) || p.position.coin.includes(':')) return [];
    return [{ coin: p.position.coin, frac: (Math.sign(size) * notional) / value, leverage: Number(p.position.leverage?.value) || 1 }];
  });
}

/** Pure: the orders that move my copy toward the leader's shares of my budget, within the caps. */
export function copyPlan(input: { leader: LeaderPos[]; mine: MyPos[]; budgetUsd: number; stopping?: boolean }): CopyAction[] {
  const { budgetUsd } = input;
  const target = new Map<string, LeaderPos & { usd: number }>();
  if (!input.stopping) {
    for (const p of input.leader) target.set(p.coin, { ...p, usd: Math.max(-PER_COIN_CAP, Math.min(PER_COIN_CAP, p.frac)) * budgetUsd });
    const total = [...target.values()].reduce((sum, t) => sum + Math.abs(t.usd), 0);
    if (total > TOTAL_CAP * budgetUsd) for (const t of target.values()) t.usd *= (TOTAL_CAP * budgetUsd) / total;
  }
  const skip = copySkipUsd(budgetUsd);
  const coins = new Set([...target.keys(), ...input.mine.map((m) => m.coin)]);
  const actions: CopyAction[] = [];
  for (const coin of coins) {
    const want = target.get(coin)?.usd ?? 0;
    const have = input.mine.find((m) => m.coin === coin)?.notional ?? 0;
    const leverage = Math.min(MAX_LEVERAGE, Math.max(1, Math.round(target.get(coin)?.leverage ?? 1)));
    // Flipping side: close first (the open follows next tick).
    if (have !== 0 && Math.sign(want) !== Math.sign(have)) { actions.push({ coin, deltaUsd: -have, reduceOnly: true, leverage }); continue; }
    const delta = want - have;
    if (Math.abs(delta) < skip && !(want === 0 && have !== 0)) continue;
    actions.push({ coin, deltaUsd: delta, reduceOnly: Math.abs(want) < Math.abs(have), leverage });
  }
  // Reductions first (they free margin), then the biggest moves.
  return actions.sort((a, b) => Number(b.reduceOnly) - Number(a.reduceOnly) || Math.abs(b.deltaUsd) - Math.abs(a.deltaUsd));
}

/** Pure: has the copy lost its limit? realized (closed) + open P&L vs −limit% of the budget. */
export const hitLossLimit = (f: Pick<Follow, 'realizedUsd' | 'budgetUsd' | 'lossLimitPct'>, mine: MyPos[]) =>
  f.realizedUsd + mine.reduce((sum, m) => sum + m.upnl, 0) <= -(f.lossLimitPct / 100) * f.budgetUsd;

/* ---------- Closed P&L from the follow's own fills ---------- */

type PnlFill = HlFill & { fee?: string | number };

/**
 * Pure: the follow's closed P&L (fees included) from the account's fills since the follow started, per coin in the order
 * they happened (shares.ts orderFills). The follow's share grows with its own tagged fills ('mirror' + its group, our
 * check bytes) at their prices (weighted entry). It shrinks with:
 *  - its own tagged closing fills (up to its size);
 *  - UNTAGGED closing fills (a liquidation, a manual close on Hyperliquid): pro rata, its size ÷ the position before;
 * so a liquidation or a manual close counts toward the loss limit. Another product's tagged close shrinks that product's
 * share, not this one. A position that no longer points the follow's way (missed fills) ends the share.
 */
export function followRealizedPnl(fills: readonly PnlFill[], input: { address: string; groupId: string; since: number }): number {
  const group = normalizeGroupId(input.groupId);
  const byCoin = new Map<string, PnlFill[]>();
  for (const fill of fills) {
    if (!(Number(fill.time) >= input.since)) continue;
    const list = byCoin.get(fill.coin) ?? [];
    list.push(fill);
    byCoin.set(fill.coin, list);
  }
  let total = 0;
  for (const list of byCoin.values()) {
    let size = 0; // the follow's share, in coins, in direction `dir`
    let cost = 0; // size × its weighted entry
    let dir = 0;
    for (const fill of orderFills(list) as PnlFill[]) {
      const sz = Number(fill.sz); const px = Number(fill.px); const start = Number(fill.startPosition);
      if (!(sz > 0) || !(px > 0) || !Number.isFinite(start)) continue;
      const tag = parseCloid(fill.cloid, input.address);
      const ours = tag?.mode === 'mirror' && tag.groupId === group;
      const fee = Number(fill.fee) || 0;
      if (size > 0 && Math.sign(start) !== dir) { size = 0; cost = 0; }
      if (size > Math.abs(start)) { cost *= Math.abs(start) / size; size = Math.abs(start); }
      const delta = fill.side === 'B' ? sz : -sz;
      const closing = start !== 0 && Math.sign(delta) !== Math.sign(start) ? Math.min(sz, Math.abs(start)) : 0;
      const opening = sz - closing;
      if (ours) total -= fee;
      if (closing > 0 && size > 0) {
        const avg = cost / size;
        // An untagged close (tag null): pro rata. Another product's tagged close: its own share, not this one.
        const cut = ours ? Math.min(size, closing) : tag === null ? size * Math.min(1, closing / Math.abs(start)) : 0;
        if (cut > 0) {
          total += cut * (px - avg) * dir;
          if (!ours) total -= fee * (cut / sz);
          size -= cut; cost -= cut * avg;
          if (size < 1e-12) { size = 0; cost = 0; }
        }
      }
      if (opening > 0 && ours) {
        const end = start + delta;
        if (size === 0) dir = Math.sign(end);
        size += opening; cost += opening * px;
      }
    }
  }
  return Math.round(total * 100) / 100;
}

/* ---------- Liquid markets only ---------- */

/** Only markets that traded at least this much in 24 h (notional USD, metaAndAssetCtxs dayNtlVlm) are copied. */
export const LIQUID_MIN_VOLUME_USD = 50_000_000;
/** Testnet volumes are tiny: these are always copyable there (plus any that pass the volume rule). */
export const TESTNET_LIQUID: readonly string[] = ['BTC', 'ETH', 'SOL'];
/** Hyperliquid weight of metaAndAssetCtxs. */
export const META_WEIGHT = 20;
export const LIQUID_TTL_MS = 10 * 60_000;

/** Pure: metaAndAssetCtxs (main dex) → the liquid coins, or null when the answer can't be read. */
export function liquidCoins(answer: unknown, network: Network): Set<string> | null {
  if (!Array.isArray(answer) || answer.length < 2) return null;
  const meta = answer[0] as { universe?: Array<{ name?: unknown; isDelisted?: boolean }> } | null;
  const ctxs = answer[1] as Array<{ dayNtlVlm?: unknown } | null> | null;
  if (!Array.isArray(meta?.universe) || !Array.isArray(ctxs)) return null;
  const out = new Set<string>(network === 'testnet' ? TESTNET_LIQUID : []);
  meta.universe.forEach((m, i) => {
    if (typeof m?.name === 'string' && !m.isDelisted && Number(ctxs[i]?.dayNtlVlm) >= LIQUID_MIN_VOLUME_USD) out.add(m.name);
  });
  return out;
}

/** The liquid list, read at most every LIQUID_TTL_MS (weight from the worker's budget); a list up to 1 h old is used
 *  when there's no budget or the read fails; null = unknown (nothing is opened). */
export function liquidAllowlist(network: Network): NonNullable<CopyDeps['liquid']> {
  let cache: { at: number; coins: Set<string> } | null = null;
  const recent = (now: number) => (cache && now - cache.at < 6 * LIQUID_TTL_MS ? cache.coins : null);
  return async (ctx) => {
    if (cache && ctx.now - cache.at < LIQUID_TTL_MS) return cache.coins;
    if (!ctx.budget.take(META_WEIGHT)) return recent(ctx.now);
    const coins = liquidCoins(await ctx.info({ type: 'metaAndAssetCtxs' }).catch(() => null), network);
    if (coins) cache = { at: ctx.now, coins };
    return coins ?? recent(ctx.now);
  };
}

/* ---------- Auto trading key refusals ---------- */

/** The key is off, expired, not approved on Hyperliquid, or Auto trading is switched off: retrying can't help. */
const KEY_REFUSALS = [
  /auto trading is (?:switched )?off/i,
  /auto trading is testnet-only/i,
  /api wallet .*(?:does not exist|expired)/i,
  /(?:agent|api wallet|trading key)\b[^.]*\b(?:does not exist|expired|not approved)/i,
];
export const isKeyRefusal = (message: string) => KEY_REFUSALS.some((re) => re.test(message));
export const KEY_STOP_NOTE = 'Auto trading key is off';
export const KEY_STOP_EVENT = 'Auto trading key is off. Copy stopped; open trades stay open.';

/* ---------- Store ---------- */

export interface CopyStore {
  ensureSchema(): Promise<void>;
  insert(f: Follow): Promise<void>;
  mine(network: string, address: string): Promise<Follow[]>;
  running(network: string): Promise<Follow[]>;
  update(id: string, patch: Partial<Pick<Follow, 'status' | 'realizedUsd' | 'note' | 'budgetUsd' | 'lossLimitPct'>>): Promise<void>;
  /** Deletes the owner's copy once it has stopped (owner, 7 Dec 2026: stopped copies stayed listed for good). */
  remove(id: string, address: string): Promise<boolean>;
  addEvent(network: string, address: string, e: CopyEvent): Promise<void>;
  events(network: string, address: string, limit: number): Promise<CopyEvent[]>;
}

/** The tables one kind of copy keeps (Mirror copy: vaults; Social v2 Follow: traders, server/social-follow.ts). The
 *  follow's `vault` field is the leader's address in both (a vault, or an Arcto account). */
export type CopyTables = { follows: string; events: string };
export const MIRROR_TABLES: CopyTables = { follows: 'arcto_mirror_follows', events: 'arcto_mirror_copy_events' };
/** Social v2 trader follows (server/social-follow.ts): the same engine and columns, another pair of tables. */
export const TRADER_TABLES: CopyTables = { follows: 'arcto_trader_follows', events: 'arcto_trader_copy_events' };
export const ONE_COPY = 'One copy per Space. Stop the other one first.';

/**
 * One running copy per Space and network in each table: a unique partial index (idempotent). Rows from before it that
 * would break it (two running copies) leave the index out with a warning instead of breaking the table; the code
 * check (startFollow / startTraderFollow) still applies.
 */
export const copySql = (t: CopyTables) => `
CREATE TABLE IF NOT EXISTS ${t.follows} (
  id text PRIMARY KEY, network text NOT NULL, address text NOT NULL, vault text NOT NULL, vault_name text NOT NULL,
  budget_usd numeric NOT NULL, loss_limit_pct integer NOT NULL, status text NOT NULL, group_id text NOT NULL,
  realized_usd numeric NOT NULL DEFAULT 0, note text, created_at bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS ${t.follows}_user ON ${t.follows} (network, address);
CREATE INDEX IF NOT EXISTS ${t.follows}_running ON ${t.follows} (network, status);
DO $$ BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS ${t.follows}_one_running ON ${t.follows} (network, address) WHERE status <> 'stopped';
EXCEPTION WHEN unique_violation THEN RAISE WARNING '${t.follows}: two running copies on one Space, unique index not made';
END $$;
CREATE TABLE IF NOT EXISTS ${t.events} (
  id bigserial PRIMARY KEY, network text NOT NULL, address text NOT NULL, at bigint NOT NULL, coin text NOT NULL,
  usd numeric NOT NULL, ok boolean NOT NULL, note text NOT NULL
);
CREATE INDEX IF NOT EXISTS ${t.events}_user ON ${t.events} (network, address, at DESC);`;
export const COPY_SQL = copySql(MIRROR_TABLES);

const followRow = (r: Record<string, unknown>): Follow => ({
  id: String(r.id), network: String(r.network), address: String(r.address), vault: String(r.vault), vaultName: String(r.vault_name),
  budgetUsd: Number(r.budget_usd), lossLimitPct: Number(r.loss_limit_pct), status: String(r.status) as FollowStatus, groupId: String(r.group_id),
  realizedUsd: Number(r.realized_usd), note: r.note == null ? null : String(r.note), createdAt: Number(r.created_at),
});

export function pgCopyStore(db: Pool, t: CopyTables = MIRROR_TABLES): CopyStore {
  if (!/^[a-z_]+$/.test(t.follows) || !/^[a-z_]+$/.test(t.events)) throw new Error('Bad copy table name.');
  let ready: Promise<void> | null = null;
  const ensure = () => { ready ??= db.query(copySql(t)).then(() => undefined).catch((e) => { ready = null; throw e; }); return ready; };
  return {
    ensureSchema: ensure,
    async insert(f) {
      await ensure();
      // A running copy on this Space already (the unique partial index): refused, never a second one.
      const { rowCount } = await db.query(`INSERT INTO ${t.follows} (id, network, address, vault, vault_name, budget_usd, loss_limit_pct, status, group_id, realized_usd, created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING`, [f.id, f.network, f.address, f.vault, f.vaultName, f.budgetUsd, f.lossLimitPct, f.status, f.groupId, f.realizedUsd, f.createdAt]);
      if (!rowCount) throw new CopyError(ONE_COPY, 409);
    },
    async mine(n, a) { await ensure(); const { rows } = await db.query(`SELECT * FROM ${t.follows} WHERE network=$1 AND address=$2 ORDER BY created_at DESC LIMIT 10`, [n, a]); return rows.map(followRow); },
    async running(n) { await ensure(); const { rows } = await db.query(`SELECT * FROM ${t.follows} WHERE network=$1 AND status IN ('active','stopping')`, [n]); return rows.map(followRow); },
    async update(id, p) {
      await ensure();
      await db.query(`UPDATE ${t.follows} SET status=COALESCE($2,status), realized_usd=COALESCE($3,realized_usd), note=COALESCE($4,note),
        budget_usd=COALESCE($5,budget_usd), loss_limit_pct=COALESCE($6,loss_limit_pct) WHERE id=$1`,
      [id, p.status ?? null, p.realizedUsd ?? null, p.note ?? null, p.budgetUsd ?? null, p.lossLimitPct ?? null]);
    },
    async remove(id, a) { await ensure(); const { rowCount } = await db.query(`DELETE FROM ${t.follows} WHERE id=$1 AND address=$2 AND status='stopped'`, [id, a]); return Boolean(rowCount); },
    async addEvent(n, a, e) { await ensure(); await db.query(`INSERT INTO ${t.events} (network, address, at, coin, usd, ok, note) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [n, a, e.at, e.coin, e.usd, e.ok, e.note]); },
    async events(n, a, limit) {
      await ensure();
      const { rows } = await db.query(`SELECT at, coin, usd, ok, note FROM ${t.events} WHERE network=$1 AND address=$2 ORDER BY at DESC LIMIT $3`, [n, a, limit]);
      return rows.map((r) => ({ at: Number(r.at), coin: String(r.coin), usd: Number(r.usd), ok: Boolean(r.ok), note: String(r.note) }));
    },
  };
}

export function memoryCopyStore() {
  const rows = new Map<string, Follow>();
  const events: Array<CopyEvent & { key: string }> = [];
  const store: CopyStore & { rows: typeof rows } = {
    rows,
    async ensureSchema() {},
    async insert(f) {
      // As the unique partial index: one running copy per Space and network.
      if (rows.has(f.id) || [...rows.values()].some((r) => r.network === f.network && r.address === f.address && r.status !== 'stopped')) throw new CopyError(ONE_COPY, 409);
      rows.set(f.id, { ...f });
    },
    async mine(n, a) { return [...rows.values()].filter((f) => f.network === n && f.address === a).map((f) => ({ ...f })); },
    async running(n) { return [...rows.values()].filter((f) => f.network === n && f.status !== 'stopped').map((f) => ({ ...f })); },
    async update(id, p) { const f = rows.get(id); if (f) rows.set(id, { ...f, ...Object.fromEntries(Object.entries(p).filter(([, v]) => v != null)) } as Follow); },
    async remove(id, a) { const f = rows.get(id); if (!f || f.address !== a || f.status !== 'stopped') return false; rows.delete(id); return true; },
    async addEvent(n, a, e) { events.push({ ...e, key: `${n}:${a}` }); },
    async events(n, a, limit) { return events.filter((e) => e.key === `${n}:${a}`).sort((x, y) => y.at - x.at).slice(0, limit).map(({ key: _k, ...e }) => e); },
  };
  return store;
}

export class CopyError extends Error { constructor(message: string, readonly status = 400) { super(message); } }

/** Running copies of a Space across stores (vault copies and trader follows). */
export async function runningCopies(stores: readonly (CopyStore | null | undefined)[], network: string, address: string): Promise<Follow[]> {
  const lists = await Promise.all(stores.filter((s): s is CopyStore => Boolean(s)).map((s) => s.mine(network, address)));
  return lists.flat().filter((f) => f.status !== 'stopped');
}

/** Runs `run` while holding the Space's copy lock (one per network + address). */
export type SpaceLock = <T>(network: string, address: string, run: () => Promise<T>) => Promise<T>;

/**
 * One copy per Space across vault copies and trader follows (two tables, so no one index covers both): the check and
 * the insert run under a database advisory lock per Space, held by one transaction, so a vault copy and a trader follow
 * started at the same moment can't both pass the check. Without a database (tests, memory stores) it just runs.
 */
export const spaceCopyLock: SpaceLock = async (network, address, run) => {
  const db = database();
  if (!db) return run();
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`space-copy|${network}|${address.toLowerCase()}`]);
    const result = await run();
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
};

/** `others`: the trader-follow store (one copy per Space across both kinds). */
export async function startFollow(rawAddress: string, input: { vault: unknown; budgetUsd: unknown; lossLimitPct: unknown }, deps: { store: CopyStore; others?: readonly (CopyStore | null)[]; network: string; now: number; listed: (vault: string) => Promise<{ name: string } | null>; lock?: SpaceLock }) {
  const address = rawAddress.toLowerCase();
  const vault = String(input.vault ?? '').toLowerCase();
  const budgetUsd = Number(input.budgetUsd); const lossLimitPct = Number(input.lossLimitPct);
  if (!(COPY_BUDGETS as readonly number[]).includes(budgetUsd) || !(LOSS_LIMITS as readonly number[]).includes(lossLimitPct)) throw new CopyError('Pick from the choices.');
  const listed = /^0x[0-9a-f]{40}$/.test(vault) ? await deps.listed(vault) : null;
  if (!listed) throw new CopyError('Only listed vaults can be copied.');
  // Check and insert under the Space's lock (trader follows take the same one): one copy per Space, no race.
  return (deps.lock ?? spaceCopyLock)(deps.network, address, async () => {
    const running = await runningCopies([deps.store, ...(deps.others ?? [])], deps.network, address);
    if (running.length >= MAX_FOLLOWS) throw new CopyError(ONE_COPY, 409);
    const follow: Follow = { id: randomBytes(9).toString('base64url'), network: deps.network, address, vault, vaultName: listed.name.slice(0, 60), budgetUsd, lossLimitPct, status: 'active', groupId: newGroupId(), realizedUsd: 0, note: null, createdAt: deps.now };
    await deps.store.insert(follow);
    return follow;
  });
}

export async function stopFollow(rawAddress: string, id: string, deps: { store: CopyStore; network: string }) {
  const f = (await deps.store.mine(deps.network, rawAddress.toLowerCase())).find((x) => x.id === id);
  if (!f) throw new CopyError('Not found.', 404);
  if (f.status === 'active') await deps.store.update(id, { status: 'stopping', note: 'Stopped by you' });
}

/**
 * Changes a running copy's budget and loss limit (owner, 7 Dec 2026: copies must be editable). From the same choices as
 * a new copy; the next tick sizes to the new budget, and a loss limit already passed stops the copy then.
 */
export async function editFollow(rawAddress: string, id: string, input: { budgetUsd: unknown; lossLimitPct: unknown }, deps: { store: CopyStore; network: string }) {
  const f = (await deps.store.mine(deps.network, rawAddress.toLowerCase())).find((x) => x.id === id);
  if (!f) throw new CopyError('Not found.', 404);
  if (f.status !== 'active') throw new CopyError('It’s stopping or stopped.', 409);
  const budgetUsd = Number(input.budgetUsd); const lossLimitPct = Number(input.lossLimitPct);
  if (!(COPY_BUDGETS as readonly number[]).includes(budgetUsd) || !(LOSS_LIMITS as readonly number[]).includes(lossLimitPct)) throw new CopyError('Pick from the choices.');
  await deps.store.update(id, { budgetUsd, lossLimitPct });
  return { ...f, budgetUsd, lossLimitPct };
}

/** Removes a stopped copy from the owner's list. */
export async function removeFollow(rawAddress: string, id: string, deps: { store: CopyStore; network: string }) {
  const address = rawAddress.toLowerCase();
  const f = (await deps.store.mine(deps.network, address)).find((x) => x.id === id);
  if (!f) throw new CopyError('Not found.', 404);
  if (f.status !== 'stopped') throw new CopyError('Stop it first.', 409);
  await deps.store.remove(id, address);
}

/* ---------- Engine ---------- */

export type CopyDeps = {
  store: CopyStore;
  network: Network;
  /** The follower's shares this follow owns (its rows: mode 'mirror' + its group), sized from the fills, with open P&L.
   *  `budget(weight)`: takes extra Hyperliquid weight (the fills read); false = not now. THROWS when it can't read them
   *  (the follow is skipped this tick: nothing is traded on a guess). */
  myPositions: (info: EngineContext['info'], f: Follow, budget?: (weight: number) => boolean) => Promise<MyPos[]>;
  /** One IOC (an opening claims the share first; throws a short reason, e.g. the coin's trade points the other way).
   *  Reduce-only: at most `held`'s share. */
  trade: (f: Follow, action: CopyAction, mid: number, info: EngineContext['info'], held?: MyPos) => Promise<void>;
  /** Worker engine id (default 'mirror-copy'). */
  id?: string;
  /**
   * The leader's positions as shares of its value. Absent = the vault's clearinghouseState (Mirror copy). null = can't
   * be read now (the follow is skipped this tick: nothing is traded on a guess). { stop } = the leader can't be copied
   * any more (e.g. turned copying off): the copy is closed and the follow stops, with that note.
   */
  leader?: (f: Follow, ctx: EngineContext) => Promise<LeaderPos[] | null | { stop: string }>;
  /** Told about each skipped or failed action (skip + notify: wrong side, minimum, ...). Never throws into the tick. */
  notify?: (f: Follow, event: CopyEvent) => Promise<void>;
  /**
   * The follow's closed P&L from its own fills (followRealizedPnl: liquidations and manual closes included). null = can't
   * be read now: the stored value is used for the loss limit and nothing is opened this tick. Absent = estimated from
   * this engine's own reductions (tests).
   */
  realized?: (info: EngineContext['info'], f: Follow, budget?: (weight: number) => boolean) => Promise<number | null>;
  /** The coins that may be copied (liquidAllowlist). null = unknown: nothing is opened this tick. Absent = all. */
  liquid?: (ctx: EngineContext) => Promise<ReadonlySet<string> | null>;
};

/** Weight each follow takes from the worker's budget before anything else. */
export const FOLLOW_WEIGHT = 4;

/** Pure: `list` rotated left by `turn` (each follow gets to be first in turn). */
export const rotated = <T>(list: readonly T[], turn: number): T[] => {
  if (!list.length) return [];
  const k = ((turn % list.length) + list.length) % list.length;
  return [...list.slice(k), ...list.slice(0, k)];
};

export function copyEngine(deps: CopyDeps): WorkerEngine {
  let turn = 0;
  // Leaders and followers of the running copies (last tick): a fill by any of them wakes the engine at once (worker fill
  // detector), so a leader's trade is copied in seconds instead of on the 30 s timer.
  let involved = new Set<string>();
  return {
    id: deps.id ?? 'mirror-copy', everyMs: 30_000,
    async dexes() { return ['']; },
    onFill: (address) => involved.has(address.toLowerCase()),
    watched: () => involved,
    async tick(ctx) {
      const running = await deps.store.running(deps.network);
      involved = new Set(running.flatMap((f) => [f.vault.toLowerCase(), f.address.toLowerCase()]));
      // Closing first (stopping follows), then the rest; each group starts one further along every tick so none starve.
      const follows = [...rotated(running.filter((f) => f.status === 'stopping'), turn), ...rotated(running.filter((f) => f.status !== 'stopping'), turn)];
      turn += 1;
      let acted = 0;
      // Leader reads this tick: positions, or null = unknown (failed or no budget).
      const leaders = new Map<string, LeaderPos[] | null>();
      let liquid: ReadonlySet<string> | null | undefined;
      for (const f of follows) {
        if (!ctx.budget.take(FOLLOW_WEIGHT)) break;
        let leader: LeaderPos[] | null = null;
        let leaderStop: string | null = null;
        if (f.status === 'active') {
          if (leaders.has(f.vault)) leader = leaders.get(f.vault)!;
          else if (deps.leader) {
            const read = await deps.leader(f, ctx).catch(() => null);
            if (read === null || Array.isArray(read)) { leader = read; leaders.set(f.vault, read); } else leaderStop = read.stop;
          } else {
            const state = await ctx.info<{ marginSummary?: unknown }>({ type: 'clearinghouseState', user: f.vault }).catch(() => null);
            leader = state && typeof state === 'object' && state.marginSummary ? leaderWeights(state) : null;
            leaders.set(f.vault, leader);
          }
        }
        // An unknown leader still runs the loss limit and the closing below (fail safe toward closing, never opening).
        let mine: MyPos[];
        try { mine = await deps.myPositions(ctx.info, f, (weight) => ctx.budget.take(weight)); } catch { continue; }
        let realized = f.realizedUsd;
        let realizedKnown = true;
        if (deps.realized) {
          const read = await deps.realized(ctx.info, f, (weight) => ctx.budget.take(weight)).catch(() => null);
          if (read == null || !Number.isFinite(read)) realizedKnown = false;
          else if (read !== f.realizedUsd) { realized = read; await deps.store.update(f.id, { realizedUsd: read }); }
        }
        let stopping = f.status === 'stopping';
        if (!stopping && leaderStop) {
          stopping = true;
          await deps.store.update(f.id, { status: 'stopping', note: leaderStop.slice(0, 120) });
          await deps.store.addEvent(deps.network, f.address, { at: ctx.now, coin: '', usd: 0, ok: false, note: `${leaderStop.slice(0, 80)} Closing your copy.` });
        }
        if (!stopping && hitLossLimit({ ...f, realizedUsd: realized }, mine)) {
          stopping = true;
          await deps.store.update(f.id, { status: 'stopping', note: `Loss limit (${f.lossLimitPct}%) reached` });
          await deps.store.addEvent(deps.network, f.address, { at: ctx.now, coin: '', usd: 0, ok: false, note: `Loss limit reached. Closing your copy.` });
        }
        if (stopping && !mine.length) { await deps.store.update(f.id, { status: 'stopped' }); continue; }
        if (!ctx.canTrade) continue;
        let targets: LeaderPos[] = [];
        if (!stopping) {
          // Nothing is traded toward a leader we can't read, or with closed P&L we can't read (no open on a guess).
          if (leader === null || !realizedKnown) continue;
          if (deps.liquid) {
            if (liquid === undefined) liquid = await deps.liquid(ctx).catch(() => null);
            if (!liquid) continue;
            const allowed = liquid;
            targets = leader.filter((p) => allowed.has(p.coin));
          } else targets = leader;
        }
        const plan = copyPlan({ leader: targets, mine, budgetUsd: f.budgetUsd, stopping }).slice(0, ACTIONS_PER_TICK);
        let estimate = realized;
        for (const action of plan) {
          const mid = ctx.mids.get(action.coin);
          if (!mid) continue;
          // An opening first checks the coin (position + open orders) and claims the share.
          if (!action.reduceOnly && !ctx.budget.take(CLAIM_WEIGHT)) continue;
          const held = mine.find((m) => m.coin === action.coin);
          try {
            await deps.trade(f, action, mid, ctx.info, held);
            if (!deps.realized && action.reduceOnly && held && held.notional) estimate += held.upnl * Math.min(1, Math.abs(action.deltaUsd / held.notional));
            await deps.store.addEvent(deps.network, f.address, { at: ctx.now, coin: action.coin, usd: Math.round(Math.abs(action.deltaUsd) * 100) / 100, ok: true, note: action.reduceOnly ? 'Reduced' : action.deltaUsd > 0 ? 'Bought' : 'Sold' });
            acted += 1;
          } catch (error) {
            // Lost the worker lease before signing: nothing traded, nothing to tell; the tick stops.
            if (error instanceof LeaseLostError) throw error;
            const message = error instanceof Error ? error.message : '';
            if (isKeyRefusal(message)) {
              // The key can't trade (off, expired, not approved): stop once, tell once, no retries every 30 s.
              const event = { at: ctx.now, coin: '', usd: 0, ok: false, note: KEY_STOP_EVENT };
              await deps.store.update(f.id, { status: 'stopped', note: KEY_STOP_NOTE });
              await deps.store.addEvent(deps.network, f.address, event);
              if (deps.notify) await deps.notify(f, event).catch(() => undefined);
              break;
            }
            const event = { at: ctx.now, coin: action.coin, usd: 0, ok: false, note: message ? message.slice(0, 120) : 'Skipped' };
            await deps.store.addEvent(deps.network, f.address, event);
            if (deps.notify) await deps.notify(f, event).catch(() => undefined);
          }
        }
        if (estimate !== realized) await deps.store.update(f.id, { realizedUsd: Math.round(estimate * 100) / 100 });
      }
      return { acted, checked: running.length };
    },
  };
}

/* ---------- Live ---------- */

/** Hyperliquid weight of one shares read (userFillsByTime: 20 + 1 per 20 fills; one page in the usual case). */
export const SHARES_READ_WEIGHT = 25;
/** Per follow: the shares last read and the positions snapshot they were read at. */
const shareCache = new Map<string, { snapshot: string; shares: Map<string, Share[]> }>();
/** Per follow: its closed P&L as last read from the fills, and the positions snapshot last seen ('' = none held). */
const realizedCache = new Map<string, { at: number; value: number }>();
const lastSnapshot = new Map<string, string>();
/** Follows whose positions changed since their closed P&L was read (a fill happened: read it again). */
const realizedDirty = new Set<string>();
/** Closed P&L is read again at least this often even when nothing seems to change. */
export const REALIZED_REFRESH_MS = 5 * 60_000;
const capMap = (map: Map<string, unknown>) => { if (map.size > 1_000) map.delete(map.keys().next().value!); };

function sawSnapshot(id: string, snapshot: string) {
  if (lastSnapshot.get(id) !== snapshot) { realizedDirty.add(id); lastSnapshot.set(id, snapshot); capMap(lastSnapshot); }
}

/**
 * The live follower side of any copy (Mirror copy and Social v2 Follow): the follow's own shares (mode 'mirror' + its
 * group, sized from the fills), its closed P&L from its own fills (followRealizedPnl; read again when its positions
 * change, or every REALIZED_REFRESH_MS), and its IOC orders through the Space's Auto trading key (server-key.ts: limits,
 * sanctions, mainnet lock ENGINE_MAINNET_ALLOWED). `purpose` is written to the server key log.
 */
export function liveCopyLegs(network: Network, purpose: string): Pick<CopyDeps, 'myPositions' | 'trade' | 'realized'> {
  return {
    realized: async (info, f, budget) => {
      const known = realizedCache.get(f.id);
      const dirty = realizedDirty.has(f.id) || !lastSnapshot.has(f.id);
      if (known && !dirty && Date.now() - known.at < REALIZED_REFRESH_MS) return known.value;
      // No budget: a value that is only old (nothing changed) is still right; one after a change is unknown.
      if (budget && !budget(SHARES_READ_WEIGHT)) return known && !dirty ? known.value : null;
      realizedDirty.delete(f.id);
      try {
        const fills = await loadFillsSince(info, f.address, f.createdAt);
        const value = followRealizedPnl(fills, { address: f.address, groupId: f.groupId, since: f.createdAt });
        realizedCache.set(f.id, { at: Date.now(), value });
        capMap(realizedCache);
        return value;
      } catch (error) { realizedDirty.add(f.id); throw error; }
    },
    myPositions: async (info, f, budget) => {
      const store = pgModePositionsStore();
      if (!store) throw new Error('Unavailable right now');
      const rows = await store.open(f.address, network);
      const group = normalizeGroupId(f.groupId);
      const owned = new Set(rows.filter((r) => r.mode === 'mirror' && r.groupId && normalizeGroupId(r.groupId) === group).map((r) => r.coin));
      if (!owned.size) { sawSnapshot(f.id, ''); return []; }
      const state = await info<{ assetPositions?: Array<{ position: { coin: string; szi: string; entryPx: string; positionValue: string } }> }>({ type: 'clearinghouseState', user: f.address });
      if (!state || !Array.isArray(state.assetPositions)) throw new Error('Couldn’t read positions');
      const held = state.assetPositions.map((p) => p.position).filter((p) => owned.has(p.coin) && Number(p.szi));
      if (!held.length) { sawSnapshot(f.id, ''); return []; }
      const positions = held.map((p) => ({ coin: p.coin, size: Number(p.szi), entryPx: Number(p.entryPx) }));
      // The shares are read from the fills only when the follower's positions changed since the last read.
      const snapshot = positions.map((p) => `${p.coin}:${p.size}:${p.entryPx}`).sort().join('|');
      sawSnapshot(f.id, snapshot);
      let known = shareCache.get(f.id);
      if (!known || known.snapshot !== snapshot) {
        if (budget && !budget(SHARES_READ_WEIGHT)) throw new Error('Busy');
        const { shares } = await loadShares(info, f.address, { coins: [...owned], positions, rows, now: Date.now() });
        known = { snapshot, shares };
        shareCache.set(f.id, known);
        if (shareCache.size > 1_000) shareCache.delete(shareCache.keys().next().value!);
      }
      const shares = known.shares;
      return held.flatMap((p) => {
        const share = shareOf(shares, p.coin, 'mirror', f.groupId);
        const size = Number(p.szi);
        if (!share || !share.size || !Number.isFinite(size) || !size) return [];
        const mark = Number(p.positionValue) / Math.abs(size);
        if (!(mark > 0)) return [];
        const entry = share.entryPx > 0 ? share.entryPx : Number(p.entryPx) || mark;
        return [{ coin: p.coin, size: share.size, notional: share.size * mark, upnl: share.size * (mark - entry) }];
      });
    },
    trade: async (f, action, mid, info, held) => {
      const market = (await loadEngineMarkets(info as never, [action.coin])).get(action.coin);
      if (!market) throw new Error('Market not found');
      const isBuy = action.deltaUsd > 0;
      // A reduction never takes more than this follow's own share (other products on the coin keep theirs).
      const want = Math.abs(action.deltaUsd) / mid;
      if (action.reduceOnly && !(held?.size && (held.size > 0) !== isBuy)) throw new Error('Nothing to reduce');
      const sz = roundSize(action.reduceOnly ? Math.min(want, Math.abs(held!.size!)) : want, market.szDecimals);
      if (!(Number(sz) > 0) || (!action.reduceOnly && Number(sz) * mid < MIN_ORDER_USD)) throw new Error('Below the $10 minimum');
      const cloid = makeCloid({ mode: 'mirror', groupId: f.groupId, leg: Math.floor(Math.random() * 256), address: f.address });
      const px = roundPrice(mid * (isBuy ? 1 + SLIPPAGE : 1 - SLIPPAGE), market.szDecimals);
      if (action.reduceOnly) {
        await serverOrder(f.address, { asset: market.asset, isBuy, px, sz, reduceOnly: true, tif: 'Ioc', notionalUsd: 0, purpose, cloid });
        return;
      }
      // Shares (phase 1): the coin is free, or its trade (this copy's or another product's) points the same way;
      // the other way → "You’re Down on BTC. Skipped." Adding to its own share is fine (allowExisting).
      const leverage = Math.min(action.leverage, market.maxLeverage);
      const claim = await claimFresh(info, { address: f.address, network, coin: action.coin, mode: 'mirror', groupId: f.groupId, cloid, side: isBuy ? 'up' : 'down' }, { allowExisting: true });
      let opened: unknown;
      try {
        // One leverage per coin: set only on a free coin.
        if (!claim.joined) await serverSetLeverage(f.address, { asset: market.asset, leverage, purpose });
        opened = await serverOrder(f.address, { asset: market.asset, isBuy, px, sz, reduceOnly: false, tif: 'Ioc', notionalUsd: Number(sz) * mid, purpose, cloid });
      } catch (error) {
        // Outcome unknown (it may have filled): the claim stays; the next tick sizes from the real position.
        if (!(error instanceof OrderUnknownError)) await claim.release();
        throw error;
      }
      const filled = filledSize(opened);
      await claim.confirm(filled);
      const extra = joinMarginUsd((filled != null && filled > 0 ? filled : Number(sz)) * mid, leverage, claim.joined);
      if (extra > 0) await serverAddMargin(f.address, { asset: market.asset, isBuy, usd: extra, purpose }).catch(() => undefined);
    },
  };
}

let live: CopyDeps | null = null;
export function liveCopyDeps(network: Network): CopyDeps | null {
  const db = database();
  if (!db) return null;
  live ??= { store: pgCopyStore(db), network, ...liveCopyLegs(network, 'mirror-copy'), liquid: liquidAllowlist(network) };
  return live;
}

/** The trader-follow store (one copy per Space across vault copies and trader follows), or null without a database. */
export function liveTraderCopyStore(): CopyStore | null {
  const db = database();
  return db ? pgCopyStore(db, TRADER_TABLES) : null;
}
