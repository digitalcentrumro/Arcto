import { publishAccount } from './live-events';
import type { Pool } from 'pg';
import { database } from './db';
import { sharedBudget, sharedRateLimit } from './redis';
import { isDraining } from './shutdown';
import { hlNetwork, type HlNetworkName } from '../lib/markets/network';
import { modeOfCloid } from '../lib/markets/engine/tags';

/**
 * F7 fills + funding archive (Markets plan §4.1 Tax pack / Logbook, §5 P0b, §6.8).
 *
 * Hyperliquid serves only a user's newest 10,000 fills (userFillsByTime: at most 2,000 per answer), so from P0b we keep
 * our own copy per address: every fill (arcto_fill_archive) and every hourly funding payment (arcto_funding_archive). The
 * Tax pack, Logbook, Showdown and Climb read this archive, never per-user polling.
 *
 * - `archiveAddress(address)`: incremental pull since the last synced time, paging forward (fills come oldest first, the
 *   SDK's `reversed` flag being off), idempotent (unique keys + ON CONFLICT DO NOTHING), resumable (a stopped pull
 *   continues from the last full page next time).
 * - `archiveDue()`: the job's tick. Walks addresses seen in perps sessions (arcto_accounts model 'perps-v1', addresses in
 *   arcto_mode_positions when that table exists, and any address already archived), each at most once an hour.
 * - `completeness(address)`: which period the archive holds completely, for the statement's "complete from … to …" line.
 *
 * Network: rows carry `network` ('mainnet' | 'testnet', the F11 switch), so a testnet build never mixes its fills into
 * the mainnet archive.
 *
 * Weight budget (Hyperliquid: 1,200 REST weight a minute per IP, shared with every other server job, plan §6.4):
 * userFillsByTime and userFunding cost 20 + 1 per 20 items returned (Hyperliquid docs; the facts spike re-checks). The
 * archive gets ARCHIVE_UNITS_PER_MIN units of 20 weight = 240 weight a minute, a fifth of the IP's 1,200, through
 * sharedBudget (every instance together, Redis; 10 s slices of 2 units). Each call takes 1 unit before it is sent and is
 * charged its extra units after the answer (a full 2,000-fill page = 1 + 100/20 = 6 units), so a backfill of a busy
 * account slows itself down instead of overrunning. The job waits out short refusals within its tick (4 min of every
 * 5); "sync now" waits up to 12 s; a pull that still cannot go on stops and the next tick resumes it.
 * Steady state: an address that traded nothing costs 2 calls (≈ 40 weight) an hour, so one IP keeps ≈ 300 active
 * addresses current per hour inside this budget; more needs a bigger share or the F2 worker's own IPs.
 */

export const FILLS_PAGE = 2_000;
export const FUNDING_PAGE = 500;
/** Hyperliquid keeps a user's newest 10,000 fills; a backfill that reaches this many may have lost older ones. */
export const HL_FILL_HISTORY_CAP = 10_000;
/** Units of 20 weight per minute for the archive (240 weight/min, all instances). */
export const ARCHIVE_UNITS_PER_MIN = 12;
const WEIGHT_UNIT = 20;
/** Re-read this far behind the last synced time (late-indexed fills; duplicates are ignored). */
export const OVERLAP_MS = 60_000;
/** Each address is pulled at most once an hour by the job. */
export const ARCHIVE_EVERY_MS = 60 * 60_000;
const DEFAULT_MAX_PAGES = 8;
const DEFAULT_TICK_MS = 4 * 60_000;

/* ---------- Hyperliquid answers → rows ---------- */

export type ArchivedFill = {
  tid: string; coin: string; px: string; sz: string;
  /** 'B' buy, 'A' sell (Hyperliquid's own letters). */
  side: 'A' | 'B';
  time: number; fee: string; feeToken: string | null; builderFee: string | null; closedPnl: string;
  cloid: string | null; mode: string | null; dir: string | null; hash: string | null; oid: string | null;
  liquidation: boolean; startPosition: string | null; crossed: boolean | null;
};

export type ArchivedFunding = { coin: string; time: number; usdc: string; szi: string; rate: string; nSamples: number | null; hash: string | null };

