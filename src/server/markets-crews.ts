import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { database } from './db';
import { cacheGet, cacheSet, sharedRateLimit } from './redis';
import { cachedShares, hlInfo, inBackoff, pgModePositionsStore, shareSlice, type Network } from './markets-positions';
import { botReasons, closedCalls, scoreAddresses, scoresDeps, type ScoresDeps } from './markets-scores';
import { accountMap, type AccountMap } from './account-map';
import { feedTail, tailDeps } from './social-tail';
import { weekStart, weekEnd } from './markets-climb';
import { defaultAvatar, type AvatarId } from '../lib/identity';
import { hlNetwork } from '../lib/markets/network';
import { positionsFromStates, type HeldPosition } from '../components/markets/modes/onair/model';

/**
 * Crews (P2): small private groups (invite link only). Members see each other's username and calls inside the crew:
 * joining is the consent (the join screen says so); nothing about a crew is public. Calls show % and leverage, never
 * dollar sizes. "Join" a call = the Calls ticket prefilled with that market and side; you pick your own size.
 * Feed: open calls (app-tagged rows + the member's clearinghouse, cached 60 s, budgeted) and closed calls from our
 * fills archive (7 days). Board: this week's % on closed calls, bot rule applied. No pots, no money between people.
 *
 * Phase 6b: members are ACCOUNTS (server/account-map.ts). Any wallet given here acts as its account (strictly for
 * create / join / actions; views fall back to the address itself when the wallet table can't be read, which can only
 * hide a crew). Feed and board cover all of each member's wallets; names resolve any wallet to its account's username.
 */
export const CREW_MAX_MEMBERS = 20;
export const CREWS_PER_ACCOUNT = 10;
export const CREWS_OWNED_MAX = 3;
export const FEED_DAYS = 7;
export const CREW_NAME_MIN = 3;
export const CREW_NAME_MAX = 24;

export type Crew = { id: string; network: string; name: string; owner: string; invite: string; createdAt: number };
export type CrewMember = { crewId: string; address: string; memberId: string; joinedAt: number };

export interface CrewStore {
  ensureSchema(): Promise<void>;
  create(crew: Crew, ownerMemberId: string): Promise<void>;
  get(id: string): Promise<Crew | null>;
  byInvite(invite: string): Promise<Crew | null>;
  members(crewId: string): Promise<CrewMember[]>;
  crewsOf(network: string, address: string): Promise<Array<Crew & { size: number }>>;
  addMember(member: CrewMember): Promise<void>;
  removeMember(crewId: string, address: string): Promise<boolean>;
  setInvite(crewId: string, invite: string): Promise<void>;
  setName(crewId: string, name: string): Promise<void>;
  remove(crewId: string): Promise<void>;
}

