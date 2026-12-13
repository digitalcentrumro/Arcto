import type { Pool } from 'pg';
import { database } from './db';
import { pgModePositionsStore, type Network } from './markets-positions';
import { LeaseLostError, serverAddMargin } from './server-key';
import { lossLimitBlock } from './safety';
import { loadEngineMarkets } from '../lib/markets/engine/execute';
import { hip3Dex } from '../lib/markets/engine/plan';
import type { EngineContext, WorkerEngine } from './worker/core';

/**
 * Lifeline (P3, plan §4.1): tops up an isolated call from the free balance as its price nears the end (liquidation),
 * within the user's caps, with the auto key (F1). Only positions the user opened through the app (mode rows, never
 * 'other'). Prices come from the worker's shared feed; a user's account is read every ~60 s, and again right before a
 * rescue. Every rescue and every skip that matters is one event row. "Rescue money can be lost too."
 */
export const NEAR_CHOICES = [2, 3, 5] as const;
export const ADD_CHOICES = [10, 25, 50, 100] as const;
export const PER_DAY_CHOICES = [1, 3, 5] as const;
export const POSITIONS_TTL_MS = 60_000;
export const COOLDOWN_MS = 90_000;

export type LifelineRule = { enabled: boolean; nearPct: number; addUsd: number; perDay: number };
export const DEFAULT_RULE: LifelineRule = { enabled: false, nearPct: 3, addUsd: 25, perDay: 3 };
export type LifelineEvent = { at: number; coin: string; usd: number; ok: boolean; note: string };

export function cleanRule(input: unknown): LifelineRule | null {
  if (!input || typeof input !== 'object') return null;
  const r = input as Record<string, unknown>;
  const nearPct = Number(r.nearPct); const addUsd = Number(r.addUsd); const perDay = Number(r.perDay);
  if (typeof r.enabled !== 'boolean') return null;
  if (!(NEAR_CHOICES as readonly number[]).includes(nearPct) || !(ADD_CHOICES as readonly number[]).includes(addUsd) || !(PER_DAY_CHOICES as readonly number[]).includes(perDay)) return null;
  return { enabled: r.enabled, nearPct, addUsd, perDay };
}

/** Pure: how far the price is from the end, as a fraction of the price (0.03 = 3%). Negative = past it. */
export function distanceToEnd(isLong: boolean, mid: number, liqPx: number): number {
  if (!(mid > 0) || !(liqPx > 0)) return Number.POSITIVE_INFINITY;
  return isLong ? (mid - liqPx) / mid : (liqPx - mid) / mid;
}

export type Held = { coin: string; isLong: boolean; liqPx: number | null; isolated: boolean };
export type Decision = { act: true; usd: number } | { act: false; reason: string | null };

/** Pure: rescue now? `reason` null = nothing to say (not near); otherwise a line for the event log. */
export function decide(input: { rule: LifelineRule; held: Held; mid: number; todayCount: number; freeUsd: number; lastAt: number | null; now: number }): Decision {
  const { rule, held } = input;
  if (!rule.enabled || !held.isolated || !held.liqPx) return { act: false, reason: null };
  if (distanceToEnd(held.isLong, input.mid, held.liqPx) > rule.nearPct / 100) return { act: false, reason: null };
  if (input.lastAt != null && input.now - input.lastAt < COOLDOWN_MS) return { act: false, reason: null };
  if (input.todayCount >= rule.perDay) return { act: false, reason: `Daily limit reached (${rule.perDay})` };
  if (input.freeUsd < rule.addUsd) return { act: false, reason: 'Not enough free balance' };
  return { act: true, usd: rule.addUsd };
}

/* ---------- Store ---------- */

