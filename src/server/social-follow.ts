import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { database } from './db';
import { sharedRateLimit } from './redis';
import { accountMap } from './account-map';
import { identityStore, profileFromRow, publicProfileByName, publicResults } from './public-identity';
import { PERPS_NAMESPACE, perpsStore } from './perps-accounts';
import {
  COPY_BUDGETS, CopyError, liquidAllowlist, LOSS_LIMITS, liveCopyLegs, ONE_COPY, pgCopyStore, runningCopies, spaceCopyLock, TRADER_TABLES,
  type CopyDeps, type CopyEvent, type CopyStore, type Follow, type LeaderPos, type SpaceLock,
} from './markets-mirror-copy';
import type { Network } from './markets-positions';
import { newGroupId } from '../lib/markets/engine/tags';
import { ENGINE_MAINNET_ALLOWED } from '../lib/markets/engine-client';
import { hlNetwork } from '../lib/markets/network';
import type { PublicCall } from '../lib/identity';

/**
 * Social v2 "Follow a trader" (docs/arcto-v2-plan.md step 4): Mirror copy (server/markets-mirror-copy.ts) with an Arcto
 * account as the leader instead of a vault. Everything that guards money is Mirror copy's own engine and live legs:
 *  - the follower's Space (wallet) trades through ITS Auto trading key (server-key.ts: per-trade / per-day limits,
 *    sanctions, kill switch, mainnet lock ENGINE_MAINNET_ALLOWED), orders tagged 'mirror' + the follow's own group;
 *  - budget + caps (1× per coin, 5× in all, leverage ≤ 5), liquid markets only (24 h volume ≥ $50M; testnet BTC, ETH,
 *    SOL too), loss limit (closed from the follow's own fills, liquidations included, + open) closes the copy and stops;
 *    a refused Auto trading key stops the follow once (one notification);
 *  - phase-1 share rules: an open against the coin's trade is skipped ("You’re Down on BTC. Skipped.") and the follower
 *    is notified; closes only ever take the follow's own share; worker weight budget per read.
 * The leader:
 *  - needs a track record: ≥ TRACK_MIN_CALLS closed calls over ≥ TRACK_MIN_DAYS days (our fills archive), else
 *    "Not enough track record yet." (checked when a follow starts; the creator page's Follow button too);
 *  - opts in with "Allow copying" (account setting, OFF by default) AND has a public profile. Both are re-checked every
 *    tick; when either is off the follower's copy is closed and the follow stops ("@name stopped sharing.").
 *  - is read across all the account's wallets (account-map.ts, strict): the sum of their main-dex positions as shares of
 *    their summed account value. A read that fails skips the tick (nothing traded on a guess).
 *  - never has their address sent anywhere: the follower sees the leader's public name only.
 * One copy per Space: a Space with a running vault copy (or trader follow) can't start another (both tables are checked;
 * each table's unique partial index refuses a second running row).
 */
export { TRADER_TABLES };
export const TRACK_MIN_CALLS = 20;
export const TRACK_MIN_DAYS = 14;
export const NO_TRACK_RECORD = 'Not enough track record yet.';
export const FOLLOW_PAGE = '/social?tab=following';
/** Hyperliquid weight of one leader wallet read (clearinghouseState). */
export const LEADER_READ_WEIGHT = 2;
export const MAX_LEADER_WALLETS = 5;

/* ---------- Leader opt-in ("Allow copying") ---------- */

export interface CopyOptInStore {
  ensureSchema(): Promise<void>;
  /** Throws when unreadable. */
  get(account: string): Promise<boolean>;
  set(account: string, allow: boolean, now: number): Promise<void>;
}

export const OPTIN_SQL = `CREATE TABLE IF NOT EXISTS arcto_copy_optin (account text PRIMARY KEY, allow boolean NOT NULL DEFAULT false, updated_at bigint NOT NULL);`;

export function pgOptInStore(db: Pick<Pool, 'query'>): CopyOptInStore {
  let ready: Promise<void> | null = null;
  const ensure = () => { ready ??= db.query(OPTIN_SQL).then(() => undefined).catch((e) => { ready = null; throw e; }); return ready; };
  return {
    ensureSchema: ensure,
    async get(account) { await ensure(); const { rows } = await db.query('SELECT allow FROM arcto_copy_optin WHERE account=$1', [account]); return Boolean(rows[0]?.allow); },
    async set(account, allow, now) {
      await ensure();
      await db.query('INSERT INTO arcto_copy_optin (account, allow, updated_at) VALUES ($1,$2,$3) ON CONFLICT (account) DO UPDATE SET allow=$2, updated_at=$3', [account, allow, now]);
    },
  };
}

