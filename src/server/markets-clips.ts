import type { Pool } from 'pg';
import { database } from './db';
import { cached, sharedRateLimit } from './redis';
import { archiveAddress, archiveDeps, isAddress, type ArchiveDeps } from './markets-archive';
import { hlNetwork, type HlNetworkName } from '../lib/markets/network';
import {
  cardFor, closedCalls, isCallId, isClipId, isSpotCoin, type ClipCard, type ClipFill, type ClipFunding, type ClipTheme, type ClosedCall, type LeverageSpan,
} from '../components/markets/modes/clips/model';

/**
 * Clips, the still card (Markets plan §4 "Clips", §6.7 F6; P1b). The signed-in account's closed calls come from its own
 * fills archive (F7, server/markets-archive.ts: arcto_fill_archive + arcto_funding_archive, keyed by the session address),
 * turned into calls by components/markets/modes/clips/model.ts. A card is one closed call with the owner's choices
 * (theme, $ shown or hidden), saved under an unguessable random id in arcto_clips and served publicly at /og/clip/<id>
 * (page) and /og/clip/<id>.png (1200×630 image). The public side never reads the address and never the dollar result
 * when it is hidden. Only a call found in the session account's own archive can become a card; the owner can delete it.
 *
 * Pace: Hyperliquid's fills carry no leverage, so the leverage of open positions is noted while they are open
 * (rememberLeverage, from the positions reconcile's clearinghouseState reads) in arcto_clip_leverage; a closed call
 * shows a pace only when one was seen while it was open (Cruise is always 1×). Without it the card shows the price
 * move instead of a return.
 */

export type Network = HlNetworkName;

/** Newest fills read per account (a call opened before the oldest one read is left out: its start is unknown). */
export const MAX_FILLS = 20_000;
/** Seconds the computed list is cached per account. */
export const CALLS_CACHE_SECONDS = 30;
/** The page pulls the account's newest fills when the archive is older than this (at most once per window). */
export const SYNC_AFTER_MS = 5 * 60_000;
/** A leverage seen again within this time continues the same span. */
export const SPAN_GAP_MS = 15 * 60_000;
/** The same position's leverage is written at most this often per process. */
const LEVERAGE_WRITE_MS = 60_000;
/** Cards per account. */
export const MAX_CLIPS = 200;

export type ClipRow = ClipCard & {
  address: string;
  callId: string;
  coin: string;
  /** The full dollar result, kept for the owner; the public card shows it only when showUsd. */
  fullPnlUsd: number;
  createdAt: number;
  updatedAt: number;
};

/** A card as its owner sees it: the card, its call and its links. */
export type MyClip = ClipCard & { callId: string; createdAt: number; url: string; imageUrl: string };

export interface ClipsStore {
  ensureSchema(): Promise<void>;
  /** The newest `limit` archived fills (any order). */
  fills(network: Network, address: string, limit: number): Promise<ClipFill[]>;
  /** Funding rows from `from` (ms). */
  funding(network: Network, address: string, from: number): Promise<ClipFunding[]>;
  spans(network: Network, address: string): Promise<LeverageSpan[]>;
  noteLeverage(network: Network, address: string, coin: string, leverage: number, at: number): Promise<void>;
  /** Insert, or update the card already made for this call (its id stays). Returns the stored row. */
  upsert(row: Omit<ClipRow, 'createdAt' | 'updatedAt'>): Promise<ClipRow>;
  mine(network: Network, address: string): Promise<ClipRow[]>;
  byId(id: string): Promise<ClipRow | null>;
  /** Deletes the owner's card; false when it isn't theirs or doesn't exist. */
  remove(id: string, address: string): Promise<boolean>;
  countMine(network: Network, address: string): Promise<number>;
}