export interface LifelineStore {
  ensureSchema(): Promise<void>;
  rule(network: string, address: string): Promise<LifelineRule | null>;
  setRule(network: string, address: string, rule: LifelineRule, now: number): Promise<void>;
  enabled(network: string): Promise<Array<{ address: string; rule: LifelineRule }>>;
  addEvent(network: string, address: string, event: LifelineEvent): Promise<void>;
  events(network: string, address: string, since: number, limit: number): Promise<LifelineEvent[]>;
  /** Takes one of the day's rescues if fewer than `perDay` were taken (atomic: one row per user and day). */
  claimRescue(network: string, address: string, day: number, perDay: number): Promise<boolean>;
  /** Gives a taken rescue back (the margin wasn't added). */
  releaseRescue(network: string, address: string, day: number): Promise<void>;
}

export const LIFELINE_SQL = `
CREATE TABLE IF NOT EXISTS arcto_lifeline_rules (
  network text NOT NULL, address text NOT NULL, rule jsonb NOT NULL, enabled boolean NOT NULL, updated_at bigint NOT NULL,
  PRIMARY KEY (network, address)
);
CREATE TABLE IF NOT EXISTS arcto_lifeline_events (
  id bigserial PRIMARY KEY, network text NOT NULL, address text NOT NULL, at bigint NOT NULL, coin text NOT NULL,
  usd numeric NOT NULL, ok boolean NOT NULL, note text NOT NULL
);
CREATE INDEX IF NOT EXISTS arcto_lifeline_events_user ON arcto_lifeline_events (network, address, at DESC);
CREATE TABLE IF NOT EXISTS arcto_lifeline_days (
  network text NOT NULL, address text NOT NULL, day bigint NOT NULL, count integer NOT NULL,
  PRIMARY KEY (network, address, day)
);`;

export function pgLifelineStore(db: Pool): LifelineStore {
  let ready: Promise<void> | null = null;
  const ensure = () => { ready ??= db.query(LIFELINE_SQL).then(() => undefined).catch((e) => { ready = null; throw e; }); return ready; };
  return {
    ensureSchema: ensure,
    async rule(network, address) { await ensure(); const { rows } = await db.query('SELECT rule FROM arcto_lifeline_rules WHERE network=$1 AND address=$2', [network, address]); return rows[0]?.rule ?? null; },
    async setRule(network, address, rule, now) {
      await ensure();
      await db.query(`INSERT INTO arcto_lifeline_rules (network, address, rule, enabled, updated_at) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (network, address) DO UPDATE SET rule=$3, enabled=$4, updated_at=$5`, [network, address, JSON.stringify(rule), rule.enabled, now]);
    },
    async enabled(network) { await ensure(); const { rows } = await db.query('SELECT address, rule FROM arcto_lifeline_rules WHERE network=$1 AND enabled', [network]); return rows.map((r) => ({ address: String(r.address), rule: r.rule })); },
    async addEvent(network, address, e) {
      await ensure();
      await db.query('INSERT INTO arcto_lifeline_events (network, address, at, coin, usd, ok, note) VALUES ($1,$2,$3,$4,$5,$6,$7)', [network, address, e.at, e.coin, e.usd, e.ok, e.note]);
    },
    async events(network, address, since, limit) {
      await ensure();
      const { rows } = await db.query('SELECT at, coin, usd, ok, note FROM arcto_lifeline_events WHERE network=$1 AND address=$2 AND at >= $3 ORDER BY at DESC LIMIT $4', [network, address, since, limit]);
      return rows.map((r) => ({ at: Number(r.at), coin: String(r.coin), usd: Number(r.usd), ok: Boolean(r.ok), note: String(r.note) }));
    },
    async claimRescue(network, address, day, perDay) {
      await ensure();
      // One statement: the row is created at 1, or counted up only while under the day's limit (no read-then-act).
      const { rowCount } = await db.query(`INSERT INTO arcto_lifeline_days (network, address, day, count) SELECT $1,$2,$3,1 WHERE $4::int >= 1
        ON CONFLICT (network, address, day) DO UPDATE SET count = arcto_lifeline_days.count + 1 WHERE arcto_lifeline_days.count < $4::int`, [network, address, day, perDay]);
      return Boolean(rowCount);
    },
    async releaseRescue(network, address, day) {
      await ensure();
      await db.query('UPDATE arcto_lifeline_days SET count = count - 1 WHERE network=$1 AND address=$2 AND day=$3 AND count > 0', [network, address, day]);
    },
  };
}

