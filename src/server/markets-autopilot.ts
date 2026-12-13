import { claimFresh, filledSize, fillPrice, joinMarginUsd } from './auto-open';
import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { database } from './db';
import { pgModePositionsStore, type Network } from './markets-positions';
import { cancelAutoOrders, LeaseLostError, OrderUnknownError, serverAddMargin, serverOrder, serverSetLeverage, signingFenceLost } from './server-key';
import { loadEngineMarkets } from '../lib/markets/engine/execute';
import { makeCloid, newGroupId } from '../lib/markets/engine/tags';
import { roundPrice, roundSize } from '../lib/hyperliquid';
import type { WorkerEngine } from './worker/core';

/**
 * Autopilot (P3, plan §4.1): one-sentence rules. "When BTC drops 5% in a day, call Up $50 at Steady, take +10%,
 * stop −5%." The worker checks each rule once a minute against the 24 h change (Hyperliquid prevDayPx), fires at most
 * once a day per rule, opens a tagged isolated call (IOC, 1% slippage) and places its take-profit and stop as
 * reduce-only triggers. A 90-day replay from 4 h candles shows what the rule would have done, losses included.
 */
export const AUTOPILOT_COINS = ['BTC', 'ETH', 'SOL', 'HYPE'] as const;
export const MOVE_PCTS = [3, 5, 10] as const;
export const AP_USD = [25, 50, 100] as const;
export const AP_PACES = [2, 5] as const;
export const TAKE_PCTS = [5, 10, 20] as const;
export const STOP_PCTS = [3, 5, 10] as const;
export const MAX_RULES = 3;
export const FIRE_GAP_MS = 86_400_000;
export const SLIPPAGE = 0.01;
/** Taker fee per side used by the replay (Hyperliquid base tier 0.045%) — the replay shows costs, not a best case. */
export const REPLAY_FEE = 0.00045;

export type RuleSpec = { coin: string; when: 'drops' | 'rises'; movePct: number; isLong: boolean; usd: number; leverage: number; takePct: number; stopPct: number };
export type Rule = RuleSpec & { id: string; network: string; address: string; enabled: boolean; lastFiredAt: number | null; createdAt: number };
export type ApEvent = { at: number; ruleId: string; coin: string; ok: boolean; note: string };

export function cleanSpec(input: Record<string, unknown>): RuleSpec | null {
  const n = (k: string) => Number(input[k]);
  const spec: RuleSpec = { coin: String(input.coin ?? ''), when: input.when === 'rises' ? 'rises' : 'drops', movePct: n('movePct'), isLong: input.isLong === true, usd: n('usd'), leverage: n('leverage'), takePct: n('takePct'), stopPct: n('stopPct') };
  if (input.when !== 'drops' && input.when !== 'rises') return null;
  if (typeof input.isLong !== 'boolean') return null;
  if (!(AUTOPILOT_COINS as readonly string[]).includes(spec.coin)) return null;
  const ok = (list: readonly number[], v: number) => list.includes(v);
  if (!ok(MOVE_PCTS, spec.movePct) || !ok(AP_USD, spec.usd) || !ok(AP_PACES, spec.leverage) || !ok(TAKE_PCTS, spec.takePct) || !ok(STOP_PCTS, spec.stopPct)) return null;
  return spec;
}

/** Pure: the sentence the page shows and the log keeps. */
export const sentence = (s: RuleSpec) => `When ${s.coin} ${s.when} ${s.movePct}% in a day, go ${s.isLong ? 'Up' : 'Down'} $${s.usd} at ${s.leverage}×, take +${s.takePct}%, stop −${s.stopPct}%`;

/** Pure: does a 24 h change (fraction) meet the rule? */
export const triggered = (s: Pick<RuleSpec, 'when' | 'movePct'>, change: number) => (s.when === 'drops' ? change <= -s.movePct / 100 : change >= s.movePct / 100);

/** Price moves (fractions of entry) for take-profit / stop, from the rule's % of the stake at its leverage. */
export const exitPrices = (s: Pick<RuleSpec, 'isLong' | 'leverage' | 'takePct' | 'stopPct'>, entry: number) => {
  const up = (pct: number) => entry * (1 + pct / 100 / s.leverage);
  const down = (pct: number) => entry * (1 - pct / 100 / s.leverage);
  return s.isLong ? { take: up(s.takePct), stop: down(s.stopPct) } : { take: down(s.takePct), stop: up(s.stopPct) };
};

