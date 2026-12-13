import type { Pool, PoolClient } from 'pg';
import { parseAbiItem } from 'viem';
import { database } from './db';
import { sharedRateLimit } from './redis';
import { TREAT_MAX_USD, TREAT_MIN_USD, treatConfig } from '../lib/treat/config';
import { publicClientFor, readGift, type Available, type GiftState, type OnChainGift } from '../lib/treat/client';
import { liveRelay, relayerAccount, type TreatRelay } from './treat-relayer';

/**
 * Treat (P2) records: the giver's list of gifts. The server keeps a gift only after reading it ON-CHAIN and checking
 * its giver is the signed-in account; it never sees or stores the link's secret. State is re-read from the chain (the
 * contract is the truth; this table is an index). Friends' addresses are stored only as "claimed by" for the giver.
 */
export type TreatRow = { network: string; id: string; amountUnits: string; expiresAt: number; giver: string; claimedBy: string | null; state: GiftState; updatedAt: number; claimKey?: string | null; retryAt?: number; claimedAt?: number | null };

/** What a free-gas request found (sponsorTake): granted, or why not ('owed': its last top-up has no gift yet). */
export type SponsorTake = 'ok' | 'no-quote' | 'account-limit' | 'busy' | 'owed';

export interface TreatStore {
  ensureSchema(): Promise<void>;
  upsert(row: TreatRow): Promise<void>;
  get(network: string, id: string): Promise<TreatRow | null>;
  listByGiver(network: string, giver: string, limit: number): Promise<TreatRow[]>;
  /** Open gifts whose 7 days are over and not deferred (oldest first): the worker returns them to their givers. */
  listExpiredOpen(network: string, now: number, limit: number): Promise<TreatRow[]>;
  /** A return that failed waits until `until` before the worker tries it again (others go first meanwhile). */
  deferReturn(network: string, id: string, until: number): Promise<void>;
  /**
   * Before a relayed create, atomically (per-account lock): an unused reservation of `usd` from the quote is TAKEN, or,
   * without one, the cap is checked and one is made taken. A taken reservation counts for the day whatever happens next,
   * so parallel creates can't share one quote. { ok, left } as reserve.
   */
  take(input: { account: string; network: string; usd: number; now: number; cap: number }): Promise<{ ok: boolean; left: number }>;
  /** The create was refused before anything was sent: its taken reservation is unused again (it expires as usual). */
  release(input: { account: string; network: string; usd: number; now: number }): Promise<void>;
  /** The newest unused quote not yet given free gas: its usd, else null. */
  pendingQuote(input: { account: string; network: string; now: number }): Promise<number | null>;
  /**
   * One free-gas top-up per quote, counted in the database (no Redis needed): marks the newest unused, unsponsored
   * reservation as sponsored unless the account had `perAccount` today or everyone `all` today, or its newest earlier
   * top-up was never followed by a gift ('owed': a quote is free, so top-ups must be paid for with real gifts).
   */
  sponsorTake(input: { account: string; network: string; now: number; perAccount: number; all: number }): Promise<SponsorTake>;
  /**
   * Daily gift cap (server-enforced BEFORE the escrow deposit): under a per-account lock, today's (UTC) total = gifts
   * recorded today + reservations made in the last RESERVE_MS that no gift used yet. When total + usd <= cap the amount is
   * reserved: { ok: true, left } (left after it); else { ok: false, left } (left before it). Throws when unreadable.
   */
  reserve(input: { account: string; network: string; usd: number; now: number; cap: number }): Promise<{ ok: boolean; left: number }>;
  /** A gift was recorded: it uses a taken reservation of its amount, else the oldest open one, else counts on its own. */
  confirm(input: { account: string; network: string; giftId: string; usd: number; now: number }): Promise<void>;
}

/** Most USD one account may put into gifts per UTC day (all gifts together). */
export const TREAT_DAILY_CAP_USD = 100;
/** An unused reservation (the gift was never made) stops counting after this long. */
export const RESERVE_MS = 15 * 60_000;
const DAY_MS = 86_400_000;
const dayStart = (now: number) => Math.floor(now / DAY_MS) * DAY_MS;
const cents = (usd: number) => Math.round(usd * 100) / 100;