export function memoryLifelineStore() {
  const rules = new Map<string, LifelineRule>();
  const events: Array<LifelineEvent & { key: string }> = [];
  const days = new Map<string, number>();
  const store: LifelineStore & { rules: typeof rules; eventRows: typeof events; days: typeof days } = {
    rules, eventRows: events, days,
    async claimRescue(n, a, day, perDay) { const k = `${n}:${a}:${day}`; const count = days.get(k) ?? 0; if (count >= perDay) return false; days.set(k, count + 1); return true; },
    async releaseRescue(n, a, day) { const k = `${n}:${a}:${day}`; days.set(k, Math.max(0, (days.get(k) ?? 0) - 1)); },
    async ensureSchema() {},
    async rule(n, a) { return rules.get(`${n}:${a}`) ?? null; },
    async setRule(n, a, rule) { rules.set(`${n}:${a}`, { ...rule }); },
    async enabled(n) { return [...rules.entries()].filter(([k, r]) => k.startsWith(`${n}:`) && r.enabled).map(([k, rule]) => ({ address: k.slice(n.length + 1), rule })); },
    async addEvent(n, a, e) { events.push({ ...e, key: `${n}:${a}` }); },
    async events(n, a, since, limit) { return events.filter((e) => e.key === `${n}:${a}` && e.at >= since).sort((x, y) => y.at - x.at).slice(0, limit).map(({ key: _k, ...e }) => e); },
  };
  return store;
}

/* ---------- Engine ---------- */

export type Account = { held: Held[]; freeUsd: number };
export type LifelineDeps = {
  store: LifelineStore;
  /** The user's app coins: coins with at least one share of an app product (share rows, not 'other'). Lifeline guards
   *  the whole coin trade (phase 1 decision 8): one rescue tops up the coin's isolated margin for every share on it. */
  appCoins: (network: Network, address: string) => Promise<string[]>;
  /** clearinghouseState for these dexes → positions + free (withdrawable) USD. Costs 2 weight per dex. */
  account: (info: EngineContext['info'], address: string, dexes: string[]) => Promise<Account>;
  addMargin: (address: string, input: { coin: string; isLong: boolean; usd: number }, info: EngineContext['info']) => Promise<void>;
  /** Safety: the Space's daily loss-limit refusal, or null (live: safety.ts lossLimitBlock; throws = can't tell, no
   *  rescue). Absent = no check (tests). */
  lossLimit?: (address: string, network: Network, info: EngineContext['info']) => Promise<string | null>;
};

const dayStart = (now: number) => now - (now % 86_400_000);