/** Pure: are the take-profit and stop still on the right side of the current mark (above/below it for Up, the other
 *  way for Down)? False = the market already passed one of them. */
export const exitsOnRightSide = (isLong: boolean, take: number, stop: number, mark: number) =>
  isLong ? take > mark && stop < mark : take < mark && stop > mark;

/* ---------- Replay ---------- */

export type Candle = { t: number; o: number; h: number; l: number; c: number };
export type ReplayTrade = { at: number; entry: number; exit: number; outcome: 'take' | 'stop' | 'open'; pnlUsd: number };
export type Replay = { days: number; trades: ReplayTrade[]; wins: number; losses: number; pnlUsd: number; worstUsd: number };

/** Pure: 4 h candles, oldest first. Signal at a candle's close vs 24 h (6 candles) before; enters at that close; exits on
 *  the first candle that touches take or stop (both in one candle → stop: pessimistic). One trade at a time; one a day. */
export function replay(spec: RuleSpec, candles: readonly Candle[], perDay = 6): Replay {
  const trades: ReplayTrade[] = [];
  let lastAt = -Infinity;
  for (let i = perDay; i < candles.length; i += 1) {
    const now = candles[i];
    if (now.t - lastAt < FIRE_GAP_MS) continue;
    if (!triggered(spec, now.c / candles[i - perDay].c - 1)) continue;
    const entry = now.c;
    const { take, stop } = exitPrices(spec, entry);
    let exit = candles[candles.length - 1].c; let outcome: ReplayTrade['outcome'] = 'open'; let j = i + 1;
    for (; j < candles.length; j += 1) {
      const k = candles[j];
      const hitStop = spec.isLong ? k.l <= stop : k.h >= stop;
      const hitTake = spec.isLong ? k.h >= take : k.l <= take;
      if (hitStop) { exit = stop; outcome = 'stop'; break; }
      if (hitTake) { exit = take; outcome = 'take'; break; }
    }
    const notional = spec.usd * spec.leverage;
    const move = (exit / entry - 1) * (spec.isLong ? 1 : -1);
    const pnlUsd = Math.round((notional * move - notional * REPLAY_FEE * 2) * 100) / 100;
    trades.push({ at: now.t, entry, exit, outcome, pnlUsd });
    lastAt = now.t;
    if (outcome !== 'open') i = j; // one at a time
    else break;
  }
  const closed = trades.filter((t) => t.outcome !== 'open');
  return {
    days: candles.length ? Math.round((candles[candles.length - 1].t - candles[0].t) / 86_400_000) : 0,
    trades, wins: closed.filter((t) => t.pnlUsd > 0).length, losses: closed.filter((t) => t.pnlUsd <= 0).length,
    pnlUsd: Math.round(trades.reduce((sum, t) => sum + t.pnlUsd, 0) * 100) / 100,
    worstUsd: trades.reduce((w, t) => Math.min(w, t.pnlUsd), 0),
  };
}

/* ---------- Store ---------- */

export interface AutopilotStore {
  ensureSchema(): Promise<void>;
  insert(rule: Rule): Promise<void>;
  mine(network: string, address: string): Promise<Rule[]>;
  enabled(network: string): Promise<Rule[]>;
  setEnabled(id: string, address: string, enabled: boolean): Promise<boolean>;
  remove(id: string, address: string): Promise<boolean>;
  /** The owner changes a rule (its whole sentence); keeps on/off and when it last fired. */
  update(id: string, address: string, spec: RuleSpec): Promise<boolean>;
  /** Marks it fired only if it was not fired since `notAfter` (one worker wins). */
  markFired(id: string, at: number, notAfter: number): Promise<boolean>;
  addEvent(network: string, address: string, e: ApEvent): Promise<void>;
  events(network: string, address: string, limit: number): Promise<ApEvent[]>;
}

