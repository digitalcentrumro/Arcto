import { randomBytes } from 'node:crypto';
import QRCode from 'qrcode';
import type { Pool } from 'pg';
import { database } from './db';
import { cacheGet, cacheSet, sharedRateLimit, tryLock } from './redis';
import { cachedShares, hlInfo, inBackoff, pgModePositionsStore, shareSlice, type CachedShare, type Network } from './markets-positions';
import { publicProfiles } from './public-identity';
import { hlNetwork } from '../lib/markets/network';
import {
  DEFAULT_STYLE, STALE_AFTER_MS, buildCalls, delayedSnapshot, isCorner, isDelay, isJoinId, isLayout, isTheme, isToken, joinLabel, joinPath,
  positionsFromStates, publicCalls, shortLinkText, trimHistory, type AppRow, type HeldPosition, type OnairStyle, type OverlayView, type SnapCall, type Snapshot,
} from '../components/markets/modes/onair/model';

/**
 * On air (P2): a stream overlay of the streamer's open calls, delayed (0–120 s) so viewers can't front-run, with a
 * join link + QR to the same call on Calls (the streamer's invite code rides along). Read-only on Hyperliquid.
 *
 * Ticks are driven by overlay polls (no job): at most one per streamer every 5 s. Each tick reads the app's mode rows
 * (DB; none → nothing on Hyperliquid), positions (only the dexes of those rows, re-read when the rows change or every
 * 40 s) and mids (per dex, shared by every streamer, 5 s). Snapshots are kept 150 s so the delay applies to exits too.
 * A refused or failed read keeps the last snapshot (marked stale after delay + 45 s).
 */

export const TICK_MS = 5_000;
export const POSITIONS_MAX_AGE_MS = 40_000;
export const HISTORY_KEEP_MS = 150_000;
const HISTORY_TTL_S = 180;
const MIDS_TTL_S = 5;

/**
 * `address` = the streamer's ACCOUNT (the row, the name shown, the invite). `wallet` (phase 6a): the WALLET whose calls
 * the overlay shows, set when going on air (the session's wallet then); null = the account's main wallet.
 */
export type OnairRow = {
  address: string; token: string; joinId: string; on: boolean; style: OnairStyle; invite: string | null; createdAt: number; updatedAt: number;
  wallet?: string | null;
};
/** The address whose calls a row streams: its wallet, else the account itself. */
export const callsOf = (row: Pick<OnairRow, 'address' | 'wallet'>) => row.wallet ?? row.address;

export interface OnairStore {
  ensureSchema(): Promise<void>;
  byAddress(address: string): Promise<OnairRow | null>;
  byToken(token: string): Promise<OnairRow | null>;
  byJoin(joinId: string): Promise<OnairRow | null>;
  /** Insert or replace the row of `row.address`. */
  save(row: OnairRow): Promise<void>;
}