const num = (value: unknown): string | null => {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  return text && Number.isFinite(Number(text)) ? text : null;
};
const str = (value: unknown) => (typeof value === 'string' && value ? value : null);
const intText = (value: unknown) => {
  const text = typeof value === 'number' ? (Number.isSafeInteger(value) ? String(value) : null) : typeof value === 'string' ? value : null;
  return text && /^\d{1,20}$/.test(text) ? text : null;
};

/** Maps a cloid to the mode that placed it (F3 tags). Unknown or no cloid → null ("other"). */
export type ModeOf = (cloid: string | null, address?: string) => string | null;
export const noModes: ModeOf = () => null;

/** Pure: userFillsByTime answer → rows (broken entries skipped), oldest first. */
export function parseFills(raw: unknown, modeOf: ModeOf = noModes, address?: string): ArchivedFill[] {
  if (!Array.isArray(raw)) return [];
  const rows: ArchivedFill[] = [];
  for (const item of raw as Record<string, unknown>[]) {
    if (!item || typeof item !== 'object') continue;
    const tid = intText(item.tid);
    const time = Number(item.time);
    const px = num(item.px); const sz = num(item.sz); const fee = num(item.fee);
    const side = item.side === 'A' || item.side === 'B' ? item.side : null;
    const coin = str(item.coin);
    if (!tid || !coin || !side || !px || !sz || fee === null || !Number.isSafeInteger(time) || time <= 0) continue;
    const cloid = typeof item.cloid === 'string' && /^0x[0-9a-fA-F]{32}$/.test(item.cloid) ? item.cloid.toLowerCase() : null;
    rows.push({
      tid, coin, px, sz, side, time, fee,
      feeToken: str(item.feeToken), builderFee: num(item.builderFee), closedPnl: num(item.closedPnl) ?? '0',
      cloid, mode: modeOf(cloid, address), dir: str(item.dir), hash: str(item.hash), oid: intText(item.oid),
      liquidation: Boolean(item.liquidation), startPosition: num(item.startPosition),
      crossed: typeof item.crossed === 'boolean' ? item.crossed : null,
    });
  }
  return rows.sort((a, b) => a.time - b.time);
}

/** Pure: userFunding answer → rows (only `delta.type === 'funding'`), oldest first. */
export function parseFunding(raw: unknown): ArchivedFunding[] {
  if (!Array.isArray(raw)) return [];
  const rows: ArchivedFunding[] = [];
  for (const item of raw as Record<string, unknown>[]) {
    const delta = item && typeof item === 'object' ? item.delta as Record<string, unknown> | undefined : undefined;
    if (!delta || delta.type !== 'funding') continue;
    const time = Number(item.time);
    const coin = str(delta.coin); const usdc = num(delta.usdc); const szi = num(delta.szi); const rate = num(delta.fundingRate);
    if (!coin || usdc === null || szi === null || rate === null || !Number.isSafeInteger(time) || time <= 0) continue;
    rows.push({ coin, time, usdc, szi, rate, nSamples: typeof delta.nSamples === 'number' ? delta.nSamples : null, hash: str(item.hash) });
  }
  return rows.sort((a, b) => a.time - b.time);
}

/** Hyperliquid weight units (of 20) for an answer with `items` entries: base 20 + 1 per 20 items, rounded up. */
export const weightUnits = (items: number) => 1 + Math.ceil(Math.ceil(Math.max(0, items) / 20) / WEIGHT_UNIT);

/* ---------- Storage ---------- */

export type ArchiveState = {
  network: HlNetworkName; address: string;
  /** Everything before this time (ms) is archived; 0 = never pulled. */
  fillsSyncedTo: number; fundingSyncedTo: number;
  /** The first pull from the beginning has reached the present. */
  fillsBackfillDone: boolean; fundingBackfillDone: boolean;
  /** Fills seen during the first pull (≥ 10,000 → older fills may have been gone already). */
  backfillFillCount: number;
  lastRunAt: number | null; lastError: string | null;
};

