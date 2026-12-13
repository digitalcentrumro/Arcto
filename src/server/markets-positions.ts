import { publishAccount } from './live-events';
import { database } from './db';
import { cached, cacheGet, cacheSet, sharedRateLimit } from './redis';
import { HL_NETWORKS } from '../lib/markets/network';
import { ROW_GRACE_MS, dexesOnNetwork, fillsWindowStart, legDecision, openingFills, readFillsPaged, reconcile, wrongSideMessage, type HlFill, type HlOpenOrder, type HlPosition } from '../lib/markets/engine/ownership';
import { normalizeGroupId, parseCloid } from '../lib/markets/engine/tags';
import type { ModePosition } from '../lib/markets/engine/types';
import { modeById, type ModeId } from '../lib/markets/registry';
import { rememberLeverage } from './markets-clips';
import { lossLimitBlock, lossLimitRoom, twapRoomMessage } from './safety';

/**
 * Share table (Markets plan §6.3, §8; phase 1 shares, docs/phase1-shares-design.md decision 9): arcto_mode_positions
 * says which SHARES of each coin's position exist — (mode, group) that opened or added to it, claimed it just before
 * sending (claim-first), or wait on it with resting orders — for an address and network, and since when. Several
 * shares may hold one coin (all in the same direction); a share's size is never stored (it comes from the fills,
 * engine/shares.ts). Positions opened outside the app are kept as "other" rows with their opening-fill time.
 * Hyperliquid is the source of truth: rows are written only from Hyperliquid's own data (order status / fills for the
 * session address) or as short-lived claims that reconcile drops after a minute when nothing filled.
 *
 * At most one open row per address + network + coin + mode + group (partial unique index on coalesce(group_id, '')).
 * Claims may say their direction (`side`): it is kept on the row, and a claim against a FRESH row of the other
 * direction on the coin (another tab or product placing right now) is refused under a per-coin lock. Claims with a
 * side are also checked against the coin's Hyperliquid position and waiting opening orders (claimCoins).
 */

export type Network = 'mainnet' | 'testnet';
export type RowSource = 'claim' | 'fill' | 'resting' | 'reconcile';
export type ModeRow = ModePosition & { id: string; network: Network; cloid: string | null; source?: RowSource };

const HIP3_DEXES = () => String(process.env.PUBLIC_HIP3_DEXES || (import.meta.env as Record<string, string | undefined>).PUBLIC_HIP3_DEXES || 'xyz,io')
  .split(',').map((dex) => dex.trim()).filter(Boolean);
export const isNetwork = (value: unknown): value is Network => value === 'mainnet' || value === 'testnet';
const hip3Dex = (coin: string) => (/^[a-z0-9]+:/i.test(coin) ? coin.split(':')[0] : '');
/** Cached positions per address + network (seconds). */
export const POSITIONS_CACHE_SECONDS = 20;
/** Reconciles (Hyperliquid reads) per account per minute (both networks together); past it the last view is served. */
export const RECONCILES_PER_MINUTE = 8;
/** `record` requests per account per minute (the route's limit). */
export const RECORDS_PER_MINUTE = 10;
/**
 * Hyperliquid weight for this file (reconciles — GET, claim and record — and record's own reads), in units of 20 weight
 * like markets-archive.ts: per account and for all accounts together (every instance, Redis). The IP has 1,200 weight a
 * minute shared with every server job; the archive takes 240. Global: at most HL_UNITS_GLOBAL_MIN units in a minute
 * window and HL_UNITS_GLOBAL_HALF_MIN in a 30 s window (no 10 s slices: a burst of closes/claims isn't starved). Any
 * 60 s stretch touches at most three 30 s windows: 3 × 13 = 39 units = 780 weight worst case. Closes never depend on
 * it: the engine goes on without the table for plans with no opening legs.
 *
 * Charges (realistic, from Hyperliquid's weights): clearinghouseState / orderStatus 2 each (one unit covers a
 * reconcile's positions, or record's orderStatus + one dex's positions); frontendOpenOrders 20 (one unit per dex);
 * userFillsByTime 20 per page (one unit taken BEFORE the page) plus 1 per 20 fills returned (charged after the page:
 * ceil(fills / 400) units; a full page of 2,000 = 6 units in all).
 */
export const HL_UNITS_PER_ACCOUNT_MIN = 12;
export const HL_UNITS_GLOBAL_MIN = 30;
export const HL_UNITS_GLOBAL_HALF_MIN = 13;
/** Fills per unit of extra weight (1 weight per 20 fills, 20 weight per unit). */
export const FILLS_PER_UNIT = 400;
/** After Hyperliquid answers 429, no reads from this file for this long (all instances). */
export const HL_BACKOFF_SECONDS = 15;
/** Orders older than this are not recorded (the client records right after sending). */
export const RECORD_MAX_AGE_MS = 10 * 60_000;
/** Most coins one claim request may reserve (a plan has at most 16 legs). */
export const MAX_CLAIMS = 16;
/** Most TWAPs one share row records (a long-held share with many "Over time" adds). */
export const MAX_TWAPS_PER_ROW = 50;
export const COIN_RE = /^(?:[a-z0-9]{1,10}:)?[A-Za-z0-9]{1,20}$/;

/* ---------- Store ---------- */

export type Side = 'up' | 'down';
export type InsertRow = {
  address: string; network: Network; coin: string; mode: ModeId | 'other'; groupId: string | null; cloid: string | null; openedAt: number; source: RowSource;
  /** (optional) The direction the row's orders open: kept on the row; refused against a fresh row of the other side. */
  side?: Side;
  /** (optional, claims) What the user put in (USD) and the leverage the share acts like (a share joining a coin at a
   *  higher leverage gets isolated margin added, decision 6). Display only: never used for orders. On a share that
   *  already has a row (an add) they accumulate (shareInputsAfterAdd); a released add is taken back out. */
  marginUsd?: number;
  leverage?: number;
};
export type InsertResult = {
  result: 'saved' | 'exists' | 'conflict'; ownerMode?: ModeId | 'other'; ownerGroupId?: string | null; ownerSource?: RowSource; ownerOpenedAt?: number;
  /** 'side': a FRESH row (under ROW_GRACE_MS) on the coin opens the other way (`ownerSide`). */
  reason?: 'side'; ownerSide?: Side;
};

