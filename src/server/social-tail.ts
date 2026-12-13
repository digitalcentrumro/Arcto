import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { database } from './db';
import { macEqual, macOf, socialKey } from './social-secret';
import { accountMap } from './account-map';
import { hlInfo, inBackoff, type Network } from './markets-positions';
import { publicProfiles, publicResults } from './public-identity';
import { hlNetwork } from '../lib/markets/network';
import { publicView, type PublicCall, type PublicProfileView } from '../lib/identity';
import {
  cleanLegs, decodeTailBody, encodeTailBody, isTailCoin, splitTailToken, tailDay, tailHref, tailPlan, TAIL_MAX_LEGS, TAIL_TTL_MS, TAIL_VERSION,
  type TailKind, type TailLeg, type TailPayload, type TailPlan,
} from '../lib/social/tail';

/**
 * Social v2 tail links (docs/arcto-v2-plan.md step 4). The server makes and checks the HMAC of a tail token
 * (lib/social/tail.ts has the pure encoding); keys come from SERVER_KEY_SECRET (social-secret.ts): without it nothing is
 * signed or trusted (fail closed).
 *
 *  - Create (signed in; the session's WALLET shares): trade / basket legs are read from Hyperliquid for that wallet (the
 *    client never supplies entry or leverage), a result from the account's own closed calls (fills archive). The token
 *    carries an opaque id and coarse data only (lib/social/tail.ts: entry to 3 significant digits, the day). The row for
 *    the id keeps the sharer, whether they were public at share time (`named`) and the dollars (only then).
 *  - View (anyone, app site): signature, network and age checked; the sharer's name and the dollars come from the row,
 *    only when they were public at share time AND still are (re-checked on every view; unreadable = not shown). Never an
 *    address.
 *  - Counts per sharer (creator stats): views (one per viewer IP and link per 6 h, rate-limited) and tails (one per
 *    viewer account and link; the sharer's own account never counts).
 */

const PACK_RE = /^[a-z0-9-]{1,40}$/;

export class TailError extends Error { constructor(message: string, readonly status = 400) { super(message); } }

/* ---------- Signing ---------- */

const MAC_BYTES = 16;
const macInput = (body: string) => `tail:v${TAIL_VERSION}:${body}`;

/** "<body>.<sig>" for a payload. Throws TailError 503 without a key (fail closed). */
export function signTail(payload: TailPayload, key: Buffer | null = socialKey('arcto-social-tail-v1')): string {
  if (!key) throw new TailError('Sharing is unavailable right now.', 503);
  const body = encodeTailBody(payload);
  return `${body}.${macOf(key, macInput(body), MAC_BYTES)}`;
}

/** The payload of a token whose signature, network and age check out; else null. */
export function verifyTail(token: unknown, opts: { key: Buffer | null; network: Network; now: number }): TailPayload | null {
  if (!opts.key) return null;
  const parts = splitTailToken(token);
  if (!parts) return null;
  if (!macEqual(parts.sig, macOf(opts.key, macInput(parts.body), MAC_BYTES))) return null;
  const payload = decodeTailBody(parts.body);
  if (!payload || payload.network !== opts.network) return null;
  if (payload.at > opts.now + 5 * 60_000) return null;
  return payload;
}

/* ---------- Storage ---------- */

/** `named`: the sharer's profile was public at share time; `usd`: the position value then (only when named). */
export type TailRow = { id: string; network: string; sharer: string; kind: TailKind; coins: string; named: boolean; usd: number | null; views: number; tails: number; createdAt: number };
export type SharerStats = { shares: number; views: number; tails: number };

export interface TailStore {
  ensureSchema(): Promise<void>;
  insert(row: Omit<TailRow, 'views' | 'tails'>): Promise<void>;
  get(id: string): Promise<TailRow | null>;
  addView(id: string): Promise<void>;
  /** One tail per viewer account and link; the sharer's own account never counts. True when counted now. */
  addTaker(id: string, account: string, at: number): Promise<boolean>;
  stats(network: string, sharers: readonly string[]): Promise<SharerStats>;
}