export const AUTOPILOT_SQL = `
CREATE TABLE IF NOT EXISTS arcto_autopilot_rules (
  id text PRIMARY KEY, network text NOT NULL, address text NOT NULL, spec jsonb NOT NULL, enabled boolean NOT NULL,
  last_fired_at bigint, created_at bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS arcto_autopilot_rules_user ON arcto_autopilot_rules (network, address);
CREATE TABLE IF NOT EXISTS arcto_autopilot_events (
  id bigserial PRIMARY KEY, network text NOT NULL, address text NOT NULL, rule_id text NOT NULL, at bigint NOT NULL,
  coin text NOT NULL, ok boolean NOT NULL, note text NOT NULL
);
CREATE INDEX IF NOT EXISTS arcto_autopilot_events_user ON arcto_autopilot_events (network, address, at DESC);`;

const ruleRow = (r: Record<string, unknown>): Rule => ({
  ...(r.spec as RuleSpec), id: String(r.id), network: String(r.network), address: String(r.address), enabled: Boolean(r.enabled),
  lastFiredAt: r.last_fired_at == null ? null : Number(r.last_fired_at), createdAt: Number(r.created_at),
});
const specOf = (r: RuleSpec): RuleSpec => ({ coin: r.coin, when: r.when, movePct: r.movePct, isLong: r.isLong, usd: r.usd, leverage: r.leverage, takePct: r.takePct, stopPct: r.stopPct });

export function pgAutopilotStore(db: Pool): AutopilotStore {
  let ready: Promise<void> | null = null;
  const ensure = () => { ready ??= db.query(AUTOPILOT_SQL).then(() => undefined).catch((e) => { ready = null; throw e; }); return ready; };
  return {
    ensureSchema: ensure,
    async insert(r) { await ensure(); await db.query('INSERT INTO arcto_autopilot_rules (id, network, address, spec, enabled, created_at) VALUES ($1,$2,$3,$4,$5,$6)', [r.id, r.network, r.address, JSON.stringify(specOf(r)), r.enabled, r.createdAt]); },
    async mine(n, a) { await ensure(); const { rows } = await db.query('SELECT * FROM arcto_autopilot_rules WHERE network=$1 AND address=$2 ORDER BY created_at', [n, a]); return rows.map(ruleRow); },
    async enabled(n) { await ensure(); const { rows } = await db.query('SELECT * FROM arcto_autopilot_rules WHERE network=$1 AND enabled', [n]); return rows.map(ruleRow); },
    async setEnabled(id, a, on) { await ensure(); const { rowCount } = await db.query('UPDATE arcto_autopilot_rules SET enabled=$3 WHERE id=$1 AND address=$2', [id, a, on]); return Boolean(rowCount); },
    async remove(id, a) { await ensure(); const { rowCount } = await db.query('DELETE FROM arcto_autopilot_rules WHERE id=$1 AND address=$2', [id, a]); return Boolean(rowCount); },
    async update(id, a, spec) { await ensure(); const { rowCount } = await db.query('UPDATE arcto_autopilot_rules SET spec=$3::jsonb WHERE id=$1 AND address=$2', [id, a, JSON.stringify(specOf(spec))]); return Boolean(rowCount); },
    async markFired(id, at, notAfter) {
      await ensure();
      const { rowCount } = await db.query('UPDATE arcto_autopilot_rules SET last_fired_at=$2 WHERE id=$1 AND (last_fired_at IS NULL OR last_fired_at <= $3)', [id, at, notAfter]);
      return Boolean(rowCount);
    },
    async addEvent(n, a, e) { await ensure(); await db.query('INSERT INTO arcto_autopilot_events (network, address, rule_id, at, coin, ok, note) VALUES ($1,$2,$3,$4,$5,$6,$7)', [n, a, e.ruleId, e.at, e.coin, e.ok, e.note]); },
    async events(n, a, limit) {
      await ensure();
      const { rows } = await db.query('SELECT rule_id, at, coin, ok, note FROM arcto_autopilot_events WHERE network=$1 AND address=$2 ORDER BY at DESC LIMIT $3', [n, a, limit]);
      return rows.map((r) => ({ ruleId: String(r.rule_id), at: Number(r.at), coin: String(r.coin), ok: Boolean(r.ok), note: String(r.note) }));
    },
  };
}