export interface ModePositionsStore {
  open(address: string, network: Network): Promise<ModeRow[]>;
  /**
   * One share row (address, network, coin, mode, group). 'saved'; 'exists' (this share already has an open row: a claim
   * becomes a confirmed row); 'conflict' with reason 'side' (the row has a side and a fresh row on the coin opens the
   * other way). Other modes and groups on the coin never conflict.
   */
  insert(row: InsertRow): Promise<InsertResult>;
  close(ids: string[]): Promise<void>;
  /** Closes this address's claim rows with these cloids (never confirmed rows). */
  releaseClaims(address: string, network: Network, cloids: string[]): Promise<number>;
  /**
   * Records a verified Hyperliquid TWAP on the open share row this address claimed with `cloid` (its cloid or its last
   * add's) on `coin`, when the row's side (if any) matches and no other open row of the address + network has the TWAP.
   * A claim row becomes a confirmed one. true = recorded (or already there). Optional: stores without it record nothing.
   */
  recordTwap?(input: { address: string; network: Network; coin: string; cloid: string; side: Side; twapId: number }): Promise<boolean>;
}

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS arcto_mode_positions (
    id bigserial PRIMARY KEY,
    address text NOT NULL,
    network text NOT NULL DEFAULT 'mainnet',
    coin text NOT NULL,
    mode text NOT NULL,
    group_id text,
    cloid text,
    source text NOT NULL DEFAULT 'fill',
    opened_at timestamptz NOT NULL DEFAULT now(),
    closed_at timestamptz
  );
  ALTER TABLE arcto_mode_positions ADD COLUMN IF NOT EXISTS side text;
  ALTER TABLE arcto_mode_positions ADD COLUMN IF NOT EXISTS margin_usd double precision;
  ALTER TABLE arcto_mode_positions ADD COLUMN IF NOT EXISTS leverage double precision;
  ALTER TABLE arcto_mode_positions ADD COLUMN IF NOT EXISTS add_cloid text;
  ALTER TABLE arcto_mode_positions ADD COLUMN IF NOT EXISTS add_margin_usd double precision;
  ALTER TABLE arcto_mode_positions ADD COLUMN IF NOT EXISTS add_leverage double precision;
  ALTER TABLE arcto_mode_positions ADD COLUMN IF NOT EXISTS twap_ids bigint[];
  DROP INDEX IF EXISTS arcto_mode_positions_open_idx;
  CREATE UNIQUE INDEX IF NOT EXISTS arcto_mode_positions_share_idx ON arcto_mode_positions (address, network, coin, mode, (coalesce(group_id, ''))) WHERE closed_at IS NULL;
  CREATE INDEX IF NOT EXISTS arcto_mode_positions_group_idx ON arcto_mode_positions (address, network, group_id);