export function lifelineEngine(deps: LifelineDeps): WorkerEngine & { cache: Map<string, { at: number; account: Account; coins: string[] }> } {
  const cache = new Map<string, { at: number; account: Account; coins: string[] }>();
  const lastRescue = new Map<string, number>();
  const lastNote = new Map<string, number>();
  let users: Array<{ address: string; rule: LifelineRule }> = [];
  let usersAt = 0;
  const refreshUsers = async (network: Network, now: number) => {
    if (now - usersAt < 30_000) return;
    usersAt = now;
    users = await deps.store.enabled(network);
  };
  // The main dex is always read (free balance lives there), then each HIP-3 dex the user's calls are on.
  const dexesOf = (coins: string[]) => ['', ...new Set(coins.map(hip3Dex).filter(Boolean))];
  return {
    id: 'lifeline', cache,
    // Price-triggered: runs in the worker's fast loop (every second, on live prices).
    fast: true,
    // A fill (new trade, closed trade, added margin) changes what Lifeline protects: read the account again now, and
    // pick up a just-saved rule now too, instead of after the 60 s / 30 s caches.
    onFill(address) {
      const key = address.toLowerCase();
      cache.delete(key);
      usersAt = 0;
      return true;
    },
    watched: () => users.map((u) => u.address.toLowerCase()),
    async dexes() { return [...new Set(['', ...[...cache.values()].flatMap((c) => dexesOf(c.coins))])]; },
    async tick(ctx) {
      await refreshUsers(ctx.network, ctx.now);
      let acted = 0; let checked = 0;
      for (const { address, rule } of users) {
        let entry = cache.get(address);
        if (!entry || ctx.now - entry.at > POSITIONS_TTL_MS) {
          const coins = await deps.appCoins(ctx.network, address);
          if (!coins.length) { cache.set(address, { at: ctx.now, account: { held: [], freeUsd: 0 }, coins }); continue; }
          const dexes = dexesOf(coins);
          if (!ctx.budget.take(2 * dexes.length + SPOT_READ_WEIGHT)) continue;
          entry = { at: ctx.now, account: await deps.account(ctx.info, address, dexes), coins };
          cache.set(address, entry);
        }
        // Counted again after every rescue in this tick, so several coins can't each use the same last rescue of the day.
        // Read only when a trade is in its rescue zone (the fast loop runs every second: no database read per user per
        // second while nothing is near).
        let today: number | null = null;
        const todayCount = async () => (today ??= (await deps.store.events(ctx.network, address, dayStart(ctx.now), 50)).filter((e) => e.ok).length);
        for (const held of entry.account.held) {
          if (!entry.coins.includes(held.coin)) continue;
          const mid = ctx.mids.get(held.coin);
          if (!mid) continue;
          checked += 1;
          const key = `${address}:${held.coin}`;
          // The same refusal (e.g. not enough free balance) is logged once an hour per coin, not every check.
          const refuse = async (reason: string) => {
            lastRescue.set(key, ctx.now);
            const noteKey = `${key}:${reason}`;
            if (ctx.now - (lastNote.get(noteKey) ?? 0) >= NOTE_EVERY_MS) {
              lastNote.set(noteKey, ctx.now);
              await deps.store.addEvent(ctx.network, address, { at: ctx.now, coin: held.coin, usd: 0, ok: false, note: reason });
            }
          };
          const near = decide({ rule, held, mid, todayCount: 0, freeUsd: Number.POSITIVE_INFINITY, lastAt: lastRescue.get(key) ?? null, now: ctx.now });
          if (!near.act) continue;
          const first = decide({ rule, held, mid, todayCount: await todayCount(), freeUsd: entry.account.freeUsd, lastAt: lastRescue.get(key) ?? null, now: ctx.now });
          if (!first.act) {
            if (first.reason) await refuse(first.reason);
            continue;
          }
          if (!ctx.canTrade) continue;
          // Fresh read right before acting (the cached one may be a minute old).
          if (!ctx.budget.take(2 * dexesOf(entry.coins).length + SPOT_READ_WEIGHT)) continue;
          const fresh = await deps.account(ctx.info, address, dexesOf(entry.coins));
          cache.set(address, { at: ctx.now, account: fresh, coins: entry.coins });
          const now = fresh.held.find((h) => h.coin === held.coin);
          const sure = now && decide({ rule, held: now, mid, todayCount: await todayCount(), freeUsd: fresh.freeUsd, lastAt: null, now: ctx.now });
          lastRescue.set(key, ctx.now);
          if (!now || !sure || !sure.act) continue;
          // Safety (owner decision): past the Space's daily loss limit no new money goes in, rescues included. A check
          // that can't be made adds nothing either (fail closed).
          if (deps.lossLimit) {
            const blocked = await deps.lossLimit(address, ctx.network, ctx.info).catch(() => 'Couldn’t check the daily loss limit');
            if (blocked) { await refuse(blocked); continue; }
          }
          // The day's count is taken in the database first (atomic), so a second worker or a restart can't both use the
          // last rescue of the day; given back if the margin isn't added.
          const day = dayStart(ctx.now);
          if (!(await deps.store.claimRescue(ctx.network, address, day, rule.perDay))) { today = rule.perDay; await refuse(`Daily limit reached (${rule.perDay})`); continue; }
          try {
            await deps.addMargin(address, { coin: held.coin, isLong: held.isLong, usd: sure.usd }, ctx.info);
            today = (await todayCount()) + 1;
            await deps.store.addEvent(ctx.network, address, { at: ctx.now, coin: held.coin, usd: sure.usd, ok: true, note: 'Added margin' });
            acted += 1;
          } catch (error) {
            await deps.store.releaseRescue(ctx.network, address, day).catch(() => undefined);
            // Lost the worker lease before signing: nothing added, nothing to tell; the tick stops.
            if (error instanceof LeaseLostError) throw error;
            await deps.store.addEvent(ctx.network, address, { at: ctx.now, coin: held.coin, usd: 0, ok: false, note: error instanceof Error ? error.message.slice(0, 120) : 'Failed' });
          }
        }
      }
      return { acted, checked };
    },
  };
}