export const TREAT_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS arcto_treat_gifts (
  network text NOT NULL,
  id numeric NOT NULL,
  amount_units numeric NOT NULL,
  expires_at bigint NOT NULL,
  giver text NOT NULL,
  claimed_by text,
  state text NOT NULL,
  updated_at bigint NOT NULL,
  PRIMARY KEY (network, id)
);
CREATE INDEX IF NOT EXISTS arcto_treat_gifts_giver ON arcto_treat_gifts (network, giver, id DESC);
ALTER TABLE arcto_treat_gifts ADD COLUMN IF NOT EXISTS claim_key text;
CREATE INDEX IF NOT EXISTS arcto_treat_gifts_open ON arcto_treat_gifts (network, state, expires_at);
CREATE TABLE IF NOT EXISTS arcto_treat_reservations (
  id bigserial PRIMARY KEY,
  network text NOT NULL,
  account text NOT NULL,
  usd numeric NOT NULL,
  created_at bigint NOT NULL,
  gift_id numeric
);
CREATE INDEX IF NOT EXISTS arcto_treat_reservations_account ON arcto_treat_reservations (network, account, created_at DESC);
ALTER TABLE arcto_treat_reservations ADD COLUMN IF NOT EXISTS sponsored boolean NOT NULL DEFAULT false;
ALTER TABLE arcto_treat_gifts ADD COLUMN IF NOT EXISTS retry_at bigint NOT NULL DEFAULT 0;
ALTER TABLE arcto_treat_gifts ADD COLUMN IF NOT EXISTS claimed_at bigint;`;
/** gift_id NULL: quoted, unused · TAKEN (0): a relayed create is using it (counts for the day) · N: used by gift N. */
const TAKEN = 0;

const fromRow = (r: Record<string, unknown>): TreatRow => ({
  network: String(r.network), id: String(r.id), amountUnits: String(r.amount_units), expiresAt: Number(r.expires_at), giver: String(r.giver),
  claimedBy: r.claimed_by == null ? null : String(r.claimed_by), state: String(r.state) as GiftState, updatedAt: Number(r.updated_at),
  claimKey: r.claim_key == null ? null : String(r.claim_key), retryAt: Number(r.retry_at ?? 0),
  // Gifts claimed before claimed_at existed: their last update was the claim.
  claimedAt: r.claimed_at != null ? Number(r.claimed_at) : String(r.state) === 'claimed' ? Number(r.updated_at) : null,
});

export function pgTreatStore(db: Pool): TreatStore {
  let ready: Promise<void> | null = null;
  const ensure = () => { ready ??= db.query(TREAT_SCHEMA_SQL).then(() => undefined).catch((e) => { ready = null; throw e; }); return ready; };
  /** One transaction under the account's cap lock (every reservation change goes through it). */
  async function locked<T>(account: string, network: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`treat-cap:${network}:${account}`]);
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
  /** Today's (UTC) counted total: used or taken reservations, plus unused ones still within RESERVE_MS. */
  async function dayTotal(client: PoolClient, account: string, network: string, now: number) {
    const { rows } = await client.query(`SELECT coalesce(sum(usd), 0)::float8 AS total FROM arcto_treat_reservations
      WHERE network=$1 AND account=$2 AND created_at >= $3 AND (gift_id IS NOT NULL OR created_at > $4)`, [network, account, dayStart(now), now - RESERVE_MS]);
    return Number(rows[0]?.total) || 0;
  }
  return {
    ensureSchema: ensure,
    async upsert(row) {
      await ensure();
      // A claimer once known stays (a later read that couldn't find the claim event mustn't wipe it); so does the claim time.
      const claimedAt = row.state === 'claimed' ? row.claimedAt ?? row.updatedAt : null;
      await db.query(`INSERT INTO arcto_treat_gifts (network, id, amount_units, expires_at, giver, claimed_by, state, updated_at, claim_key, claimed_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        ON CONFLICT (network, id) DO UPDATE SET claimed_by = coalesce($6, arcto_treat_gifts.claimed_by), state = $7, updated_at = $8,
          claim_key = coalesce(arcto_treat_gifts.claim_key, $9), claimed_at = coalesce(arcto_treat_gifts.claimed_at, $10)`,
      [row.network, row.id, row.amountUnits, row.expiresAt, row.giver, row.claimedBy, row.state, row.updatedAt, row.claimKey ?? null, claimedAt]);
    },
    async get(network, id) { await ensure(); const { rows } = await db.query('SELECT * FROM arcto_treat_gifts WHERE network = $1 AND id = $2', [network, id]); return rows[0] ? fromRow(rows[0]) : null; },
    async listByGiver(network, giver, limit) {
      await ensure();
      const { rows } = await db.query('SELECT * FROM arcto_treat_gifts WHERE network = $1 AND giver = $2 ORDER BY id DESC LIMIT $3', [network, giver, limit]);
      return rows.map(fromRow);
    },
    async listExpiredOpen(network, now, limit) {
      await ensure();
      const { rows } = await db.query(`SELECT * FROM arcto_treat_gifts WHERE network = $1 AND state = 'open' AND expires_at <= $2 AND retry_at <= $2
        ORDER BY expires_at LIMIT $3`, [network, now, limit]);
      return rows.map(fromRow);
    },
    async deferReturn(network, id, until) {
      await ensure();
      await db.query('UPDATE arcto_treat_gifts SET retry_at = $3 WHERE network = $1 AND id = $2', [network, id, until]);
    },
    async take({ account, network, usd, now, cap }) {
      await ensure();
      return locked(account, network, async (client) => {
        // The quote that got free gas first: its gift is what pays for the top-up (sponsorTake's 'owed').
        const quoted = await client.query(`UPDATE arcto_treat_reservations SET gift_id = $5 WHERE id = (
            SELECT id FROM arcto_treat_reservations WHERE network=$1 AND account=$2 AND gift_id IS NULL AND usd=$3 AND created_at > $4
            ORDER BY sponsored DESC, created_at LIMIT 1) RETURNING id`, [network, account, usd, now - RESERVE_MS, TAKEN]);
        const total = await dayTotal(client, account, network, now);
        if (quoted.rowCount) return { ok: true, left: Math.max(0, cents(cap - total)) };
        if (total + usd > cap + 1e-9) return { ok: false, left: Math.max(0, cents(cap - total)) };
        await client.query('INSERT INTO arcto_treat_reservations (network, account, usd, created_at, gift_id) VALUES ($1,$2,$3,$4,$5)', [network, account, usd, now, TAKEN]);
        return { ok: true, left: Math.max(0, cents(cap - total - usd)) };
      });
    },
    async release({ account, network, usd, now }) {
      await ensure();
      await db.query(`UPDATE arcto_treat_reservations SET gift_id = NULL WHERE id = (
          SELECT id FROM arcto_treat_reservations WHERE network=$1 AND account=$2 AND gift_id = $5 AND usd=$3 AND created_at > $4
          ORDER BY created_at DESC LIMIT 1)`, [network, account, usd, now - RESERVE_MS, TAKEN]);
    },
    async pendingQuote({ account, network, now }) {
      await ensure();
      const { rows } = await db.query(`SELECT usd::float8 AS usd FROM arcto_treat_reservations WHERE network=$1 AND account=$2 AND gift_id IS NULL
        AND NOT sponsored AND created_at > $3 ORDER BY created_at DESC LIMIT 1`, [network, account, now - RESERVE_MS]);
      return rows[0] ? Number(rows[0].usd) : null;
    },
    async sponsorTake({ account, network, now, perAccount, all }) {
      await ensure();
      return locked(account, network, async (client) => {
        const mine = await client.query(`SELECT count(*)::int AS n FROM arcto_treat_reservations WHERE network=$1 AND account=$2 AND sponsored AND created_at >= $3`,
          [network, account, dayStart(now)]);
        if (Number(mine.rows[0]?.n) >= perAccount) return 'account-limit' as const;
        // The newest earlier top-up must have been followed by a real gift (gift_id > 0; 0 = a create in flight).
        const owed = await client.query(`SELECT 1 FROM arcto_treat_reservations s WHERE s.network=$1 AND s.account=$2 AND s.sponsored
            AND s.created_at = (SELECT max(created_at) FROM arcto_treat_reservations WHERE network=$1 AND account=$2 AND sponsored)
            AND NOT EXISTS (SELECT 1 FROM arcto_treat_reservations g WHERE g.network=$1 AND g.account=$2 AND g.gift_id > 0 AND g.created_at >= s.created_at)
          LIMIT 1`, [network, account]);
        if (owed.rowCount) return 'owed' as const;
        // Everyone's daily count under one lock (taken after the account's, always in that order), so parallel accounts
        // can't each see 499 and all pass.
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`treat-sponsor:${network}`]);
        const everyone = await client.query(`SELECT count(*)::int AS n FROM arcto_treat_reservations WHERE network=$1 AND sponsored AND created_at >= $2`, [network, dayStart(now)]);
        if (Number(everyone.rows[0]?.n) >= all) return 'busy' as const;
        const marked = await client.query(`UPDATE arcto_treat_reservations SET sponsored = true WHERE id = (
            SELECT id FROM arcto_treat_reservations WHERE network=$1 AND account=$2 AND gift_id IS NULL AND NOT sponsored AND created_at > $3
            ORDER BY created_at DESC LIMIT 1) RETURNING id`, [network, account, now - RESERVE_MS]);
        return marked.rowCount ? 'ok' as const : 'no-quote' as const;
      });
    },
    async reserve({ account, network, usd, now, cap }) {
      await ensure();
      return locked(account, network, async (client) => {
        const total = await dayTotal(client, account, network, now);
        if (total + usd > cap + 1e-9) return { ok: false, left: Math.max(0, cents(cap - total)) };
        await client.query('INSERT INTO arcto_treat_reservations (network, account, usd, created_at) VALUES ($1,$2,$3,$4)', [network, account, usd, now]);
        return { ok: true, left: Math.max(0, cents(cap - total - usd)) };
      });
    },
    async confirm({ account, network, giftId, usd, now }) {
      await ensure();
      const { rowCount } = await db.query(`SELECT 1 FROM arcto_treat_reservations WHERE network=$1 AND account=$2 AND gift_id=$3`, [network, account, giftId]);
      if (rowCount) return;
      const used = await db.query(`UPDATE arcto_treat_reservations SET gift_id=$3 WHERE id = (
          SELECT id FROM arcto_treat_reservations WHERE network=$1 AND account=$2 AND usd=$4 AND created_at >= $6
            AND (gift_id = $7 OR (gift_id IS NULL AND created_at > $5))
          ORDER BY (gift_id IS NULL), sponsored DESC, created_at LIMIT 1) RETURNING id`, [network, account, giftId, usd, now - RESERVE_MS, dayStart(now) - DAY_MS, TAKEN]);
      if (!used.rowCount) await db.query('INSERT INTO arcto_treat_reservations (network, account, usd, created_at, gift_id) VALUES ($1,$2,$3,$4,$5)', [network, account, usd, now, giftId]);
    },
  };
}

export function memoryTreatStore() {
  const rows = new Map<string, TreatRow>();
  const reservations: Array<{ network: string; account: string; usd: number; createdAt: number; giftId: string | null; sponsored?: boolean }> = [];
  const sponsoredFirst = (a: { sponsored?: boolean; createdAt: number }, b: { sponsored?: boolean; createdAt: number }) =>
    Number(Boolean(b.sponsored)) - Number(Boolean(a.sponsored)) || a.createdAt - b.createdAt;
  const counted = (account: string, network: string, now: number) => reservations
    .filter((r) => r.network === network && r.account === account && r.createdAt >= dayStart(now) && (r.giftId !== null || r.createdAt > now - RESERVE_MS))
    .reduce((sum, r) => sum + r.usd, 0);
  const unused = (account: string, network: string, now: number) => reservations
    .filter((r) => r.network === network && r.account === account && r.giftId === null && r.createdAt > now - RESERVE_MS);
  const store: TreatStore & { rows: typeof rows; reservations: typeof reservations; fail?: boolean } = {
    rows, reservations,
    async reserve({ account, network, usd, now, cap }) {
      if (store.fail) throw new Error('db down');
      const total = counted(account, network, now);
      if (total + usd > cap + 1e-9) return { ok: false, left: Math.max(0, cents(cap - total)) };
      reservations.push({ network, account, usd, createdAt: now, giftId: null });
      return { ok: true, left: Math.max(0, cents(cap - total - usd)) };
    },
    async confirm({ account, network, giftId, usd, now }) {
      const mine = reservations.filter((r) => r.network === network && r.account === account);
      if (mine.some((r) => r.giftId === giftId)) return;
      const taken = mine.filter((r) => r.giftId === String(TAKEN) && r.usd === usd).sort((a, b) => a.createdAt - b.createdAt)[0];
      const open = taken ?? mine.filter((r) => r.giftId === null && r.usd === usd && r.createdAt > now - RESERVE_MS).sort(sponsoredFirst)[0];
      if (open) open.giftId = giftId; else reservations.push({ network, account, usd, createdAt: now, giftId });
    },
    async ensureSchema() {},
    async upsert(row) {
      const old = rows.get(`${row.network}:${row.id}`);
      const claimedAt = row.state === 'claimed' ? row.claimedAt ?? row.updatedAt : null;
      rows.set(`${row.network}:${row.id}`, old
        ? { ...old, claimedBy: row.claimedBy ?? old.claimedBy, state: row.state, updatedAt: row.updatedAt, claimKey: old.claimKey ?? row.claimKey ?? null, claimedAt: old.claimedAt ?? claimedAt }
        : { ...row, claimedAt });
    },
    async listExpiredOpen(network, now, limit) {
      return [...rows.values()].filter((r) => r.network === network && r.state === 'open' && r.expiresAt <= now && (r.retryAt ?? 0) <= now)
        .sort((a, b) => a.expiresAt - b.expiresAt).slice(0, limit).map((r) => ({ ...r }));
    },
    async deferReturn(network, id, until) { const row = rows.get(`${network}:${id}`); if (row) row.retryAt = until; },
    async take({ account, network, usd, now, cap }) {
      if (store.fail) throw new Error('db down');
      const quoted = unused(account, network, now).filter((r) => r.usd === usd).sort(sponsoredFirst)[0];
      if (quoted) { quoted.giftId = String(TAKEN); return { ok: true, left: Math.max(0, cents(cap - counted(account, network, now))) }; }
      const total = counted(account, network, now);
      if (total + usd > cap + 1e-9) return { ok: false, left: Math.max(0, cents(cap - total)) };
      reservations.push({ network, account, usd, createdAt: now, giftId: String(TAKEN) });
      return { ok: true, left: Math.max(0, cents(cap - total - usd)) };
    },
    async release({ account, network, usd, now }) {
      const taken = reservations.filter((r) => r.network === network && r.account === account && r.giftId === String(TAKEN) && r.usd === usd && r.createdAt > now - RESERVE_MS)
        .sort((a, b) => b.createdAt - a.createdAt)[0];
      if (taken) taken.giftId = null;
    },
    async pendingQuote({ account, network, now }) {
      const newest = unused(account, network, now).filter((r) => !r.sponsored).sort((a, b) => b.createdAt - a.createdAt)[0];
      return newest ? newest.usd : null;
    },
    async sponsorTake({ account, network, now, perAccount, all }) {
      const today = reservations.filter((r) => r.network === network && r.sponsored && r.createdAt >= dayStart(now));
      if (today.filter((r) => r.account === account).length >= perAccount) return 'account-limit';
      const mine = reservations.filter((r) => r.network === network && r.account === account);
      const last = mine.filter((r) => r.sponsored).sort((a, b) => b.createdAt - a.createdAt)[0];
      if (last && !mine.some((r) => r.giftId !== null && r.giftId !== String(TAKEN) && r.createdAt >= last.createdAt)) return 'owed';
      if (today.length >= all) return 'busy';
      const newest = unused(account, network, now).filter((r) => !r.sponsored).sort((a, b) => b.createdAt - a.createdAt)[0];
      if (!newest) return 'no-quote';
      newest.sponsored = true;
      return 'ok';
    },
    async get(network, id) { const row = rows.get(`${network}:${id}`); return row ? { ...row } : null; },
    async listByGiver(network, giver, limit) { return [...rows.values()].filter((r) => r.network === network && r.giver === giver).sort((a, b) => Number(b.id) - Number(a.id)).slice(0, limit); },
  };
  return store;
}

export type TreatDeps = {
  store: TreatStore;
  network: 'mainnet' | 'testnet';
  now: () => number;
  gift: (id: bigint) => Promise<OnChainGift>;
  /** The recipient of a claimed gift (from its GiftClaimed event), or null. */
  claimedBy: (id: bigint) => Promise<string | null>;
  /** Arcto's relayer (server/treat-relayer.ts), or null without TREAT_RELAYER_KEY: gifts are "Not available yet". */
  relay: TreatRelay | null;
  /** A shared counter: true while `key` has used fewer than `max` in the window (Redis; tests pass a fake). */
  allow: (name: string, key: string, max: number, windowSeconds: number) => Promise<boolean>;
  /** The gift `giver` made with `claimKey` (its GiftCreated event, both indexed), or null: finds gifts whose answer got lost. */
  findGift: (giver: string, claimKey: string) => Promise<bigint | null>;
};

let override: Partial<TreatDeps> | null = null;
export function setTreatDepsForTests(deps: Partial<TreatDeps> | null) { override = deps; }

const LOG_WINDOW_BLOCKS = 1_000_000n;
const CLAIMED_EVENT = parseAbiItem('event GiftClaimed(uint256 indexed id, address indexed recipient, uint256 amount, bool toTrading)');
const CREATED_EVENT = parseAbiItem('event GiftCreated(uint256 indexed id, address indexed giver, address indexed claimKey, uint256 amount, uint64 expiresAt)');

export function treatDeps(): TreatDeps | null {
  if (override?.store && override.gift) return { network: 'testnet', now: Date.now, claimedBy: async () => null, relay: null, allow: async () => true, findGift: async () => null, ...override } as TreatDeps;
  const config = treatConfig();
  const db = database();
  if (!config.available || !db) return null;
  const client = publicClientFor(config as Available);
  const account = relayerAccount();
  return {
    store: pgTreatStore(db), network: config.network, now: Date.now,
    relay: account ? liveRelay(config as Available, account) : null,
    allow: async (name, key, max, windowSeconds) => (await sharedRateLimit(name, key, max, windowSeconds).catch(() => 0)) === 0,
    gift: (id) => readGift(config as Available, id, client),
    claimedBy: async (id) => {
      // Bounded range (RPCs refuse huge ones): gifts live 7 days, so their claims are recent.
      const latest = await client.getBlockNumber().catch(() => 0n);
      const fromBlock = latest > LOG_WINDOW_BLOCKS ? latest - LOG_WINDOW_BLOCKS : 0n;
      const logs = await client.getLogs({ address: config.escrow, event: CLAIMED_EVENT, args: { id }, fromBlock }).catch(() => []);
      const recipient = logs[0]?.args.recipient;
      return recipient ? recipient.toLowerCase() : null;
    },
    findGift: async (giver, claimKey) => {
      const latest = await client.getBlockNumber();
      const fromBlock = latest > LOG_WINDOW_BLOCKS ? latest - LOG_WINDOW_BLOCKS : 0n;
      const logs = await client.getLogs({ address: config.escrow, event: CREATED_EVENT, args: { giver: giver as `0x${string}`, claimKey: claimKey as `0x${string}` }, fromBlock });
      return logs[0]?.args.id ?? null;
    },
    ...override,
  };
}

export const MAX_TRACKED = 50;
export class TreatError extends Error { constructor(message: string, readonly status = 400) { super(message); } }

/** The giver records a gift they just made. Refused unless the chain says this account is its giver. */
export async function recordGift(rawGiver: string, rawId: unknown, deps: TreatDeps, capAccount = rawGiver): Promise<TreatRow> {
  const giver = rawGiver.toLowerCase();
  const idText = String(rawId ?? '');
  if (!/^[1-9][0-9]{0,15}$/.test(idText)) throw new TreatError('Invalid gift.');
  const gift = await deps.gift(BigInt(idText));
  if (gift.state === 'none') throw new TreatError('Gift not found.', 404);
  if (gift.giver !== giver) throw new TreatError('Not your gift.', 403);
  await deps.store.ensureSchema();
  const row: TreatRow = {
    network: deps.network, id: idText, amountUnits: gift.amount.toString(), expiresAt: gift.expiresAt, giver,
    claimedBy: gift.state === 'claimed' ? await deps.claimedBy(gift.id) : null, state: gift.state, updatedAt: deps.now(), claimKey: gift.claimKey,
  };
  await deps.store.upsert(row);
  // The day's gift total: this gift uses its reservation (or counts on its own when it was made without one).
  await deps.store.confirm({ account: capAccount.toLowerCase(), network: deps.network, giftId: idText, usd: Number(gift.amount) / 1e6, now: deps.now() }).catch(() => undefined);
  return row;
}

/** The one line a gift over the daily cap shows. The day is UTC: the app adds the reader's clock to "00:00 UTC". */
export const capLine = (left: number) => (left > 0
  ? `Gifts are capped at $${TREAT_DAILY_CAP_USD} a day. $${left % 1 ? left.toFixed(2) : left} left until 00:00 UTC.`
  : `Gifts are capped at $${TREAT_DAILY_CAP_USD} a day. Try again after 00:00 UTC.`);

/**
 * Before the escrow deposit is signed: reserves `usd` under the account's daily cap (TREAT_DAILY_CAP_USD, all gifts of
 * the UTC day). Refused (429, capLine) past it; an unreadable store throws (the route answers 503: fail closed).
 */
export async function quoteGift(rawGiver: string, rawUsd: unknown, deps: TreatDeps): Promise<{ ok: true; leftToday: number }> {
  const usd = typeof rawUsd === 'number' && Number.isFinite(rawUsd) ? cents(rawUsd) : NaN;
  if (!(usd >= TREAT_MIN_USD && usd <= TREAT_MAX_USD)) throw new TreatError(`Pick $${TREAT_MIN_USD} to $${TREAT_MAX_USD}.`);
  await deps.store.ensureSchema();
  const answer = await deps.store.reserve({ account: rawGiver.toLowerCase(), network: deps.network, usd, now: deps.now(), cap: TREAT_DAILY_CAP_USD });
  if (!answer.ok) throw new TreatError(capLine(answer.left), 429);
  return { ok: true, leftToday: answer.left };
}

/**
 * `claimKey`: the open gift's claim key ADDRESS (public on-chain), so the giver's device can match a link it kept.
 * `claimedAt`: when it was claimed (ms). `claimedBy`: the claimer's public profile name, when they have one (else absent:
 * "a friend"); never their address.
 */
export type MyGift = {
  id: string; usd: number; expiresAt: number; state: GiftState; claimed: boolean; canTakeBack: boolean; claimKey?: string;
  claimedAt?: number; claimedBy?: { name: string; path: string };
};

/** Public profiles of these wallets (server/public-identity.ts), keyed by lower-case address. Tests pass a fake. */
export type NamesOf = (addresses: readonly string[]) => Promise<Map<string, { name: string; path: string }>>;
const liveNames: NamesOf = async (addresses) => {
  const { publicProfiles } = await import('./public-identity');
  return publicProfiles(addresses);
};

/** The giver's gifts, open ones re-read from the chain. No claimer addresses leave the server. */
export async function myGifts(rawGiver: string, deps: TreatDeps, namesOf: NamesOf = liveNames): Promise<MyGift[]> {
  const giver = rawGiver.toLowerCase();
  await deps.store.ensureSchema();
  const rows = await deps.store.listByGiver(deps.network, giver, MAX_TRACKED);
  const now = deps.now();
  const fresh = await Promise.all(rows.map((row) => (row.state === 'open' ? recordGift(giver, row.id, deps).catch(() => row) : Promise.resolve(row))));
  const claimers = fresh.filter((row) => row.state === 'claimed' && row.claimedBy).map((row) => row.claimedBy!);
  const names = claimers.length ? await namesOf(claimers).catch(() => new Map<string, { name: string; path: string }>()) : new Map<string, { name: string; path: string }>();
  const out: MyGift[] = [];
  for (const current of fresh) {
    const profile = current.claimedBy ? names.get(current.claimedBy.toLowerCase()) : undefined;
    out.push({
      id: current.id, usd: Number(current.amountUnits) / 1e6, expiresAt: current.expiresAt, state: current.state,
      claimed: current.state === 'claimed', canTakeBack: current.state === 'open' && current.expiresAt <= now,
      ...(current.state === 'open' && current.claimKey ? { claimKey: current.claimKey } : {}),
      ...(current.state === 'claimed' && current.claimedAt ? { claimedAt: current.claimedAt } : {}),
      ...(profile ? { claimedBy: { name: profile.name, path: profile.path } } : {}),
    });
  }
  return out;
}
