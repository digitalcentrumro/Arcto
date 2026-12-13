import { claimFresh, filledSize, joinMarginUsd } from './auto-open';
import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { database } from './db';
import { pgModePositionsStore, type Network } from './markets-positions';
import { LeaseLostError, OrderUnknownError, serverAddMargin, serverOrder, serverSetLeverage } from './server-key';
import { loadEngineMarkets, loadShares } from '../lib/markets/engine/execute';
import { shareOf, type Share } from '../lib/markets/engine/shares';
import { hip3Dex } from '../lib/markets/engine/plan';
import { makeCloid, newGroupId } from '../lib/markets/engine/tags';
import { roundPrice, roundSize } from '../lib/hyperliquid';
import {
  CLOSE_AFTER_MIN, MAX_AHEAD_MS, MIN_LEAD_MS, MOMENT_EVENTS, MOMENT_PACES, MOMENT_USD, OPEN_BEFORE_MIN,
} from '../lib/markets/moments-calendar';
import type { WorkerEngine } from './worker/core';

/**
 * Moments (P3, plan §4.1): a call that opens just before a scheduled event and closes itself after. The worker opens
 * it (isolated leverage first, IOC with 1% slippage, tagged 'moments') `openBefore` minutes before, and closes it
 * (reduce-only IOC) `closeAfter` minutes after, with the Auto trading key. "Fast moves can go either way."
 */
export type MomentStatus = 'scheduled' | 'open' | 'done' | 'cancelled' | 'missed' | 'failed';
export type Moment = {
  id: string; network: string; address: string; eventId: string | null; label: string; at: number;
  coin: string; isLong: boolean; usd: number; leverage: number; openBeforeMin: number; closeAfterMin: number;
  status: MomentStatus; groupId: string; openedAt: number | null; closedAt: number | null; note: string | null; createdAt: number;
  /** Size sent when it opened (coins): a close never takes more than this. Null before it opens. */
  openedSz: number | null;
  /** Failed closes so far; after MAX_CLOSE_ATTEMPTS the moment stops trying and says so. */
  closeAttempts: number;
};
export const MAX_CLOSE_ATTEMPTS = 5;
/** The note of a moment whose close failed MAX_CLOSE_ATTEMPTS times (the trade stays open). */
export const MOMENT_CLOSE_FAILED = 'Couldn’t close. Close it in Positions.';
/** Hyperliquid weight one due moment may use in a tick: market read + the coin check before an open (position + open
 *  orders, CLAIM_WEIGHT) + order; a close reads the position and the fills page that sizes its share (20 + 1 per 20
 *  fills). */
export const MOMENT_WEIGHT = 50;
/** 'partial': the closing order filled less than was sent (at least one size step is left); it is tried again. */
export type CloseResult = 'closed' | 'none' | 'not-ours' | 'partial';
/** The note of a moment whose opening order's answer was lost and couldn't be looked up (it may have opened). */
export const MOMENT_NOT_CONFIRMED = 'Not confirmed. It closes at the set time if it opened.';
export const MAX_SCHEDULED = 5;
export const SLIPPAGE = 0.01;
/** A missed open (worker down) is skipped once the event has started: never open late. */
export const openAt = (m: Pick<Moment, 'at' | 'openBeforeMin'>) => m.at - m.openBeforeMin * 60_000;
export const closeAt = (m: Pick<Moment, 'at' | 'closeAfterMin'>) => m.at + m.closeAfterMin * 60_000;

export class MomentError extends Error { constructor(message: string, readonly status = 400) { super(message); } }

