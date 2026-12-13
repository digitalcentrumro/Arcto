import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { database } from './db';
import { archiveAddress } from './markets-archive';
import { accountsOfDeps, botReasons, scoreAddresses, scoresDeps, scoreWallets, type ScoresDeps } from './markets-scores';
import { publicProfileByName, publicProfiles, type PublicProfile } from './public-identity';
import { publicView, type PublicProfileView } from '../lib/identity';
import { hlNetwork, type HlNetworkName } from '../lib/markets/network';

/**
 * Showdown (P2): two accounts, one window, best % on calls opened AND closed inside it wins (markets-scores 'inside').
 * Opponent by public name, or an open invite link any other signed-in account can accept. Others' addresses never
 * leave the server: people are shown through public profiles only, else "Anonymous".
 *
 * pending → accepted → settled; a pending one can also be declined (named opponent), cancelled (creator) or expired
 * (past acceptBy). Settles once both archives are synced past the end, or 3 h after it. No calls = 0%. Results
 * rounded to 2 decimals; equal = tie. One bot → the other wins; both → void.
 *
 * Phase 6b: players are ACCOUNTS (server/account-map.ts). Any wallet given here acts as its account: the self-checks
 * ("can't accept your own", "pick someone else", creator / opponent rights) compare accounts, strictly (an unreadable
 * wallet table refuses). Scores and the bot rule cover all of each account's wallets; settling waits for every wallet.
 */

export const MIN_DURATION_MS = 3_600_000;
export const MAX_DURATION_MS = 7 * 86_400_000;
export const MAX_START_AHEAD_MS = 7 * 86_400_000;
export const ACCEPT_WINDOW_MS = 48 * 3_600_000;
export const MAX_OPEN = 10;
export const SETTLE_GRACE_MS = 3 * 3_600_000;
const NUDGE_PAGES = 2;

export type ShowdownStatus = 'pending' | 'accepted' | 'settled' | 'declined' | 'cancelled' | 'expired';
export type Winner = 'creator' | 'opponent' | 'tie' | 'void';
export type ShowdownResult = { creatorPct: number; opponentPct: number; winner: Winner; creatorCalls: number; opponentCalls: number; bots: Array<'creator' | 'opponent'> };

export type Showdown = {
  id: string;
  network: HlNetworkName;
  creator: string;
  /** Named opponent, or whoever accepted an open invite; null while an open invite waits. */
  opponent: string | null;
  openInvite: boolean;
  durationMs: number;
  /** Fixed start chosen at creation; null = starts when accepted. */
  startAt: number | null;
  acceptBy: number;
  createdAt: number;
  acceptedAt: number | null;
  /** The window, set at accept. */
  from: number | null;
  to: number | null;
  status: ShowdownStatus;
  result: ShowdownResult | null;
  settledAt: number | null;
};

export interface ShowdownStore {
  ensureSchema(): Promise<void>;
  insert(row: Showdown): Promise<void>;
  get(id: string): Promise<Showdown | null>;
  /** Every showdown this address is in (newest first, at most `limit`). */
  listFor(network: HlNetworkName, address: string, limit: number): Promise<Showdown[]>;
  openCount(network: HlNetworkName, creator: string): Promise<number>;
  /** Writes `patch` only while the row is still in `expected` status; false when someone else changed it first. */
  update(id: string, expected: ShowdownStatus, patch: Partial<Showdown>): Promise<boolean>;
  /** Pending past acceptBy, and accepted past their end. */
  due(network: HlNetworkName, now: number, limit: number): Promise<Showdown[]>;
}

/* ---------- Postgres ---------- */