`;

/** The one-row-per-coin index from before shares (phase 1). An old instance (rolling deploy) may create it again. */
export const OLD_OPEN_INDEX = 'arcto_mode_positions_open_idx';
const DROP_OLD_INDEX_SQL = `DROP INDEX IF EXISTS ${OLD_OPEN_INDEX}`;
/** Pure: a unique violation (23505) on the OLD one-row-per-coin index. */
export function isOldIndexViolation(error: unknown): boolean {
  const e = error as { code?: unknown; constraint?: unknown; message?: unknown } | null;
  if (!e || e.code !== '23505') return false;
  return e.constraint === OLD_OPEN_INDEX || (typeof e.message === 'string' && e.message.includes(OLD_OPEN_INDEX));
}

let schemaReady: Promise<void> | undefined;
/**
 * Creates the table once per process (db.ts is not touched). Phase 1 shares migration, idempotent and in ONE implicit
 * transaction (one multi-statement query): adds the `side` column, the share's own money (`margin_usd`, `leverage`, and
 * the last add `add_cloid` / `add_margin_usd` / `add_leverage` so a released add can be taken back out), drops the old one-row-per-coin index
 * (arcto_mode_positions_open_idx) and creates the one-row-per-share index. Existing rows satisfy it (at most one open row
 * per coin before).
 */
export async function ensureModePositionsSchema() {
  const db = database();
  if (!db) throw new Error('Database is not configured.');
  schemaReady ??= db.query(SCHEMA_SQL).then(() => undefined).catch((error) => { schemaReady = undefined; throw error; });
  return schemaReady;
}

type DbRow = {
  id: string; address: string; network: Network; coin: string; mode: ModeId | 'other'; group_id: string | null; cloid: string | null; source: RowSource; opened_ms: string;
  margin_usd?: number | string | null; leverage?: number | string | null;
  twap_ids?: Array<number | string> | null;
};
const positiveOrNull = (value: unknown) => {
  const number = value == null ? NaN : Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
};
export const fromDb = (row: DbRow): ModeRow => {
  const marginUsd = positiveOrNull(row.margin_usd);
  const leverage = positiveOrNull(row.leverage);
  const twapIds = (row.twap_ids ?? []).map(Number).filter((id) => Number.isSafeInteger(id) && id >= 0);
  return {
    id: String(row.id), address: row.address, network: row.network, coin: row.coin, mode: row.mode, cloid: row.cloid, source: row.source,
    openedAt: Number(row.opened_ms), ...(row.group_id ? { groupId: row.group_id } : {}),
    ...(marginUsd != null ? { marginUsd } : {}), ...(leverage != null ? { leverage } : {}),
    ...(twapIds.length ? { twapIds } : {}),
  };
};

/** Most USD one claim may say it put in, and the leverage range (Hyperliquid's max is 50×; display data only). */
export const MAX_CLAIM_MARGIN_USD = 10_000_000;
export const MAX_CLAIM_LEVERAGE = 100;
/** A claim's own money, cleaned: a positive finite margin and a leverage of 1–100×, each kept only when valid (an invalid
 *  value is dropped, never a reason to refuse the claim: it is display data). */
export function claimMoney(input: { marginUsd?: unknown; leverage?: unknown }): { marginUsd?: number; leverage?: number } {
  const margin = typeof input.marginUsd === 'number' && Number.isFinite(input.marginUsd) && input.marginUsd > 0 && input.marginUsd <= MAX_CLAIM_MARGIN_USD ? input.marginUsd : null;
  const leverage = typeof input.leverage === 'number' && Number.isFinite(input.leverage) && input.leverage >= 1 && input.leverage <= MAX_CLAIM_LEVERAGE ? input.leverage : null;
  return { ...(margin != null ? { marginUsd: Math.round(margin * 100) / 100 } : {}), ...(leverage != null ? { leverage } : {}) };
}

/**
 * Pure: a share's own money after an add (same share, a new claim): margins add up; the leverage is the total size the
 * money controls ÷ the total put in (each part's notional = its margin × its leverage), so one 1× $25 and one 3× $10 give
 * $35 at 55 ÷ 35 ≈ 1.57×. null when either side doesn't know both numbers (an older share stays on the pro-rata view).
 */
export function shareInputsAfterAdd(have: { marginUsd?: number | null; leverage?: number | null }, add: { marginUsd?: number; leverage?: number }): { marginUsd: number; leverage: number } | null {
  if (!(have.marginUsd && have.marginUsd > 0 && have.leverage && have.leverage > 0 && add.marginUsd && add.marginUsd > 0 && add.leverage && add.leverage > 0)) return null;
  const margin = have.marginUsd + add.marginUsd;
  return { marginUsd: Math.round(margin * 100) / 100, leverage: (have.marginUsd * have.leverage + add.marginUsd * add.leverage) / margin };
}

/** Pure: the share's own money with a released add taken back out (the inverse of shareInputsAfterAdd); nulls when
 *  nothing is left. */
export function shareInputsAfterRelease(have: { marginUsd: number; leverage: number }, add: { marginUsd: number; leverage: number }): { marginUsd: number | null; leverage: number | null } {
  const margin = have.marginUsd - add.marginUsd;
  const notional = have.marginUsd * have.leverage - add.marginUsd * add.leverage;
  if (!(margin > 0.005) || !(notional > 0)) return { marginUsd: null, leverage: null };
  return { marginUsd: Math.round(margin * 100) / 100, leverage: notional / margin };
}

export function pgModePositionsStore(): ModePositionsStore | null {
  const db = database();
  if (!db) return null;
  const insertOnce = async (row: InsertRow): Promise<InsertResult> => {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      // One writer per coin at a time (claims of other modes and groups included), so a side check and its insert
      // can't race another tab's claim the other way.
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`arcto_mode_positions|${row.address}|${row.network}|${row.coin}`]);
      if (row.side) {
        const against = await client.query<{ mode: ModeId | 'other'; side: Side }>(`SELECT mode, side FROM arcto_mode_positions
          WHERE address=$1 AND network=$2 AND coin=$3 AND closed_at IS NULL AND side IS NOT NULL AND side <> $4
            AND opened_at > to_timestamp(($5::bigint - ${ROW_GRACE_MS}) / 1000.0)
          ORDER BY opened_at DESC LIMIT 1`, [row.address, row.network, row.coin, row.side, row.openedAt]);
        const fresh = against.rows[0];
        if (fresh) {
          await client.query('COMMIT');
          return { result: 'conflict', reason: 'side', ownerMode: fresh.mode, ownerSide: fresh.side };
        }
      }
      // Two tries: the row that blocked the insert may close in between (then the second insert wins).
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const saved = await client.query(`INSERT INTO arcto_mode_positions (address, network, coin, mode, group_id, cloid, source, opened_at, side, margin_usd, leverage)
          VALUES ($1,$2,$3,$4,$5,$6,$7, to_timestamp($8 / 1000.0), $9, $10::double precision, $11::double precision)
          ON CONFLICT (address, network, coin, mode, (coalesce(group_id, ''))) WHERE closed_at IS NULL DO NOTHING RETURNING id`,
        [row.address, row.network, row.coin, row.mode, row.groupId, row.cloid, row.source, row.openedAt, row.side ?? null, row.marginUsd ?? null, row.leverage ?? null]);
        if (saved.rowCount) { await client.query('COMMIT'); return { result: 'saved' }; }
        const { rows } = await client.query<{ id: string; source: RowSource; group_id: string | null; opened_ms: string }>(`SELECT id::text, source, group_id, (extract(epoch FROM opened_at) * 1000)::bigint::text AS opened_ms
          FROM arcto_mode_positions WHERE address=$1 AND network=$2 AND coin=$3 AND mode=$4 AND coalesce(group_id, '')=coalesce($5, '') AND closed_at IS NULL`,
        [row.address, row.network, row.coin, row.mode, row.groupId]);
        const owner = rows[0];
        if (!owner) continue;
        if (owner.source === 'claim' && row.source !== 'claim') {
          await client.query(`UPDATE arcto_mode_positions SET source=$2, cloid=COALESCE($3, cloid), side=COALESCE(side, $4) WHERE id=$1 AND closed_at IS NULL`, [owner.id, row.source, row.cloid, row.side ?? null]);
        }
        // An add to this share (a new claim with its own money): margins add up, the leverage follows (shareInputsAfterAdd,
        // same formula in SQL). Remembered as the last add so a release (the order never went out) takes it back out.
        // Only when the share already knows both numbers, and never twice for the same cloid.
        if (row.source === 'claim' && row.cloid && row.marginUsd && row.leverage) {
          await client.query(`UPDATE arcto_mode_positions SET
              leverage = (margin_usd * leverage + $2::double precision * $3::double precision) / (margin_usd + $2::double precision),
              margin_usd = round((margin_usd + $2::double precision)::numeric, 2)::double precision,
              add_cloid = $4::text, add_margin_usd = $2::double precision, add_leverage = $3::double precision
            WHERE id=$1 AND closed_at IS NULL AND margin_usd > 0 AND leverage > 0
              AND cloid IS DISTINCT FROM $4::text AND add_cloid IS DISTINCT FROM $4::text`, [owner.id, row.marginUsd, row.leverage, row.cloid]);
        }
        await client.query('COMMIT');
        return { result: 'exists', ownerMode: row.mode, ownerGroupId: owner.group_id, ownerSource: owner.source, ownerOpenedAt: Number(owner.opened_ms) };
      }
      await client.query('COMMIT');
      return { result: 'conflict' };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  };
  return {
    async open(address, network) {
      await ensureModePositionsSchema();
      const { rows } = await db.query<DbRow>(`SELECT id::text, address, network, coin, mode, group_id, cloid, source, (extract(epoch FROM opened_at) * 1000)::bigint::text AS opened_ms, margin_usd, leverage, twap_ids
        FROM arcto_mode_positions WHERE address=$1 AND network=$2 AND closed_at IS NULL ORDER BY opened_at DESC LIMIT 200`, [address, network]);
      return rows.map(fromDb);
    },
    async insert(row) {
      await ensureModePositionsSchema();
      try {
        return await insertOnce(row);
      } catch (error) {
        // Rolling deploy: an old instance restarting re-creates the one-row-per-coin index, which refuses a second share
        // on a coin. Dropped again (idempotent) and the insert tried once more.
        if (!isOldIndexViolation(error)) throw error;
        console.warn('[markets-positions] old one-row-per-coin index found: dropped, insert retried');
        await db.query(DROP_OLD_INDEX_SQL);
        return insertOnce(row);
      }
    },
    async close(ids) {
      if (!ids.length) return;
      await ensureModePositionsSchema();
      await db.query(`UPDATE arcto_mode_positions SET closed_at=now() WHERE id = ANY($1::bigint[]) AND closed_at IS NULL`, [ids]);
    },
    async releaseClaims(address, network, cloids) {
      if (!cloids.length) return 0;
      await ensureModePositionsSchema();
      const result = await db.query(`UPDATE arcto_mode_positions SET closed_at=now() WHERE address=$1 AND network=$2 AND source='claim' AND cloid = ANY($3::text[]) AND closed_at IS NULL`, [address, network, cloids]);
      // An add whose order never went out: its money comes back out of the share (shareInputsAfterRelease, in SQL).
      await db.query(`UPDATE arcto_mode_positions SET
          leverage = CASE WHEN margin_usd - add_margin_usd > 0.005 AND margin_usd * leverage - add_margin_usd * add_leverage > 0
            THEN (margin_usd * leverage - add_margin_usd * add_leverage) / (margin_usd - add_margin_usd) ELSE NULL END,
          margin_usd = CASE WHEN margin_usd - add_margin_usd > 0.005 AND margin_usd * leverage - add_margin_usd * add_leverage > 0
            THEN round((margin_usd - add_margin_usd)::numeric, 2)::double precision ELSE NULL END,
          add_cloid = NULL, add_margin_usd = NULL, add_leverage = NULL
        WHERE address=$1 AND network=$2 AND add_cloid = ANY($3::text[]) AND closed_at IS NULL AND margin_usd IS NOT NULL AND leverage IS NOT NULL`, [address, network, cloids]);
      return result.rowCount ?? 0;
    },
    async recordTwap({ address, network, coin, cloid, side, twapId }) {
      await ensureModePositionsSchema();
      // One TWAP backs at most one open share of the address + network; a row keeps at most MAX_TWAPS_PER_ROW.
      const { rowCount } = await db.query(`WITH target AS (
          SELECT id FROM arcto_mode_positions WHERE address=$1 AND network=$2 AND coin=$3 AND closed_at IS NULL AND mode <> 'other'
            AND (cloid=$4 OR add_cloid=$4) AND (side IS NULL OR side=$5) ORDER BY opened_at DESC LIMIT 1
        ), taken AS (
          SELECT 1 FROM arcto_mode_positions WHERE address=$1 AND network=$2 AND closed_at IS NULL AND $6::bigint = ANY(twap_ids)
            AND id NOT IN (SELECT id FROM target)
        )
        UPDATE arcto_mode_positions SET
          twap_ids = CASE WHEN $6::bigint = ANY(coalesce(twap_ids, '{}'::bigint[])) THEN twap_ids ELSE array_append(coalesce(twap_ids, '{}'::bigint[]), $6::bigint) END,
          source = CASE WHEN source = 'claim' THEN 'fill' ELSE source END
        WHERE id IN (SELECT id FROM target) AND NOT EXISTS (SELECT 1 FROM taken) AND coalesce(cardinality(twap_ids), 0) < ${MAX_TWAPS_PER_ROW}
        RETURNING id`, [address, network, coin, cloid, side, twapId]);
      return Boolean(rowCount);
    },
  };
}

/* ---------- Hyperliquid (server side, never trusts the client; fails closed) ---------- */

export type InfoFn = <T>(network: Network, body: Record<string, unknown>) => Promise<T>;

/** Over a limit (per-account reconciles, the weight budget, Hyperliquid's own 429) with no earlier view to serve. */
export class PositionsBusyError extends Error {
  constructor(message = 'Too many position reads for this account.') { super(message); this.name = 'PositionsBusyError'; }
}
/** Hyperliquid answered 429: the route answers 429 too, and this file backs off HL_BACKOFF_SECONDS. */
export class HyperliquidBusyError extends PositionsBusyError {
  constructor() { super('Hyperliquid is busy. Try again shortly.'); this.name = 'HyperliquidBusyError'; }
}
const BACKOFF_KEY = 'markets-pos-hl-backoff';
let backoffUntil = 0;
/** True for HL_BACKOFF_SECONDS after any Hyperliquid 429 (this process or, via Redis, any instance). Ping waits too. */
export async function inBackoff() {
  if (Date.now() < backoffUntil) return true;
  return Boolean(await cacheGet<boolean>(BACKOFF_KEY).catch(() => null));
}
async function startBackoff() {
  backoffUntil = Date.now() + HL_BACKOFF_SECONDS * 1_000;
  await cacheSet(BACKOFF_KEY, true, HL_BACKOFF_SECONDS).catch(() => undefined);
}

export const hlInfo: InfoFn = async <T>(network: Network, body: Record<string, unknown>) => {
  const response = await fetch(HL_NETWORKS[network].infoUrl, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(6_000),
  });
  if (response.status === 429) { await startBackoff(); throw new HyperliquidBusyError(); }
  if (!response.ok) throw new Error(`hyperliquid ${response.status}`);
  return response.json() as Promise<T>;
};

/**
 * Hyperliquid weight budget: `take(user, units)` before a read; false = refused (the caller fails closed / busy).
 * `charge(user, units)` (optional) records weight already used (a fills page's per-fill weight): never refuses.
 */
export type WeightBudget = { take(user: string, units: number): Promise<boolean>; charge?(user: string, units: number): Promise<void> };
const globalUnit = async () => (await sharedRateLimit('hl-positions-30s', 'all', HL_UNITS_GLOBAL_HALF_MIN, 30).catch(() => 0))
  || (await sharedRateLimit('hl-positions', 'all', HL_UNITS_GLOBAL_MIN, 60).catch(() => 0));
/** Per account and global (all instances), and nothing while backing off after a 429. */
export const sharedPositionsBudget: WeightBudget = {
  async take(user, units) {
    if (await inBackoff()) return false;
    for (let i = 0; i < units; i += 1) {
      if (await sharedRateLimit('markets-pos-weight', user, HL_UNITS_PER_ACCOUNT_MIN, 60).catch(() => 0)) return false;
      if (await globalUnit()) return false;
    }
    return true;
  },
  async charge(user, units) {
    for (let i = 0; i < units; i += 1) {
      await sharedRateLimit('markets-pos-weight', user, HL_UNITS_PER_ACCOUNT_MIN, 60).catch(() => 0);
      await globalUnit();
    }
  },
};
async function spend(deps: PositionsDeps, user: string, units: number) {
  if (deps.budget === false || units <= 0) return;
  if (!(await (deps.budget ?? sharedPositionsBudget).take(user, units))) throw new PositionsBusyError('Hyperliquid read budget used up. Try again shortly.');
}
/** Weight already used (never refuses; the next `spend` sees it). */
async function charge(deps: PositionsDeps, user: string, units: number) {
  if (deps.budget === false || units <= 0) return;
  const budget = deps.budget ?? sharedPositionsBudget;
  await (budget.charge ? budget.charge(user, units) : budget.take(user, units).then(() => undefined)).catch(() => undefined);
}

function list<T>(value: unknown, what: string): T[] {
  if (!Array.isArray(value)) throw new Error(`hyperliquid ${what}: unexpected answer`);
  return value as T[];
}

type ClearinghouseState = { assetPositions?: Array<{ position: { coin: string; szi: string; entryPx: string } }> };
type FrontendOrder = { coin: string; oid: number; cloid?: string | null; reduceOnly?: boolean; isTrigger?: boolean; side?: string };

/** Open positions on the main dex, every HIP-3 dex the app shows and the dexes of `extraCoins` (weight 2 each). */
async function loadPositions(info: InfoFn, address: string, network: Network, deps: PositionsDeps, extraCoins: readonly string[] = []): Promise<HlPosition[]> {
  return loadPositionsOn(info, address, network, await knownDexes(info, address, network, deps, ['', ...HIP3_DEXES(), ...extraCoins.map(hip3Dex)]));
}

/** perpDexs answers per info function and network (one weight-20 read every DEXES_TTL_MS). */
export const DEXES_TTL_MS = 10 * 60_000;
const perpDexsCache = new WeakMap<InfoFn, Map<Network, { at: number; answer: unknown[] }>>();
/**
 * `wanted` without the HIP-3 dexes the network doesn't have (perpDexs; e.g. `io` on testnet answers HTTP 500 to
 * clearinghouseState / frontendOpenOrders): a dex that doesn't exist on the network is never read. '' (main) stays. No
 * HIP-3 dex wanted → no read. The perpDexs read takes one unit from the budget; an unreadable answer throws.
 */
async function knownDexes(info: InfoFn, address: string, network: Network, deps: PositionsDeps, wanted: readonly string[]): Promise<string[]> {
  const list = [...new Set(wanted)];
  if (!list.some(Boolean)) return list;
  const byNetwork = perpDexsCache.get(info) ?? new Map<Network, { at: number; answer: unknown[] }>();
  let entry = byNetwork.get(network);
  if (!entry || Date.now() - entry.at >= DEXES_TTL_MS) {
    await spend(deps, address, 1);
    const answer = await info<unknown>(network, { type: 'perpDexs' });
    if (!Array.isArray(answer)) throw new Error('hyperliquid perpDexs: unexpected answer');
    entry = { at: Date.now(), answer };
    byNetwork.set(network, entry);
    perpDexsCache.set(info, byNetwork);
  }
  return dexesOnNetwork(list, entry.answer);
}
/** Open positions on exactly these dexes ('' = main). */
async function loadPositionsOn(info: InfoFn, address: string, network: Network, dexList: readonly string[]): Promise<HlPosition[]> {
  const dexes = [...new Set(dexList)];
  const states = await Promise.all(dexes.map((dex) => info<ClearinghouseState>(network, dex ? { type: 'clearinghouseState', user: address, dex } : { type: 'clearinghouseState', user: address })));
  // Clips: the pace (leverage) of open positions, from the answers already read (no extra Hyperliquid calls; never throws).
  void rememberLeverage(address, network, states);
  return states.flatMap((state) => list<{ position: { coin: string; szi: string; entryPx: string } }>(state?.assetPositions, 'positions'))
    .map(({ position }) => ({ coin: position.coin, size: Number(position.szi), entryPx: Number(position.entryPx) }))
    .filter((p) => p.size !== 0 && Number.isFinite(p.size));
}

/** Open orders on the given dexes only (frontendOpenOrders: weight 20 each, so read only when needed). `side` ('B' buy /
 *  'A' sell) is kept when Hyperliquid gives it: an opening order the other way refuses a claim (no side = unknown). */
async function loadOpenOrders(info: InfoFn, address: string, network: Network, dexes: string[]): Promise<HlOpenOrder[]> {
  const lists = await Promise.all([...new Set(dexes)].map((dex) => info<FrontendOrder[]>(network, dex ? { type: 'frontendOpenOrders', user: address, dex } : { type: 'frontendOpenOrders', user: address })));
  return lists.flatMap((value) => list<FrontendOrder>(value, 'open orders')).map((order) => ({
    coin: order.coin, cloid: order.cloid ?? null, reduceOnly: Boolean(order.reduceOnly), isTrigger: Boolean(order.isTrigger),
    ...(order.side === 'B' || order.side === 'A' ? { side: order.side } : {}),
  }));
}

/**
 * Every fill since `startTime` (userFillsByTime: weight 20 plus 1 per 20 fills; at most 2,000 a call, so paged from the
 * last fill's time). Each page takes its base weight (1 unit) from the budget first and is charged its fills after
 * (ceil(fills / FILLS_PER_UNIT) units). An incomplete read (5 pages, Hyperliquid's 10,000-fill history) THROWS: the
 * reconcile then keeps the previous view instead of guessing.
 */
async function loadFillsSince(info: InfoFn, address: string, network: Network, startTime: number, deps: PositionsDeps): Promise<HlFill[]> {
  return readFillsPaged((from) => info(network, { type: 'userFillsByTime', user: address, startTime: from, aggregateByTime: false }), startTime, {
    beforePage: () => spend(deps, address, 1),
    afterPage: (_page, count) => charge(deps, address, Math.ceil(count / FILLS_PER_UNIT)),
  });
}

export type PositionsDeps = {
  store: ModePositionsStore; info?: InfoFn; now?: () => number;
  /** false: no cache (tests). */
  cache?: boolean;
  /** Per-account reconcile limit: true = over it. Default RECONCILES_PER_MINUTE through Redis; false = no limit (tests). */
  limit?: false | ((user: string, network: Network) => Promise<boolean>);
  /** Hyperliquid weight budget (per account + global). Default sharedPositionsBudget; false = none (tests). */
  budget?: false | WeightBudget;
  /**
   * Safety (step 6): the Space's daily loss limit, checked before any claim (claims are opens; closes never claim).
   * Returns the refusal line or null; throws when it can't tell (fail closed). Default server/safety.ts lossLimitBlock;
   * null = no check (tests).
   */
  lossLimit?: null | ((address: string, network: Network, info: NetInfoFn) => Promise<string | null>);
  /** Safety: the room left under the Space's daily loss limit (null = no limit), checked for TWAP claims. Default
   *  server/safety.ts lossLimitRoom; null = no check (tests). Throws when it can't tell (fail closed). */
  lossRoom?: null | ((address: string, network: Network, info: NetInfoFn) => Promise<number | null>);
};
type NetInfoFn = <T>(body: Record<string, unknown>) => Promise<T>;

// Keyed per account (not per network): switching networks doesn't double the reads.
const defaultLimit = async (user: string) => (await sharedRateLimit('markets-pos-reconcile', user, RECONCILES_PER_MINUTE, 60)) > 0;

const cacheKey = (address: string, network: Network) => `markets-pos:${network}:${address.toLowerCase()}`;
/** Fills reconciles in flight, joined only by other fills reconciles (a plain reconcile reads no fills). */
const fillsInflight = new Map<string, Promise<ModePosition[]>>();
const snapshotKey = (address: string, network: Network) => `markets-pos-snap:${network}:${address.toLowerCase()}`;
const lastKey = (address: string, network: Network) => `markets-pos-last:${network}:${address.toLowerCase()}`;
/** Drops the cached positions after a write (claim, record, release). */
export async function invalidatePositions(address: string, network: Network) {
  await cacheSet(cacheKey(address, network), null, 1);
  // The account's open pages re-read their share rows now (live channel).
  publishAccount(address, 'positions');
}

/**
 * The address's positions by mode, after reconciling the table with Hyperliquid (cached POSITIONS_CACHE_SECONDS per
 * address + network): rows whose position (and resting orders) are gone are closed; positions are attributed by the
 * fill that opened them, read only when the set of positions changed since the last read (from 1 s before the oldest
 * row; 30 days back for a position with no row), and get a row — their mode, or "other" with the fill's time.
 */
export async function modePositionsFor(address: string, network: Network, deps: PositionsDeps, options: { refresh?: boolean; readFills?: boolean } = {}): Promise<ModePosition[]> {
  const user = address.toLowerCase();
  const load = async () => {
    // At most RECONCILES_PER_MINUTE Hyperliquid reads per account: past it, the last view (up to 10 min old).
    const limit = deps.limit === false ? null : deps.limit ?? defaultLimit;
    if (limit && await limit(user, network)) {
      const last = await cacheGet<ModePosition[]>(lastKey(user, network));
      if (last) return last;
      throw new PositionsBusyError();
    }
    let view: ModePosition[];
    try {
      view = await reconcileNow(user, network, deps, options.readFills ?? false);
    } catch (error) {
      // Fail closed: nothing was written; the previous view stands (or the error goes up when there is none).
      const last = deps.cache === false ? null : await cacheGet<ModePosition[]>(lastKey(user, network));
      if (last) return last;
      throw error;
    }
    if (deps.cache !== false) await cacheSet(lastKey(user, network), view, 600);
    return view;
  };
  if (deps.cache === false) return load();
  if (options.readFills) {
    // Its own join key: a fills reconcile (claim/record clearing a stale row) must never join a plain one already in
    // flight, which reads no fills and would leave the stale row in place. Its view then becomes the cached one.
    const key = `${cacheKey(user, network)}:fills`;
    const pending = fillsInflight.get(key);
    if (pending) return pending;
    const run = (async () => {
      try {
        const view = await load();
        await cacheSet(cacheKey(user, network), view, POSITIONS_CACHE_SECONDS);
        return view;
      } finally {
        fillsInflight.delete(key);
      }
    })();
    fillsInflight.set(key, run);
    return run;
  }
  return cached(cacheKey(user, network), POSITIONS_CACHE_SECONDS, load, { refresh: Boolean(options.refresh) });
}

/** The last share sizes read from the fills (per address + network), with the positions snapshot they were read at. */
const sharesKey = (address: string, network: Network) => `markets-pos-shares:${network}:${address.toLowerCase()}`;
/** One share's size and entry as last read from the fills (never stored in the table). */
export type CachedShare = { coin: string; mode: ModeId | 'other'; groupId?: string; size: number; entryPx?: number };
type SharesCache = { snapshot: string; shares: CachedShare[] };
const sameShare = (a: { coin: string; mode: ModeId | 'other'; groupId?: string | null }, b: { coin: string; mode: ModeId | 'other'; groupId?: string | null }) =>
  a.coin === b.coin && a.mode === b.mode && (a.mode === 'other' || (a.groupId ? normalizeGroupId(a.groupId) : '') === (b.groupId ? normalizeGroupId(b.groupId) : ''));

async function reconcileNow(user: string, network: Network, deps: PositionsDeps, forceFills: boolean): Promise<ModePosition[]> {
  const info = deps.info ?? hlInfo;
  const now = deps.now ?? Date.now;
  const rows = await deps.store.open(user, network);
  if (!Array.isArray(rows)) throw new Error('position table: unexpected answer');
  await spend(deps, user, 1);
  const positions = await loadPositions(info, user, network, deps, rows.map((row) => row.coin));
  const held = new Set(positions.map((p) => p.coin));
  // Open orders only for old rows without a position (are they resting claims?).
  const restingCoins = rows.filter((row) => !held.has(row.coin) && row.mode !== 'other' && now() - row.openedAt >= ROW_GRACE_MS).map((row) => row.coin);
  const orderDexes = restingCoins.length ? await knownDexes(info, user, network, deps, restingCoins.map(hip3Dex)) : [];
  if (orderDexes.length) await spend(deps, user, orderDexes.length);
  const openOrders = orderDexes.length ? await loadOpenOrders(info, user, network, orderDexes) : [];
  // Fills only when the positions changed since the last read (or when asked): a close-and-reopen shows up as a change
  // (the entry price is part of the snapshot: a reopen at the same size still differs), and so does a held coin with no
  // row (it needs its opening fill to get one).
  const snapshot = positions.map((p) => `${p.coin}:${p.size}:${p.entryPx ?? ''}`).sort().join('|');
  const changed = forceFills || positions.some((p) => !rows.some((row) => row.coin === p.coin))
    || (await cacheGet<string>(snapshotKey(user, network))) !== snapshot;
  const start = changed ? fillsWindowStart({ coins: positions.map((p) => p.coin), positions, rows, now: now() }) : null;
  // Fills pages take their own weight (loadFillsSince).
  const fills = start == null ? undefined : await loadFillsSince(info, user, network, start, deps);
  // Shares (engine reconcile): one view item per share; rows that back no share are stale; shares with no row adopted.
  const result = reconcile({ address: user, rows, positions, openOrders, fills, now: now() });
  await deps.store.close(result.stale.map((row) => (row as ModeRow).id));
  for (const item of result.adopt) {
    await deps.store.insert({ address: user, network, coin: item.coin, mode: item.mode, groupId: item.groupId ?? null, cloid: null, openedAt: item.openedAt || now(), source: 'reconcile' });
  }
  await cacheSet(snapshotKey(user, network), snapshot, 600);
  let view = result.view;
  if (fills) {
    // Sizes from these fills stay good while the positions don't change (same snapshot): kept for the next reads.
    const shares: CachedShare[] = view.filter((item) => item.size != null && held.has(item.coin)).map((item) => ({
      coin: item.coin, mode: item.mode, ...(item.groupId ? { groupId: item.groupId } : {}), size: item.size!, ...(item.entryPx != null ? { entryPx: item.entryPx } : {}),
    }));
    await cacheSet(sharesKey(user, network), { snapshot, shares } satisfies SharesCache, 600).catch(() => undefined);
  } else {
    const last = await cacheGet<SharesCache>(sharesKey(user, network)).catch(() => null);
    if (last?.snapshot === snapshot && Array.isArray(last.shares)) {
      view = view.map((item) => {
        if (item.size != null || item.resting) return item;
        const share = last.shares.find((s) => sameShare(s, item));
        return share ? { ...item, size: share.size, ...(share.entryPx != null ? { entryPx: share.entryPx } : {}) } : item;
      });
    }
  }
  return view.map((item) => ({ ...item, address: user }));
}

/**
 * The share sizes last read from the fills for this account (no Hyperliquid read; null when none are cached). They were
 * read at some positions snapshot: check them against the position you hold (shareSlice) before use.
 */
export async function cachedShares(address: string, network: Network): Promise<CachedShare[] | null> {
  const hit = await cacheGet<SharesCache>(sharesKey(address, network)).catch(() => null);
  return hit && Array.isArray(hit.shares) ? hit.shares : null;
}

/**
 * Pure (display only: Crews, On air): the size and entry of one share row of a held position. Cached share sizes are
 * used when the coin's cached shares add up to the position (same snapshot); a row they don't list holds nothing (a
 * claim that never filled) → null. Without usable sizes: the only row on the coin holds the whole position; several
 * rows split it evenly (an estimate until the account's next fills read).
 */
export function shareSlice(
  row: { coin: string; mode: ModeId | 'other'; groupId?: string | null },
  position: { coin: string; size: number; entryPx: number },
  rowsOnCoin: number,
  shares: readonly CachedShare[] | null,
): { size: number; entryPx: number } | null {
  if (!position.size || !Number.isFinite(position.size)) return null;
  const onCoin = (shares ?? []).filter((share) => share.coin === position.coin && Number.isFinite(share.size));
  const total = onCoin.reduce((sum, share) => sum + share.size, 0);
  if (onCoin.length && Math.abs(total - position.size) <= 1e-9 * Math.max(1, Math.abs(position.size))) {
    const share = onCoin.find((s) => sameShare(s, row));
    if (!share || !share.size) return null;
    return { size: share.size, entryPx: share.entryPx && share.entryPx > 0 ? share.entryPx : position.entryPx };
  }
  const count = Math.max(1, Math.floor(rowsOnCoin));
  return { size: position.size / count, entryPx: position.entryPx };
}

/* ---------- Writes from the client (verified) ---------- */

type OrderStatusResponse =
  | { status: 'order'; order: { order: { coin: string; side?: string; reduceOnly?: boolean; isTrigger?: boolean; cloid?: string | null; timestamp?: number }; status: string; statusTimestamp: number } }
  | { status: 'unknownOid' };

export type RecordResult =
  | { ok: true; result: 'saved' | 'exists'; coin: string; mode: ModeId }
  | { ok: false; error: 'not-ours' | 'not-found' | 'not-opening' | 'too-old' | 'closed' | 'conflict'; coin?: string; ownerMode?: ModeId | 'other' };

/**
 * Records the share (mode + group, from the cloid) of an order the client just placed, after checking it on Hyperliquid
 * for the SESSION address:
 *  - the cloid must be ours for this address (check bytes); the mode and group come from the cloid, never the client;
 *  - Hyperliquid must know the order for this address (orderStatus by cloid; else a fill with that cloid);
 *  - placed in the last RECORD_MAX_AGE_MS; an opening order (not reduce-only, not a trigger) in the direction of the
 *    coin's trade (an order the other way closed or flipped it: not an opening);
 *  - filled: the order must be part of the coin's CURRENT trade: its opening fill carries this mode + group, or one of
 *    this order's fills came after it (it added to a trade another share or an outside order opened); a trade older
 *    than the order (its opening fill before the read) was added to. Other shares on the coin never conflict;
 *  - resting (Steps): its share waits on the coin (with or without a position the same way).
 */
export async function recordFromCloid(address: string, network: Network, cloid: string, deps: PositionsDeps): Promise<RecordResult> {
  const info = deps.info ?? hlInfo;
  const now = deps.now ?? Date.now;
  const user = address.toLowerCase();
  const tag = parseCloid(cloid, user);
  if (!tag) return { ok: false, error: 'not-ours' };
  const id = cloid.toLowerCase();
  let coin: string | null = null;
  let state: 'filled' | 'open' | null = null;
  let at: number | null = null;
  let buy: boolean | null = null;
  // orderStatus + one dex's positions (weight 2 each): one unit before anything is read; fills reads, when needed, take
  // their own weight per page (loadFillsSince).
  await spend(deps, user, 1);
  const status = await info<OrderStatusResponse>(network, { type: 'orderStatus', user, oid: id }).catch((error) => { if (error instanceof PositionsBusyError) throw error; return null; });
  if (status?.status === 'order') {
    const order = status.order.order;
    if (order.reduceOnly || order.isTrigger) return { ok: false, error: 'not-opening', coin: order.coin };
    coin = order.coin;
    at = Number(order.timestamp) || null;
    buy = order.side === 'B' ? true : order.side === 'A' ? false : null;
    if (status.order.status === 'filled') state = 'filled';
    else if (status.order.status === 'open') state = 'open';
  }
  // Not found, or ended without being "filled" (an IOC partly filled and then cancelled): only a fill with this cloid counts.
  if (!state) {
    const recent = await loadFillsSince(info, user, network, now() - RECORD_MAX_AGE_MS, deps).catch((error) => { if (error instanceof PositionsBusyError) throw error; return [] as HlFill[]; });
    const fill = recent.find((item) => String(item.cloid ?? '').toLowerCase() === id);
    if (!fill) return { ok: false, error: 'not-found' };
    // A fill that shrinks the position closes, it doesn't open.
    if (Number(fill.startPosition) !== 0 && (Number(fill.startPosition) > 0) !== (fill.side === 'B')) return { ok: false, error: 'not-opening', coin: fill.coin };
    coin = fill.coin;
    state = 'filled';
    at = fill.time;
    buy = fill.side === 'B';
  }
  if (!coin || !COIN_RE.test(coin)) return { ok: false, error: 'not-found' };
  if (at == null || now() - at > RECORD_MAX_AGE_MS) return { ok: false, error: 'too-old', coin };

  // Only the order's own dex (weight 2), not every dex the app shows.
  const positions = await loadPositionsOn(info, user, network, [hip3Dex(coin)]);
  const position = positions.find((p) => p.coin === coin);
  if (state === 'filled' && !position) return { ok: false, error: 'closed', coin };
  if (position) {
    // The trade points the other way: this order closed or flipped it since (or would close it): not an opening.
    if (buy != null && (position.size > 0) !== buy) return { ok: false, error: 'not-opening', coin };
    if (state === 'filled') {
      // Is the order part of today's trade? Its opening fill (from just before this order) is this share's, or one of
      // this order's fills came after it. No opening fill in the read: the trade is older than the order (an add).
      const fills = await loadFillsSince(info, user, network, at - 1_000, deps);
      const opening = openingFills(fills).get(coin);
      if (opening) {
        const openTag = parseCloid(opening.cloid, user);
        const opened = Boolean(openTag && openTag.mode === tag.mode && openTag.groupId === tag.groupId);
        const added = fills.some((fill) => fill.coin === coin && String(fill.cloid ?? '').toLowerCase() === id && Number(fill.time) >= Number(opening.time));
        if (!opened && !added) return { ok: false, error: 'not-opening', coin };
      }
    }
  }
  const row: InsertRow = { address: user, network, coin, mode: tag.mode, groupId: tag.groupId, cloid: id, openedAt: Math.min(at, now()), source: state === 'open' ? 'resting' : 'fill' };
  const saved = await deps.store.insert(row);
  await invalidatePositions(user, network);
  if (saved.result === 'conflict') return { ok: false, error: 'conflict', coin, ownerMode: saved.ownerMode };
  return { ok: true, result: saved.result, coin, mode: tag.mode };
}

/* ---------- TWAP ("Over time", Trade v2): slices carry no cloid ---------- */

/** What twapHistory says about one TWAP (its latest status row). */
export type TwapFact = { twapId: number; coin: string; isBuy: boolean; reduceOnly: boolean; startedAt: number; user: string | null };

/** Pure: the latest twapHistory row of `twapId` (Hyperliquid's `time` is in seconds, `state.timestamp` in ms), or null. */
export function twapFromHistory(raw: unknown, twapId: number): TwapFact | null {
  if (!Array.isArray(raw)) return null;
  let best: { time: number; fact: TwapFact } | null = null;
  for (const item of raw) {
    const row = item as { time?: unknown; twapId?: unknown; state?: Record<string, unknown> } | null;
    const state = row?.state;
    if (!state || typeof state !== 'object') continue;
    if (Number(row?.twapId ?? state.twapId) !== twapId) continue;
    const time = Number(row?.time) || 0;
    const startedAt = Number(state.timestamp) || time * 1000;
    if (typeof state.coin !== 'string' || !(startedAt > 0) || (state.side !== 'B' && state.side !== 'A')) continue;
    const fact: TwapFact = {
      twapId, coin: state.coin, isBuy: state.side === 'B', reduceOnly: Boolean(state.reduceOnly), startedAt,
      user: typeof state.user === 'string' ? state.user.toLowerCase() : null,
    };
    if (!best || time >= best.time) best = { time, fact };
  }
  return best?.fact ?? null;
}

export type TwapRecordResult =
  | { ok: true; result: 'saved'; coin: string; mode: ModeId; twapId: number }
  | { ok: false; error: 'not-ours' | 'not-found' | 'not-opening' | 'too-old'; coin?: string };

/**
 * Records a TWAP the client just started on the share it claimed (cloid), after checking it on Hyperliquid for the
 * SESSION address (twapHistory): the TWAP must be this address's, on the claim's coin (and `coinHint`, when sent), in
 * the claim's direction, not reduce-only, started in the last RECORD_MAX_AGE_MS. The claim row (its cloid or its last
 * add's) then carries the twapId: computeShares counts the TWAP's slice fills as that share's (mode + group from the
 * cloid, never the client). One Hyperliquid read, one budget unit.
 */
export async function recordTwap(address: string, network: Network, cloid: string, twapId: number, deps: PositionsDeps, coinHint?: string): Promise<TwapRecordResult> {
  const info = deps.info ?? hlInfo;
  const now = deps.now ?? Date.now;
  const user = address.toLowerCase();
  const tag = parseCloid(cloid, user);
  if (!tag || !modeById(tag.mode)?.trades) return { ok: false, error: 'not-ours' };
  if (!Number.isSafeInteger(twapId) || twapId < 0) return { ok: false, error: 'not-found' };
  if (!deps.store.recordTwap) return { ok: false, error: 'not-found' };
  await spend(deps, user, 1);
  const twap = twapFromHistory(await info<unknown>(network, { type: 'twapHistory', user }), twapId);
  if (!twap || (twap.user && twap.user !== user) || !COIN_RE.test(twap.coin)) return { ok: false, error: 'not-found' };
  if (coinHint && coinHint !== twap.coin) return { ok: false, error: 'not-found', coin: twap.coin };
  if (twap.reduceOnly) return { ok: false, error: 'not-opening', coin: twap.coin };
  if (now() - twap.startedAt > RECORD_MAX_AGE_MS || twap.startedAt - now() > 60_000) return { ok: false, error: 'too-old', coin: twap.coin };
  const saved = await deps.store.recordTwap({ address: user, network, coin: twap.coin, cloid: cloid.toLowerCase(), side: twap.isBuy ? 'up' : 'down', twapId });
  await invalidatePositions(user, network);
  if (!saved) return { ok: false, error: 'not-found', coin: twap.coin };
  return { ok: true, result: 'saved', coin: twap.coin, mode: tag.mode, twapId };
}

/** A claim: the plan's share on a coin, under the cloid of its last opening leg. `side` (optional, recommended): the
 *  direction the plan opens; without it no direction check is made (older clients). */
export type ClaimInput = { coin: string; cloid: string; side?: Side;
  /** (optional) The claim is for a Hyperliquid TWAP ("Over time"): refused when its `marginUsd` is more than the room
   *  left under the Space's daily loss limit (or unknown while a limit is set). */
  twap?: true;
  /** (optional) What the user put in (USD) and the leverage the share acts like: stored on the share (display only). */
  marginUsd?: number; leverage?: number };
/**
 * A refused claim. `ownerMode` stays for older clients ('other' unless a mode is known). Direction refusals carry
 * `reason: 'wrong-side'`, `message` (one line the UI shows as is: "You’re Up on BTC. Pick Up, or close it first." or
 * "Cancel the open orders on BTC first.") and `side`, the direction the coin's trade (or its waiting orders) points.
 * Safety (step 6): `reason: 'loss-limit'` + `message` "Daily loss limit reached in this Space. Resets 00:00 UTC." when the
 * Space is past its daily loss limit (every claim of the call). Anything else (not ours, too many, a mode that doesn't
 * trade, a coin not on this network) has no reason.
 */
export type ClaimRefusal = { coin: string; ownerMode: ModeId | 'other'; reason?: 'wrong-side' | 'loss-limit'; side?: Side; message?: string };
export type ClaimResult = { claimed: string[]; refused: ClaimRefusal[] };
const isSide = (value: unknown): value is Side => value === 'up' || value === 'down';
const otherSide = (side: Side): Side => (side === 'up' ? 'down' : 'up');

/**
 * Claim-first (shares): reserves the plan's share (coin, mode, group from the cloid) for the orders about to be sent
 * (cloids must be ours for this address, of a mode that trades). Other modes and groups on the coin never refuse it.
 * A claim that says its `side` is refused ('wrong-side') when:
 *  - the coin's Hyperliquid position points the other way, or opening orders wait on it the other way (or in a
 *    direction that can't be read) — one read of the claims' dexes (positions + open orders), budgeted; an unreadable
 *    answer THROWS (fail closed: the route answers 429/502 and the engine sends nothing);
 *  - a fresh row on the coin (another tab or product claiming right now, under ROW_GRACE_MS) opens the other way
 *    (checked with the insert, under a per-coin lock).
 * Claims without a side are allowed (backward compatible). Unused claims are released by the client, or dropped by
 * reconcile after a minute.
 */
export async function claimCoins(address: string, network: Network, claims: ReadonlyArray<ClaimInput>, deps: PositionsDeps): Promise<ClaimResult> {
  const info = deps.info ?? hlInfo;
  const now = deps.now ?? Date.now;
  const user = address.toLowerCase();
  const result: ClaimResult = { claimed: [], refused: [] };
  const refuse = (coin: unknown) => result.refused.push({ coin: String(coin), ownerMode: 'other' });
  const valid: Array<{ claim: ClaimInput; tag: NonNullable<ReturnType<typeof parseCloid>> }> = [];
  for (const [index, claim] of claims.entries()) {
    if (index >= MAX_CLAIMS) { refuse(claim.coin); continue; }
    const tag = parseCloid(claim.cloid, user);
    if (!tag || !COIN_RE.test(claim.coin) || !modeById(tag.mode)?.trades || (claim.side !== undefined && !isSide(claim.side))) { refuse(claim.coin); continue; }
    valid.push({ claim, tag });
  }

  // Safety (step 6): a Space past its daily loss limit opens nothing; every claim gets the one line. Each Hyperliquid
  // read of the check takes one unit of the account's budget (a used-up budget throws busy: nothing opens).
  if (valid.length) {
    const check = deps.lossLimit === undefined ? lossLimitBlock : deps.lossLimit;
    const blocked = check ? await check(user, network, async <T>(body: Record<string, unknown>) => { await spend(deps, user, 1); return info<T>(network, body); }) : null;
    if (blocked) {
      for (const { claim } of valid) result.refused.push({ coin: claim.coin, ownerMode: 'other', reason: 'loss-limit', message: blocked });
      return result;
    }
    // A TWAP keeps opening for minutes or hours after its claim: it must fit in the room left under today's limit.
    if (valid.some(({ claim }) => claim.twap)) {
      const roomOf = deps.lossRoom === undefined ? lossLimitRoom : deps.lossRoom;
      const room = roomOf ? await roomOf(user, network, async <T>(body: Record<string, unknown>) => { await spend(deps, user, 1); return info<T>(network, body); }) : null;
      if (room !== null) {
        for (let i = valid.length - 1; i >= 0; i -= 1) {
          const { claim } = valid[i];
          if (!claim.twap || (claim.marginUsd != null && claim.marginUsd <= room)) continue;
          result.refused.push({ coin: claim.coin, ownerMode: 'other', reason: 'loss-limit', message: twapRoomMessage(room) });
          valid.splice(i, 1);
        }
      }
    }
  }

  // Direction check on Hyperliquid for the claims that say their side: one read of their dexes (fails closed).
  const sided = valid.filter(({ claim }) => claim.side);
  const against = new Map<string, ClaimRefusal | null>();
  if (sided.length) {
    const wanted = [...new Set(sided.map(({ claim }) => hip3Dex(claim.coin)))];
    // The browser and the engine already checked the direction on fresh data before claiming; this read is a second
    // check. When the account's read budget is used up (a busy minute: owner, 6 Dec "Too many requests" on Packs), the
    // claim goes on with the database check below (fresh claims the other way, under the per-coin lock) instead of
    // refusing the trade. An unreadable Hyperliquid answer still fails closed.
    let read: { dexes: string[]; positions: Awaited<ReturnType<typeof loadPositionsOn>>; openOrders: Awaited<ReturnType<typeof loadOpenOrders>> } | null = null;
    try {
      const dexes = await knownDexes(info, user, network, deps, wanted);
      // clearinghouseState (2 each) in one unit, frontendOpenOrders (20) one unit per dex.
      await spend(deps, user, 1 + dexes.length);
      const [positions, openOrders] = await Promise.all([loadPositionsOn(info, user, network, dexes), loadOpenOrders(info, user, network, dexes)]);
      read = { dexes, positions, openOrders };
    } catch (error) {
      if (!(error instanceof PositionsBusyError)) throw error;
      console.warn('[markets-positions] claim direction read skipped (budget)', user);
    }
    const { dexes, positions, openOrders } = read ?? { dexes: [] as string[], positions: [], openOrders: [] };
    for (const { claim, tag } of read ? sided : []) {
      // A coin on a dex this network doesn't have can't be checked (or traded): refused.
      if (!dexes.includes(hip3Dex(claim.coin))) { against.set(claim.cloid, { coin: claim.coin, ownerMode: 'other' }); continue; }
      const decision = legDecision(tag.mode, { coin: claim.coin, side: claim.side!, order: { type: 'market' } }, [], positions, { openOrders });
      if (decision.ok || decision.reason !== 'wrong-side') continue;
      const trade = otherSide(claim.side!);
      against.set(claim.cloid, {
        coin: claim.coin, ownerMode: 'other', reason: 'wrong-side', message: decision.message,
        ...(decision.message === wrongSideMessage(claim.coin, trade) ? { side: trade } : {}),
      });
    }
  }

  for (const { claim, tag } of valid) {
    const no = against.get(claim.cloid);
    if (no) { result.refused.push(no); continue; }
    const row: InsertRow = {
      address: user, network, coin: claim.coin, mode: tag.mode, groupId: tag.groupId, cloid: claim.cloid.toLowerCase(), openedAt: now(), source: 'claim',
      ...(claim.side ? { side: claim.side } : {}), ...claimMoney(claim),
    };
    const saved = await deps.store.insert(row);
    if (saved.result === 'conflict') {
      result.refused.push(saved.reason === 'side' && saved.ownerSide
        ? { coin: claim.coin, ownerMode: saved.ownerMode ?? 'other', reason: 'wrong-side', side: saved.ownerSide, message: wrongSideMessage(claim.coin, saved.ownerSide) }
        : { coin: claim.coin, ownerMode: saved.ownerMode ?? 'other' });
      continue;
    }
    result.claimed.push(claim.coin);
  }
  await invalidatePositions(user, network);
  return result;
}

/** Releases claims (only claim rows, only this address's, only cloids that are ours for it). */
export async function releaseClaims(address: string, network: Network, cloids: readonly string[], deps: PositionsDeps): Promise<number> {
  const user = address.toLowerCase();
  const ours = cloids.filter((cloid) => parseCloid(cloid, user)).map((cloid) => cloid.toLowerCase());
  const released = await deps.store.releaseClaims(user, network, ours);
  await invalidatePositions(user, network);
  return released;
}