export const TAILS_SQL = `
CREATE TABLE IF NOT EXISTS arcto_social_tails (
  id text PRIMARY KEY, network text NOT NULL, sharer text NOT NULL, kind text NOT NULL, coins text NOT NULL,
  views integer NOT NULL DEFAULT 0, tails integer NOT NULL DEFAULT 0, created_at bigint NOT NULL
);
ALTER TABLE arcto_social_tails ADD COLUMN IF NOT EXISTS named boolean NOT NULL DEFAULT false;
ALTER TABLE arcto_social_tails ADD COLUMN IF NOT EXISTS usd numeric;
CREATE INDEX IF NOT EXISTS arcto_social_tails_sharer ON arcto_social_tails (network, sharer, created_at DESC);
CREATE TABLE IF NOT EXISTS arcto_social_tail_takers (
  tail_id text NOT NULL REFERENCES arcto_social_tails(id) ON DELETE CASCADE, account text NOT NULL, at bigint NOT NULL,
  PRIMARY KEY (tail_id, account)
);`;

const tailRow = (r: Record<string, unknown>): TailRow => ({
  id: String(r.id), network: String(r.network), sharer: String(r.sharer), kind: String(r.kind) as TailKind, coins: String(r.coins),
  named: r.named === true, usd: r.usd == null || !Number.isFinite(Number(r.usd)) ? null : Number(r.usd),
  views: Number(r.views) || 0, tails: Number(r.tails) || 0, createdAt: Number(r.created_at),
});

export function pgTailStore(db: Pick<Pool, 'query'>): TailStore {
  let ready: Promise<void> | null = null;
  const ensure = () => { ready ??= db.query(TAILS_SQL).then(() => undefined).catch((e) => { ready = null; throw e; }); return ready; };
  return {
    ensureSchema: ensure,
    async insert(r) {
      await ensure();
      // Idempotent: a crew feed's tail id is derived from the call (feedTail), so the same call may be inserted again.
      await db.query('INSERT INTO arcto_social_tails (id, network, sharer, kind, coins, named, usd, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING', [r.id, r.network, r.sharer, r.kind, r.coins, r.named, r.named ? r.usd : null, r.createdAt]);
    },
    async get(id) { await ensure(); const { rows } = await db.query('SELECT * FROM arcto_social_tails WHERE id=$1', [id]); return rows[0] ? tailRow(rows[0]) : null; },
    async addView(id) { await ensure(); await db.query('UPDATE arcto_social_tails SET views = views + 1 WHERE id=$1', [id]); },
    async addTaker(id, account, at) {
      await ensure();
      const { rowCount } = await db.query(`WITH ins AS (
          INSERT INTO arcto_social_tail_takers (tail_id, account, at)
          SELECT $1, $2, $3 WHERE EXISTS (SELECT 1 FROM arcto_social_tails WHERE id = $1 AND sharer <> $2)
          ON CONFLICT DO NOTHING RETURNING 1)
        UPDATE arcto_social_tails SET tails = tails + 1 WHERE id = $1 AND EXISTS (SELECT 1 FROM ins)`, [id, account, at]);
      return Boolean(rowCount);
    },
    async stats(network, sharers) {
      if (!sharers.length) return { shares: 0, views: 0, tails: 0 };
      await ensure();
      const { rows } = await db.query(`SELECT count(*)::int AS shares, coalesce(sum(views),0)::int AS views, coalesce(sum(tails),0)::int AS tails
        FROM arcto_social_tails WHERE network=$1 AND sharer = ANY($2::text[])`, [network, sharers]);
      return { shares: Number(rows[0]?.shares) || 0, views: Number(rows[0]?.views) || 0, tails: Number(rows[0]?.tails) || 0 };
    },
  };
}

export function memoryTailStore() {
  const rows = new Map<string, TailRow>();
  const takers = new Set<string>();
  const store: TailStore & { rows: typeof rows; fail: boolean } = {
    rows, fail: false,
    async ensureSchema() {},
    async insert(r) { if (store.fail) throw new Error('db down'); if (!rows.has(r.id)) rows.set(r.id, { ...r, usd: r.named ? r.usd : null, views: 0, tails: 0 }); },
    async get(id) { if (store.fail) throw new Error('db down'); const r = rows.get(id); return r ? { ...r } : null; },
    async addView(id) { const r = rows.get(id); if (r) r.views += 1; },
    async addTaker(id, account, _at) {
      const r = rows.get(id);
      if (!r || r.sharer === account || takers.has(`${id}:${account}`)) return false;
      takers.add(`${id}:${account}`); r.tails += 1; return true;
    },
    async stats(network, sharers) {
      const list = [...rows.values()].filter((r) => r.network === network && sharers.includes(r.sharer));
      return { shares: list.length, views: list.reduce((s, r) => s + r.views, 0), tails: list.reduce((s, r) => s + r.tails, 0) };
    },
  };
  return store;
}