export const ONAIR_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS arcto_onair (
  address text PRIMARY KEY,
  token text NOT NULL UNIQUE,
  join_id text NOT NULL UNIQUE,
  is_on boolean NOT NULL DEFAULT false,
  delay_s integer NOT NULL DEFAULT 30,
  show_usd boolean NOT NULL DEFAULT false,
  theme text NOT NULL DEFAULT 'night',
  corner text NOT NULL DEFAULT 'bottom-left',
  layout text NOT NULL DEFAULT 'full',
  invite text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE arcto_onair ADD COLUMN IF NOT EXISTS wallet text;`;

const styleFrom = (r: Record<string, unknown>): OnairStyle => ({
  delaySeconds: isDelay(Number(r.delay_s)) ? Number(r.delay_s) as OnairStyle['delaySeconds'] : DEFAULT_STYLE.delaySeconds,
  showUsd: Boolean(r.show_usd),
  theme: isTheme(r.theme) ? r.theme : DEFAULT_STYLE.theme,
  corner: isCorner(r.corner) ? r.corner : DEFAULT_STYLE.corner,
  layout: isLayout(r.layout) ? r.layout : DEFAULT_STYLE.layout,
});
const rowFrom = (r: Record<string, unknown>): OnairRow => ({
  address: String(r.address), token: String(r.token), joinId: String(r.join_id), on: Boolean(r.is_on), style: styleFrom(r),
  invite: r.invite == null ? null : String(r.invite), wallet: r.wallet == null ? null : String(r.wallet), createdAt: new Date(r.created_at as string).getTime(), updatedAt: new Date(r.updated_at as string).getTime(),
});

export function pgOnairStore(db: Pool): OnairStore {
  let ready: Promise<void> | null = null;
  const ensure = () => { ready ??= db.query(ONAIR_SCHEMA_SQL).then(() => undefined).catch((e) => { ready = null; throw e; }); return ready; };
  const one = async (sql: string, value: string) => { await ensure(); const { rows } = await db.query(sql, [value]); return rows[0] ? rowFrom(rows[0]) : null; };
  return {
    ensureSchema: ensure,
    byAddress: (address) => one('SELECT * FROM arcto_onair WHERE address = $1', address),
    byToken: (token) => one('SELECT * FROM arcto_onair WHERE token = $1', token),
    byJoin: (joinId) => one('SELECT * FROM arcto_onair WHERE join_id = $1', joinId),
    async save(row) {
      await ensure();
      await db.query(`INSERT INTO arcto_onair (address, token, join_id, is_on, delay_s, show_usd, theme, corner, layout, invite, created_at, updated_at, wallet)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,to_timestamp($11 / 1000.0),to_timestamp($12 / 1000.0),$13)
        ON CONFLICT (address) DO UPDATE SET token=$2, join_id=$3, is_on=$4, delay_s=$5, show_usd=$6, theme=$7, corner=$8, layout=$9, invite=$10, updated_at=to_timestamp($12 / 1000.0), wallet=$13`,
      [row.address, row.token, row.joinId, row.on, row.style.delaySeconds, row.style.showUsd, row.style.theme, row.style.corner, row.style.layout, row.invite, row.createdAt, row.updatedAt, row.wallet ?? null]);
    },
  };
}

export function memoryOnairStore() {
  const rows = new Map<string, OnairRow>();
  const find = (pick: (row: OnairRow) => boolean) => { for (const row of rows.values()) if (pick(row)) return structuredClone(row); return null; };
  const store: OnairStore & { rows: typeof rows } = {
    rows,
    async ensureSchema() {},
    async byAddress(address) { const row = rows.get(address); return row ? structuredClone(row) : null; },
    async byToken(token) { return find((row) => row.token === token); },
    async byJoin(joinId) { return find((row) => row.joinId === joinId); },
    async save(row) { rows.set(row.address, structuredClone(row)); },
  };
  return store;
}

/* ---------- Dependencies ---------- */

export type OnairDeps = {
  store: OnairStore;
  network: Network;
  now: () => number;
  /** The app's open share rows (never 'other'; phase 1: several products may hold one coin). */
  rows: (address: string, network: Network) => Promise<ShareRow[]>;
  /** (optional) The account's share sizes from its last fills read (no Hyperliquid read); null = none known. */
  shares?: (address: string, network: Network) => Promise<CachedShare[] | null>;
  /** clearinghouseState for these dexes; null = refused (budget, backoff) or failed. */
  positions: (address: string, network: Network, dexes: readonly string[]) => Promise<HeldPosition[] | null>;
  /** allMids for one dex; null = refused or failed. */
  mids: (network: Network, dex: string) => Promise<Map<string, number> | null>;
  kv: { get<T>(key: string): Promise<T | null>; set(key: string, value: unknown, ttlSeconds: number): Promise<void> };
  /** A cross-instance lock (true = this call holds it). */
  lock: (key: string, seconds: number) => Promise<boolean>;
  /** Public names: only accounts whose public profile is on. */
  names: (address: string) => Promise<string | null>;
  random: (bytes: number) => string;
};

const dexOf = (coin: string) => (coin.includes(':') ? coin.slice(0, coin.indexOf(':')) : '');
/** A share row: `groupId` names the share; `coinRows` counts every open row on its coin ("other" included). */
export type ShareRow = AppRow & { groupId?: string; coinRows?: number };

/**
 * Pure: one call per share row (phase 1 shares). Each share shows its own size and entry when the share sizes are
 * known and add up to the position (shareSlice), else an even split of the coin's position; a row that holds nothing
 * (a claim that never filled) shows nothing.
 */
export function shareCalls(rows: readonly ShareRow[], positions: readonly HeldPosition[], mids: ReadonlyMap<string, number> | null, shares: readonly CachedShare[] | null): SnapCall[] {
  const held = new Map(positions.map((position) => [position.coin, position]));
  return rows.flatMap((row) => {
    const position = held.get(row.coin);
    if (!position || !position.size) return [];
    const slice = shareSlice(row, position, row.coinRows ?? rows.filter((r) => r.coin === row.coin).length, shares);
    if (!slice) return [];
    // Hyperliquid's unrealised figure is for the whole coin: the share's own from the coin's mark (entry + upnl ÷ size).
    const mark = position.unrealizedPnl != null ? position.entryPx + position.unrealizedPnl / position.size : null;
    const unrealizedPnl = mark != null && Number.isFinite(mark) ? slice.size * (mark - slice.entryPx) : null;
    return buildCalls([row], [{ ...position, size: slice.size, entryPx: slice.entryPx, unrealizedPnl }], mids);
  }).sort((a, b) => b.openedAt - a.openedAt);
}

async function hlBudget(address: string) {
  if (await inBackoff().catch(() => false)) return false;
  if (await sharedRateLimit('onair-pos', address, 6, 60).catch(() => 0)) return false;
  return !(await sharedRateLimit('onair-hl', 'all', 150, 60).catch(() => 0));
}

const liveDeps = (): Omit<OnairDeps, 'store'> => ({
  network: hlNetwork().name,
  now: Date.now,
  async rows(address, network) {
    const store = pgModePositionsStore();
    if (!store) return [];
    const open = await store.open(address, network);
    return open.filter((row) => row.mode !== 'other').map((row) => ({
      coin: row.coin, mode: row.mode as AppRow['mode'], openedAt: row.openedAt, ...(row.groupId ? { groupId: row.groupId } : {}),
      coinRows: open.filter((other) => other.coin === row.coin).length,
    }));
  },
  shares: (address, network) => cachedShares(address, network),
  async positions(address, network, dexes) {
    if (!(await hlBudget(address))) return null;
    try {
      const states = await Promise.all(dexes.map((dex) => hlInfo<unknown>(network, dex ? { type: 'clearinghouseState', user: address, dex } : { type: 'clearinghouseState', user: address })));
      return positionsFromStates(states);
    } catch { return null; }
  },
  async mids(network, dex) {
    const key = `onair:mids:${network}:${dex || 'main'}`;
    const hit = await cacheGet<Record<string, string>>(key).catch(() => null);
    const raw = hit ?? await (async () => {
      if (await inBackoff().catch(() => false)) return null;
      if (await sharedRateLimit('onair-hl', 'all', 150, 60).catch(() => 0)) return null;
      try {
        const answer = await hlInfo<Record<string, string>>(network, dex ? { type: 'allMids', dex } : { type: 'allMids' });
        await cacheSet(key, answer, MIDS_TTL_S).catch(() => undefined);
        return answer;
      } catch { return null; }
    })();
    if (!raw || typeof raw !== 'object') return null;
    const out = new Map<string, number>();
    for (const [coin, px] of Object.entries(raw)) { const n = Number(px); if (Number.isFinite(n) && n > 0) out.set(coin, n); }
    return out;
  },
  kv: { get: (key) => cacheGet(key), set: (key, value, ttl) => cacheSet(key, value, ttl).then(() => undefined) },
  lock: (key, seconds) => tryLock(key, seconds).then(Boolean).catch(() => false),
  names: async (address) => (await publicProfiles([address]).catch(() => new Map())).get(address)?.name ?? null,
  random: (bytes) => randomBytes(bytes).toString('base64url'),
});

let override: Partial<OnairDeps> | null = null;
let pg: { db: Pool; deps: OnairDeps } | null = null;
export function setOnairDepsForTests(deps: Partial<OnairDeps> | null) { override = deps; lastTick.clear(); inflight.clear(); }

export function onairDeps(): OnairDeps | null {
  if (override?.store) return { ...liveDeps(), ...override } as OnairDeps;
  const db = database();
  if (!db) return null;
  if (!pg || pg.db !== db) pg = { db, deps: { store: pgOnairStore(db), ...liveDeps() } };
  return override ? { ...pg.deps, ...override } : pg.deps;
}

/* ---------- Ticks ---------- */

const lastTick = new Map<string, number>();
const inflight = new Map<string, Promise<void>>();
const historyKey = (network: string, address: string) => `onair:hist:${network}:${address}`;
const posKey = (network: string, address: string) => `onair:pos:${network}:${address}`;
type PosCache = { rowsKey: string; at: number; positions: HeldPosition[] };

async function tickOnce(address: string, deps: OnairDeps) {
  const now = deps.now();
  if (!(await deps.lock(`onair-tick:${deps.network}:${address}`, 4))) return;
  const rows = await deps.rows(address, deps.network);
  const history = (await deps.kv.get<Snapshot[]>(historyKey(deps.network, address)).catch(() => null)) ?? [];
  let calls: SnapCall[] | null = [];
  if (rows.length) {
    const rowsKey = rows.map((r) => `${r.coin}:${r.mode}:${r.openedAt}`).sort().join(',');
    const cache = await deps.kv.get<PosCache>(posKey(deps.network, address)).catch(() => null);
    let positions = cache && cache.rowsKey === rowsKey && now - cache.at < POSITIONS_MAX_AGE_MS ? cache.positions : null;
    if (!positions) {
      const dexes = [...new Set(rows.map((r) => dexOf(r.coin)))].sort();
      positions = await deps.positions(address, deps.network, dexes);
      if (positions) await deps.kv.set(posKey(deps.network, address), { rowsKey, at: now, positions } satisfies PosCache, 60).catch(() => undefined);
    }
    if (!positions) calls = null; // refused, nothing to go on: keep the last snapshot
    else {
      const mids = new Map<string, number>();
      for (const dex of [...new Set(rows.map((r) => dexOf(r.coin)))]) {
        const found = await deps.mids(deps.network, dex);
        if (found) for (const [coin, px] of found) mids.set(coin, px);
      }
      const known = deps.shares ? await deps.shares(address, deps.network).catch(() => null) : null;
      calls = shareCalls(rows, positions, mids.size ? mids : null, known);
    }
  }
  if (calls === null) return;
  const next = trimHistory([...history, { at: now, calls }], now, HISTORY_KEEP_MS);
  await deps.kv.set(historyKey(deps.network, address), next, HISTORY_TTL_S).catch(() => undefined);
}

/** One tick for this streamer unless one ran in the last 5 s (this instance) or another instance holds the lock. */
export async function tickStreamer(rawAddress: string, deps: OnairDeps): Promise<void> {
  const address = rawAddress.toLowerCase();
  const running = inflight.get(address);
  if (running) return running;
  if (deps.now() - (lastTick.get(address) ?? 0) < TICK_MS) return;
  lastTick.set(address, deps.now());
  const work = tickOnce(address, deps).catch((error) => {
    console.error('[onair] tick failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
  }).finally(() => inflight.delete(address));
  inflight.set(address, work);
  return work;
}

async function historyOf(address: string, deps: OnairDeps) {
  return (await deps.kv.get<Snapshot[]>(historyKey(deps.network, address)).catch(() => null)) ?? [];
}

/* ---------- QR ---------- */

const qrMemo = new Map<string, { size: number; path: string }>();
export function qrPath(url: string): { size: number; path: string } {
  const hit = qrMemo.get(url);
  if (hit) return hit;
  const code = QRCode.create(url, { errorCorrectionLevel: 'M' });
  const { size, data } = code.modules;
  let path = '';
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) if (data[y * size + x]) path += `M${x} ${y}h1v1h-1z`;
  const out = { size, path };
  if (qrMemo.size > 500) qrMemo.clear();
  qrMemo.set(url, out);
  return out;
}

/* ---------- Views ---------- */

export const overlayPath = (token: string) => `/og/onair/${token}`;
export const joinUrlPath = (joinId: string) => `/og/onair/j/${joinId}`;

/** The public overlay view for a token, or null (unknown token → 404). Ticks first (bounded to once per 5 s). */
export async function publicOverlay(token: string, origin: string, deps: OnairDeps): Promise<OverlayView | null> {
  if (!isToken(token)) return null;
  await deps.store.ensureSchema();
  const row = await deps.store.byToken(token);
  if (!row) return null;
  if (!row.on) return { on: false, network: deps.network, name: null, style: row.style, asOf: null, waiting: false, stale: false, calls: [], join: null };
  await tickStreamer(callsOf(row), deps);
  const now = deps.now();
  const snapshot = delayedSnapshot(await historyOf(callsOf(row), deps), now, row.style.delaySeconds);
  const calls = publicCalls(snapshot, row.style.showUsd);
  const url = `${origin}${joinUrlPath(row.joinId)}`;
  return {
    on: true, network: deps.network, name: await deps.names(row.address).catch(() => null), style: row.style,
    asOf: snapshot?.at ?? null, waiting: !snapshot, stale: Boolean(snapshot && now - snapshot.at > row.style.delaySeconds * 1000 + STALE_AFTER_MS),
    calls, join: { url, short: shortLinkText(url), label: joinLabel(calls.length > 0), qr: qrPath(url) },
  };
}

/** Where a viewer's join link goes: the delayed featured call on Calls (with the invite), else Calls, else the hub. */
export async function joinTarget(joinId: string, deps: OnairDeps): Promise<string> {
  if (!isJoinId(joinId)) return '/';
  await deps.store.ensureSchema();
  const row = await deps.store.byJoin(joinId);
  if (!row || !row.on) return '/';
  const snapshot = delayedSnapshot(await historyOf(callsOf(row), deps), deps.now(), row.style.delaySeconds);
  return joinPath(snapshot?.calls[0] ?? null, row.invite);
}

export type OnairSettings = {
  on: boolean; style: OnairStyle; overlayUrl: string | null; joinUrl: string | null; hasInvite: boolean;
  /** What the overlay shows now (delayed, public). */
  view: OverlayView | null;
  /** The streamer's own live calls (no delay, dollars included). */
  live: SnapCall[];
};

export async function onairSettings(rawAddress: string, origin: string, deps: OnairDeps): Promise<OnairSettings> {
  const address = rawAddress.toLowerCase();
  await deps.store.ensureSchema();
  const row = await deps.store.byAddress(address);
  if (!row) return { on: false, style: DEFAULT_STYLE, overlayUrl: null, joinUrl: null, hasInvite: false, view: null, live: [] };
  const view = await publicOverlay(row.token, origin, deps);
  const history = await historyOf(callsOf(row), deps);
  return {
    on: row.on, style: row.style, overlayUrl: `${origin}${overlayPath(row.token)}`, joinUrl: `${origin}${joinUrlPath(row.joinId)}`, hasInvite: Boolean(row.invite),
    view, live: row.on ? history.at(-1)?.calls ?? [] : [],
  };
}

export class OnairError extends Error { constructor(message: string, readonly status = 400) { super(message); } }

/** Validates a style patch: every given field must be valid. */
export function styleFromBody(current: OnairStyle, body: Record<string, unknown>): OnairStyle {
  const next = { ...current };
  if ('delaySeconds' in body) { if (!isDelay(body.delaySeconds)) throw new OnairError('Pick a delay.'); next.delaySeconds = body.delaySeconds; }
  if ('showUsd' in body) { if (typeof body.showUsd !== 'boolean') throw new OnairError('Invalid request.'); next.showUsd = body.showUsd; }
  if ('theme' in body) { if (!isTheme(body.theme)) throw new OnairError('Pick a look.'); next.theme = body.theme; }
  if ('corner' in body) { if (!isCorner(body.corner)) throw new OnairError('Pick a corner.'); next.corner = body.corner; }
  if ('layout' in body) { if (!isLayout(body.layout)) throw new OnairError('Pick a size.'); next.layout = body.layout; }
  return next;
}

export type OnairAction = 'on' | 'off' | 'rotate' | 'style';
export const isOnairAction = (v: unknown): v is OnairAction => v === 'on' || v === 'off' || v === 'rotate' || v === 'style';

/**
 * Applies an owner action. `invite`: the streamer's invite code (only codes, set on "on"). `wallet` (phase 6a): the
 * session's wallet; going on air streams its calls (the account's own address or null = the main wallet).
 */
export async function onairAction(rawAddress: string, action: OnairAction, body: Record<string, unknown>, invite: string | null, deps: OnairDeps, wallet?: string | null): Promise<void> {
  const address = rawAddress.toLowerCase();
  await deps.store.ensureSchema();
  const now = deps.now();
  const current = await deps.store.byAddress(address);
  const fresh = () => ({ token: deps.random(24), joinId: deps.random(6) });
  const row: OnairRow = current ?? { address, ...fresh(), on: false, style: DEFAULT_STYLE, invite: null, createdAt: now, updatedAt: now };
  if (action === 'on') { row.on = true; row.wallet = wallet && wallet.toLowerCase() !== address ? wallet.toLowerCase() : null; if (invite) row.invite = invite; if ('style' in body && body.style && typeof body.style === 'object') row.style = styleFromBody(row.style, body.style as Record<string, unknown>); }
  else if (action === 'off') { if (!current) return; row.on = false; }
  else if (action === 'rotate') { if (!current) throw new OnairError('Go live first.'); Object.assign(row, fresh()); }
  else { row.style = styleFromBody(row.style, (body.style && typeof body.style === 'object' ? body.style : body) as Record<string, unknown>); }
  row.updatedAt = now;
  await deps.store.save(row);
}