export type ArchiveSummary = {
  fills: number; firstFillAt: number | null; lastFillAt: number | null;
  /** Fees paid in USDC (perps; spot buys pay their fee in the bought token and are not in this sum). */
  feesUsd: number; builderFeesUsd: number; closedPnlUsd: number;
  fundingPayments: number; fundingUsd: number; firstFundingAt: number | null; lastFundingAt: number | null;
};

export interface ArchiveStore {
  ensureSchema(): Promise<void>;
  state(network: HlNetworkName, address: string): Promise<ArchiveState | null>;
  saveState(state: ArchiveState): Promise<void>;
  /** Inserts new fills (existing (network, address, tid) ignored); returns how many were new. */
  insertFills(network: HlNetworkName, address: string, rows: ArchivedFill[]): Promise<number>;
  /** Inserts new funding rows (existing (network, address, coin, time) ignored); returns how many were new. */
  insertFunding(network: HlNetworkName, address: string, rows: ArchivedFunding[]): Promise<number>;
  summary(network: HlNetworkName, address: string): Promise<ArchiveSummary>;
  /** Addresses seen in perps sessions whose last pull is older than `before` (never pulled first). */
  dueAddresses(network: HlNetworkName, before: number, limit: number): Promise<string[]>;
}

export const ARCHIVE_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS arcto_fill_archive (
    id bigserial PRIMARY KEY, network text NOT NULL DEFAULT 'mainnet', address text NOT NULL, tid bigint NOT NULL,
    coin text NOT NULL, px numeric NOT NULL, sz numeric NOT NULL, side text NOT NULL, time bigint NOT NULL,
    fee numeric NOT NULL, fee_token text, builder_fee numeric, closed_pnl numeric NOT NULL DEFAULT 0,
    cloid text, mode text, dir text, hash text, oid bigint, liquidation boolean NOT NULL DEFAULT false,
    start_position numeric, crossed boolean, archived_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (network, address, tid)
  );
  CREATE INDEX IF NOT EXISTS arcto_fill_archive_address_time_idx ON arcto_fill_archive (network, address, time);
  CREATE INDEX IF NOT EXISTS arcto_fill_archive_cloid_idx ON arcto_fill_archive (network, address, cloid) WHERE cloid IS NOT NULL;
  CREATE TABLE IF NOT EXISTS arcto_funding_archive (
    id bigserial PRIMARY KEY, network text NOT NULL DEFAULT 'mainnet', address text NOT NULL, coin text NOT NULL,
    time bigint NOT NULL, usdc numeric NOT NULL, szi numeric NOT NULL, rate numeric NOT NULL, n_samples integer, hash text,
    archived_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (network, address, coin, time)
  );
  CREATE INDEX IF NOT EXISTS arcto_funding_archive_address_time_idx ON arcto_funding_archive (network, address, time);
  CREATE TABLE IF NOT EXISTS arcto_archive_state (
    network text NOT NULL, address text NOT NULL,
    fills_synced_to bigint NOT NULL DEFAULT 0, funding_synced_to bigint NOT NULL DEFAULT 0,
    fills_backfill_done boolean NOT NULL DEFAULT false, funding_backfill_done boolean NOT NULL DEFAULT false,
    backfill_fill_count integer NOT NULL DEFAULT 0, last_run_at timestamptz, last_error text,
    PRIMARY KEY (network, address)
  );
  CREATE INDEX IF NOT EXISTS arcto_archive_state_due_idx ON arcto_archive_state (network, last_run_at);`;

type Queryable = Pick<Pool, 'query'>;

/** The Postgres store (additive schema, created on first use, here and not in db.ts). */
export function pgArchiveStore(db: Queryable): ArchiveStore {
  let ready: Promise<void> | null = null;
  const n = (value: unknown) => Number(value ?? 0) || 0;
  const t = (value: unknown) => (value === null || value === undefined ? null : Number(value));
  return {
    ensureSchema() {
      ready ??= db.query(ARCHIVE_SCHEMA_SQL).then(() => undefined).catch((error) => { ready = null; throw error; });
      return ready;
    },
    async state(network, address) {
      const { rows } = await db.query(`SELECT fills_synced_to, funding_synced_to, fills_backfill_done, funding_backfill_done, backfill_fill_count,
        (extract(epoch from last_run_at) * 1000)::bigint AS last_run_ms, last_error FROM arcto_archive_state WHERE network=$1 AND address=$2`, [network, address]);
      const row = rows[0];
      if (!row) return null;
      return {
        network, address, fillsSyncedTo: n(row.fills_synced_to), fundingSyncedTo: n(row.funding_synced_to),
        fillsBackfillDone: Boolean(row.fills_backfill_done), fundingBackfillDone: Boolean(row.funding_backfill_done),
        backfillFillCount: n(row.backfill_fill_count), lastRunAt: t(row.last_run_ms), lastError: row.last_error ?? null,
      };
    },
    async saveState(state) {
      await db.query(`INSERT INTO arcto_archive_state (network, address, fills_synced_to, funding_synced_to, fills_backfill_done, funding_backfill_done,
          backfill_fill_count, last_run_at, last_error)
        VALUES ($1,$2,$3,$4,$5,$6,$7, CASE WHEN $8::bigint IS NULL THEN NULL ELSE to_timestamp($8::bigint / 1000.0) END, $9)
        ON CONFLICT (network, address) DO UPDATE SET fills_synced_to=EXCLUDED.fills_synced_to, funding_synced_to=EXCLUDED.funding_synced_to,
          fills_backfill_done=EXCLUDED.fills_backfill_done, funding_backfill_done=EXCLUDED.funding_backfill_done,
          backfill_fill_count=EXCLUDED.backfill_fill_count, last_run_at=EXCLUDED.last_run_at, last_error=EXCLUDED.last_error`,
      [state.network, state.address, state.fillsSyncedTo, state.fundingSyncedTo, state.fillsBackfillDone, state.fundingBackfillDone,
        state.backfillFillCount, state.lastRunAt, state.lastError]);
    },
    async insertFills(network, address, rows) {
      if (!rows.length) return 0;
      const col = <K extends keyof ArchivedFill>(key: K) => rows.map((row) => row[key]);
      const result = await db.query(`INSERT INTO arcto_fill_archive (network, address, tid, coin, px, sz, side, time, fee, fee_token, builder_fee,
          closed_pnl, cloid, mode, dir, hash, oid, liquidation, start_position, crossed)
        SELECT $1, $2, u.* FROM unnest($3::bigint[], $4::text[], $5::numeric[], $6::numeric[], $7::text[], $8::bigint[], $9::numeric[], $10::text[],
          $11::numeric[], $12::numeric[], $13::text[], $14::text[], $15::text[], $16::text[], $17::bigint[], $18::boolean[], $19::numeric[], $20::boolean[]) AS u
        ON CONFLICT (network, address, tid) DO NOTHING`,
      [network, address, col('tid'), col('coin'), col('px'), col('sz'), col('side'), col('time'), col('fee'), col('feeToken'), col('builderFee'),
        col('closedPnl'), col('cloid'), col('mode'), col('dir'), col('hash'), col('oid'), col('liquidation'), col('startPosition'), col('crossed')]);
      return result.rowCount ?? 0;
    },
    async insertFunding(network, address, rows) {
      if (!rows.length) return 0;
      const col = <K extends keyof ArchivedFunding>(key: K) => rows.map((row) => row[key]);
      const result = await db.query(`INSERT INTO arcto_funding_archive (network, address, coin, time, usdc, szi, rate, n_samples, hash)
        SELECT $1, $2, u.* FROM unnest($3::text[], $4::bigint[], $5::numeric[], $6::numeric[], $7::numeric[], $8::integer[], $9::text[]) AS u
        ON CONFLICT (network, address, coin, time) DO NOTHING`,
      [network, address, col('coin'), col('time'), col('usdc'), col('szi'), col('rate'), col('nSamples'), col('hash')]);
      return result.rowCount ?? 0;
    },
    async summary(network, address) {
      const [fills, funding] = await Promise.all([
        db.query(`SELECT count(*) AS n, min(time) AS first, max(time) AS last,
            coalesce(sum(fee) FILTER (WHERE fee_token IS NULL OR fee_token = 'USDC'), 0) AS fees,
            coalesce(sum(builder_fee), 0) AS builder_fees, coalesce(sum(closed_pnl), 0) AS pnl
          FROM arcto_fill_archive WHERE network=$1 AND address=$2`, [network, address]),
        db.query(`SELECT count(*) AS n, min(time) AS first, max(time) AS last, coalesce(sum(usdc), 0) AS usdc
          FROM arcto_funding_archive WHERE network=$1 AND address=$2`, [network, address]),
      ]);
      const f = fills.rows[0] ?? {}; const g = funding.rows[0] ?? {};
      return {
        fills: n(f.n), firstFillAt: t(f.first), lastFillAt: t(f.last), feesUsd: n(f.fees), builderFeesUsd: n(f.builder_fees), closedPnlUsd: n(f.pnl),
        fundingPayments: n(g.n), fundingUsd: n(g.usdc), firstFundingAt: t(g.first), lastFundingAt: t(g.last),
      };
    },
    async dueAddresses(network, before, limit) {
      // Sources that may not exist yet in a fresh database are only read when they do.
      const { rows: tables } = await db.query(`SELECT to_regclass('arcto_accounts') IS NOT NULL AS accounts,
          to_regclass('arcto_account_wallets') IS NOT NULL AS wallets,
          (SELECT count(*) FROM information_schema.columns WHERE table_name='arcto_mode_positions' AND column_name='address') > 0 AS positions`);
      const sources = ['SELECT address FROM arcto_archive_state WHERE network=$1'];
      if (tables[0]?.accounts) sources.push(`SELECT lower(address) FROM arcto_accounts WHERE model='perps-v1' AND namespace='eip155'`);
      // Phase 6a: every registered wallet of an account is archived too (each is its own Hyperliquid account).
      if (tables[0]?.wallets) sources.push('SELECT lower(wallet_address) FROM arcto_account_wallets');
      if (tables[0]?.positions) sources.push('SELECT DISTINCT lower(address) FROM arcto_mode_positions');
      const { rows } = await db.query(`WITH seen(address) AS (${sources.join(' UNION ')})
        SELECT s.address FROM seen s LEFT JOIN arcto_archive_state st ON st.network=$1 AND st.address=s.address
        WHERE s.address ~ '^0x[0-9a-f]{40}$' AND (st.last_run_at IS NULL OR st.last_run_at < to_timestamp($2::bigint / 1000.0))
        ORDER BY st.last_run_at ASC NULLS FIRST, s.address LIMIT $3`, [network, before, limit]);
      return rows.map((row: { address: string }) => String(row.address));
    },
  };
}

/* ---------- Pulling ---------- */

/** Answers one Hyperliquid info request (raw JSON). Injected so tests need no network. */
export type FetchInfo = (body: Record<string, unknown>) => Promise<unknown>;
/**
 * The Hyperliquid weight budget. `gate`: take 1 unit before a call (0 = go, else seconds to wait). `charge`: record the
 * extra units an answer cost (never refuses).
 */
export type ArchiveBudget = { gate(): Promise<number>; charge(units: number): Promise<void> };

export type ArchiveDeps = {
  store: ArchiveStore; fetchInfo: FetchInfo; budget: ArchiveBudget;
  network: HlNetworkName; now: () => number; modeOf: ModeOf;
  /** Waits (the budget's short refusals are waited out when the caller allows it). */
  sleep?: (ms: number) => Promise<void>;
};

/** The shared server-wide budget (all instances, Redis; memory when Redis is down). */
export const sharedArchiveBudget: ArchiveBudget = {
  gate: () => sharedBudget('hl-archive', ARCHIVE_UNITS_PER_MIN, 60).catch(() => 0),
  async charge(units) {
    // Same keys and windows as sharedBudget('hl-archive', …): the minute window and its 10 s slice.
    for (let i = 0; i < units; i += 1) {
      await sharedRateLimit('hl-archive', 'all', ARCHIVE_UNITS_PER_MIN, 60).catch(() => 0);
      await sharedRateLimit('hl-archive-slice', 'all', Math.max(1, Math.floor(ARCHIVE_UNITS_PER_MIN / 6)), 10).catch(() => 0);
    }
  },
};

/** Plain POST to the active network's info endpoint (lib/markets/network.ts), 10 s timeout. */
export const httpFetchInfo: FetchInfo = async (body) => {
  const response = await fetch(hlNetwork().infoUrl, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Hyperliquid info ${String(body.type)} returned ${response.status}`);
  return response.json();
};