/* ---------- Deps ---------- */

/** One open position of the sharer's wallet, as read from Hyperliquid. */
export type HeldLeg = { side: 'up' | 'down'; entry: number; leverage: number | null; usd: number; pct: number | null };

export type TailDeps = {
  store: TailStore | null;
  network: Network;
  now: () => number;
  key: () => Buffer | null;
  random: () => string;
  /** The wallet's open positions among these coins. THROWS when they can't be read (nothing is shared on a guess). */
  positions: (wallet: string, coins: readonly string[]) => Promise<Map<string, HeldLeg>>;
  /** The account's closed calls (all its wallets), oldest first. */
  results: (account: string) => Promise<PublicCall[]>;
  /** The account's public profile, or null (private, or unreadable: fail closed). */
  profile: (address: string) => Promise<PublicProfileView | null>;
  /** The account of a wallet (strict: throws when unreadable). */
  accountOf: (wallet: string) => Promise<string>;
  /** The account's invite code for ?ref=, or null. */
  inviteCode: (account: string) => Promise<string | null>;
};

let override: Partial<TailDeps> | null = null;
export function setTailDepsForTests(deps: Partial<TailDeps> | null) { override = deps; }

type ClearinghouseState = { assetPositions?: Array<{ position?: { coin?: string; szi?: string; entryPx?: string; positionValue?: string; unrealizedPnl?: string; marginUsed?: string; leverage?: { value?: number } } }> };

/** Pure: clearinghouse states → held legs per coin (only the coins asked for). */
export function heldLegs(states: readonly unknown[], coins: readonly string[]): Map<string, HeldLeg> {
  const want = new Set(coins);
  const out = new Map<string, HeldLeg>();
  for (const state of states) {
    const s = state as ClearinghouseState | null;
    if (!s || !Array.isArray(s.assetPositions)) throw new Error('Couldn’t read positions');
    for (const item of s.assetPositions) {
      const p = item?.position;
      const size = Number(p?.szi);
      if (!p?.coin || !want.has(p.coin) || !Number.isFinite(size) || !size) continue;
      const entry = Number(p.entryPx); const usd = Math.abs(Number(p.positionValue));
      const pnl = Number(p.unrealizedPnl); const margin = Number(p.marginUsed);
      if (!(entry > 0) || !(usd > 0)) continue;
      const leverage = Number(p.leverage?.value);
      out.set(p.coin, {
        side: size > 0 ? 'up' : 'down', entry, usd,
        leverage: Number.isFinite(leverage) && leverage >= 1 ? leverage : null,
        pct: margin > 0 && Number.isFinite(pnl) ? Math.round((pnl / margin) * 1000) / 10 : null,
      });
    }
  }
  return out;
}

export function tailDeps(): TailDeps {
  const db = override?.store !== undefined ? null : database();
  const network = hlNetwork().name as Network;
  return {
    store: db ? pgTailStore(db) : null, network, now: Date.now,
    key: () => socialKey('arcto-social-tail-v1'),
    random: () => randomBytes(9).toString('base64url'),
    positions: async (wallet, coins) => {
      if (await inBackoff().catch(() => false)) throw new Error('Hyperliquid is busy');
      const dexes = [...new Set(coins.map((c) => (c.includes(':') ? c.slice(0, c.indexOf(':')) : '')))];
      const states = await Promise.all(dexes.map((dex) => hlInfo<unknown>(network, dex ? { type: 'clearinghouseState', user: wallet, dex } : { type: 'clearinghouseState', user: wallet })));
      return heldLegs(states, coins);
    },
    results: async (account) => (await publicResults(account, network)).calls,
    profile: async (address) => { const p = (await publicProfiles([address])).get(address.toLowerCase()); return p ? publicView(p) : null; },
    accountOf: (wallet) => accountMap().accountOf(wallet),
    inviteCode: async (account) => {
      if (!db) return null;
      const { inviteCodeFor } = await import('./fee-tier');
      return inviteCodeFor(db, account);
    },
    ...override,
  };
}

/* ---------- Create ---------- */

export type CreatedTail = { token: string; link: string; expiresAt: number };