export const SHOWDOWN_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS arcto_showdowns (
  id text PRIMARY KEY,
  network text NOT NULL,
  creator text NOT NULL,
  opponent text,
  open_invite boolean NOT NULL,
  duration_ms bigint NOT NULL,
  start_at bigint,
  accept_by bigint NOT NULL,
  created_at bigint NOT NULL,
  accepted_at bigint,
  from_ms bigint,
  to_ms bigint,
  status text NOT NULL,
  result jsonb,
  settled_at bigint
);
CREATE INDEX IF NOT EXISTS arcto_showdowns_creator ON arcto_showdowns (network, creator, created_at DESC);
CREATE INDEX IF NOT EXISTS arcto_showdowns_opponent ON arcto_showdowns (network, opponent, created_at DESC);
CREATE INDEX IF NOT EXISTS arcto_showdowns_due ON arcto_showdowns (network, status, accept_by, to_ms);
`;

type Row = Record<string, unknown>;
const num = (v: unknown) => (v == null ? null : Number(v));
const fromRow = (r: Row): Showdown => ({
  id: String(r.id), network: r.network as HlNetworkName, creator: String(r.creator), opponent: r.opponent == null ? null : String(r.opponent),
  openInvite: Boolean(r.open_invite), durationMs: Number(r.duration_ms), startAt: num(r.start_at), acceptBy: Number(r.accept_by),
  createdAt: Number(r.created_at), acceptedAt: num(r.accepted_at), from: num(r.from_ms), to: num(r.to_ms),
  status: r.status as ShowdownStatus, result: (r.result as ShowdownResult | null) ?? null, settledAt: num(r.settled_at),
});
const COLUMNS: Record<keyof Showdown, string> = {
  id: 'id', network: 'network', creator: 'creator', opponent: 'opponent', openInvite: 'open_invite', durationMs: 'duration_ms',
  startAt: 'start_at', acceptBy: 'accept_by', createdAt: 'created_at', acceptedAt: 'accepted_at', from: 'from_ms', to: 'to_ms',
  status: 'status', result: 'result', settledAt: 'settled_at',
};

export function pgShowdownStore(db: Pool): ShowdownStore {
  let ready: Promise<void> | null = null;
  const ensure = () => { ready ??= db.query(SHOWDOWN_SCHEMA_SQL).then(() => undefined).catch((e) => { ready = null; throw e; }); return ready; };
  return {
    ensureSchema: ensure,
    async insert(row) {
      await ensure();
      const keys = Object.keys(COLUMNS) as Array<keyof Showdown>;
      await db.query(`INSERT INTO arcto_showdowns (${keys.map((k) => COLUMNS[k]).join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})`,
        keys.map((k) => (k === 'result' && row.result ? JSON.stringify(row.result) : row[k])));
    },
    async get(id) {
      await ensure();
      const { rows } = await db.query('SELECT * FROM arcto_showdowns WHERE id = $1', [id]);
      return rows[0] ? fromRow(rows[0]) : null;
    },
    async listFor(network, address, limit) {
      await ensure();
      const { rows } = await db.query(`SELECT * FROM arcto_showdowns WHERE network = $1 AND (creator = $2 OR opponent = $2)
        ORDER BY created_at DESC LIMIT $3`, [network, address, limit]);
      return rows.map(fromRow);
    },
    async openCount(network, creator) {
      await ensure();
      const { rows } = await db.query(`SELECT count(*)::int AS n FROM arcto_showdowns WHERE network = $1 AND creator = $2 AND status IN ('pending', 'accepted')`, [network, creator]);
      return Number(rows[0]?.n ?? 0);
    },
    async update(id, expected, patch) {
      await ensure();
      const keys = (Object.keys(patch) as Array<keyof Showdown>).filter((k) => k !== 'id');
      if (!keys.length) return true;
      const values = keys.map((k) => (k === 'result' && patch.result ? JSON.stringify(patch.result) : patch[k]));
      const result = await db.query(`UPDATE arcto_showdowns SET ${keys.map((k, i) => `${COLUMNS[k]} = $${i + 3}`).join(', ')} WHERE id = $1 AND status = $2`,
        [id, expected, ...values]);
      return (result.rowCount ?? 0) > 0;
    },
    async due(network, now, limit) {
      await ensure();
      const { rows } = await db.query(`SELECT * FROM arcto_showdowns WHERE network = $1
        AND ((status = 'pending' AND accept_by <= $2) OR (status = 'accepted' AND to_ms <= $2)) ORDER BY created_at LIMIT $3`, [network, now, limit]);
      return rows.map(fromRow);
    },
  };
}

/* ---------- Memory (tests) ---------- */

export function memoryShowdownStore() {
  const rows = new Map<string, Showdown>();
  const store: ShowdownStore & { rows: typeof rows } = {
    rows,
    async ensureSchema() {},
    async insert(row) { if (rows.has(row.id)) throw new Error('duplicate'); rows.set(row.id, structuredClone(row)); },
    async get(id) { const row = rows.get(id); return row ? structuredClone(row) : null; },
    async listFor(network, address, limit) {
      return [...rows.values()].filter((r) => r.network === network && (r.creator === address || r.opponent === address))
        .sort((a, b) => b.createdAt - a.createdAt).slice(0, limit).map((r) => structuredClone(r));
    },
    async openCount(network, creator) { return [...rows.values()].filter((r) => r.network === network && r.creator === creator && (r.status === 'pending' || r.status === 'accepted')).length; },
    async update(id, expected, patch) {
      const row = rows.get(id);
      if (!row || row.status !== expected) return false;
      rows.set(id, { ...row, ...structuredClone(patch), id });
      return true;
    },
    async due(network, now, limit) {
      return [...rows.values()].filter((r) => r.network === network && ((r.status === 'pending' && r.acceptBy <= now) || (r.status === 'accepted' && (r.to ?? Infinity) <= now)))
        .sort((a, b) => a.createdAt - b.createdAt).slice(0, limit).map((r) => structuredClone(r));
    },
  };
  return store;
}

/* ---------- Dependencies ---------- */

export type ShowdownDeps = {
  store: ShowdownStore; scores: ScoresDeps; network: HlNetworkName; now: () => number;
  profiles: (addresses: readonly string[]) => Promise<Map<string, PublicProfile>>;
  profileByName: (name: string) => Promise<PublicProfile | null>;
  /** Pulls the newest fills of one player (a short pull: settle shouldn't wait on Hyperliquid). */
  nudge: (address: string) => Promise<void>;
  newId: () => string;
};

let override: Partial<ShowdownDeps> | null = null;
let pgStore: { db: Pool; store: ShowdownStore } | null = null;
export function setShowdownDepsForTests(deps: Partial<ShowdownDeps> | null) { override = deps; }

export function showdownDeps(): ShowdownDeps | null {
  const scores = override?.scores ?? scoresDeps();
  if (!scores) return null;
  let store = override?.store;
  if (!store) {
    const db = database();
    if (!db) return null;
    if (!pgStore || pgStore.db !== db) pgStore = { db, store: pgShowdownStore(db) };
    store = pgStore.store;
  }
  return {
    store, scores, network: override?.network ?? hlNetwork().name, now: override?.now ?? Date.now,
    profiles: override?.profiles ?? publicProfiles,
    profileByName: override?.profileByName ?? publicProfileByName,
    nudge: override?.nudge ?? (async (address) => { await archiveAddress(address, { maxPages: NUDGE_PAGES, waitUpToMs: 0 }); }),
    newId: override?.newId ?? (() => randomBytes(16).toString('base64url')),
  };
}

export const isShowdownId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{22}$/.test(value);

/* ---------- Actions ---------- */

export class ShowdownError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

const botLine = 'Duels are for people, not bots.';

async function refuseBot(address: string, deps: ShowdownDeps) {
  const bots = await botReasons([address], deps.scores);
  if (bots.get(address)) throw new ShowdownError(botLine, 403);
}

export type CreateInput = { opponent?: unknown; durationMs?: unknown; startAt?: unknown };

/** Creates a showdown for `creator` (signed in). `opponent`: a public name, or absent for an open invite. */
export async function createShowdown(rawCreator: string, input: CreateInput, deps: ShowdownDeps): Promise<Showdown> {
  const accounts = accountsOfDeps(deps.scores);
  const creator = await accounts.accountOf(rawCreator);
  const now = deps.now();
  const durationMs = Number(input.durationMs);
  if (!Number.isFinite(durationMs) || durationMs < MIN_DURATION_MS || durationMs > MAX_DURATION_MS) throw new ShowdownError('Pick between 1 hour and 1 week.');
  let startAt: number | null = null;
  if (input.startAt != null) {
    startAt = Number(input.startAt);
    if (!Number.isFinite(startAt) || startAt <= now || startAt > now + MAX_START_AHEAD_MS) throw new ShowdownError('Start within the next 7 days.');
    startAt = Math.floor(startAt);
  }
  let opponent: string | null = null;
  if (input.opponent != null && input.opponent !== '') {
    const profile = await deps.profileByName(String(input.opponent).replace(/^@/, '').slice(0, 40));
    if (!profile) throw new ShowdownError('No public profile with that name.', 404);
    opponent = await accounts.accountOf(profile.address);
    if (opponent === creator) throw new ShowdownError('Pick someone else.');
  }
  await deps.store.ensureSchema();
  if (await deps.store.openCount(deps.network, creator) >= MAX_OPEN) throw new ShowdownError(`At most ${MAX_OPEN} open duels.`, 429);
  await refuseBot(creator, deps);
  const row: Showdown = {
    id: deps.newId(), network: deps.network, creator, opponent, openInvite: opponent === null, durationMs: Math.floor(durationMs), startAt,
    acceptBy: startAt ?? now + ACCEPT_WINDOW_MS, createdAt: now, acceptedAt: null, from: null, to: null, status: 'pending', result: null, settledAt: null,
  };
  await deps.store.insert(row);
  return row;
}

export type ShowdownAction = 'accept' | 'decline' | 'cancel';
export const isShowdownAction = (v: unknown): v is ShowdownAction => v === 'accept' || v === 'decline' || v === 'cancel';

export async function actOnShowdown(id: string, rawAddress: string, action: ShowdownAction, deps: ShowdownDeps): Promise<Showdown> {
  const now = deps.now();
  await deps.store.ensureSchema();
  const found = await deps.store.get(id);
  if (!found || found.network !== deps.network) throw new ShowdownError('Not found.', 404);
  // Every side as its account (strict): a second wallet of the creator is the creator.
  const ids = await accountsOfDeps(deps.scores).accountsOf([rawAddress, found.creator, ...(found.opponent ? [found.opponent] : [])]);
  const address = ids.get(rawAddress.toLowerCase())!;
  const row: Showdown = { ...found, creator: ids.get(found.creator.toLowerCase()) ?? found.creator, opponent: found.opponent ? ids.get(found.opponent.toLowerCase()) ?? found.opponent : null };
  if (row.status !== 'pending') throw new ShowdownError('This duel is no longer open.', 409);
  if (row.acceptBy <= now) {
    await deps.store.update(id, 'pending', { status: 'expired', settledAt: now });
    throw new ShowdownError('This duel expired.', 409);
  }
  let patch: Partial<Showdown>;
  if (action === 'cancel') {
    if (address !== row.creator) throw new ShowdownError('Only its creator can cancel it.', 403);
    patch = { status: 'cancelled', settledAt: now };
  } else if (action === 'decline') {
    if (row.openInvite || address !== row.opponent) throw new ShowdownError('Not yours to decline.', 403);
    patch = { status: 'declined', settledAt: now };
  } else {
    if (address === row.creator) throw new ShowdownError('You can’t accept your own duel.', 403);
    if (!row.openInvite && address !== row.opponent) throw new ShowdownError('This duel is for someone else.', 403);
    await refuseBot(address, deps);
    const from = row.startAt ?? now;
    patch = { status: 'accepted', opponent: address, acceptedAt: now, from, to: from + row.durationMs };
  }
  if (!(await deps.store.update(id, 'pending', patch))) throw new ShowdownError('This duel just changed. Try again.', 409);
  return { ...found, ...patch };
}

/* ---------- Settling (job) ---------- */

export const round2 = (v: number) => Math.round(v * 100) / 100;

/** Pure: the winner from two %s and the bot flags. */
export function decide(creatorPct: number, opponentPct: number, bots: { creator: boolean; opponent: boolean }): Winner {
  if (bots.creator && bots.opponent) return 'void';
  if (bots.creator) return 'opponent';
  if (bots.opponent) return 'creator';
  const a = round2(creatorPct); const b = round2(opponentPct);
  return a === b ? 'tie' : a > b ? 'creator' : 'opponent';
}

export type SettleSummary = { expired: number; settled: number; waiting: number };

export async function settleDueShowdowns(deps: ShowdownDeps | null = showdownDeps(), limit = 200): Promise<SettleSummary> {
  const summary: SettleSummary = { expired: 0, settled: 0, waiting: 0 };
  if (!deps) return summary;
  await deps.store.ensureSchema();
  const now = deps.now();
  for (const row of await deps.store.due(deps.network, now, limit)) {
    if (row.status === 'pending') {
      if (await deps.store.update(row.id, 'pending', { status: 'expired', settledAt: now })) summary.expired += 1;
      continue;
    }
    if (!row.opponent || row.from == null || row.to == null) continue;
    const players = [row.creator, row.opponent];
    // Every wallet of both accounts must be synced past the end.
    const walletsOf = await scoreWallets(players, deps.scores);
    const wallets = [...new Set(players.flatMap((p) => walletsOf.get(p.toLowerCase()) ?? [p]))];
    const synced = await deps.scores.store.syncedTo(deps.network, wallets);
    const behind = wallets.filter((a) => (synced.get(a) ?? 0) < row.to!);
    if (behind.length && now < row.to + SETTLE_GRACE_MS) {
      await Promise.all(behind.map((a) => deps.nudge(a).catch(() => undefined)));
      const again = await deps.scores.store.syncedTo(deps.network, behind);
      if (behind.some((a) => (again.get(a) ?? 0) < row.to!)) { summary.waiting += 1; continue; }
    }
    const [scores, bots] = await Promise.all([
      scoreAddresses(players.map((address) => ({ address, from: row.from! })), row.to, 'inside', deps.scores),
      botReasons(players, deps.scores),
    ]);
    const c = scores.get(row.creator); const o = scores.get(row.opponent);
    const flags = { creator: Boolean(bots.get(row.creator)), opponent: Boolean(bots.get(row.opponent)) };
    const result: ShowdownResult = {
      creatorPct: round2(c?.pct ?? 0), opponentPct: round2(o?.pct ?? 0),
      creatorCalls: c?.calls ?? 0, opponentCalls: o?.calls ?? 0,
      winner: decide(c?.pct ?? 0, o?.pct ?? 0, flags),
      bots: [...(flags.creator ? ['creator' as const] : []), ...(flags.opponent ? ['opponent' as const] : [])],
    };
    if (await deps.store.update(row.id, 'accepted', { status: 'settled', result, settledAt: now })) summary.settled += 1;
  }
  return summary;
}

/* ---------- Views (no addresses) ---------- */

export type ShowdownView = {
  id: string;
  network: HlNetworkName;
  status: ShowdownStatus;
  /** The viewer's side; 'viewer' = not in it (an invite link). */
  role: 'creator' | 'opponent' | 'viewer';
  creator: PublicProfileView | null;
  opponent: PublicProfileView | null;
  /** True while an open invite waits for someone. */
  open: boolean;
  durationMs: number;
  startAt: number | null;
  acceptBy: number;
  from: number | null;
  to: number | null;
  result: ShowdownResult | null;
  /** What the viewer may do now. */
  can: ShowdownAction[];
};

export function viewOf(row: Showdown, viewer: string | null, profiles: ReadonlyMap<string, PublicProfile>, now: number): ShowdownView {
  const me = viewer?.toLowerCase() ?? null;
  const role = me && me === row.creator ? 'creator' : me && me === row.opponent ? 'opponent' : 'viewer';
  const pending = row.status === 'pending' && row.acceptBy > now;
  const can: ShowdownAction[] = [];
  if (pending && role === 'creator') can.push('cancel');
  if (pending && role === 'opponent') can.push('accept', 'decline');
  if (pending && role === 'viewer' && row.openInvite && me) can.push('accept');
  const view = (address: string | null) => (address && profiles.has(address) ? publicView(profiles.get(address)!) : null);
  return {
    id: row.id, network: row.network, status: row.status === 'pending' && !pending ? 'expired' : row.status, role,
    creator: view(row.creator), opponent: view(row.opponent), open: row.openInvite && row.opponent === null,
    durationMs: row.durationMs, startAt: row.startAt, acceptBy: row.acceptBy, from: row.from, to: row.to, result: row.result, can,
  };
}

export async function showdownView(id: string, viewer: string | null, deps: ShowdownDeps): Promise<ShowdownView | null> {
  await deps.store.ensureSchema();
  const row = await deps.store.get(id);
  if (!row || row.network !== deps.network) return null;
  const people = [row.creator, row.opponent].filter((a): a is string => Boolean(a));
  // Display: the viewer as their account (identity when the wallet table can't be read; actions re-check strictly).
  const me = viewer ? await accountsOfDeps(deps.scores).accountOf(viewer, { lenient: true }) : null;
  const profiles = await deps.profiles(people).catch(() => new Map<string, PublicProfile>());
  return viewOf(row, me, profiles, deps.now());
}

export async function myShowdowns(rawAddress: string, deps: ShowdownDeps, limit = 50): Promise<ShowdownView[]> {
  const address = await accountsOfDeps(deps.scores).accountOf(rawAddress, { lenient: true });
  await deps.store.ensureSchema();
  const rows = await deps.store.listFor(deps.network, address, limit);
  const people = [...new Set(rows.flatMap((r) => [r.creator, r.opponent]).filter((a): a is string => Boolean(a)))];
  const profiles = await deps.profiles(people).catch(() => new Map<string, PublicProfile>());
  const now = deps.now();
  return rows.map((row) => viewOf(row, address, profiles, now));
}