export function memoryAutopilotStore() {
  const rules = new Map<string, Rule>();
  const events: Array<ApEvent & { key: string }> = [];
  const store: AutopilotStore & { rules: typeof rules } = {
    rules,
    async ensureSchema() {},
    async insert(r) { rules.set(r.id, { ...r }); },
    async mine(n, a) { return [...rules.values()].filter((r) => r.network === n && r.address === a); },
    async enabled(n) { return [...rules.values()].filter((r) => r.network === n && r.enabled).map((r) => ({ ...r })); },
    async setEnabled(id, a, on) { const r = rules.get(id); if (!r || r.address !== a) return false; r.enabled = on; return true; },
    async remove(id, a) { const r = rules.get(id); if (!r || r.address !== a) return false; rules.delete(id); return true; },
    async update(id, a, spec) { const r = rules.get(id); if (!r || r.address !== a) return false; Object.assign(r, specOf(spec)); return true; },
    async markFired(id, at, notAfter) { const r = rules.get(id); if (!r || (r.lastFiredAt != null && r.lastFiredAt > notAfter)) return false; r.lastFiredAt = at; return true; },
    async addEvent(n, a, e) { events.push({ ...e, key: `${n}:${a}` }); },
    async events(n, a, limit) { return events.filter((e) => e.key === `${n}:${a}`).sort((x, y) => y.at - x.at).slice(0, limit).map(({ key: _k, ...e }) => e); },
  };
  return store;
}

export class AutopilotError extends Error { constructor(message: string, readonly status = 400) { super(message); } }

export async function addRule(rawAddress: string, input: Record<string, unknown>, deps: { store: AutopilotStore; network: string; now: number; newId?: () => string }) {
  const spec = cleanSpec(input);
  if (!spec) throw new AutopilotError('Pick from the choices.');
  const address = rawAddress.toLowerCase();
  const mine = await deps.store.mine(deps.network, address);
  if (mine.length >= MAX_RULES) throw new AutopilotError(`At most ${MAX_RULES} rules.`, 409);
  if (mine.some((r) => r.coin === spec.coin)) throw new AutopilotError('You already have a rule on this market.', 409);
  const rule: Rule = { ...spec, id: (deps.newId ?? (() => randomBytes(9).toString('base64url')))(), network: deps.network, address, enabled: true, lastFiredAt: null, createdAt: deps.now };
  await deps.store.insert(rule);
  return rule;
}

/**
 * Changes one of the owner's rules (owner, 7 Dec 2026: rules must be editable, not only paused or removed). Same checks
 * as a new rule: from the choices, one rule per market.
 */
export async function updateRule(rawAddress: string, id: string, input: Record<string, unknown>, deps: { store: AutopilotStore; network: string }) {
  const spec = cleanSpec(input);
  if (!spec) throw new AutopilotError('Pick from the choices.');
  const address = rawAddress.toLowerCase();
  const mine = await deps.store.mine(deps.network, address);
  const rule = mine.find((r) => r.id === id);
  if (!rule) throw new AutopilotError('Not found.', 404);
  if (mine.some((r) => r.id !== id && r.coin === spec.coin)) throw new AutopilotError('You already have a rule on this market.', 409);
  await deps.store.update(id, address, spec);
  return { ...rule, ...spec };
}

/* ---------- Engine ---------- */

export type AutopilotDeps = {
  store: AutopilotStore;
  network: Network;
  /** coin → price 24 h ago (Hyperliquid metaAndAssetCtxs prevDayPx, main dex; weight 20). */
  prevDay: () => Promise<Map<string, number>>;
  /** Opens the call and its take/stop. Throws a short reason. */
  open: (rule: Rule, mid: number) => Promise<void>;
};

/**
 * The one line the activity list and the push show for a failed open. Our own reasons are already plain sentences;
 * transport errors ("500 Internal Server Error - null", timeouts) become one, never shown raw (8 Dec 2026).
 */
export function failureNote(error: unknown): string {
  const message = error instanceof Error ? error.message.trim() : '';
  if (!message) return 'Couldn’t open. Nothing was traded.';
  // Hyperliquid's IOC refusal on a thin book ("Order could not immediately match against any resting orders. asset=135").
  if (/could not immediately match/i.test(message)) return 'Not enough buyers or sellers near the price. Nothing was traded.';
  if (/^\d{3}\b|Internal Server Error|fetch failed|ECONN|ETIMEDOUT|timed? ?out|network|socket/i.test(message)) {
    return 'Hyperliquid didn’t answer in time. Nothing was traded.';
  }
  return message.slice(0, 120);
}