/** The mode behind one of our cloids (F3 tags, lib/markets/engine/tags.ts); null for other apps', other accounts' and
 *  untagged orders. The account address is required: without it the check bytes can't be verified, so nothing counts. */
export const modeFromTags: ModeOf = (cloid, address) => (address ? modeOfCloid(cloid, address) : null);
let modeResolver: ModeOf = modeFromTags;
/** Replace the cloid → mode reader (null = back to the F3 tags). */
export function setArchiveModeResolver(resolver: ModeOf | null) { modeResolver = resolver ?? modeFromTags; }

let depsOverride: Partial<ArchiveDeps> | null = null;
/** Tests: replace any dependency (store, fetchInfo, budget, clock, network). */
export function setArchiveDepsForTests(deps: Partial<ArchiveDeps> | null) { depsOverride = deps; }

const defaultSleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

let pgStore: { db: Pool; store: ArchiveStore } | null = null;
/** The live dependencies (one Postgres store per pool, so its schema check runs once), or null without a database. */
export function archiveDeps(): ArchiveDeps | null {
  let store = depsOverride?.store;
  if (!store) {
    const db = database();
    if (!db) return null;
    if (!pgStore || pgStore.db !== db) pgStore = { db, store: pgArchiveStore(db) };
    store = pgStore.store;
  }
  return {
    store,
    fetchInfo: depsOverride?.fetchInfo ?? httpFetchInfo,
    budget: depsOverride?.budget ?? sharedArchiveBudget,
    network: depsOverride?.network ?? hlNetwork().name,
    now: depsOverride?.now ?? Date.now,
    modeOf: depsOverride?.modeOf ?? modeResolver,
    sleep: depsOverride?.sleep ?? defaultSleep,
  };
}