/**
 * Makes and records one tail payload for `sharer` (an account). Used by the share route and the crew Telegram bot.
 * `named`: the sharer's profile is public now (their name and `usd` may be shown on views, from the row, while it stays
 * public). Neither goes in the token.
 */
export async function issueTail(sharer: string, input: { kind: TailKind; legs: TailLeg[]; pct: number | null; usd: number | null; pack: string | null; named: boolean }, deps: TailDeps): Promise<CreatedTail & { payload: TailPayload }> {
  if (!deps.store) throw new TailError('Sharing is unavailable right now.', 503);
  const now = deps.now();
  const payload: TailPayload = {
    v: TAIL_VERSION, id: deps.random(), kind: input.kind, network: deps.network, legs: input.legs, pct: input.pct,
    pack: input.pack, at: tailDay(now),
  };
  const token = signTail(payload, deps.key());
  const usd = input.named && input.usd != null && Number.isFinite(input.usd) ? Math.round(input.usd) : null;
  await deps.store.insert({ id: payload.id, network: deps.network, sharer, kind: payload.kind, coins: payload.legs.map((l) => l.coin).join(','), named: input.named, usd, createdAt: now });
  const ref = await deps.inviteCode(sharer).catch(() => null);
  return { token, link: tailHref(payload, token, ref), expiresAt: payload.at + TAIL_TTL_MS, payload };
}

/** Crew feed tail ids already written by this process (a re-insert is harmless; this only saves the write). */
const feedIds = new Set<string>();

/**
 * The tail token of one crew member's open call in the crew feed, so "Join" from the feed counts as a tail of that member
 * (recordTailed). The id is derived from the call (HMAC over network, sharer account, coin, side, open time), so every
 * read of the feed gives the same link and writes its row at most once. Not named (the crew already knows who it is; the
 * tail page shows no name or dollars), no entry. null when sharing is unavailable (no key or store) or on any error.
 */
export async function feedTail(sharer: string, call: { coin: string; side: 'up' | 'down'; leverage: number | null; openedAt: number }, deps: TailDeps): Promise<string | null> {
  try {
    const key = deps.key();
    if (!key || !deps.store) return null;
    const legs = cleanLegs([{ coin: call.coin, side: call.side, entry: null, leverage: call.leverage, weight: 1 }]);
    if (!legs) return null;
    const id = macOf(key, `crew-feed:${deps.network}:${sharer.toLowerCase()}:${call.coin}:${call.side}:${Math.floor(call.openedAt)}`, 9);
    const now = deps.now();
    const payload: TailPayload = { v: TAIL_VERSION, id, kind: 'trade', network: deps.network, legs, pct: null, pack: null, at: tailDay(now) };
    const token = signTail(payload, key);
    if (!feedIds.has(id)) {
      await deps.store.insert({ id, network: deps.network, sharer: sharer.toLowerCase(), kind: 'trade', coins: call.coin, named: false, usd: null, createdAt: now });
      if (feedIds.size > 5_000) feedIds.clear();
      feedIds.add(id);
    }
    return token;
  } catch {
    return null;
  }
}

/**
 * POST body → a tail link for the session's wallet:
 *   { kind: 'trade', coin }                       one open trade of this wallet
 *   { kind: 'basket', coins: [...], pack? }       2–8 open trades of this wallet (weights = their value split)
 *   { kind: 'result', coin, side? }               the account's newest closed call on that coin
 * Optional `showUsd: true` (trade / basket): the dollars are stored (and shown while the sharer is public); otherwise
 * never stored.
 */