export function memoryOptInStore() {
  const rows = new Map<string, boolean>();
  const store: CopyOptInStore & { rows: typeof rows; fail: boolean } = {
    rows, fail: false,
    async ensureSchema() {},
    async get(account) { if (store.fail) throw new Error('db down'); return rows.get(account) ?? false; },
    async set(account, allow) { rows.set(account, allow); },
  };
  return store;
}

/* ---------- Pure ---------- */

const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`);

/** Pure: enough closed calls (TRACK_MIN_CALLS) spread over enough days (first to last close ≥ TRACK_MIN_DAYS)? */
export function trackRecordOk(calls: readonly Pick<PublicCall, 'closedDay'>[]): boolean {
  if (calls.length < TRACK_MIN_CALLS) return false;
  const days = calls.map((c) => dayMs(c.closedDay)).filter(Number.isFinite);
  if (days.length < TRACK_MIN_CALLS) return false;
  return Math.max(...days) - Math.min(...days) >= TRACK_MIN_DAYS * 86_400_000;
}

type State = { marginSummary?: { accountValue?: string }; assetPositions?: Array<{ position?: { coin?: string; szi?: string; positionValue?: string; leverage?: { value?: number } } }> };

/**
 * Pure: the leader's wallets' clearinghouseStates → each main-dex coin as signed notional / summed account value, with
 * the value-weighted leverage. Throws when any state is unreadable (the caller skips the tick).
 */
export function leaderWeightsOfWallets(states: readonly unknown[]): LeaderPos[] {
  let value = 0;
  const byCoin = new Map<string, { signed: number; levWeighted: number; gross: number }>();
  for (const raw of states) {
    const s = raw as State | null;
    if (!s || !s.marginSummary || !Array.isArray(s.assetPositions)) throw new Error('Couldn’t read the trader');
    const v = Number(s.marginSummary.accountValue);
    if (!Number.isFinite(v)) throw new Error('Couldn’t read the trader');
    value += Math.max(0, v);
    for (const item of s.assetPositions) {
      const p = item?.position;
      const size = Number(p?.szi); const notional = Number(p?.positionValue);
      if (!p?.coin || p.coin.includes(':') || !size || !(notional > 0)) continue;
      const entry = byCoin.get(p.coin) ?? { signed: 0, levWeighted: 0, gross: 0 };
      entry.signed += Math.sign(size) * notional;
      entry.gross += notional;
      entry.levWeighted += notional * (Number(p.leverage?.value) || 1);
      byCoin.set(p.coin, entry);
    }
  }
  if (!(value > 0)) return [];
  return [...byCoin].flatMap(([coin, e]) => (Math.abs(e.signed) > 1e-9 ? [{ coin, frac: e.signed / value, leverage: e.levWeighted / e.gross }] : []));
}

/* ---------- Deps ---------- */

export type FollowDeps = {
  store: CopyStore;
  /** Mirror copy's store: a Space copying a vault can't follow a trader too. */
  vaultStore: CopyStore | null;
  optIn: CopyOptInStore;
  network: Network;
  now: () => number;
  mainnetAllowed: boolean;
  /** A public, copyable leader by name: { account, name } or null. */
  leaderByName: (name: string) => Promise<{ account: string; name: string } | null>;
  /** Is this account public AND allows copying now? Throws when unreadable. */
  copyable: (account: string) => Promise<boolean>;
  /** The account of a wallet (strict). */
  accountOf: (wallet: string) => Promise<string>;
  /** Followers (active follows) of a leader account. */
  followers: (leader: string) => Promise<number>;
  /** The leader account's closed calls (our fills archive, all its wallets). Throws when unreadable. */
  trackRecord: (account: string) => Promise<readonly Pick<PublicCall, 'closedDay'>[]>;
  /** (optional) The account's Spaces (main first) with their names. Default: the account's registered wallets. */
  spaces?: (account: string) => Promise<SpaceRef[]>;
  /** (optional) The Space's copy lock (one copy per Space). Default: spaceCopyLock (database advisory lock). */
  lock?: SpaceLock;
};

/** One of the account's Spaces (wallets), as its owner sees it. */
export type SpaceRef = { address: string; name: string };

let override: Partial<FollowDeps> | null = null;
export function setFollowDepsForTests(deps: Partial<FollowDeps> | null) { override = deps; }

async function liveCopyable(optIn: CopyOptInStore, account: string): Promise<boolean> {
  if (!(await optIn.get(account))) return false;
  const store = identityStore();
  if (!store) return false;
  const rows = await store.publicRows([account]);
  return rows.some((row) => row.address.toLowerCase() === account && profileFromRow(row) !== null);
}

export function followDeps(): FollowDeps | null {
  // Tests: a full set of fakes, never the database.
  if (override?.store && override.optIn) return { vaultStore: null, network: 'testnet', now: Date.now, mainnetAllowed: ENGINE_MAINNET_ALLOWED, ...override } as FollowDeps;
  const db = database();
  if (!db) return null;
  const optIn = pgOptInStore(db);
  const network = hlNetwork().name as Network;
  return {
    store: pgCopyStore(db, TRADER_TABLES),
    vaultStore: pgCopyStore(db),
    optIn,
    network,
    now: Date.now,
    mainnetAllowed: ENGINE_MAINNET_ALLOWED,
    leaderByName: async (name) => {
      const profile = await publicProfileByName(name);
      if (!profile) return null;
      return (await liveCopyable(optIn, profile.address)) ? { account: profile.address, name: profile.name } : null;
    },
    copyable: (account) => liveCopyable(optIn, account),
    accountOf: (wallet) => accountMap().accountOf(wallet),
    trackRecord: async (account) => (await publicResults(account, network)).calls,
    followers: async (leader) => {
      await pgCopyStore(db, TRADER_TABLES).ensureSchema();
      const { rows } = await db.query(`SELECT count(DISTINCT address)::int AS n FROM ${TRADER_TABLES.follows} WHERE network=$1 AND vault=$2 AND status='active'`, [network, leader]);
      return Number(rows[0]?.n) || 0;
    },
  };
}


/* ---------- Account-wide view (all the account's Spaces) ---------- */

/** The account's Spaces, main first (the account's own address is always one, named "Main" unless renamed). */
export async function registeredSpaces(account: string): Promise<SpaceRef[]> {
  const main = account.toLowerCase();
  const wallets = await perpsStore().accountWallets(main);
  const named = wallets.find((row) => row.address.toLowerCase() === main);
  return [{ address: main, name: named?.name ?? 'Main' }, ...wallets.filter((row) => row.address.toLowerCase() !== main).map((row) => ({ address: row.address.toLowerCase(), name: row.name }))];
}

export type AccountFollowsView = {
  all: true;
  spaces: Array<SpaceRef & { current: boolean }>;
  follows: Array<FollowView & { space: SpaceRef }>;
  events: Array<CopyEvent & { space: SpaceRef }>;
};

/** Every Space's follows and newest events (30 in all), each with its Space's name. `current`: the session's Space. */
export async function accountFollows(account: string, current: string, deps: FollowDeps): Promise<AccountFollowsView> {
  const listed = await (deps.spaces ?? registeredSpaces)(account.toLowerCase());
  const spaces = listed.some((space) => space.address === current.toLowerCase()) ? listed : [...listed, { address: current.toLowerCase(), name: 'This Space' }];
  const per = await Promise.all(spaces.map(async (space) => {
    const [follows, events] = await Promise.all([deps.store.mine(deps.network, space.address), deps.store.events(deps.network, space.address, 30)]);
    return { space: { address: space.address, name: space.name }, follows, events };
  }));
  return {
    all: true,
    spaces: spaces.map((space) => ({ address: space.address, name: space.name, current: space.address === current.toLowerCase() })),
    follows: per.flatMap(({ space, follows }) => follows.map((follow) => ({ ...followView(follow), space }))),
    events: per.flatMap(({ space, events }) => events.map((event) => ({ ...event, space }))).sort((a, b) => b.at - a.at).slice(0, 30),
  };
}

/* ---------- Actions ---------- */

/** Start following `leader` (a public name) from the session's Space. The route checks Auto trading first. */
export async function startTraderFollow(rawWallet: string, input: { leader: unknown; budgetUsd: unknown; lossLimitPct: unknown }, deps: FollowDeps): Promise<Follow> {
  const wallet = rawWallet.toLowerCase();
  if (deps.network === 'mainnet' && !deps.mainnetAllowed) throw new CopyError('Following is testnet-only for now.', 409);
  const budgetUsd = Number(input.budgetUsd); const lossLimitPct = Number(input.lossLimitPct);
  if (!(COPY_BUDGETS as readonly number[]).includes(budgetUsd) || !(LOSS_LIMITS as readonly number[]).includes(lossLimitPct)) throw new CopyError('Pick from the choices.');
  const name = typeof input.leader === 'string' ? input.leader.trim().replace(/^@/, '').toLowerCase() : '';
  if (!/^[a-z0-9_]{3,20}$/.test(name)) throw new CopyError('This trader can’t be copied.', 404);
  let account: string;
  try { account = await deps.accountOf(wallet); } catch { throw new CopyError('Following is unavailable right now.', 503); }
  const leader = await deps.leaderByName(name);
  if (!leader) throw new CopyError('This trader can’t be copied.', 404);
  if (leader.account === account) throw new CopyError('You can’t follow yourself.');
  let calls: readonly Pick<PublicCall, 'closedDay'>[];
  try { calls = await deps.trackRecord(leader.account); } catch { throw new CopyError('Following is unavailable right now.', 503); }
  if (!trackRecordOk(calls)) throw new CopyError(NO_TRACK_RECORD, 409);
  // Check and insert under the Space's lock (vault copies take the same one): one copy per Space, no race.
  return (deps.lock ?? spaceCopyLock)(deps.network, wallet, async () => {
    if ((await runningCopies([deps.store, deps.vaultStore], deps.network, wallet)).length) throw new CopyError(ONE_COPY, 409);
    const follow: Follow = {
      id: randomBytes(9).toString('base64url'), network: deps.network, address: wallet, vault: leader.account, vaultName: leader.name,
      budgetUsd, lossLimitPct, status: 'active', groupId: newGroupId(), realizedUsd: 0, note: null, createdAt: deps.now(),
    };
    await deps.store.insert(follow);
    return follow;
  });
}

/** A follow as its follower sees it: the leader's public name, never their address or our group id. */
export type FollowView = Omit<Follow, 'address' | 'network' | 'groupId' | 'vault' | 'vaultName'> & { leader: string };
export const followView = ({ address: _a, network: _n, groupId: _g, vault: _v, vaultName, ...rest }: Follow): FollowView => ({ ...rest, leader: vaultName });

/** The account's "Allow copying" setting (account-level). Turning it on needs a public profile. */
export async function setAllowCopy(account: string, allow: unknown, deps: Pick<FollowDeps, 'optIn' | 'now'> & { isPublic: (account: string) => Promise<boolean> }) {
  if (typeof allow !== 'boolean') throw new CopyError('Invalid request.');
  if (allow && !(await deps.isPublic(account))) throw new CopyError('Make your profile public first.', 409);
  await deps.optIn.set(account, allow, deps.now());
  return { allowCopy: allow };
}

/* ---------- Live engine deps ---------- */

/**
 * The leader side, live: still copyable (else { stop }), then every wallet of the leader's account (strict), one
 * clearinghouseState each, weight taken from the worker's budget first (no budget / unreadable → null: skipped).
 */
export function traderLeaderRead(deps: Pick<FollowDeps, 'copyable'> & { walletsOf: (account: string) => Promise<string[]> }): NonNullable<CopyDeps['leader']> {
  return async (f, ctx) => {
    let ok: boolean;
    try { ok = await deps.copyable(f.vault); } catch { return null; }
    if (!ok) return { stop: `@${f.vaultName} stopped sharing.` };
    let wallets: string[];
    try { wallets = (await deps.walletsOf(f.vault)).slice(0, MAX_LEADER_WALLETS); } catch { return null; }
    if (!wallets.length || !ctx.budget.take(LEADER_READ_WEIGHT * wallets.length)) return null;
    try {
      const states = await Promise.all(wallets.map((user) => ctx.info({ type: 'clearinghouseState', user })));
      return leaderWeightsOfWallets(states);
    } catch { return null; }
  };
}

/** Skip + notify: one push (and Telegram, if linked) per follow, coin and hour. */
async function liveNotify(f: Follow, event: CopyEvent) {
  if (await sharedRateLimit('follow-notify', `${f.id}:${event.coin}`, 1, 3_600).catch(() => 1)) return;
  const account = await accountMap().accountOf(f.address, { lenient: true });
  const { deliverAlert } = await import('./alert-delivery');
  await deliverAlert({ address: account, namespace: PERPS_NAMESPACE }, { subject: `Copy of @${f.vaultName}`, lines: [event.note], url: FOLLOW_PAGE, pushKind: 'trade', pushTag: `follow-${f.id}` }).catch(() => false);
  const { liveTelegramDeps, telegramAlert } = await import('./markets-telegram');
  const telegram = await liveTelegramDeps().catch(() => null);
  if (telegram) await telegramAlert(account, { title: `Copy of @${f.vaultName}`, body: event.note, url: FOLLOW_PAGE }, telegram).catch(() => false);
}

let live: CopyDeps | null = null;
/** The worker's trader-follow engine deps (registered in worker/engines.ts as 'trader-copy'). */
export function liveTraderCopyDeps(network: Network): CopyDeps | null {
  const db = database();
  if (!db) return null;
  if (!live) {
    const optIn = pgOptInStore(db);
    live = {
      id: 'trader-copy', store: pgCopyStore(db, TRADER_TABLES), network, ...liveCopyLegs(network, 'follow-copy'),
      leader: traderLeaderRead({ copyable: (account) => liveCopyable(optIn, account), walletsOf: (account) => accountMap().walletsOf(account) }),
      notify: liveNotify,
      liquid: liquidAllowlist(network),
    };
  }
  return live;
}
