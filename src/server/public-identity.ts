import type { Pool } from 'pg';
import { database } from './db';
import { ensurePerpsAccountSchema, PERPS_MODEL, PERPS_NAMESPACE, type PerpsAccountRow } from './perps-accounts';
import { buildTrades, heavyCache, readFills, readFunding, withHeavySlot, type ClosedTrade, type FillRow, type FundingRow } from './markets-logbook';
import { pgArchiveStore } from './markets-archive';
import { accountMap } from './account-map';
import { hlNetwork, type HlNetworkName } from '../lib/markets/network';
import { checkUsername } from '../lib/usernames';
import {
  defaultAvatar, isAvatarId, MIN_CALL_USD, PROFILE_PAGE_SIZE, profilePath, publicNameProblem, publicView,
  type MyPublicProfile, type PublicCall, type PublicProfilePage, type PublicStats,
} from '../lib/identity';
import type { AvatarId as LibAvatarId, PublicProfile as LibPublicProfile } from '../lib/identity';

/**
 * F5 public identity (Markets plan §6.6; docs/p2-agent-brief.md "F5 contract"). Other P2 units import
 * `publicProfiles` / `publicProfileByName` and the types from here.
 *
 * - Opt-in, off by default: a row in arcto_public_profiles with is_public = true. No row, or is_public false = absent
 *   from every answer here = "Anonymous" everywhere.
 * - The name is the perps account's username (arcto_accounts.username, lib/usernames.ts rules) and must also pass the
 *   word filter (lib/identity.ts publicNameProblem), checked again on every read: a name that fails is not public.
 * - Avatar: one of AVATARS (lib/identity.ts), never an upload.
 * - Hiding is immediate on this instance (its cache entry is dropped) and on every other instance within CACHE_MS
 *   (30 s): well inside the ≤ 60 s rule. Nothing about a profile is kept in Redis or at the edge.
 * - Public answers never carry the address to other people's browsers: pass profiles through `publicView` (lib) before
 *   sending them out. The map here is keyed by address for server-side joins only.
 * - Results on the profile page come from our own fills archive (server/markets-archive.ts via markets-logbook.ts),
 *   never from polling Hyperliquid: % on closed calls, fees and funding included, calls from $10.
 * - Phase 6b (server/account-map.ts): one identity per account. Any wallet of an account resolves to the account's
 *   profile (display: a wallet table that can't be read falls back to the address itself, which can only show
 *   "Anonymous"), and the results cover the closed calls of all the account's wallets.
 */

export type AvatarId = LibAvatarId;
export type PublicProfile = LibPublicProfile;

const ADDRESS_RE = /^0x[0-9a-f]{40}$/;
/** Per-instance cache life. Two instances' caches together stay under the 60 s rule. */
export const CACHE_MS = 30_000;
const CACHE_MAX = 20_000;
/** Addresses per database query. */
const BATCH = 500;

/* ---------- Storage ---------- */

export type PublicRow = { address: string; username: string; avatar: string | null; createdAt: Date };
export type SettingsRow = { isPublic: boolean; avatar: string | null; publicSince: Date | null };

export interface IdentityStore {
  ensureSchema(): Promise<void>;
  settings(address: string): Promise<SettingsRow | null>;
  save(address: string, patch: { isPublic?: boolean; avatar?: string }, now: Date): Promise<void>;
  /** Public rows (with a username) among these lower-case addresses. */
  publicRows(addresses: readonly string[]): Promise<PublicRow[]>;
  /** The public row whose username is `name` (lower-case), or null. */
  publicRowByName(name: string): Promise<PublicRow | null>;
}