/** Pure: clearinghouseState answers → held positions + free USD (withdrawable of the main dex). A unified account
 *  (one balance, set at "Set up trading") keeps its money as spot USDC: its free part (total − hold) counts too. */
export function accountFromStates(states: readonly unknown[], unified?: { mode: unknown; spot: unknown }): Account {
  const held: Held[] = [];
  let freeUsd = 0;
  states.forEach((raw, i) => {
    const state = raw as { withdrawable?: string; assetPositions?: Array<{ position: { coin: string; szi: string; liquidationPx: string | null; leverage: { type: string } } }> };
    if (i === 0) freeUsd = Number(state?.withdrawable) || 0;
    for (const p of state?.assetPositions ?? []) {
      const size = Number(p.position.szi);
      if (!size) continue;
      held.push({ coin: p.position.coin, isLong: size > 0, liqPx: p.position.liquidationPx ? Number(p.position.liquidationPx) : null, isolated: p.position.leverage?.type === 'isolated' });
    }
  });
  if (unified && (unified.mode === 'unifiedAccount' || unified.mode === 'portfolioMargin')) {
    const usdc = (unified.spot as { balances?: Array<{ coin: string; total: string; hold: string }> } | null)?.balances?.find((b) => b.coin === 'USDC');
    if (usdc) freeUsd += Math.max(0, (Number(usdc.total) || 0) - (Number(usdc.hold) || 0));
  }
  return { held, freeUsd };
}

/** Extra Hyperliquid weight per account read: spot balance + account mode (one balance). */
export const SPOT_READ_WEIGHT = 4;
/** A refusal that keeps happening (same coin, same reason) shows once an hour in Rescues. */
export const NOTE_EVERY_MS = 60 * 60_000;

let live: LifelineDeps | null = null;
export function liveLifelineDeps(): LifelineDeps | null {
  const db = database();
  if (!db) return null;
  live ??= {
    store: pgLifelineStore(db),
    appCoins: async (network, address) => {
      const store = pgModePositionsStore();
      if (!store) return [];
      // Rows are shares (several per coin): a coin counts once when any of its shares is an app product's.
      return [...new Set((await store.open(address, network)).filter((r) => r.mode !== 'other').map((r) => r.coin))];
    },
    account: async (info, address, dexes) => {
      const [states, spot, mode] = await Promise.all([
        Promise.all(dexes.map((dex) => info(dex ? { type: 'clearinghouseState', user: address, dex } : { type: 'clearinghouseState', user: address }))),
        info({ type: 'spotClearinghouseState', user: address }).catch(() => null),
        info({ type: 'userAbstraction', user: address }).catch(() => null),
      ]);
      return accountFromStates(states, { mode, spot });
    },
    addMargin: async (address, input, info) => {
      const market = (await loadEngineMarkets(info as never, [input.coin])).get(input.coin);
      if (!market) throw new Error('Market not found');
      await serverAddMargin(address, { asset: market.asset, isBuy: input.isLong, usd: input.usd, purpose: 'lifeline' });
    },
    lossLimit: (address, network, info) => lossLimitBlock(address, network, info),
  };
  return live;
}