export async function createTail(wallet: string, body: Record<string, unknown>, deps: TailDeps): Promise<CreatedTail> {
  const kind = body.kind;
  if (kind !== 'trade' && kind !== 'basket' && kind !== 'result') throw new TailError('Invalid request.');
  const coins = kind === 'basket' ? (Array.isArray(body.coins) ? body.coins : []) : [body.coin];
  if (!coins.length || coins.length > TAIL_MAX_LEGS || !coins.every(isTailCoin) || new Set(coins).size !== coins.length) throw new TailError('Invalid request.');
  if (kind === 'basket' && coins.length < 2) throw new TailError('A basket has 2 or more coins.');
  const pack = kind === 'basket' && typeof body.pack === 'string' && PACK_RE.test(body.pack) ? body.pack : null;
  const side = body.side === 'up' || body.side === 'down' ? body.side : null;
  if (body.showUsd !== undefined && typeof body.showUsd !== 'boolean') throw new TailError('Invalid request.');
  const showUsd = body.showUsd === true;
  let account: string;
  try { account = await deps.accountOf(wallet); } catch { throw new TailError('Sharing is unavailable right now.', 503); }
  const named = Boolean(await deps.profile(account).catch(() => null));

  if (kind === 'result') {
    let calls: PublicCall[];
    try { calls = await deps.results(account); } catch { throw new TailError('Couldn’t read your results. Try again.', 503); }
    const call = [...calls].reverse().find((c) => c.coin === coins[0] && (!side || (c.side === 'long') === (side === 'up')));
    if (!call) throw new TailError('No closed trade on that coin yet.', 404);
    const legs = cleanLegs([{ coin: call.coin, side: call.side === 'long' ? 'up' : 'down', entry: null, leverage: null }])!;
    const { payload: _p, ...made } = await issueTail(account, { kind, legs, pct: call.pct, usd: null, pack: null, named }, deps);
    return made;
  }

  let held: Map<string, HeldLeg>;
  try { held = await deps.positions(wallet, coins as string[]); } catch { throw new TailError('Couldn’t read your trades. Try again.', 503); }
  const missing = (coins as string[]).find((c) => !held.has(c));
  if (missing) throw new TailError(`Open ${missing.includes(':') ? missing.slice(missing.indexOf(':') + 1) : missing} first.`, 400);
  const legs = cleanLegs((coins as string[]).map((coin) => { const h = held.get(coin)!; return { coin, side: h.side, entry: h.entry, leverage: h.leverage, weight: h.usd }; }));
  if (!legs) throw new TailError('Invalid request.');
  const usd = showUsd ? (coins as string[]).reduce((s, c) => s + held.get(c)!.usd, 0) : null;
  const pct = kind === 'trade' ? held.get(coins[0] as string)!.pct : null;
  const { payload: _p, ...made } = await issueTail(account, { kind, legs, pct, usd, pack, named }, deps);
  return made;
}

/* ---------- View and tail ---------- */

export type TailView = {
  tail: {
    kind: TailKind; legs: TailLeg[]; pct: number | null; pack: string | null;
    /** The UTC day it was shared (ms at 00:00 UTC). */
    sharedAt: number;
    /** Only when the sharer was public at share time and still is (from the row, never the token). */
    usd: number | null;
    sharer: PublicProfileView | null;
  };
  plan: TailPlan;
  network: Network;
};

function checked(token: unknown, deps: TailDeps): TailPayload {
  const payload = verifyTail(token, { key: deps.key(), network: deps.network, now: deps.now() });
  if (!payload) throw new TailError('This link isn’t valid.', 404);
  if (deps.now() - payload.at > TAIL_TTL_MS) throw new TailError('This link expired.', 410);
  return payload;
}

/** What a viewer sees. `countView(id)`: true when this view should count (the route allows one per IP and link a while). */
export async function viewTail(token: string, deps: TailDeps, countView?: (id: string) => Promise<boolean>): Promise<TailView> {
  const payload = checked(token, deps);
  const row = deps.store ? await deps.store.get(payload.id).catch(() => null) : null;
  // The sharer (and dollars) only when public at share time AND still public; unreadable = not shown.
  const sharer = row?.named ? await deps.profile(row.sharer).catch(() => null) : null;
  if (row && countView && (await countView(payload.id).catch(() => false))) await deps.store!.addView(payload.id).catch(() => undefined);
  return {
    tail: { kind: payload.kind, legs: payload.legs, pct: payload.pct, usd: sharer ? row?.usd ?? null : null, pack: payload.pack, sharedAt: payload.at, sharer },
    plan: tailPlan(payload, token),
    network: deps.network,
  };
}

/** The viewer (an account) tailed it: counted once per account and link, never the sharer's own. */
export async function recordTailed(token: string, viewerWallet: string, deps: TailDeps): Promise<{ counted: boolean }> {
  const payload = checked(token, deps);
  if (!deps.store) throw new TailError('Unavailable right now.', 503);
  let account: string;
  try { account = await deps.accountOf(viewerWallet); } catch { throw new TailError('Unavailable right now.', 503); }
  const row = await deps.store.get(payload.id);
  if (!row) throw new TailError('This link isn’t valid.', 404);
  return { counted: await deps.store.addTaker(payload.id, account, deps.now()) };
}