/** Pure: checks a new moment's input against the fixed choices; returns the clean fields or an error line. */
export function cleanMoment(input: Record<string, unknown>, now: number): { ok: true; value: Pick<Moment, 'eventId' | 'label' | 'at' | 'coin' | 'isLong' | 'usd' | 'leverage' | 'openBeforeMin' | 'closeAfterMin'> } | { ok: false; error: string } {
  const event = typeof input.eventId === 'string' ? MOMENT_EVENTS.find((e) => e.id === input.eventId) ?? null : null;
  if (input.eventId != null && !event) return { ok: false, error: 'Unknown event.' };
  const at = event ? event.at : Number(input.at);
  const label = event ? event.name : String(input.label ?? '').trim().slice(0, 40) || 'Your moment';
  if (!event && !/^[\p{L}\p{N} '.,:_-]{0,40}$/u.test(label)) return { ok: false, error: 'Use letters and numbers for the name.' };
  const coin = String(input.coin ?? '');
  if (!/^([a-z0-9]{1,10}:)?[A-Za-z0-9]{1,20}$/.test(coin)) return { ok: false, error: 'Pick a market.' };
  const usd = Number(input.usd); const leverage = Number(input.leverage);
  const openBeforeMin = Number(input.openBeforeMin); const closeAfterMin = Number(input.closeAfterMin);
  if (!(MOMENT_USD as readonly number[]).includes(usd)) return { ok: false, error: 'Pick an amount.' };
  if (!MOMENT_PACES.some((p) => p.id === leverage)) return { ok: false, error: 'Pick a leverage.' };
  if (!(OPEN_BEFORE_MIN as readonly number[]).includes(openBeforeMin) || !(CLOSE_AFTER_MIN as readonly number[]).includes(closeAfterMin)) return { ok: false, error: 'Pick when it opens and closes.' };
  if (!Number.isFinite(at) || at - openBeforeMin * 60_000 < now + MIN_LEAD_MS) return { ok: false, error: 'Pick a time at least 10 minutes after it would open.' };
  if (at > now + MAX_AHEAD_MS) return { ok: false, error: 'Pick a time within 30 days.' };
  if (typeof input.isLong !== 'boolean') return { ok: false, error: 'Pick Up or Down.' };
  return { ok: true, value: { eventId: event?.id ?? null, label, at, coin, isLong: input.isLong, usd, leverage, openBeforeMin, closeAfterMin } };
}

/* ---------- Store ---------- */

export interface MomentStore {
  ensureSchema(): Promise<void>;
  insert(m: Moment): Promise<void>;
  mine(network: string, address: string, limit: number): Promise<Moment[]>;
  get(id: string): Promise<Moment | null>;
  /** Scheduled moments whose open time has come, and open ones whose close time has come. */
  due(network: string, now: number): Promise<Moment[]>;
  /** Moves status from `from` to the new fields only if it is still `from` (one worker wins). */
  transition(id: string, from: MomentStatus, patch: Partial<Pick<Moment, 'status' | 'openedAt' | 'closedAt' | 'note' | 'openedSz' | 'closeAttempts'>>): Promise<boolean>;
  /** Deletes a finished moment (done, cancelled, missed, failed) from its owner's list; never a scheduled or open one. */
  remove(id: string, address: string): Promise<boolean>;
}
/** Statuses a moment can be removed in (nothing left to run or close). */
export const FINISHED: readonly MomentStatus[] = ['done', 'cancelled', 'missed', 'failed'];

export const MOMENTS_SQL = `
CREATE TABLE IF NOT EXISTS arcto_moments (
  id text PRIMARY KEY, network text NOT NULL, address text NOT NULL, event_id text, label text NOT NULL, at bigint NOT NULL,
  coin text NOT NULL, is_long boolean NOT NULL, usd numeric NOT NULL, leverage integer NOT NULL, open_before_min integer NOT NULL,
  close_after_min integer NOT NULL, status text NOT NULL, group_id text NOT NULL, opened_at bigint, closed_at bigint, note text,
  created_at bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS arcto_moments_user ON arcto_moments (network, address, at DESC);
CREATE INDEX IF NOT EXISTS arcto_moments_due ON arcto_moments (network, status, at);
ALTER TABLE arcto_moments ADD COLUMN IF NOT EXISTS opened_sz numeric;
ALTER TABLE arcto_moments ADD COLUMN IF NOT EXISTS close_attempts integer NOT NULL DEFAULT 0;`;

const fromRow = (r: Record<string, unknown>): Moment => ({
  id: String(r.id), network: String(r.network), address: String(r.address), eventId: r.event_id == null ? null : String(r.event_id), label: String(r.label),
  at: Number(r.at), coin: String(r.coin), isLong: Boolean(r.is_long), usd: Number(r.usd), leverage: Number(r.leverage), openBeforeMin: Number(r.open_before_min),
  closeAfterMin: Number(r.close_after_min), status: String(r.status) as MomentStatus, groupId: String(r.group_id), openedAt: r.opened_at == null ? null : Number(r.opened_at),
  closedAt: r.closed_at == null ? null : Number(r.closed_at), note: r.note == null ? null : String(r.note), createdAt: Number(r.created_at),
  openedSz: r.opened_sz == null ? null : Number(r.opened_sz), closeAttempts: Number(r.close_attempts ?? 0),
});

export function pgMomentStore(db: Pool): MomentStore {
  let ready: Promise<void> | null = null;
  const ensure = () => { ready ??= db.query(MOMENTS_SQL).then(() => undefined).catch((e) => { ready = null; throw e; }); return ready; };
  return {
    ensureSchema: ensure,
    async insert(m) {
      await ensure();
      await db.query(`INSERT INTO arcto_moments (id, network, address, event_id, label, at, coin, is_long, usd, leverage, open_before_min, close_after_min, status, group_id, created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [m.id, m.network, m.address, m.eventId, m.label, m.at, m.coin, m.isLong, m.usd, m.leverage, m.openBeforeMin, m.closeAfterMin, m.status, m.groupId, m.createdAt]);
    },
    async mine(network, address, limit) { await ensure(); const { rows } = await db.query('SELECT * FROM arcto_moments WHERE network=$1 AND address=$2 ORDER BY at DESC LIMIT $3', [network, address, limit]); return rows.map(fromRow); },
    async get(id) { await ensure(); const { rows } = await db.query('SELECT * FROM arcto_moments WHERE id=$1', [id]); return rows[0] ? fromRow(rows[0]) : null; },
    async remove(id, address) {
      await ensure();
      const result = await db.query('DELETE FROM arcto_moments WHERE id=$1 AND address=$2 AND status = ANY($3::text[])', [id, address, FINISHED]);
      return Boolean(result.rowCount);
    },
    async due(network, now) {
      await ensure();
      const { rows } = await db.query(`SELECT * FROM arcto_moments WHERE network=$1 AND (
        (status='scheduled' AND at - open_before_min * 60000 <= $2) OR (status='open' AND at + close_after_min * 60000 <= $2)) ORDER BY at LIMIT 50`, [network, now]);
      return rows.map(fromRow);
    },
    async transition(id, from, patch) {
      await ensure();
      const { rowCount } = await db.query(`UPDATE arcto_moments SET status=COALESCE($3,status), opened_at=COALESCE($4,opened_at), closed_at=COALESCE($5,closed_at), note=COALESCE($6,note),
        opened_sz=COALESCE($7,opened_sz), close_attempts=COALESCE($8,close_attempts)
        WHERE id=$1 AND status=$2`, [id, from, patch.status ?? null, patch.openedAt ?? null, patch.closedAt ?? null, patch.note ?? null, patch.openedSz ?? null, patch.closeAttempts ?? null]);
      return Boolean(rowCount);
    },
  };
}

export function memoryMomentStore() {
  const rows = new Map<string, Moment>();
  const store: MomentStore & { rows: typeof rows } = {
    rows,
    async ensureSchema() {},
    async insert(m) { rows.set(m.id, { ...m }); },
    async mine(n, a, limit) { return [...rows.values()].filter((m) => m.network === n && m.address === a).sort((x, y) => y.at - x.at).slice(0, limit); },
    async get(id) { const m = rows.get(id); return m ? { ...m } : null; },
    async remove(id, address) { const m = rows.get(id); if (!m || m.address !== address || !FINISHED.includes(m.status)) return false; rows.delete(id); return true; },
    async due(n, now) { return [...rows.values()].filter((m) => m.network === n && ((m.status === 'scheduled' && openAt(m) <= now) || (m.status === 'open' && closeAt(m) <= now))); },
    async transition(id, from, patch) {
      const m = rows.get(id);
      if (!m || m.status !== from) return false;
      rows.set(id, { ...m, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v != null)) } as Moment);
      return true;
    },
  };
  return store;
}

/* ---------- Actions ---------- */

export type MomentDeps = {
  store: MomentStore;
  network: Network;
  now: () => number;
  newId: () => string;
  /** Opens the call (fresh coin only, isolated leverage, tagged IOC). Returns the size sent (coins). Throws a short reason. */
  open: (m: Moment, mid: number) => Promise<number>;
  /** Closes the moment's own SHARE of the coin (reduce-only IOC, same side, sized to its share from the fills; other
   *  shares on the coin are left alone). 'none': nothing open for it; 'not-ours': the coin now holds the other side
   *  (changed elsewhere), left untouched. */
  close: (m: Moment, mid: number) => Promise<CloseResult>;
};

export async function scheduleMoment(rawAddress: string, input: Record<string, unknown>, deps: MomentDeps): Promise<Moment> {
  const address = rawAddress.toLowerCase();
  const now = deps.now();
  const clean = cleanMoment(input, now);
  if (!clean.ok) throw new MomentError(clean.error);
  await deps.store.ensureSchema();
  const mine = await deps.store.mine(deps.network, address, 50);
  if (mine.filter((m) => m.status === 'scheduled' || m.status === 'open').length >= MAX_SCHEDULED) throw new MomentError(`At most ${MAX_SCHEDULED} moments at a time.`, 409);
  if (mine.some((m) => (m.status === 'scheduled' || m.status === 'open') && m.coin === clean.value.coin && Math.abs(m.at - clean.value.at) < 6 * 3_600_000)) throw new MomentError('You already have a moment on this market around then.', 409);
  const moment: Moment = { ...clean.value, id: deps.newId(), network: deps.network, address, status: 'scheduled', groupId: newGroupId(), openedAt: null, closedAt: null, note: null, createdAt: now, openedSz: null, closeAttempts: 0 };
  await deps.store.insert(moment);
  return moment;
}

export async function cancelMoment(rawAddress: string, id: string, deps: MomentDeps) {
  const m = await deps.store.get(id);
  if (!m || m.address !== rawAddress.toLowerCase() || m.network !== deps.network) throw new MomentError('Not found.', 404);
  if (m.status !== 'scheduled') throw new MomentError(m.status === 'open' ? 'It’s open: close it from your positions.' : 'It already ended.', 409);
  await deps.store.transition(id, 'scheduled', { status: 'cancelled', note: 'Cancelled' });
}

/** Removes a finished moment from the owner's list (owner, 7 Dec 2026: ended moments piled up with no way to remove them). */
export async function removeMoment(rawAddress: string, id: string, deps: MomentDeps) {
  const address = rawAddress.toLowerCase();
  const m = await deps.store.get(id);
  if (!m || m.address !== address || m.network !== deps.network) throw new MomentError('Not found.', 404);
  if (!FINISHED.includes(m.status)) throw new MomentError(m.status === 'open' ? 'It’s open: close it from your positions.' : 'Cancel it first.', 409);
  await deps.store.remove(id, address);
}

export function momentsEngine(deps: Omit<MomentDeps, 'now'>): WorkerEngine {
  return {
    id: 'moments', everyMs: 5_000, fast: true,
    async dexes(now) {
      const due = await deps.store.due(deps.network, now + 10_000).catch(() => []);
      return [...new Set(due.map((m) => hip3Dex(m.coin)))];
    },
    async tick(ctx) {
      let acted = 0;
      const due = await deps.store.due(deps.network, ctx.now);
      for (const m of due) {
        const mid = ctx.mids.get(m.coin);
        if (m.status === 'scheduled') {
          if (ctx.now >= m.at) { await deps.store.transition(m.id, 'scheduled', { status: 'missed', note: 'Didn’t open in time. Nothing was traded.' }); continue; }
          if (!ctx.canTrade || !mid) continue;
          if (!ctx.budget.take(MOMENT_WEIGHT)) break;
          if (!(await deps.store.transition(m.id, 'scheduled', { status: 'open', openedAt: ctx.now }))) continue;
          try {
            const sz = await deps.open(m, mid);
            await deps.store.transition(m.id, 'open', { openedSz: sz });
            acted += 1;
          } catch (error) {
            // Lost the worker lease before the order was signed: nothing traded, it goes back to waiting; the tick stops.
            if (error instanceof LeaseLostError) { await deps.store.transition(m.id, 'open', { status: 'scheduled' }); throw error; }
            // Not confirmed (it may have filled): it stays open, so its close still runs at the set time.
            if (error instanceof OrderUnknownError) { await deps.store.transition(m.id, 'open', { note: MOMENT_NOT_CONFIRMED }); continue; }
            await deps.store.transition(m.id, 'open', { status: 'failed', note: error instanceof Error ? error.message.slice(0, 120) : 'Couldn’t open' });
          }
        } else if (m.status === 'open') {
          if (!mid) continue;
          // With the kill switch off nothing can sign: the close waits (the call stays open, shown on the page).
          if (!ctx.canTrade) continue;
          if (!ctx.budget.take(MOMENT_WEIGHT)) break;
          const retry = async (note: string) => {
            const attempts = m.closeAttempts + 1;
            if (attempts >= MAX_CLOSE_ATTEMPTS) await deps.store.transition(m.id, 'open', { status: 'failed', closeAttempts: attempts, note: MOMENT_CLOSE_FAILED });
            else await deps.store.transition(m.id, 'open', { closeAttempts: attempts, note });
          };
          try {
            const result = await deps.close(m, mid);
            // Only part of it closed (thin book): it stays open and the close is tried again, as a failed one is.
            if (result === 'partial') { await retry('Partly closed. Trying again.'); continue; }
            const note = result === 'closed' ? 'Closed' : result === 'none' ? 'Already closed' : 'Changed elsewhere. Left open.';
            await deps.store.transition(m.id, 'open', { status: 'done', closedAt: ctx.now, note });
            acted += 1;
          } catch (error) {
            if (error instanceof LeaseLostError) throw error;
            await retry(error instanceof Error ? `Close failed: ${error.message.slice(0, 100)}` : 'Close failed');
          }
        }
      }
      return { acted, checked: due.length };
    },
  };
}

/**
 * Pure: how much a moment's close sends (coins): its share's size, capped at the position; other shares keep theirs.
 * When what would stay is under one size step, the whole position goes (no dust left behind), as the engine does.
 */
export function momentCloseSize(shareSize: number, positionSize: number, szDecimals: number): number {
  const share = Math.abs(shareSize);
  const held = Math.abs(positionSize);
  if (!(share > 0) || !(held > 0)) return 0;
  const size = Math.min(share, held);
  return held - size < 10 ** -szDecimals ? held : size;
}

/**
 * Pure: the moment's own share to close, from the coin's shares (engine/shares.ts); null when it has none any more (closed
 * elsewhere: 'none'). A coin whose trade start isn't in the fills (`unattributed`) THROWS: nothing proves the moment's
 * share is gone, so it must not be marked "Already closed" while the trade stays open (review 6 Dec, finding 8); the
 * close is retried, then reported (MOMENT_CLOSE_FAILED).
 */
export function momentShare(m: Pick<Moment, 'coin' | 'groupId' | 'isLong'>, shares: ReadonlyMap<string, readonly Share[]>, unattributed: ReadonlySet<string>): Share | null {
  if (unattributed.has(m.coin)) throw new Error('Couldn’t check the trade');
  const share = shareOf(shares, m.coin, 'moments', m.groupId);
  return share && share.size && (share.size > 0) === m.isLong ? share : null;
}

/**
 * Pure: a close IOC's outcome from what it filled. 'closed' only when what is left of what was sent is under one size
 * step; a fill the answer doesn't state counts as partial (the next try reads the position again: gone → 'none').
 */
export function closeOutcome(sent: number, filled: number | null, szDecimals: number): 'closed' | 'partial' {
  if (filled == null) return 'partial';
  // In size steps (with room for float error): one whole step or more left means it isn't closed.
  return (sent - filled) * 10 ** szDecimals >= 1 - 1e-6 ? 'partial' : 'closed';
}

/* ---------- Live ---------- */

const pricePx = (mid: number, buy: boolean, szDecimals: number) => roundPrice(mid * (buy ? 1 + SLIPPAGE : 1 - SLIPPAGE), szDecimals);

let live: MomentDeps | null = null;
export function liveMomentDeps(network: Network, info: <T>(body: Record<string, unknown>) => Promise<T>): MomentDeps | null {
  const db = database();
  if (!db) return null;
  live ??= {
    store: pgMomentStore(db), network, now: Date.now, newId: () => randomBytes(12).toString('base64url'),
    open: async (m, mid) => {
      const market = (await loadEngineMarkets(info as never, [m.coin])).get(m.coin);
      if (!market) throw new Error('Market not found');
      const leverage = Math.min(m.leverage, market.maxLeverage);
      const sz = roundSize((m.usd * leverage) / mid, market.szDecimals);
      if (Number(sz) * mid < 10) throw new Error('Below the $10 minimum');
      const cloid = makeCloid({ mode: 'moments', groupId: m.groupId, leg: 0, address: m.address });
      // Shares (phase 1): a free coin, or a trade the same way (joined at the coin's leverage); the other way → skipped.
      const claim = await claimFresh(info, { address: m.address, network, coin: m.coin, mode: 'moments', groupId: m.groupId, cloid, side: m.isLong ? 'up' : 'down' });
      let opened: unknown;
      try {
        if (!claim.joined) await serverSetLeverage(m.address, { asset: market.asset, leverage, purpose: 'moments' });
        opened = await serverOrder(m.address, { asset: market.asset, isBuy: m.isLong, px: pricePx(mid, m.isLong, market.szDecimals), sz, reduceOnly: false, tif: 'Ioc', notionalUsd: Number(sz) * mid, purpose: 'moments', cloid });
      } catch (error) {
        // Outcome unknown (it may have filled): the claim stays; the moment stays open and its close runs as planned.
        if (!(error instanceof OrderUnknownError)) await claim.release();
        throw error;
      }
      const filled = filledSize(opened);
      await claim.confirm(filled);
      const size = filled != null && filled > 0 ? filled : Number(sz);
      const extra = joinMarginUsd(size * mid, leverage, claim.joined);
      if (extra > 0) await serverAddMargin(m.address, { asset: market.asset, isBuy: m.isLong, usd: extra, purpose: 'moments' }).catch(() => undefined);
      return size;
    },
    close: async (m, mid) => {
      const dex = hip3Dex(m.coin);
      const state = await info<{ assetPositions?: Array<{ position: { coin: string; szi: string; entryPx?: string } }> }>(dex ? { type: 'clearinghouseState', user: m.address, dex } : { type: 'clearinghouseState', user: m.address });
      if (!state || !Array.isArray(state.assetPositions)) throw new Error('Couldn’t read the position');
      const pos = state.assetPositions.find((p) => p.position.coin === m.coin);
      const size = Number(pos?.position.szi ?? 0);
      if (!Number.isFinite(size)) throw new Error('Couldn’t read the position');
      if (!size) return 'none';
      // Only the moment's own side (a trade flipped elsewhere is left alone).
      if ((size > 0) !== m.isLong) return 'not-ours';
      // Its own share, from the fills (shares.ts): other products on the coin keep theirs. An unreadable fills read
      // throws (the close is retried, then reported).
      const store = pgModePositionsStore();
      if (!store) throw new Error('Unavailable right now');
      const rows = await store.open(m.address, network);
      const positions = [{ coin: m.coin, size, ...(Number(pos?.position.entryPx) > 0 ? { entryPx: Number(pos?.position.entryPx) } : {}) }];
      const { shares, unattributed } = await loadShares(info, m.address, { coins: [m.coin], positions, rows, now: Date.now() });
      const share = momentShare(m, shares, unattributed);
      if (!share) return 'none';
      const market = (await loadEngineMarkets(info as never, [m.coin])).get(m.coin);
      if (!market) throw new Error('Market not found');
      const closeSz = momentCloseSize(share.size, size, market.szDecimals);
      if (!(closeSz > 0)) return 'none';
      const cloid = makeCloid({ mode: 'moments', groupId: m.groupId, leg: 1, address: m.address });
      const sent = roundSize(closeSz, market.szDecimals);
      const result = await serverOrder(m.address, { asset: market.asset, isBuy: size < 0, px: pricePx(mid, size < 0, market.szDecimals), sz: sent, reduceOnly: true, tif: 'Ioc', notionalUsd: 0, purpose: 'moments', cloid });
      return closeOutcome(Number(sent), filledSize(result), market.szDecimals);
    },
  };
  return live;
}