export const CREWS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS arcto_crews (
  id text PRIMARY KEY,
  network text NOT NULL,
  name text NOT NULL,
  owner text NOT NULL,
  invite text NOT NULL UNIQUE,
  created_at bigint NOT NULL
);
CREATE TABLE IF NOT EXISTS arcto_crew_members (
  crew_id text NOT NULL REFERENCES arcto_crews(id) ON DELETE CASCADE,
  address text NOT NULL,
  member_id text NOT NULL,
  joined_at bigint NOT NULL,
  PRIMARY KEY (crew_id, address)
);
CREATE INDEX IF NOT EXISTS arcto_crew_members_address ON arcto_crew_members (address);`;

const crewFrom = (r: Record<string, unknown>): Crew => ({
  id: String(r.id), network: String(r.network), name: String(r.name), owner: String(r.owner), invite: String(r.invite), createdAt: Number(r.created_at),
});
const memberFrom = (r: Record<string, unknown>): CrewMember => ({ crewId: String(r.crew_id), address: String(r.address), memberId: String(r.member_id), joinedAt: Number(r.joined_at) });

export function pgCrewStore(db: Pool): CrewStore {
  let ready: Promise<void> | null = null;
  const ensure = () => { ready ??= db.query(CREWS_SCHEMA_SQL).then(() => undefined).catch((e) => { ready = null; throw e; }); return ready; };
  return {
    ensureSchema: ensure,
    async create(crew, ownerMemberId) {
      await ensure();
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        await client.query('INSERT INTO arcto_crews (id, network, name, owner, invite, created_at) VALUES ($1,$2,$3,$4,$5,$6)', [crew.id, crew.network, crew.name, crew.owner, crew.invite, crew.createdAt]);
        await client.query('INSERT INTO arcto_crew_members (crew_id, address, member_id, joined_at) VALUES ($1,$2,$3,$4)', [crew.id, crew.owner, ownerMemberId, crew.createdAt]);
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error; } finally { client.release(); }
    },
    async get(id) { await ensure(); const { rows } = await db.query('SELECT * FROM arcto_crews WHERE id = $1', [id]); return rows[0] ? crewFrom(rows[0]) : null; },
    async byInvite(invite) { await ensure(); const { rows } = await db.query('SELECT * FROM arcto_crews WHERE invite = $1', [invite]); return rows[0] ? crewFrom(rows[0]) : null; },
    async members(crewId) { await ensure(); const { rows } = await db.query('SELECT * FROM arcto_crew_members WHERE crew_id = $1 ORDER BY joined_at', [crewId]); return rows.map(memberFrom); },
    async crewsOf(network, address) {
      await ensure();
      const { rows } = await db.query(`SELECT c.*, (SELECT count(*) FROM arcto_crew_members x WHERE x.crew_id = c.id)::int AS size
        FROM arcto_crews c JOIN arcto_crew_members m ON m.crew_id = c.id WHERE c.network = $1 AND m.address = $2 ORDER BY m.joined_at`, [network, address]);
      return rows.map((r) => ({ ...crewFrom(r), size: Number(r.size) }));
    },
    async addMember(m) {
      await ensure();
      // Capacity is checked in the same statement (two joins at once can't pass 20).
      const { rowCount } = await db.query(`INSERT INTO arcto_crew_members (crew_id, address, member_id, joined_at)
        SELECT $1,$2,$3,$4 WHERE (SELECT count(*) FROM arcto_crew_members WHERE crew_id = $1) < $5 ON CONFLICT DO NOTHING`,
      [m.crewId, m.address, m.memberId, m.joinedAt, CREW_MAX_MEMBERS]);
      if (!rowCount) throw new CrewError('This crew is full.', 409);
    },
    async removeMember(crewId, address) { await ensure(); const { rowCount } = await db.query('DELETE FROM arcto_crew_members WHERE crew_id = $1 AND address = $2', [crewId, address]); return Boolean(rowCount); },
    async setInvite(crewId, invite) { await ensure(); await db.query('UPDATE arcto_crews SET invite = $2 WHERE id = $1', [crewId, invite]); },
    async setName(crewId, name) { await ensure(); await db.query('UPDATE arcto_crews SET name = $2 WHERE id = $1', [crewId, name]); },
    async remove(crewId) { await ensure(); await db.query('DELETE FROM arcto_crews WHERE id = $1', [crewId]); },
  };
}

export function memoryCrewStore() {
  const crews = new Map<string, Crew>();
  const members: CrewMember[] = [];
  const store: CrewStore & { crews: typeof crews; memberRows: typeof members } = {
    crews, memberRows: members,
    async ensureSchema() {},
    async create(crew, ownerMemberId) { crews.set(crew.id, { ...crew }); members.push({ crewId: crew.id, address: crew.owner, memberId: ownerMemberId, joinedAt: crew.createdAt }); },
    async get(id) { const c = crews.get(id); return c ? { ...c } : null; },
    async byInvite(invite) { return [...crews.values()].find((c) => c.invite === invite) ?? null; },
    async members(crewId) { return members.filter((m) => m.crewId === crewId).sort((a, b) => a.joinedAt - b.joinedAt); },
    async crewsOf(network, address) {
      return members.filter((m) => m.address === address).map((m) => crews.get(m.crewId)!).filter((c) => c && c.network === network)
        .map((c) => ({ ...c, size: members.filter((m) => m.crewId === c.id).length }));
    },
    async addMember(m) {
      if (members.some((x) => x.crewId === m.crewId && x.address === m.address)) return;
      if (members.filter((x) => x.crewId === m.crewId).length >= CREW_MAX_MEMBERS) throw new CrewError('This crew is full.', 409);
      members.push({ ...m });
    },
    async removeMember(crewId, address) { const i = members.findIndex((m) => m.crewId === crewId && m.address === address); if (i < 0) return false; members.splice(i, 1); return true; },
    async setInvite(crewId, invite) { const c = crews.get(crewId); if (c) c.invite = invite; },
    async setName(crewId, name) { const c = crews.get(crewId); if (c) c.name = name; },
    async remove(crewId) { crews.delete(crewId); for (let i = members.length - 1; i >= 0; i -= 1) if (members[i].crewId === crewId) members.splice(i, 1); },
  };
  return store;
}

/** An open call of a member, from the app's own mode rows + their clearinghouse (no dollar sizes leave the server). */
export type OpenCall = { coin: string; side: 'up' | 'down'; leverage: number | null; pct: number | null; openedAt: number };

export type CrewDeps = {
  store: CrewStore;
  network: Network;
  now: () => number;
  scores: ScoresDeps | null;
  /** Usernames for these addresses (lower-case); missing = no username yet. */
  usernames: (addresses: readonly string[]) => Promise<Map<string, string>>;
  /** A member's open app calls; null = unavailable right now (budget, backoff). */
  openCalls: (address: string) => Promise<OpenCall[] | null>;
  /** (optional) A member's open call → its tail token (Social v2: Join from the feed counts as a tail). Default feedTail. */
  tailToken?: (sharer: string, call: OpenCall) => Promise<string | null>;
  random: (bytes: number) => string;
  /** Phase 6b: account ↔ wallets. Absent = the live map. */
  accounts?: AccountMap;
};

const accountsOf = (deps: CrewDeps): AccountMap => deps.accounts ?? deps.scores?.accounts ?? accountMap();

export class CrewError extends Error { constructor(message: string, readonly status = 400) { super(message); } }
export const isCrewId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{16}$/.test(v);
export const isInvite = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{16}$/.test(v);

export function crewNameProblem(raw: unknown): string | null {
  if (typeof raw !== 'string') return 'Pick a name.';
  const name = raw.trim().replace(/\s+/g, ' ');
  if (name.length < CREW_NAME_MIN || name.length > CREW_NAME_MAX) return `Use ${CREW_NAME_MIN} to ${CREW_NAME_MAX} characters.`;
  if (!/^[\p{L}\p{N} '._-]+$/u.test(name)) return 'Letters, numbers, spaces and . _ - only.';
  return null;
}

/* ---------- Live deps ---------- */

const POS_TTL_S = 60;
/**
 * A member's open app calls: ONE per share (phase 1: several products may hold one coin), each with its own size and
 * entry when the account's share sizes are known (cachedShares, no extra Hyperliquid read; shareSlice), else an even
 * split of the coin's position.
 */
async function liveOpenCalls(network: Network, address: string): Promise<OpenCall[] | null> {
  const store = pgModePositionsStore();
  if (!store) return [];
  const all = await store.open(address, network);
  const rows = all.filter((row) => row.mode !== 'other');
  if (!rows.length) return [];
  const key = `crews:pos:${network}:${address}`;
  let held = await cacheGet<HeldPosition[]>(key).catch(() => null);
  if (!held) {
    if (await inBackoff().catch(() => false)) return null;
    if (await sharedRateLimit('crews-hl', 'all', 120, 60).catch(() => 0)) return null;
    const dexes = [...new Set(rows.map((r) => (r.coin.includes(':') ? r.coin.slice(0, r.coin.indexOf(':')) : '')))];
    try {
      const states = await Promise.all(dexes.map((dex) => hlInfo<unknown>(network, dex ? { type: 'clearinghouseState', user: address, dex } : { type: 'clearinghouseState', user: address })));
      held = positionsFromStates(states);
      await cacheSet(key, held, POS_TTL_S).catch(() => undefined);
    } catch { return null; }
  }
  const shares = await cachedShares(address, network).catch(() => null);
  const out: OpenCall[] = [];
  for (const row of rows) {
    const p = held.find((h) => h.coin === row.coin);
    if (!p || !p.size) continue;
    const share = shareSlice(row, p, all.filter((r) => r.coin === row.coin).length, shares);
    if (!share) continue;
    // The coin's mark from Hyperliquid's own figures (entry + unrealised ÷ size); the share's result from its entry.
    const mark = p.unrealizedPnl != null ? p.entryPx + p.unrealizedPnl / p.size : null;
    const pnl = mark != null && Number.isFinite(mark) ? share.size * (mark - share.entryPx) : null;
    const margin = p.leverage ? (Math.abs(share.size) * share.entryPx) / p.leverage : null;
    out.push({
      coin: row.coin, side: share.size > 0 ? 'up' : 'down', leverage: p.leverage, openedAt: row.openedAt,
      pct: margin && pnl != null ? Math.round((pnl / margin) * 10_000) / 100 : null,
    });
  }
  return out;
}

let override: Partial<CrewDeps> | null = null;
export function setCrewDepsForTests(deps: Partial<CrewDeps> | null) { override = deps; }

export function crewDeps(): CrewDeps | null {
  const db = database();
  if (!override?.store && !db) return null;
  const network = hlNetwork().name as Network;
  return {
    store: override?.store ?? pgCrewStore(db!), network, now: Date.now, scores: scoresDeps(),
    usernames: async (addresses) => {
      if (!addresses.length || !db) return new Map();
      // Any wallet resolves to its account's username (display: identity when the wallet table can't be read).
      const accountOf = await (override?.accounts ?? accountMap()).accountsOf(addresses, { lenient: true });
      const accounts = [...new Set(accountOf.values())];
      const { rows } = await db.query('SELECT address, username FROM arcto_accounts WHERE address = ANY($1::text[]) AND username IS NOT NULL', [accounts]);
      const byAccount = new Map(rows.map((r) => [String(r.address), String(r.username)]));
      const out = new Map<string, string>();
      for (const [address, account] of accountOf) { const name = byAccount.get(account); if (name) out.set(address, name); }
      return out;
    },
    openCalls: (address) => liveOpenCalls(network, address),
    tailToken: (sharer, call) => feedTail(sharer, call, tailDeps()),
    random: (bytes) => randomBytes(bytes).toString('base64url'),
    accounts: accountMap(),
    ...override,
  };
}

/* ---------- Actions ---------- */

export type CrewSummary = { id: string; name: string; size: number; owner: boolean };

export async function myCrews(rawAddress: string, deps: CrewDeps): Promise<CrewSummary[]> {
  const address = await accountsOf(deps).accountOf(rawAddress, { lenient: true });
  await deps.store.ensureSchema();
  return (await deps.store.crewsOf(deps.network, address)).map((c) => ({ id: c.id, name: c.name, size: c.size, owner: c.owner === address }));
}

export async function createCrew(rawAddress: string, rawName: unknown, deps: CrewDeps): Promise<Crew> {
  const problem = crewNameProblem(rawName);
  if (problem) throw new CrewError(problem);
  const address = await accountsOf(deps).accountOf(rawAddress);
  await deps.store.ensureSchema();
  const mine = await deps.store.crewsOf(deps.network, address);
  if (mine.length >= CREWS_PER_ACCOUNT) throw new CrewError(`You’re in ${CREWS_PER_ACCOUNT} crews already.`, 409);
  if (mine.filter((c) => c.owner === address).length >= CREWS_OWNED_MAX) throw new CrewError(`You can start up to ${CREWS_OWNED_MAX} crews.`, 409);
  const crew: Crew = { id: deps.random(12), network: deps.network, name: String(rawName).trim().replace(/\s+/g, ' '), owner: address, invite: deps.random(12), createdAt: deps.now() };
  await deps.store.create(crew, deps.random(6));
  return crew;
}

/** The invite preview (signed in): name and size only. */
export async function invitePreview(invite: unknown, deps: CrewDeps) {
  if (!isInvite(invite)) throw new CrewError('This invite isn’t valid.', 404);
  await deps.store.ensureSchema();
  const crew = await deps.store.byInvite(invite);
  if (!crew || crew.network !== deps.network) throw new CrewError('This invite isn’t valid anymore.', 404);
  return { name: crew.name, size: (await deps.store.members(crew.id)).length, max: CREW_MAX_MEMBERS };
}

export async function joinCrew(rawAddress: string, invite: unknown, deps: CrewDeps): Promise<Crew> {
  if (!isInvite(invite)) throw new CrewError('This invite isn’t valid.', 404);
  const address = await accountsOf(deps).accountOf(rawAddress);
  await deps.store.ensureSchema();
  const crew = await deps.store.byInvite(invite);
  if (!crew || crew.network !== deps.network) throw new CrewError('This invite isn’t valid anymore.', 404);
  const members = await deps.store.members(crew.id);
  if (members.some((m) => m.address === address)) return crew;
  if ((await deps.store.crewsOf(deps.network, address)).length >= CREWS_PER_ACCOUNT) throw new CrewError(`You’re in ${CREWS_PER_ACCOUNT} crews already.`, 409);
  if (members.length >= CREW_MAX_MEMBERS) throw new CrewError('This crew is full.', 409);
  await deps.store.addMember({ crewId: crew.id, address, memberId: deps.random(6), joinedAt: deps.now() });
  return crew;
}

export type CrewAction = 'leave' | 'rotate' | 'remove' | 'rename';
export const isCrewAction = (v: unknown): v is CrewAction => v === 'leave' || v === 'rotate' || v === 'remove' || v === 'rename';

/**
 * leave (anyone; the owner leaving closes the crew), rotate the invite (owner), remove a member by member id (owner),
 * rename (owner; owner, 7 Dec 2026: a crew's name couldn't be changed; same rules as a new crew's, `name`).
 */
export async function actOnCrew(rawAddress: string, crewId: string, action: CrewAction, memberId: unknown, deps: CrewDeps, name?: unknown): Promise<{ closed: boolean; name?: string }> {
  const address = await accountsOf(deps).accountOf(rawAddress);
  await deps.store.ensureSchema();
  const crew = await deps.store.get(crewId);
  const members = crew ? await deps.store.members(crew.id) : [];
  if (!crew || crew.network !== deps.network || !members.some((m) => m.address === address)) throw new CrewError('Not found.', 404);
  const owner = crew.owner === address;
  if (action === 'leave') {
    if (owner) { await deps.store.remove(crew.id); return { closed: true }; }
    await deps.store.removeMember(crew.id, address);
    return { closed: false };
  }
  if (!owner) throw new CrewError('Only the crew’s starter can do that.', 403);
  if (action === 'rotate') { await deps.store.setInvite(crew.id, deps.random(12)); return { closed: false }; }
  if (action === 'rename') {
    const problem = crewNameProblem(name);
    if (problem) throw new CrewError(problem);
    const clean = String(name).trim().replace(/\s+/g, ' ');
    await deps.store.setName(crew.id, clean);
    return { closed: false, name: clean };
  }
  const target = members.find((m) => m.memberId === memberId);
  if (!target || target.address === address) throw new CrewError('Member not found.', 404);
  await deps.store.removeMember(crew.id, target.address);
  return { closed: false };
}

/* ---------- View ---------- */

export type CrewMemberView = { id: string; name: string; avatar: AvatarId; me: boolean; owner: boolean };
export type FeedItem =
  /** `tail`: the call's tail token (social-tail.ts feedTail): "Join" tails it, counted for the member. null for your own
   *  calls or when sharing is unavailable. */
  | { kind: 'open'; member: string; coin: string; side: 'up' | 'down'; leverage: number | null; pct: number | null; at: number; tail: string | null }
  | { kind: 'closed'; member: string; coin: string; side: 'up' | 'down'; pct: number; at: number; heldMs: number };
export type BoardRow = { member: string; rank: number | null; pct: number | null; calls: number; excluded: boolean };
export type CrewView = {
  id: string; name: string; owner: boolean; invite: string | null; max: number;
  members: CrewMemberView[]; feed: FeedItem[]; feedPartial: boolean; board: BoardRow[];
  week: { start: number; end: number };
};

const memberName = (usernames: Map<string, string>, m: CrewMember) => usernames.get(m.address) ?? 'Member';

/** The crew as one member sees it. Addresses never leave the server: members are named by username and member id. */
export async function crewView(rawAddress: string, crewId: string, deps: CrewDeps): Promise<CrewView> {
  if (!isCrewId(crewId)) throw new CrewError('Not found.', 404);
  const address = await accountsOf(deps).accountOf(rawAddress, { lenient: true });
  await deps.store.ensureSchema();
  const crew = await deps.store.get(crewId);
  const members = crew ? await deps.store.members(crew.id) : [];
  if (!crew || crew.network !== deps.network || !members.some((m) => m.address === address)) throw new CrewError('Not found.', 404);
  const addresses = members.map((m) => m.address);
  const now = deps.now();
  const start = weekStart(now);
  // Open calls of every wallet of each member (display: just the member's address when the wallet table can't be read).
  const walletsOf = await accountsOf(deps).walletsOfAll(addresses, { lenient: true });
  const openCallsOf = async (member: string): Promise<{ calls: OpenCall[]; partial: boolean }> => {
    const lists = await Promise.all((walletsOf.get(member) ?? [member]).map((w) => deps.openCalls(w).catch(() => null)));
    return { calls: lists.flatMap((list) => list ?? []), partial: lists.some((list) => list === null) };
  };
  const [usernames, opens, closed, scores, bots] = await Promise.all([
    deps.usernames(addresses),
    Promise.all(members.map((m) => openCallsOf(m.address))),
    deps.scores ? closedCalls(addresses, now - FEED_DAYS * 86_400_000, now, deps.scores).catch(() => null) : Promise.resolve(null),
    deps.scores ? scoreAddresses(addresses.map((a) => ({ address: a, from: start })), now, 'closed-in', deps.scores).catch(() => null) : Promise.resolve(null),
    deps.scores ? botReasons(addresses, deps.scores).catch(() => null) : Promise.resolve(null),
  ]);
  const feed: FeedItem[] = [];
  const sharerOf = new Map<FeedItem, { account: string; call: OpenCall }>();
  members.forEach((m, i) => {
    for (const c of opens[i].calls) {
      const item: FeedItem = { kind: 'open', member: m.memberId, coin: c.coin, side: c.side, leverage: c.leverage, pct: c.pct, at: c.openedAt, tail: null };
      if (m.address !== address) sharerOf.set(item, { account: m.address, call: c });
      feed.push(item);
    }
    for (const c of closed?.get(m.address) ?? []) {
      feed.push({ kind: 'closed', member: m.memberId, coin: c.coin, side: c.isLong ? 'up' : 'down', pct: Math.round(c.pct * 100) / 100, at: c.closedAt, heldMs: c.heldMs });
    }
  });
  feed.sort((a, b) => b.at - a.at);
  const shown = feed.slice(0, 60);
  // Tail tokens for the shown open calls of other members (never fails the view).
  if (deps.tailToken) {
    await Promise.all(shown.map(async (item) => {
      const from = item.kind === 'open' ? sharerOf.get(item) : undefined;
      if (item.kind === 'open' && from) item.tail = await deps.tailToken!(from.account, from.call).catch(() => null);
    }));
  }
  const rows: BoardRow[] = members.map((m) => {
    const s = scores?.get(m.address);
    const excluded = Boolean(bots?.get(m.address));
    return { member: m.memberId, rank: null, pct: excluded || !s?.calls ? null : s.pct, calls: s?.calls ?? 0, excluded };
  });
  const ranked = rows.filter((r) => r.pct !== null).sort((a, b) => b.pct! - a.pct! || b.calls - a.calls);
  ranked.forEach((r, i) => { r.rank = i + 1; });
  const board = [...ranked, ...rows.filter((r) => r.pct === null)];
  return {
    id: crew.id, name: crew.name, owner: crew.owner === address, invite: crew.invite, max: CREW_MAX_MEMBERS,
    members: members.map((m) => ({ id: m.memberId, name: memberName(usernames, m), avatar: defaultAvatar(memberName(usernames, m)), me: m.address === address, owner: m.address === crew.owner })),
    feed: shown, feedPartial: opens.some((o) => o.partial) || !closed, board, week: { start, end: weekEnd(start) },
  };
}