export type ArchiveResult = {
  address: string; network: HlNetworkName;
  newFills: number; newFunding: number; calls: number;
  /** True when both kinds have reached the present. */
  caughtUp: boolean;
  /** Seconds the weight budget asked to wait (the pull stopped early); 0 when it was not refused. */
  waitSeconds: number;
  error?: string;
};

export const isAddress = (value: unknown): value is string => typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value);

const emptyState = (network: HlNetworkName, address: string): ArchiveState => ({
  network, address, fillsSyncedTo: 0, fundingSyncedTo: 0, fillsBackfillDone: false, fundingBackfillDone: false,
  backfillFillCount: 0, lastRunAt: null, lastError: null,
});

/**
 * One address: fills, then funding, each from the last synced time (minus OVERLAP_MS) to now, at most `maxPages` pages
 * each. Stops when the budget refuses or the server is shutting down; what was saved stays saved and the next pull
 * continues from there.
 */
export async function archiveAddress(rawAddress: string, options: {
  maxPages?: number; deps?: ArchiveDeps;
  /** How long in total this pull may wait for the weight budget (its 10 s slices refuse often); 0 = stop at the first refusal. */
  waitUpToMs?: number;
} = {}): Promise<ArchiveResult> {
  if (!isAddress(rawAddress)) throw new Error('Invalid address.');
  const address = rawAddress.toLowerCase();
  const deps = options.deps ?? archiveDeps();
  if (!deps) throw new Error('Database is not configured.');
  const { store, fetchInfo, budget, network, now, modeOf } = deps;
  const maxPages = Math.max(1, Math.floor(options.maxPages ?? DEFAULT_MAX_PAGES));
  await store.ensureSchema();
  const state = (await store.state(network, address)) ?? emptyState(network, address);
  const result: ArchiveResult = { address, network, newFills: 0, newFunding: 0, calls: 0, caughtUp: false, waitSeconds: 0 };
  const end = now();
  let waitLeft = Math.max(0, options.waitUpToMs ?? 0);
  const sleep = deps.sleep ?? defaultSleep;

  /** Pages one kind forward; returns false when it stopped early (budget, shutdown). */
  async function pull<T extends { time: number }>(kind: 'fills' | 'funding'): Promise<boolean> {
    const pageSize = kind === 'fills' ? FILLS_PAGE : FUNDING_PAGE;
    const synced = kind === 'fills' ? state.fillsSyncedTo : state.fundingSyncedTo;
    let start = synced > 0 ? Math.max(0, synced - OVERLAP_MS) : 0;
    for (let page = 0; page < maxPages; page += 1) {
      if (isDraining()) return false;
      let wait = await budget.gate();
      while (wait && wait * 1000 <= waitLeft && !isDraining()) {
        waitLeft -= wait * 1000;
        await sleep(wait * 1000);
        wait = await budget.gate();
      }
      if (wait) { result.waitSeconds = wait; return false; }
      result.calls += 1;
      const raw = await fetchInfo(kind === 'fills'
        ? { type: 'userFillsByTime', user: address, startTime: start, endTime: end, aggregateByTime: false }
        : { type: 'userFunding', user: address, startTime: start, endTime: end });
      const count = Array.isArray(raw) ? raw.length : 0;
      const extra = weightUnits(count) - 1;
      if (extra > 0) await budget.charge(extra);
      const rows = (kind === 'fills' ? parseFills(raw, modeOf, address) : parseFunding(raw)) as unknown as T[];
      if (kind === 'fills') {
        const added = await store.insertFills(network, address, rows as unknown as ArchivedFill[]);
        result.newFills += added;
        // Distinct fills seen by the first pull (page overlaps are not counted twice).
        if (!state.fillsBackfillDone) state.backfillFillCount += added;
      } else {
        result.newFunding += await store.insertFunding(network, address, rows as unknown as ArchivedFunding[]);
      }
      if (count < pageSize) {
        // Reached the present: everything up to `end` is archived.
        if (kind === 'fills') { state.fillsSyncedTo = end; state.fillsBackfillDone = true; }
        else { state.fundingSyncedTo = end; state.fundingBackfillDone = true; }
        return true;
      }
      // A full page (oldest first): everything before its newest time is archived; continue from that time (rows at
      // that exact millisecond may continue on the next page; duplicates are ignored).
      const newest = rows.length ? rows[rows.length - 1].time : start;
      const next = newest > start ? newest : start + 1;
      if (kind === 'fills') state.fillsSyncedTo = next; else state.fundingSyncedTo = next;
      start = next;
      await store.saveState({ ...state });
    }
    return false;
  }

  try {
    const fillsDone = await pull('fills');
    const fundingDone = result.waitSeconds ? false : await pull('funding');
    result.caughtUp = fillsDone && fundingDone;
    state.lastError = null;
  } catch (error) {
    result.error = error instanceof Error ? error.message.slice(0, 200) : 'unknown';
    state.lastError = result.error;
  }
  state.lastRunAt = end;
  await store.saveState({ ...state });
  // New fills archived: an open History page shows them now (live channel).
  if (result.newFills > 0 || result.newFunding > 0) publishAccount(address, 'history');
  return result;
}