export const CLIPS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS arcto_clips (
    id text PRIMARY KEY, address text NOT NULL, network text NOT NULL, call_id text NOT NULL, coin text NOT NULL,
    market text NOT NULL, side text NOT NULL, theme text NOT NULL, show_usd boolean NOT NULL,
    pnl_usd numeric NOT NULL, return_pct numeric, move_pct numeric NOT NULL, leverage numeric,
    held_ms bigint NOT NULL, closed_at bigint NOT NULL, liquidated boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (network, address, call_id)
  );
  CREATE INDEX IF NOT EXISTS arcto_clips_owner_idx ON arcto_clips (address, network, created_at DESC);
  CREATE TABLE IF NOT EXISTS arcto_clip_leverage (
    id bigserial PRIMARY KEY, network text NOT NULL, address text NOT NULL, coin text NOT NULL, leverage numeric NOT NULL,
    first_seen bigint NOT NULL, last_seen bigint NOT NULL
  );
  CREATE INDEX IF NOT EXISTS arcto_clip_leverage_idx ON arcto_clip_leverage (network, address, coin, last_seen DESC);`;

type Queryable = Pick<Pool, 'query'>;
const n = (value: unknown) => Number(value ?? 0) || 0;
const nOrNull = (value: unknown) => (value === null || value === undefined ? null : Number(value));

type DbClip = {
  id: string; address: string; network: Network; call_id: string; coin: string; market: string; side: string; theme: string; show_usd: boolean;
  pnl_usd: string; return_pct: string | null; move_pct: string; leverage: string | null; held_ms: string; closed_at: string; liquidated: boolean;
  created_ms: string; updated_ms: string;
};
const CLIP_COLUMNS = `id, address, network, call_id, coin, market, side, theme, show_usd, pnl_usd, return_pct, move_pct, leverage, held_ms, closed_at,
  liquidated, (extract(epoch FROM created_at) * 1000)::bigint::text AS created_ms, (extract(epoch FROM updated_at) * 1000)::bigint::text AS updated_ms`;

function fromDbClip(row: DbClip): ClipRow {
  const full = n(row.pnl_usd);
  return {
    id: row.id, address: row.address, network: row.network === 'testnet' ? 'testnet' : 'mainnet', callId: row.call_id, coin: row.coin, market: row.market,
    side: row.side === 'down' ? 'down' : 'up', theme: row.theme === 'day' ? 'day' : 'night', showUsd: Boolean(row.show_usd),
    pnlUsd: row.show_usd ? full : null, fullPnlUsd: full, returnPct: nOrNull(row.return_pct), movePct: n(row.move_pct), leverage: nOrNull(row.leverage),
    heldMs: n(row.held_ms), closedAt: n(row.closed_at), liquidated: Boolean(row.liquidated), createdAt: n(row.created_ms), updatedAt: n(row.updated_ms),
  };
}

/** The Postgres store (additive schema, created on first use, here and not in db.ts). Reads the archive's tables. */
export function pgClipsStore(db: Queryable): ClipsStore {
  let ready: Promise<void> | null = null;
  return {
    ensureSchema() {
      ready ??= db.query(CLIPS_SCHEMA_SQL).then(() => undefined).catch((error) => { ready = null; throw error; });
      return ready;
    },
    async fills(network, address, limit) {
      const { rows } = await db.query(`SELECT tid::text, oid::text, coin, px::text, sz::text, side, time::text, fee::text, fee_token, closed_pnl::text,
          start_position::text, liquidation, mode
        FROM arcto_fill_archive WHERE network=$1 AND address=$2 ORDER BY time DESC, tid DESC LIMIT $3`, [network, address, limit]);
      return rows.flatMap((row: Record<string, string | boolean | null>) => {
        const fill: ClipFill = {
          tid: Number(row.tid), oid: Number(row.oid ?? 0), coin: String(row.coin), time: Number(row.time), buy: row.side === 'B',
          px: Number(row.px), sz: Number(row.sz),
          // Fees paid in another token (spot buys) aren't dollars; perps fees are USDC.
          feeUsd: row.fee_token && row.fee_token !== 'USDC' ? 0 : Number(row.fee),
          closedPnl: Number(row.closed_pnl), startPosition: Number(row.start_position ?? 0), liquidation: Boolean(row.liquidation),
          mode: typeof row.mode === 'string' ? row.mode : null,
        };
        return Number.isFinite(fill.tid) && Number.isFinite(fill.time) && Number.isFinite(fill.startPosition) ? [fill] : [];
      });
    },
    async funding(network, address, from) {
      const { rows } = await db.query(`SELECT coin, time::text, usdc::text FROM arcto_funding_archive WHERE network=$1 AND address=$2 AND time >= $3`, [network, address, from]);
      return rows.map((row: Record<string, string>) => ({ coin: row.coin, time: Number(row.time), usdc: Number(row.usdc) || 0 }));
    },
    async spans(network, address) {
      const { rows } = await db.query(`SELECT coin, leverage::text, first_seen::text, last_seen::text FROM arcto_clip_leverage WHERE network=$1 AND address=$2
        ORDER BY last_seen DESC LIMIT 5000`, [network, address]);
      return rows.map((row: Record<string, string>) => ({ coin: row.coin, leverage: Number(row.leverage), firstSeen: Number(row.first_seen), lastSeen: Number(row.last_seen) }));
    },
    async noteLeverage(network, address, coin, leverage, at) {
      const updated = await db.query(`UPDATE arcto_clip_leverage SET last_seen=GREATEST(last_seen, $5) WHERE id = (
          SELECT id FROM arcto_clip_leverage WHERE network=$1 AND address=$2 AND coin=$3 AND leverage=$4 AND last_seen >= $6 ORDER BY last_seen DESC LIMIT 1)`,
      [network, address, coin, leverage, at, at - SPAN_GAP_MS]);
      if (updated.rowCount) return;
      await db.query('INSERT INTO arcto_clip_leverage (network, address, coin, leverage, first_seen, last_seen) VALUES ($1,$2,$3,$4,$5,$5)', [network, address, coin, leverage, at]);
    },
    async upsert(row) {
      const { rows } = await db.query<DbClip>(`INSERT INTO arcto_clips (id, address, network, call_id, coin, market, side, theme, show_usd, pnl_usd, return_pct,
          move_pct, leverage, held_ms, closed_at, liquidated)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
        ON CONFLICT (network, address, call_id) DO UPDATE SET theme=EXCLUDED.theme, show_usd=EXCLUDED.show_usd, pnl_usd=EXCLUDED.pnl_usd,
          return_pct=EXCLUDED.return_pct, move_pct=EXCLUDED.move_pct, leverage=EXCLUDED.leverage, held_ms=EXCLUDED.held_ms,
          closed_at=EXCLUDED.closed_at, liquidated=EXCLUDED.liquidated, updated_at=now()
        RETURNING ${CLIP_COLUMNS}`,
      [row.id, row.address, row.network, row.callId, row.coin, row.market, row.side, row.theme, row.showUsd, row.fullPnlUsd, row.returnPct,
        row.movePct, row.leverage, Math.round(row.heldMs), Math.round(row.closedAt), row.liquidated]);
      return fromDbClip(rows[0]);
    },
    async mine(network, address) {
      const { rows } = await db.query<DbClip>(`SELECT ${CLIP_COLUMNS} FROM arcto_clips WHERE address=$1 AND network=$2 ORDER BY created_at DESC LIMIT $3`, [address, network, MAX_CLIPS]);
      return rows.map(fromDbClip);
    },
    async byId(id) {
      const { rows } = await db.query<DbClip>(`SELECT ${CLIP_COLUMNS} FROM arcto_clips WHERE id=$1`, [id]);
      return rows[0] ? fromDbClip(rows[0]) : null;
    },
    async remove(id, address) {
      const result = await db.query('DELETE FROM arcto_clips WHERE id=$1 AND address=$2', [id, address]);
      return (result.rowCount ?? 0) > 0;
    },
    async countMine(network, address) {
      const { rows } = await db.query('SELECT count(*) AS n FROM arcto_clips WHERE address=$1 AND network=$2', [address, network]);
      return n(rows[0]?.n);
    },
  };
}

/* ---------- Dependencies ---------- */

export type ClipsDeps = {
  store: ClipsStore;
  network: Network;
  now: () => number;
  /** The archive (sync before listing); null = no sync. */
  archive: ArchiveDeps | null;
  /** Caches the computed list (Redis); tests pass a pass-through. */
  cache: <T>(key: string, seconds: number, load: () => Promise<T>, refresh?: boolean) => Promise<T>;
  /** One short archive pull per SYNC window per account; resolves true when it ran. */
  sync: (address: string) => Promise<boolean>;
  /** 16 random bytes. */
  random: (length: number) => Uint8Array;
};

let depsOverride: Partial<ClipsDeps> | null = null;
/** Tests: replace any dependency. */
export function setClipsDepsForTests(deps: Partial<ClipsDeps> | null) { depsOverride = deps; }

let pgStore: { db: Pool; store: ClipsStore } | null = null;

const defaultRandom = (length: number) => {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
};

async function defaultSync(address: string): Promise<boolean> {
  const archive = archiveDeps();
  if (!archive) return false;
  await archive.store.ensureSchema();
  const state = await archive.store.state(archive.network, address);
  if (state?.lastRunAt && archive.now() - state.lastRunAt < SYNC_AFTER_MS) return false;
  if (await sharedRateLimit('markets-clips-sync', address, 1, SYNC_AFTER_MS / 1000).catch(() => 1)) return false;
  // Short: 2 pages of each kind, waiting at most 4 s for the shared Hyperliquid budget (the hourly job does the rest).
  const result = await archiveAddress(address, { maxPages: 2, waitUpToMs: 4_000, deps: archive });
  return result.newFills > 0 || result.newFunding > 0;
}

/** The live dependencies, or null without a database. */
export function clipsDeps(): ClipsDeps | null {
  let store = depsOverride?.store;
  if (!store) {
    const db = database();
    if (!db) return null;
    if (!pgStore || pgStore.db !== db) pgStore = { db, store: pgClipsStore(db) };
    store = pgStore.store;
  }
  return {
    store,
    network: depsOverride?.network ?? hlNetwork().name,
    now: depsOverride?.now ?? Date.now,
    archive: depsOverride && 'archive' in depsOverride ? depsOverride.archive ?? null : archiveDeps(),
    cache: depsOverride?.cache ?? ((key, seconds, load, refresh) => cached(key, seconds, load, { refresh })),
    sync: depsOverride?.sync ?? defaultSync,
    random: depsOverride?.random ?? defaultRandom,
  };
}

/* ---------- Calls ---------- */

const callsKey = (network: Network, address: string) => `markets-clips:calls:v1:${network}:${address}`;

async function readCalls(address: string, deps: ClipsDeps): Promise<ClosedCall[]> {
  await deps.archive?.store.ensureSchema();
  await deps.store.ensureSchema();
  const fills = await deps.store.fills(deps.network, address, MAX_FILLS);
  if (!fills.length) return [];
  const oldest = fills.reduce((min, fill) => Math.min(min, fill.time), Number.MAX_SAFE_INTEGER);
  const [funding, spans] = await Promise.all([deps.store.funding(deps.network, address, oldest), deps.store.spans(deps.network, address)]);
  return closedCalls(fills, funding, spans);
}

/** The account's closed calls, newest first (cached CALLS_CACHE_SECONDS; `fresh` re-reads). */
export async function callsFor(rawAddress: string, deps: ClipsDeps, options: { fresh?: boolean } = {}): Promise<ClosedCall[]> {
  if (!isAddress(rawAddress)) throw new Error('Invalid address.');
  const address = rawAddress.toLowerCase();
  return deps.cache(callsKey(deps.network, address), CALLS_CACHE_SECONDS, () => readCalls(address, deps), options.fresh);
}

/** Links of a card on an origin ("https://arcto.markets"). */
export function clipUrls(origin: string, id: string) {
  const base = origin.replace(/\/+$/, '');
  return { url: `${base}/og/clip/${id}`, imageUrl: `${base}/og/clip/${id}.png` };
}

const publicCard = (row: ClipRow): ClipCard => ({
  id: row.id, market: row.market, side: row.side, network: row.network, theme: row.theme, showUsd: row.showUsd,
  pnlUsd: row.showUsd ? row.fullPnlUsd : null, returnPct: row.returnPct, movePct: row.movePct, leverage: row.leverage,
  heldMs: row.heldMs, closedAt: row.closedAt, liquidated: row.liquidated,
});

const mineOf = (row: ClipRow, origin: string): MyClip => ({ ...publicCard(row), callId: row.callId, createdAt: row.createdAt, ...clipUrls(origin, row.id) });

export type ClipsOverview = {
  network: Network;
  calls: ClosedCall[];
  clips: MyClip[];
  /** The archive's last pull (ms), null before the first one. */
  syncedAt: number | null;
  /** The archive's first pull reached the present (older calls may still be loading when false). */
  backfilled: boolean;
};

/** GET for the owner: calls (after a short sync when the archive is old) + their cards. */
export async function clipsOverview(rawAddress: string, origin: string, deps: ClipsDeps): Promise<ClipsOverview> {
  if (!isAddress(rawAddress)) throw new Error('Invalid address.');
  const address = rawAddress.toLowerCase();
  const synced = await deps.sync(address).catch(() => false);
  const [calls, rows, state] = await Promise.all([
    callsFor(address, deps, { fresh: synced }),
    deps.store.ensureSchema().then(() => deps.store.mine(deps.network, address)),
    deps.archive ? deps.archive.store.state(deps.archive.network, address).catch(() => null) : Promise.resolve(null),
  ]);
  return {
    network: deps.network, calls, clips: rows.map((row) => mineOf(row, origin)),
    syncedAt: state?.lastRunAt ?? null, backfilled: Boolean(state?.fillsBackfillDone),
  };
}

/** A new card id: 16 random bytes, base64url. */
export function newClipId(random: (length: number) => Uint8Array = defaultRandom): string {
  return Buffer.from(random(16)).toString('base64url');
}

export class ClipError extends Error {
  constructor(public code: 'not-found' | 'too-many' | 'invalid', message: string) { super(message); }
}

/** The card a call would make (no saving): for the owner's preview image. Null when the call isn't the account's. */
export async function previewCard(rawAddress: string, callId: string, options: { theme: ClipTheme; showUsd: boolean }, deps: ClipsDeps): Promise<ClipCard | null> {
  if (!isAddress(rawAddress) || !isCallId(callId)) return null;
  const call = (await callsFor(rawAddress, deps)).find((entry) => entry.id === callId);
  return call ? cardFor(call, { id: 'preview', network: deps.network, ...options }) : null;
}

/**
 * Makes (or updates) the card of one of the account's own closed calls. The call is looked up in the session address's
 * archive only, so a call of another account can never become this account's card.
 */
export async function createClip(rawAddress: string, input: { callId: string; theme: ClipTheme; showUsd: boolean }, origin: string, deps: ClipsDeps): Promise<MyClip> {
  if (!isAddress(rawAddress)) throw new ClipError('invalid', 'Invalid address.');
  if (!isCallId(input.callId)) throw new ClipError('invalid', 'Invalid trade.');
  const address = rawAddress.toLowerCase();
  let call = (await callsFor(address, deps)).find((entry) => entry.id === input.callId);
  // Just closed: the cached list may be older than the call.
  call ??= (await callsFor(address, deps, { fresh: true })).find((entry) => entry.id === input.callId);
  if (!call || isSpotCoin(call.coin)) throw new ClipError('not-found', 'That trade isn’t in your history.');
  await deps.store.ensureSchema();
  const existing = (await deps.store.mine(deps.network, address)).find((row) => row.callId === call!.id);
  if (!existing && await deps.store.countMine(deps.network, address) >= MAX_CLIPS) throw new ClipError('too-many', 'Delete a card first.');
  const card = cardFor(call, { id: existing?.id ?? newClipId(deps.random), network: deps.network, theme: input.theme, showUsd: input.showUsd });
  const row = await deps.store.upsert({ ...card, address, callId: call.id, coin: call.coin, fullPnlUsd: call.pnlUsd, pnlUsd: input.showUsd ? call.pnlUsd : null });
  return mineOf(row, origin);
}

/** Deletes the owner's card (false when it isn't theirs). */
export async function deleteClip(rawAddress: string, id: string, deps: ClipsDeps): Promise<boolean> {
  if (!isAddress(rawAddress) || !isClipId(id)) return false;
  await deps.store.ensureSchema();
  return deps.store.remove(id, rawAddress.toLowerCase());
}

/** The public card (no address; no dollars when hidden), or null. Also the row's version, for image caches. */
export async function publicClip(id: string, deps: ClipsDeps): Promise<{ card: ClipCard; version: number } | null> {
  if (!isClipId(id)) return null;
  await deps.store.ensureSchema();
  const row = await deps.store.byId(id);
  return row ? { card: publicCard(row), version: row.updatedAt } : null;
}

/* ---------- Leverage notes (pace) ---------- */

type AssetPosition = { position?: { coin?: unknown; szi?: unknown; leverage?: { value?: unknown } } };
const lastWrite = new Map<string, { leverage: number; at: number }>();

/** Pure: open positions' leverage from clearinghouseState answers ([] for anything unreadable). */
export function leverageFromStates(states: readonly unknown[]): Array<{ coin: string; leverage: number }> {
  const out: Array<{ coin: string; leverage: number }> = [];
  for (const state of states) {
    const list = state && typeof state === 'object' ? (state as { assetPositions?: unknown }).assetPositions : null;
    if (!Array.isArray(list)) continue;
    for (const entry of list as AssetPosition[]) {
      const position = entry?.position;
      const coin = typeof position?.coin === 'string' ? position.coin : '';
      const size = Number(position?.szi);
      const leverage = Number(position?.leverage?.value);
      if (!coin || isSpotCoin(coin) || !Number.isFinite(size) || size === 0 || !Number.isFinite(leverage) || leverage <= 0 || leverage > 200) continue;
      out.push({ coin, leverage });
    }
  }
  return out;
}

/**
 * Notes the leverage of the account's open positions (clearinghouseState answers already read by the caller; no
 * Hyperliquid call here), so a call's pace is known after it closes. Never throws and never rejects (the caller doesn't
 * await it: `void rememberLeverage(...)`); at most one write attempt per position a minute per process, failed ones
 * included (a database outage doesn't turn every positions read into a write). Wiring: server/markets-positions.ts
 * loadPositionsOn, after `states` is read.
 */
export async function rememberLeverage(rawAddress: string, network: Network, states: readonly unknown[], depsArg?: ClipsDeps | null): Promise<void> {
  try {
    if (!isAddress(rawAddress)) return;
    const found = leverageFromStates(states);
    if (!found.length) return;
    const deps = depsArg === undefined ? clipsDeps() : depsArg;
    if (!deps) return;
    const address = rawAddress.toLowerCase();
    const now = deps.now();
    const due = found.filter(({ coin, leverage }) => {
      const last = lastWrite.get(`${network}:${address}:${coin}`);
      return !last || last.leverage !== leverage || now - last.at >= LEVERAGE_WRITE_MS;
    });
    if (!due.length) return;
    if (lastWrite.size > 50_000) lastWrite.clear();
    // Throttle first: a concurrent read or a failing database doesn't write (or retry) again within the minute.
    for (const { coin, leverage } of due) lastWrite.set(`${network}:${address}:${coin}`, { leverage, at: now });
    await deps.store.ensureSchema();
    for (const { coin, leverage } of due) await deps.store.noteLeverage(network, address, coin, leverage, now);
  } catch (error) {
    try { console.error('[markets-clips] leverage note failed', error instanceof Error ? error.message.slice(0, 120) : 'unknown'); } catch { /* never throw */ }
  }
}

/** Tests: forget the write throttle. */
export function resetLeverageThrottleForTests() { lastWrite.clear(); }