export const IDENTITY_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS arcto_public_profiles (
    address text PRIMARY KEY,
    is_public boolean NOT NULL DEFAULT false,
    avatar text,
    public_since timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS arcto_public_profiles_public_idx ON arcto_public_profiles (address) WHERE is_public;`;

type Queryable = Pick<Pool, 'query'>;
const rowFrom = (row: Record<string, unknown>): PublicRow => ({
  address: String(row.address), username: String(row.username), avatar: row.avatar == null ? null : String(row.avatar),
  createdAt: row.created_at ? new Date(row.created_at as string) : new Date(0),
});

/** Postgres store (additive schema, made on first use, after the perps-account schema it joins). */
export function pgIdentityStore(db: Queryable): IdentityStore {
  let ready: Promise<void> | null = null;
  const ensure = () => {
    ready ??= (async () => { await ensurePerpsAccountSchema(); await db.query(IDENTITY_SCHEMA_SQL); })().catch((error) => { ready = null; throw error; });
    return ready;
  };
  const JOIN = `FROM arcto_public_profiles p JOIN arcto_accounts a ON a.address = p.address AND a.namespace = '${PERPS_NAMESPACE}' AND a.model = '${PERPS_MODEL}'
    WHERE p.is_public AND a.username IS NOT NULL`;
  return {
    ensureSchema: ensure,
    async settings(address) {
      await ensure();
      const { rows } = await db.query('SELECT is_public, avatar, public_since FROM arcto_public_profiles WHERE address=$1', [address]);
      const row = rows[0];
      return row ? { isPublic: Boolean(row.is_public), avatar: row.avatar ?? null, publicSince: row.public_since ? new Date(row.public_since) : null } : null;
    },
    async save(address, patch, now) {
      await ensure();
      await db.query(`INSERT INTO arcto_public_profiles (address, is_public, avatar, public_since, updated_at)
          VALUES ($1, coalesce($2::boolean, false), $3, CASE WHEN $2::boolean THEN $4::timestamptz END, $4::timestamptz)
        ON CONFLICT (address) DO UPDATE SET
          is_public = coalesce($2::boolean, arcto_public_profiles.is_public),
          avatar = coalesce($3, arcto_public_profiles.avatar),
          public_since = CASE WHEN $2::boolean IS TRUE AND NOT arcto_public_profiles.is_public THEN $4::timestamptz
            WHEN $2::boolean IS FALSE THEN NULL ELSE arcto_public_profiles.public_since END,
          updated_at = $4::timestamptz`,
      [address, patch.isPublic ?? null, patch.avatar ?? null, now.toISOString()]);
    },
    async publicRows(addresses) {
      if (!addresses.length) return [];
      await ensure();
      const { rows } = await db.query(`SELECT p.address, a.username, p.avatar, a.created_at ${JOIN} AND p.address = ANY($1::text[])`, [addresses]);
      return rows.map(rowFrom);
    },
    async publicRowByName(name) {
      await ensure();
      const { rows } = await db.query(`SELECT p.address, a.username, p.avatar, a.created_at ${JOIN} AND lower(a.username) = $1 LIMIT 1`, [name]);
      return rows[0] ? rowFrom(rows[0]) : null;
    },
  };
}

/** In-memory store with the same rules (tests). `accounts` stands in for arcto_accounts. */
export function memoryIdentityStore(accounts: Array<{ address: string; username: string | null; createdAt?: Date }> = []) {
  const rows = new Map<string, SettingsRow>();
  const toPublic = (address: string): PublicRow | null => {
    const settings = rows.get(address);
    const account = accounts.find((a) => a.address === address);
    if (!settings?.isPublic || !account?.username) return null;
    return { address, username: account.username, avatar: settings.avatar, createdAt: account.createdAt ?? new Date(0) };
  };
  const store: IdentityStore & { rows: typeof rows; accounts: typeof accounts; reads: number } = {
    rows, accounts, reads: 0,
    async ensureSchema() {},
    async settings(address) { const row = rows.get(address); return row ? { ...row } : null; },
    async save(address, patch, now) {
      const prev = rows.get(address) ?? { isPublic: false, avatar: null, publicSince: null };
      const isPublic = patch.isPublic ?? prev.isPublic;
      rows.set(address, {
        isPublic, avatar: patch.avatar ?? prev.avatar,
        publicSince: patch.isPublic === true && !prev.isPublic ? now : patch.isPublic === false ? null : prev.publicSince,
      });
    },
    async publicRows(addresses) { store.reads += 1; return addresses.map(toPublic).filter((row): row is PublicRow => Boolean(row)); },
    async publicRowByName(name) {
      store.reads += 1;
      const account = accounts.find((a) => a.username?.toLowerCase() === name);
      return account ? toPublic(account.address) : null;
    },
  };
  return store;
}

let override: IdentityStore | null = null;
let pg: { db: Queryable; store: IdentityStore } | null = null;
/** Tests: use an in-memory store (null = back to Postgres). Clears the cache. */
export function setIdentityStoreForTests(store: IdentityStore | null) { override = store; clearIdentityCache(); }
/** The store, or null without a database (then nobody is public: fail closed). */
export function identityStore(): IdentityStore | null {
  if (override) return override;
  const db = database();
  if (!db) return null;
  if (!pg || pg.db !== db) pg = { db, store: pgIdentityStore(db) };
  return pg.store;
}

/* ---------- Cache (per instance, ≤ 30 s) ---------- */

type Entry = { at: number; value: PublicProfile | null };
const byAddress = new Map<string, Entry>();
const byName = new Map<string, Entry>();
let clock: () => number = Date.now;
/** Tests: a fake clock. */
export function setIdentityClockForTests(now: (() => number) | null) { clock = now ?? Date.now; }

function remember(map: Map<string, Entry>, key: string, value: PublicProfile | null) {
  map.delete(key);
  map.set(key, { at: clock(), value });
  while (map.size > CACHE_MAX) map.delete(map.keys().next().value as string);
}
const fresh = (entry: Entry | undefined) => (entry && clock() - entry.at < CACHE_MS ? entry : null);

export function clearIdentityCache() { byAddress.clear(); byName.clear(); }

/** Drops one account from this instance's cache (after its owner changed it). */
export function forgetPublicProfile(address: string) {
  const key = address.toLowerCase();
  byAddress.delete(key);
  // Names change rarely and the name map is small: drop it all, so an old name can't linger.
  byName.clear();
}

/** A stored row → the public profile, or null when its name fails the rules or the word filter. */
export function profileFromRow(row: PublicRow): PublicProfile | null {
  const check = checkUsername(row.username);
  if (!check.ok || publicNameProblem(check.username)) return null;
  const name = check.username;
  return {
    address: row.address.toLowerCase() as `0x${string}`,
    name,
    avatar: row.avatar && isAvatarId(row.avatar) ? row.avatar : defaultAvatar(name),
    path: profilePath(name),
  };
}

/* ---------- F5 contract ---------- */

/**
 * Only accounts whose public profile is ON; others are absent from the map. Batched, cached ~30 s per instance. Keyed by
 * each given address (lower case): a registered wallet gets its account's profile (whose `address` is the account's).
 */
export async function publicProfiles(addresses: readonly string[]): Promise<Map<string, PublicProfile>> {
  const given = [...new Set(addresses.map((a) => String(a ?? '').toLowerCase()).filter((a) => ADDRESS_RE.test(a)))];
  if (!given.length) return new Map();
  const accountOf = await accountMap().accountsOf(given, { lenient: true }).catch(() => new Map<string, string>());
  const byAccount = await accountProfiles([...new Set(given.map((a) => accountOf.get(a) ?? a))]);
  const out = new Map<string, PublicProfile>();
  for (const address of given) { const profile = byAccount.get(accountOf.get(address) ?? address); if (profile) out.set(address, profile); }
  return out;
}

/** publicProfiles for account keys (no wallet resolution). */
async function accountProfiles(wanted: readonly string[]): Promise<Map<string, PublicProfile>> {
  const out = new Map<string, PublicProfile>();
  if (!wanted.length) return out;
  const missing: string[] = [];
  for (const address of wanted) {
    const hit = fresh(byAddress.get(address));
    if (hit) { if (hit.value) out.set(address, hit.value); } else missing.push(address);
  }
  if (!missing.length) return out;
  const store = identityStore();
  if (!store) return out;
  try {
    for (let i = 0; i < missing.length; i += BATCH) {
      const chunk = missing.slice(i, i + BATCH);
      const rows = await store.publicRows(chunk);
      const found = new Map<string, PublicProfile>();
      for (const row of rows) { const profile = profileFromRow(row); if (profile) found.set(profile.address, profile); }
      for (const address of chunk) {
        const profile = found.get(address) ?? null;
        remember(byAddress, address, profile);
        if (profile) out.set(address, profile);
      }
    }
  } catch (error) {
    // Unreadable = nobody public (fail closed), not an error for the caller's board.
    console.error('[public-identity] read failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
  }
  return out;
}

export async function publicProfileByName(name: string): Promise<PublicProfile | null> {
  const check = checkUsername(name);
  if (!check.ok) return null;
  const key = check.username;
  const hit = fresh(byName.get(key));
  if (hit) return hit.value;
  const store = identityStore();
  if (!store) return null;
  try {
    const row = await store.publicRowByName(key);
    const profile = row ? profileFromRow(row) : null;
    remember(byName, key, profile);
    if (profile) remember(byAddress, profile.address, profile);
    return profile;
  } catch (error) {
    console.error('[public-identity] read failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return null;
  }
}

/* ---------- The account's own settings ---------- */

type Account = Pick<PerpsAccountRow, 'address' | 'username'>;

export async function myPublicProfile(store: IdentityStore, account: Account): Promise<MyPublicProfile> {
  const settings = await store.settings(account.address);
  const username = account.username ? account.username.toLowerCase() : null;
  const problem = publicNameProblem(username);
  const isPublic = Boolean(settings?.isPublic) && !problem;
  return {
    public: isPublic,
    avatar: settings?.avatar && isAvatarId(settings.avatar) ? settings.avatar : defaultAvatar(username ?? account.address),
    username,
    path: isPublic && username ? profilePath(username) : null,
    problem,
  };
}

export type UpdateResult = { ok: true; profile: MyPublicProfile } | { ok: false; status: number; error: string };

/** Turns the profile on or off and/or picks the avatar. `body`: { public?: boolean, avatar?: AvatarId }. */
export async function updatePublicProfile(store: IdentityStore, account: Account, body: Record<string, unknown>, now = new Date()): Promise<UpdateResult> {
  const hasPublic = Object.prototype.hasOwnProperty.call(body, 'public');
  const hasAvatar = Object.prototype.hasOwnProperty.call(body, 'avatar');
  if (!hasPublic && !hasAvatar) return { ok: false, status: 400, error: 'Nothing to change.' };
  if (hasPublic && typeof body.public !== 'boolean') return { ok: false, status: 400, error: 'Invalid request.' };
  if (hasAvatar && !isAvatarId(body.avatar)) return { ok: false, status: 400, error: 'Pick one of the avatars.' };
  if (body.public === true) {
    const problem = publicNameProblem(account.username);
    if (problem) return { ok: false, status: 400, error: problem };
  }
  await store.save(account.address, { isPublic: hasPublic ? body.public as boolean : undefined, avatar: hasAvatar ? body.avatar as string : undefined }, now);
  forgetPublicProfile(account.address);
  return { ok: true, profile: await myPublicProfile(store, account) };
}

/* ---------- Public results (from the fills archive) ---------- */

const round1 = (value: number) => Math.round(value * 10) / 10;
const EPS = 1e-9;

/** Coarse hold time (minutes): 5 min steps under an hour, hours under a day, then days. */
export function coarseMinutes(ms: number): number {
  const minutes = ms / 60_000;
  if (minutes < 60) return Math.max(1, Math.round(minutes / 5) * 5 || 1);
  if (minutes < 1_440) return Math.round(minutes / 60) * 60;
  return Math.round(minutes / 1_440) * 1_440;
}

/**
 * Pure: each closed trade's position value at entry = its largest size × the average price of its opening fills (buys
 * for a long, sells for a short, inside the trade's time). Trades whose opening fills are older than the archive use
 * the first fill they have. Keyed by trade id.
 */
export function entryValues(fills: readonly FillRow[], trades: readonly ClosedTrade[]): Map<string, number> {
  const byCoin = new Map<string, FillRow[]>();
  for (const fill of fills) {
    if (!(fill.sz > 0) || !(fill.px > 0)) continue;
    if (!byCoin.has(fill.coin)) byCoin.set(fill.coin, []);
    byCoin.get(fill.coin)!.push(fill);
  }
  for (const list of byCoin.values()) list.sort((a, b) => a.time - b.time);
  const tradesByCoin = new Map<string, ClosedTrade[]>();
  for (const trade of trades) {
    if (!tradesByCoin.has(trade.coin)) tradesByCoin.set(trade.coin, []);
    tradesByCoin.get(trade.coin)!.push(trade);
  }
  const out = new Map<string, number>();
  for (const [coin, list] of tradesByCoin) {
    const coinFills = byCoin.get(coin) ?? [];
    list.sort((a, b) => a.firstFillAt - b.firstFillAt);
    let start = 0;
    for (const trade of list) {
      while (start < coinFills.length && coinFills[start].time < trade.firstFillAt) start += 1;
      const opening = trade.side === 'long' ? 'B' : 'A';
      let qty = 0; let value = 0; let firstPx = 0;
      for (let j = start; j < coinFills.length && coinFills[j].time <= trade.closedAt; j += 1) {
        const fill = coinFills[j];
        if (!firstPx) firstPx = fill.px;
        if (fill.side === opening) { qty += fill.sz; value += fill.sz * fill.px; }
      }
      const px = qty > EPS ? value / qty : firstPx;
      if (px > 0 && trade.size > 0) out.set(trade.id, trade.size * px);
    }
  }
  return out;
}

/** Pure: closed trades → the public calls (from $10, oldest first, ids by position) and their stats. */
export function publicCalls(fills: readonly FillRow[], funding: readonly FundingRow[]): { calls: PublicCall[]; stats: PublicStats } {
  return publicCallsOfWallets([{ fills, funding }]);
}

/**
 * Pure (phase 6b): the public calls of one account from each wallet's fills and funding. Trades are rebuilt per wallet
 * (a position lives in one wallet), then merged by close time.
 */
export function publicCallsOfWallets(wallets: ReadonlyArray<{ fills: readonly FillRow[]; funding: readonly FundingRow[] }>): { calls: PublicCall[]; stats: PublicStats } {
  const all: Array<{ trade: ClosedTrade; value: number }> = [];
  for (const wallet of wallets) {
    const { closed } = buildTrades(wallet.fills, wallet.funding);
    const values = entryValues(wallet.fills, closed);
    for (const trade of closed) all.push({ trade, value: values.get(trade.id) ?? 0 });
  }
  all.sort((a, b) => a.trade.closedAt - b.trade.closedAt || a.trade.coin.localeCompare(b.trade.coin));
  const calls: PublicCall[] = [];
  let wins = 0; let losses = 0; let sum = 0;
  for (const { trade, value } of all) {
    if (value < MIN_CALL_USD) continue;
    const pct = (trade.result / value) * 100;
    if (!Number.isFinite(pct)) continue;
    if (trade.result > EPS) wins += 1; else if (trade.result < -EPS) losses += 1;
    sum += pct;
    calls.push({
      id: String(calls.length + 1), coin: trade.coin, side: trade.side, mode: trade.mode,
      closedDay: new Date(trade.closedAt).toISOString().slice(0, 10),
      heldMin: trade.openedAt == null ? null : coarseMinutes(Math.max(0, trade.closedAt - trade.openedAt)),
      pct: round1(pct), liquidated: trade.liquidated,
    });
  }
  const n = calls.length;
  return { calls, stats: { calls: n, wins, losses, winRate: n ? round1((wins / n) * 100) : null, avgPct: n ? round1(sum / n) : null } };
}

export type ResultsReader = {
  fills(network: HlNetworkName, address: string): Promise<FillRow[]>;
  funding(network: HlNetworkName, address: string, from: number): Promise<FundingRow[]>;
};

let readerOverride: ResultsReader | null = null;
/** Tests: replace the archive reads. */
export function setResultsReaderForTests(reader: ResultsReader | null) { readerOverride = reader; resultsCache.clear(); }

function liveReader(): ResultsReader | null {
  const db = database();
  if (!db) return null;
  let ready: Promise<void> | null = null;
  const ensure = () => (ready ??= pgArchiveStore(db).ensureSchema());
  return {
    async fills(network, address) { await ensure(); return readFills(db, network, address); },
    async funding(network, address, from) { await ensure(); return readFunding(db, network, address, { from }); },
  };
}

type Built = { calls: PublicCall[]; stats: PublicStats };
const resultsCache = heavyCache<Built>(64, 60_000);

/** Every public call of an address's account, over all its wallets (cached a minute per account and network). */
export async function publicResults(address: string, network: HlNetworkName = hlNetwork().name): Promise<Built> {
  const reader = readerOverride ?? liveReader();
  if (!reader) throw new Error('Database is not configured.');
  const map = accountMap();
  const account = await map.accountOf(address, { lenient: true });
  const wallets = await map.walletsOf(account, { lenient: true });
  const key = `${network}:${wallets.join(',')}`;
  return resultsCache.get(key, () => withHeavySlot(async () => {
    const sets = await Promise.all(wallets.map(async (wallet) => {
      const fills = await reader.fills(network, wallet);
      const funding = fills.length ? await reader.funding(network, wallet, fills[0].time) : [];
      return { fills, funding };
    }));
    return publicCallsOfWallets(sets);
  }));
}

/**
 * The public profile page's data, or null when `name` isn't public. Newest calls first, PROFILE_PAGE_SIZE per page.
 * `since` is the month the account was made (no day: less to match on).
 */
export async function publicProfilePage(name: string, page = 0, network: HlNetworkName = hlNetwork().name): Promise<PublicProfilePage | null> {
  const profile = await publicProfileByName(name);
  if (!profile) return null;
  const store = identityStore();
  if (!store) return null;
  const row = await store.publicRowByName(profile.name);
  if (!row) return null;
  const [{ calls, stats }, tier] = await Promise.all([
    publicResults(profile.address, network),
    // The account's tier (Standard · Pro · Elite): a word, never the volume behind it. Unreadable: left out.
    import('./fee-tier').then(({ feeTierFor }) => feeTierFor(profile.address, { scope: 'account' })).then((info) => info.tier).catch(() => undefined),
  ]);
  const newest = calls.slice().reverse();
  const safePage = Math.max(0, Math.min(10_000, Math.floor(page) || 0));
  const slice = newest.slice(safePage * PROFILE_PAGE_SIZE, (safePage + 1) * PROFILE_PAGE_SIZE);
  return {
    profile: { ...publicView(profile), since: row.createdAt.toISOString().slice(0, 7) },
    network,
    ...(tier ? { tier } : {}),
    stats,
    calls: slice,
    total: newest.length,
    nextPage: (safePage + 1) * PROFILE_PAGE_SIZE < newest.length ? safePage + 1 : null,
  };
}

/** Title and description for "/p/<name>" (server-rendered meta; [...page].astro). Null = not public (404). */
export async function profilePageMeta(name: string): Promise<{ title: string; description: string } | null> {
  const profile = await publicProfileByName(name);
  return profile ? { title: `@${profile.name}`, description: `@${profile.name}: public results on closed trades, wins and losses.` } : null;
}