export function autopilotEngine(deps: AutopilotDeps): WorkerEngine {
  return {
    id: 'autopilot', everyMs: 60_000,
    async dexes() { return ['']; },
    async tick(ctx) {
      const rules = await deps.store.enabled(deps.network);
      if (!rules.length) return { acted: 0, checked: 0 };
      if (!ctx.budget.take(20)) return { acted: 0, checked: 0 };
      const prev = await deps.prevDay();
      let acted = 0;
      for (const rule of rules) {
        const mid = ctx.mids.get(rule.coin); const before = prev.get(rule.coin);
        if (!mid || !before) continue;
        if (rule.lastFiredAt != null && ctx.now - rule.lastFiredAt < FIRE_GAP_MS) continue;
        if (!triggered(rule, mid / before - 1)) continue;
        if (!ctx.canTrade) continue;
        if (!(await deps.store.markFired(rule.id, ctx.now, ctx.now - FIRE_GAP_MS))) continue;
        try {
          await deps.open(rule, mid);
          await deps.store.addEvent(deps.network, rule.address, { at: ctx.now, ruleId: rule.id, coin: rule.coin, ok: true, note: `Opened ${rule.isLong ? 'Up' : 'Down'} $${rule.usd}` });
          acted += 1;
        } catch (error) {
          // Lost the worker lease before anything was signed: nothing to tell the user; the tick stops.
          if (error instanceof LeaseLostError) throw error;
          await deps.store.addEvent(deps.network, rule.address, { at: ctx.now, ruleId: rule.id, coin: rule.coin, ok: false, note: failureNote(error) });
          if (signingFenceLost()) throw error;
        }
      }
      return { acted, checked: rules.length };
    },
  };
}

/* ---------- Live ---------- */

type Info = <T>(body: Record<string, unknown>) => Promise<T>;
const px = (mid: number, buy: boolean, d: number) => roundPrice(mid * (buy ? 1 + SLIPPAGE : 1 - SLIPPAGE), d);
/** The coin's price now (main dex: Autopilot's coins), or null when it can't be read. */
const currentMark = async (info: Info, coin: string) => {
  const mids = await info<Record<string, string>>({ type: 'allMids' }).catch(() => null);
  const mark = Number(mids?.[coin]);
  return mark > 0 ? mark : null;
};

export async function fetchCandles(info: Info, coin: string, now: number, days = 90): Promise<Candle[]> {
  const rows = await info<Array<{ t: number; o: string; h: string; l: string; c: string }>>({ type: 'candleSnapshot', req: { coin, interval: '4h', startTime: now - days * 86_400_000, endTime: now } });
  return (rows ?? []).map((r) => ({ t: Number(r.t), o: Number(r.o), h: Number(r.h), l: Number(r.l), c: Number(r.c) })).filter((c) => c.c > 0);
}