/* ---------- Completeness ---------- */

export type Completeness = {
  network: HlNetworkName;
  fills: {
    /** The first pull reached the present. */
    backfilled: boolean;
    /** True when the archive holds every fill since the account's first one (the first pull saw fewer than 10,000). */
    fromAccountStart: boolean;
    /** Oldest archived fill (ms), null when none. */
    from: number | null;
    /** Archived up to (ms), null before the first pull. */
    through: number | null;
  };
  funding: { backfilled: boolean; fromAccountStart: boolean; from: number | null; through: number | null };
  /**
   * The period a statement can call complete: fills and funding both archived. `from` null = since the account's first
   * trade; null period = nothing is complete yet (first pull still running).
   */
  period: { from: number | null; through: number } | null;
};

/** Pure: completeness from the stored state and summary. */
export function completenessOf(network: HlNetworkName, state: ArchiveState | null, summary: Pick<ArchiveSummary, 'firstFillAt' | 'firstFundingAt'>): Completeness {
  const s = state ?? emptyState(network, '');
  // Near the cap counts as reaching it: fills that arrived during the first pull are counted too.
  const fillsFromStart = s.fillsBackfillDone && s.backfillFillCount < HL_FILL_HISTORY_CAP - FILLS_PAGE / 10;
  const fills = { backfilled: s.fillsBackfillDone, fromAccountStart: fillsFromStart, from: summary.firstFillAt, through: s.fillsSyncedTo > 0 ? s.fillsSyncedTo : null };
  // Hyperliquid documents no cap on funding history (the facts spike re-checks); a finished first pull from 0 is complete.
  const funding = { backfilled: s.fundingBackfillDone, fromAccountStart: s.fundingBackfillDone, from: summary.firstFundingAt, through: s.fundingSyncedTo > 0 ? s.fundingSyncedTo : null };
  let period: Completeness['period'] = null;
  if (fills.backfilled && funding.backfilled && fills.through && funding.through) {
    period = { from: fills.fromAccountStart ? null : fills.from, through: Math.min(fills.through, funding.through) };
  }
  return { network, fills, funding, period };
}

