import { BLEND_MAX_SAVED, type BlendLeg, type SavedBlend } from '../components/markets/modes/blend/rules';
import { clientIp } from './client-ip';
import { database } from './db';
import {
  isPerpsRequest, perpsAccountRateLimit, perpsJson, perpsNotFound, perpsRateLimit, requirePerpsAccount, tooMany, type RatePolicy,
} from './perps-accounts';

/**
 * Saved blends (Markets plan §4 Blend, P1b private): one row per blend in `arcto_blends`, owned by a perps account's
 * address. Private: only the signed-in account reads or changes its own rows (routes: src/pages/api/markets/blends/*).
 * Rules (up to 8 markets, weights in 5% steps adding to 100, names ≤ 32 characters) live in
 * components/markets/modes/blend/rules.ts and are checked by the routes before anything reaches this file; this file
 * keeps the per-account cap (20) and one name per account (case-insensitive).
 */

export const BLENDS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS arcto_blends (
    id bigserial PRIMARY KEY,
    address text NOT NULL,
    name text NOT NULL,
    legs jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS arcto_blends_address_idx ON arcto_blends (address, updated_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS arcto_blends_name_idx ON arcto_blends (address, lower(name));
`;

export type CreateResult = { ok: true; blend: SavedBlend } | { ok: false; reason: 'limit' | 'name-taken' };
export type UpdateResult = { ok: true; blend: SavedBlend } | { ok: false; reason: 'not-found' | 'name-taken' };

export interface BlendsStore {
  list(address: string): Promise<SavedBlend[]>;
  create(address: string, name: string, legs: BlendLeg[]): Promise<CreateResult>;
  update(address: string, id: string, name: string, legs: BlendLeg[]): Promise<UpdateResult>;
  remove(address: string, id: string): Promise<boolean>;
}

/** Ids are bigserial numbers, sent as strings. */
export const BLEND_ID_RE = /^[1-9]\d{0,17}$/;

let schemaReady: Promise<void> | undefined;
/** Creates the table once per process (additive only; db.ts is not touched). */
export async function ensureBlendsSchema() {
  const db = database();
  if (!db) throw new Error('Database is not configured.');
  schemaReady ??= db.query(BLENDS_SCHEMA_SQL).then(() => undefined).catch((error) => { schemaReady = undefined; throw error; });
  return schemaReady;
}

type DbRow = { id: string; name: string; legs: unknown; created_ms: string; updated_ms: string };
const fromDb = (row: DbRow): SavedBlend => ({
  id: String(row.id), name: row.name, legs: (Array.isArray(row.legs) ? row.legs : []) as BlendLeg[], createdAt: Number(row.created_ms), updatedAt: Number(row.updated_ms),
});
const COLUMNS = `id::text, name, legs, (extract(epoch FROM created_at) * 1000)::bigint::text AS created_ms, (extract(epoch FROM updated_at) * 1000)::bigint::text AS updated_ms`;
const uniqueViolation = (error: unknown) => (error as { code?: string } | null)?.code === '23505';
/** Only the fields a leg has, in a fixed order (nothing else is ever stored). */
const legsJson = (legs: BlendLeg[]) => JSON.stringify(legs.map((leg) => ({ coin: leg.coin, side: leg.side, weight: leg.weight })));

export function pgBlendsStore(): BlendsStore | null {
  const db = database();
  if (!db) return null;
  return {
    async list(address) {
      await ensureBlendsSchema();
      const { rows } = await db.query<DbRow>(`SELECT ${COLUMNS} FROM arcto_blends WHERE address=$1 ORDER BY updated_at DESC, id DESC LIMIT $2`, [address, BLEND_MAX_SAVED]);
      return rows.map(fromDb);
    },
    async create(address, name, legs) {
      await ensureBlendsSchema();
      // The cap holds under two saves at once: one transaction per account at a time (advisory lock on the address).
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`arcto_blends:${address}`]);
        const { rows: count } = await client.query<{ n: string }>('SELECT count(*)::text AS n FROM arcto_blends WHERE address=$1', [address]);
        if (Number(count[0]?.n ?? 0) >= BLEND_MAX_SAVED) { await client.query('ROLLBACK'); return { ok: false, reason: 'limit' }; }
        const { rows } = await client.query<DbRow>(`INSERT INTO arcto_blends (address, name, legs) VALUES ($1, $2, $3::jsonb) RETURNING ${COLUMNS}`, [address, name, legsJson(legs)]);
        await client.query('COMMIT');
        return { ok: true, blend: fromDb(rows[0]) };
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        if (uniqueViolation(error)) return { ok: false, reason: 'name-taken' };
        throw error;
      } finally {
        client.release();
      }
    },
    async update(address, id, name, legs) {
      await ensureBlendsSchema();
      try {
        const { rows } = await db.query<DbRow>(`UPDATE arcto_blends SET name=$3, legs=$4::jsonb, updated_at=now() WHERE id=$2::bigint AND address=$1 RETURNING ${COLUMNS}`, [address, id, name, legsJson(legs)]);
        return rows[0] ? { ok: true, blend: fromDb(rows[0]) } : { ok: false, reason: 'not-found' };
      } catch (error) {
        if (uniqueViolation(error)) return { ok: false, reason: 'name-taken' };
        throw error;
      }
    },
    async remove(address, id) {
      await ensureBlendsSchema();
      const result = await db.query('DELETE FROM arcto_blends WHERE id=$2::bigint AND address=$1', [address, id]);
      return (result.rowCount ?? 0) > 0;
    },
  };
}

/** The same rules in memory: for unit tests (never used by routes unless a test sets it). */
export function memoryBlendsStore(now: () => number = Date.now): BlendsStore & { rows: Array<SavedBlend & { address: string }> } {
  const rows: Array<SavedBlend & { address: string }> = [];
  let next = 1;
  const copy = ({ address: _address, ...blend }: SavedBlend & { address: string }): SavedBlend => ({ ...blend, legs: blend.legs.map((leg) => ({ ...leg })) });
  const taken = (address: string, name: string, except?: string) => rows.some((row) => row.address === address && row.id !== except && row.name.toLowerCase() === name.toLowerCase());
  return {
    rows,
    async list(address) {
      return rows.filter((row) => row.address === address).sort((a, b) => b.updatedAt - a.updatedAt || Number(b.id) - Number(a.id)).slice(0, BLEND_MAX_SAVED).map(copy);
    },
    async create(address, name, legs) {
      if (rows.filter((row) => row.address === address).length >= BLEND_MAX_SAVED) return { ok: false, reason: 'limit' };
      if (taken(address, name)) return { ok: false, reason: 'name-taken' };
      const at = now();
      const row = { id: String(next++), address, name, legs: legs.map((leg) => ({ coin: leg.coin, side: leg.side, weight: leg.weight })), createdAt: at, updatedAt: at };
      rows.push(row);
      return { ok: true, blend: copy(row) };
    },
    async update(address, id, name, legs) {
      const row = rows.find((entry) => entry.address === address && entry.id === id);
      if (!row) return { ok: false, reason: 'not-found' };
      if (taken(address, name, id)) return { ok: false, reason: 'name-taken' };
      row.name = name;
      row.legs = legs.map((leg) => ({ coin: leg.coin, side: leg.side, weight: leg.weight }));
      row.updatedAt = now();
      return { ok: true, blend: copy(row) };
    },
    async remove(address, id) {
      const i = rows.findIndex((entry) => entry.address === address && entry.id === id);
      if (i < 0) return false;
      rows.splice(i, 1);
      return true;
    },
  };
}

let override: BlendsStore | null = null;
let pgStore: BlendsStore | null | undefined;
/** The store the routes use: the test store when set, else Postgres (null when no database is configured). */
export function blendsStore(): BlendsStore | null {
  if (override) return override;
  if (pgStore === undefined || pgStore === null) pgStore = pgBlendsStore();
  return pgStore;
}
/** Tests: use an in-memory store (null = back to Postgres). */
export function setBlendsStoreForTests(store: BlendsStore | null) { override = store; }

/* ---------- Route helpers (src/pages/api/markets/blends/*) ---------- */

/** Reads: per IP (and shared), then per account. Writes are stricter (a person saves a few blends, not hundreds). */
export const BLENDS_READ: RatePolicy = { globalCapacity: 240, globalPerSecond: 8, clientCapacity: 60, clientPerSecond: 1 };
export const BLENDS_WRITE: RatePolicy = { globalCapacity: 60, globalPerSecond: 1, clientCapacity: 20, clientPerSecond: 0.2 };
/** A save is `{ name, legs }` with at most 8 legs: far under this. */
export const BLENDS_BODY_MAX = 4_000;

/**
 * The signed-in perps account and the store for a blends route, or the response to send: 404 off the app site, 429 over
 * a limit, 401 signed out, 503 without a database. The address always comes from the session, never the request.
 */
export async function blendsAccess(request: Request, url: URL, clientAddress: string | undefined, kind: 'read' | 'write'): Promise<{ address: string; store: BlendsStore } | { response: Response }> {
  if (!isPerpsRequest(url, request)) return { response: perpsNotFound() };
  const policy = kind === 'read' ? BLENDS_READ : BLENDS_WRITE;
  const service = `blends-${kind}`;
  const wait = perpsRateLimit(service, clientIp(request, clientAddress), policy);
  if (wait) return { response: tooMany(wait) };
  const found = await requirePerpsAccount(request, url);
  if ('response' in found) return found;
  const address = found.account.address.toLowerCase();
  const accountWait = perpsAccountRateLimit(service, address, policy);
  if (accountWait) return { response: tooMany(accountWait) };
  const store = blendsStore();
  if (!store) return { response: perpsJson({ error: 'Not configured.' }, 503) };
  return { address, store };
}

/** The answer for a failed create / update. */
export function blendRefusal(reason: 'limit' | 'name-taken' | 'not-found'): Response {
  if (reason === 'limit') return perpsJson({ error: `At most ${BLEND_MAX_SAVED} baskets. Delete one first.` }, 409);
  if (reason === 'name-taken') return perpsJson({ error: 'You have a basket with this name.' }, 409);
  return perpsJson({ error: 'Basket not found.' }, 404);
}