let live: AutopilotDeps | null = null;
export function liveAutopilotDeps(network: Network, info: Info): AutopilotDeps | null {
  const db = database();
  if (!db) return null;
  live ??= {
    store: pgAutopilotStore(db), network,
    prevDay: async () => {
      const [meta, ctxs] = await info<[{ universe: Array<{ name: string }> }, Array<{ prevDayPx: string }>]>({ type: 'metaAndAssetCtxs' });
      return new Map(meta.universe.map((u, i) => [u.name, Number(ctxs[i]?.prevDayPx) || 0]));
    },
    open: async (rule, mid) => {
      const market = (await loadEngineMarkets(info as never, [rule.coin])).get(rule.coin);
      if (!market) throw new Error('Market not found');
      const leverage = Math.min(rule.leverage, market.maxLeverage);
      const sz = roundSize((rule.usd * leverage) / mid, market.szDecimals);
      if (Number(sz) * mid < 10) throw new Error('Below the $10 minimum');
      const groupId = newGroupId();
      const tag = (leg: number) => makeCloid({ mode: 'autopilot', groupId, leg, address: rule.address });
      // Shares (phase 1): the coin is free, or its trade points the same way (the call joins it at the coin's leverage);
      // the other way → "You’re Down on BTC. Skipped." (the event row says so).
      const claim = await claimFresh(info, { address: rule.address, network, coin: rule.coin, mode: 'autopilot', groupId, cloid: tag(0), side: rule.isLong ? 'up' : 'down' });
      let opened: unknown;
      try {
        if (!claim.joined || !claim.joined.size) {
          // No position on the coin: any of our reduce-only orders still resting there (an earlier call's trigger, any
          // product's) is a leftover that protects no share now and could close this new one early. Clear them first.
          await cancelAutoOrders(rule.address, { coin: rule.coin, leftovers: true });
        }
        // One leverage per coin: set only on a free coin; a call joining a trade uses the coin's leverage.
        if (!claim.joined) await serverSetLeverage(rule.address, { asset: market.asset, leverage, purpose: 'autopilot' });
        opened = await serverOrder(rule.address, { asset: market.asset, isBuy: rule.isLong, px: px(mid, rule.isLong, market.szDecimals), sz, reduceOnly: false, tif: 'Ioc', notionalUsd: Number(sz) * mid, purpose: 'autopilot', cloid: tag(0) });
      } catch (error) {
        // Outcome unknown (it may have filled): the claim stays so nothing opens on top of it; reconcile settles it.
        if (!(error instanceof OrderUnknownError)) await claim.release();
        throw error;
      }
      // Exits (and any undo) are sized to what filled: on a shared coin they never take another share's part.
      const filled = filledSize(opened);
      await claim.confirm(filled);
      const exitSz = filled != null && filled > 0 ? roundSize(filled, market.szDecimals) : sz;
      // Priced from what it actually filled at (up to 1% slippage from the mid), so +10% / −5% mean what the rule says.
      const entry = fillPrice(opened) ?? mid;
      // Joined at a higher leverage: add isolated margin so this call's margin is what the rule puts in.
      const extra = joinMarginUsd(Number(exitSz) * entry, leverage, claim.joined);
      if (extra > 0) await serverAddMargin(rule.address, { asset: market.asset, isBuy: rule.isLong, usd: extra, purpose: 'autopilot' }).catch(() => undefined);
      const { take, stop } = exitPrices({ ...rule, leverage }, entry);
      // A target or stop already passed by the market would fire at once (or be refused): close it again instead.
      const mark = await currentMark(info, rule.coin) ?? mid;
      if (!exitsOnRightSide(rule.isLong, take, stop, mark)) {
        try {
          await serverOrder(rule.address, { asset: market.asset, isBuy: !rule.isLong, px: px(mark, !rule.isLong, market.szDecimals), sz: exitSz, reduceOnly: true, tif: 'Ioc', notionalUsd: 0, purpose: 'autopilot', cloid: tag(3) });
        } catch {
          throw new Error('Opened, but the price passed its take-profit or stop and it couldn’t close. Close it in your positions.');
        }
        throw new Error('The price passed the take-profit or stop before they were set, so it closed again.');
      }
      const exits: Array<['tp' | 'sl', number, number]> = [['tp', take, 1], ['sl', stop, 2]];
      for (const [tpsl, price, leg] of exits) {
        const triggerPx = roundPrice(price, market.szDecimals);
        try {
          await serverOrder(rule.address, { asset: market.asset, isBuy: !rule.isLong, px: px(price, !rule.isLong, market.szDecimals), sz: exitSz, reduceOnly: true, tif: 'Gtc', notionalUsd: 0, purpose: 'autopilot', cloid: tag(leg), trigger: { triggerPx, isMarket: true, tpsl } });
        } catch {
          // Never leave an automatic call open without both exits: close it again (reduce-only, at most what it filled)
          // and clear any exit that was already placed.
          const what = tpsl === 'tp' ? 'take-profit' : 'stop';
          try {
            await serverOrder(rule.address, { asset: market.asset, isBuy: !rule.isLong, px: px(mid, !rule.isLong, market.szDecimals), sz: exitSz, reduceOnly: true, tif: 'Ioc', notionalUsd: 0, purpose: 'autopilot', cloid: tag(3) });
            // Only this call's exits: other Autopilot calls on the coin keep theirs.
            await cancelAutoOrders(rule.address, { coin: rule.coin, modes: ['autopilot'], groupId }).catch(() => 0);
          } catch {
            throw new Error(`Opened, but the ${what} wasn’t set and it couldn’t close. Close it in your positions.`);
          }
          throw new Error(`The ${what} wasn’t set, so it closed again.`);
        }
      }
    },
  };
  return live;
}