/** Which period the archive holds completely for this address. */
export async function completeness(rawAddress: string, deps: ArchiveDeps | null = archiveDeps()): Promise<Completeness> {
  if (!isAddress(rawAddress)) throw new Error('Invalid address.');
  if (!deps) throw new Error('Database is not configured.');
  const address = rawAddress.toLowerCase();
  await deps.store.ensureSchema();
  const [state, summary] = await Promise.all([deps.store.state(deps.network, address), deps.store.summary(deps.network, address)]);
  return completenessOf(deps.network, state, summary);
}

/** Summary + completeness + last pull, for GET /api/markets/archive. */
export async function archiveOverview(rawAddress: string, deps: ArchiveDeps | null = archiveDeps()) {
  if (!isAddress(rawAddress)) throw new Error('Invalid address.');
  if (!deps) throw new Error('Database is not configured.');
  const address = rawAddress.toLowerCase();
  await deps.store.ensureSchema();
  const [state, summary] = await Promise.all([deps.store.state(deps.network, address), deps.store.summary(deps.network, address)]);
  return {
    address, network: deps.network, summary, completeness: completenessOf(deps.network, state, summary),
    lastSyncAt: state?.lastRunAt ?? null, lastError: state?.lastError ? 'The last update did not finish.' : null,
  };
}

/* ---------- The job's tick ---------- */

export type DueResult = { addresses: number; newFills: number; newFunding: number; calls: number; stoppedForBudget: boolean };

/**
 * One tick: the addresses not pulled in the last hour, oldest pull first, until the budget refuses (the rest wait for
 * the next tick).
 */
export async function archiveDue(options: {
  limit?: number; maxPagesPerAddress?: number; deps?: ArchiveDeps;
  /** Wall time the tick may use, waiting out the budget's refusals (default 4 min, under the 5 min tick). */
  tickMs?: number;
} = {}): Promise<DueResult> {
  const deps = options.deps ?? archiveDeps();
  const out: DueResult = { addresses: 0, newFills: 0, newFunding: 0, calls: 0, stoppedForBudget: false };
  if (!deps) return out;
  await deps.store.ensureSchema();
  const due = await deps.store.dueAddresses(deps.network, deps.now() - ARCHIVE_EVERY_MS, Math.max(1, options.limit ?? 60));
  const deadline = Date.now() + Math.max(0, options.tickMs ?? DEFAULT_TICK_MS);
  for (const address of due) {
    if (isDraining() || Date.now() >= deadline) break;
    const result = await archiveAddress(address, { deps, maxPages: options.maxPagesPerAddress ?? DEFAULT_MAX_PAGES, waitUpToMs: Math.max(0, deadline - Date.now()) });
    out.addresses += 1; out.newFills += result.newFills; out.newFunding += result.newFunding; out.calls += result.calls;
    if (result.waitSeconds) { out.stoppedForBudget = true; break; }
  }
  return out;
}
