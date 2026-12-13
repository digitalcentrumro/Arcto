import type { Pool, PoolClient } from 'pg';
import { database } from './db';
import { accountsOfDeps, botReasons, botText, checkBots, scoreAddresses, scoresDeps, scoreWallets, type BotReason, type PeriodScore, type ScoresDeps } from './markets-scores';
import { publicProfiles, type PublicProfile } from './public-identity';
import { publicView, type PublicProfileView } from '../lib/identity';
import { hlNetwork, type HlNetworkName } from '../lib/markets/network';

/**
 * Climb (Markets plan §4 "Climb", P2): weekly leagues, fair for every size. Opt-in (join/leave); no public profile needed
 * (others see a member without one as "Anonymous"). No pots, no prizes: tiers and badges only.
 *
 * - Weeks run Monday 00:00 UTC → next Monday 00:00 UTC.
 * - Each week, every active member is placed in a group of at most GROUP_SIZE (30) inside their tier, by activity (members
 *   with counted calls last week first) then sign-up order; a tier's members are split into equal groups. Someone who
 *   joins mid-week goes into the newest group of their tier with room (or a new one) and is scored from the moment they
 *   joined.
 * - Score: % on closed calls in the week (server/markets-scores.ts: fees and funding included, $10 minimum per call, bot
 *   rule). Ranked nightly (`runClimbNightly`); final at the week's close (`runClimbWeekRollover`).
 * - At the close: top 5 of a group go up a tier, bottom 5 go down (fewer in small groups: ceil(n / 6), at most 5); only a
 *   member with counted calls and no bot flag can go up. Then badges, then the new week's groups.
 * - The close waits until the archive has every member's fills past the week's end, or FINALIZE_MAX_WAIT_MS, whichever
 *   comes first (the archive pulls each address about hourly).
 *
 * Tables: arcto_climb_members, arcto_climb_weeks, arcto_climb_groups, arcto_climb_entries, arcto_climb_badges.
 *
 * Phase 6b: members are ACCOUNTS (the account key, server/account-map.ts). An address given here that is a registered
 * wallet acts as its account (join, leave and the view are per account); scores and the bot rule cover all the account's
 * wallets, and the close waits for every wallet's fills.
 */

export const GROUP_SIZE = 30;
export const MOVE_MAX = 5;
export const WEEK_MS = 7 * 86_400_000;
/** The close waits at least this long after the week ends (late fills), at most FINALIZE_MAX_WAIT_MS. */
export const FINALIZE_MIN_WAIT_MS = 15 * 60_000;
export const FINALIZE_MAX_WAIT_MS = 6 * 3_600_000;
/** The nightly ranking runs once per UTC day, after this hour. */
export const NIGHTLY_HOUR_UTC = 1;

export const TIERS = Object.freeze([
  { id: 'base', name: 'Base' },
  { id: 'ridge', name: 'Ridge' },
  { id: 'summit', name: 'Summit' },
  { id: 'peak', name: 'Peak' },
  { id: 'aurora', name: 'Aurora' },
] as const);
export type TierId = typeof TIERS[number]['id'];
export const TOP_TIER = TIERS.length - 1;
export const tierName = (tier: number) => TIERS[Math.max(0, Math.min(TOP_TIER, tier))].name;

/** Badges as data (the page picks the glyph by `icon`). */
export const BADGES = Object.freeze([
  { id: 'first-week', name: 'First week', icon: 'flag', text: 'Finished a first week with a trade.' },
  { id: 'moved-up', name: 'Moved up', icon: 'arrow-up', text: 'Finished in the top of a group.' },
  { id: 'group-top', name: 'Group top', icon: 'crown', text: 'Ranked first in a group, in the green.' },
  { id: 'green-3', name: 'Three green', icon: 'flame', text: 'Three green weeks in a row.' },
  { id: 'reached-ridge', name: 'Ridge', icon: 'tier-1', text: 'Reached Ridge.' },
  { id: 'reached-summit', name: 'Summit', icon: 'tier-2', text: 'Reached Summit.' },
  { id: 'reached-peak', name: 'Peak', icon: 'tier-3', text: 'Reached Peak.' },
  { id: 'reached-aurora', name: 'Aurora', icon: 'tier-4', text: 'Reached Aurora.' },
] as const);
export type BadgeId = typeof BADGES[number]['id'];
const REACHED: Readonly<Record<number, BadgeId>> = { 1: 'reached-ridge', 2: 'reached-summit', 3: 'reached-peak', 4: 'reached-aurora' };

export type Zone = 'up' | 'down' | 'stay';

/* ---------- Pure ---------- */

/** Monday 00:00 UTC of the week holding `ms`. */
export function weekStart(ms: number): number {
  const day = new Date(ms);
  const midnight = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate());
  const sinceMonday = (day.getUTCDay() + 6) % 7;
  return midnight - sinceMonday * 86_400_000;
}
export const weekEnd = (start: number) => start + WEEK_MS;

/** How many go up and down in a group of `n`: ceil(n / 6), at most MOVE_MAX; none below 2 members. */
export function moveCounts(n: number): { up: number; down: number } {
  if (n < 2) return { up: 0, down: 0 };
  const k = Math.min(MOVE_MAX, Math.ceil(n / 6));
  return { up: k, down: Math.min(k, n - k) };
}

export type GroupCandidate = { address: string; tier: number; joinSeq: number; activeLastWeek: boolean };

/** Pure: a week's groups. Per tier: active-last-week first, then sign-up order; split into equal groups of ≤ GROUP_SIZE. */
export function makeGroups(members: readonly GroupCandidate[], size = GROUP_SIZE): Array<{ tier: number; addresses: string[] }> {
  const byTier = new Map<number, GroupCandidate[]>();
  for (const member of members) {
    const tier = Math.max(0, Math.min(TOP_TIER, member.tier));
    const list = byTier.get(tier);
    if (list) list.push(member); else byTier.set(tier, [member]);
  }
  const groups: Array<{ tier: number; addresses: string[] }> = [];
  for (const tier of [...byTier.keys()].sort((a, b) => a - b)) {
    const list = byTier.get(tier)!.sort((a, b) => Number(b.activeLastWeek) - Number(a.activeLastWeek) || a.joinSeq - b.joinSeq);
    const count = Math.ceil(list.length / size);
    let at = 0;
    for (let g = 0; g < count; g += 1) {
      const take = Math.floor(list.length / count) + (g < list.length % count ? 1 : 0);
      groups.push({ tier, addresses: list.slice(at, at + take).map((m) => m.address) });
      at += take;
    }
  }
  return groups;
}

export type Standing = { address: string; joinSeq: number; pct: number | null; calls: number; wins: number; excluded: string | null };
export type Ranked = Standing & { rank: number; zone: Zone };

/**
 * Pure: a group's order and zones. Order: members with counted calls by % (then more calls, then earlier sign-up); then
 * members without counted calls; then excluded ones. Up: the first `up` members with counted calls (not in the top tier).
 * Down: the last `down` places (not in the bottom tier).
 */
export function rankGroup(rows: readonly Standing[], tier: number): Ranked[] {
  const counted = (row: Standing) => !row.excluded && row.calls > 0 && row.pct !== null;
  const klass = (row: Standing) => (row.excluded ? 2 : counted(row) ? 0 : 1);
  const sorted = [...rows].sort((a, b) => klass(a) - klass(b)
    || (klass(a) === 0 ? (b.pct! - a.pct!) || (b.calls - a.calls) : 0)
    || a.joinSeq - b.joinSeq || a.address.localeCompare(b.address));
  const { up, down } = moveCounts(sorted.length);
  return sorted.map((row, i) => {
    let zone: Zone = 'stay';
    if (tier < TOP_TIER && i < up && counted(row)) zone = 'up';
    else if (tier > 0 && i >= sorted.length - down) zone = 'down';
    return { ...row, rank: i + 1, zone };
  });
}

export const nextTier = (tier: number, zone: Zone | null) =>
  Math.max(0, Math.min(TOP_TIER, tier + (zone === 'up' ? 1 : zone === 'down' ? -1 : 0)));

export type MemberProgress = { tier: number; bestTier: number; greenStreak: number; weeksWithCalls: number };

/** Pure: the member after a closed week, and the badges earned in it. */
export function closeForMember(member: MemberProgress, row: Ranked): { progress: MemberProgress; badges: BadgeId[] } {
  const tier = nextTier(member.tier, row.zone);
  const green = !row.excluded && row.calls > 0 && (row.pct ?? 0) > 0;
  const progress: MemberProgress = {
    tier, bestTier: Math.max(member.bestTier, tier), greenStreak: green ? member.greenStreak + 1 : 0,
    weeksWithCalls: member.weeksWithCalls + (row.calls > 0 && !row.excluded ? 1 : 0),
  };
  const badges: BadgeId[] = [];
  if (member.weeksWithCalls === 0 && progress.weeksWithCalls === 1) badges.push('first-week');
  if (row.zone === 'up') badges.push('moved-up');
  if (row.rank === 1 && green) badges.push('group-top');
  if (green && progress.greenStreak > 0 && progress.greenStreak % 3 === 0) badges.push('green-3');
  for (let t = member.bestTier + 1; t <= progress.bestTier; t += 1) if (REACHED[t]) badges.push(REACHED[t]);
  return { progress, badges };
}

/** Pure: is the nightly ranking due? Once per UTC day after NIGHTLY_HOUR_UTC. */
export function nightlyDue(now: number, rankedAt: number | null): boolean {
  const day = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
  let mark = day + NIGHTLY_HOUR_UTC * 3_600_000;
  if (now < mark) mark -= 86_400_000;
  return rankedAt === null || rankedAt < mark;
}

/* ---------- Storage ---------- */

export type ClimbMember = MemberProgress & { address: string; joinSeq: number; joinedAt: number; active: boolean };
export type ClimbWeek = { start: number; status: 'open' | 'closed'; createdAt: number; rankedAt: number | null; closedAt: number | null };
export type ClimbEntry = {
  address: string; weekStart: number; groupId: number; tier: number; from: number; joinSeq: number;
  pct: number | null; calls: number; wins: number; rank: number | null; zone: Zone | null; excluded: string | null; final: boolean;
};
export type RankRow = { address: string; pct: number | null; calls: number; wins: number; rank: number; zone: Zone; excluded: string | null };
export type EarnedBadge = { badge: BadgeId; times: number; firstWeek: number; lastWeek: number };

export interface ClimbStore {
  ensureSchema(): Promise<void>;
  member(network: HlNetworkName, address: string): Promise<ClimbMember | null>;
  /** Joins (or re-joins, keeping tier and badges). */
  join(network: HlNetworkName, address: string, now: number): Promise<ClimbMember>;
  /** Leaves; the entry of `openWeek` (if any, not final) is removed from its group. */
  leave(network: HlNetworkName, address: string, now: number, openWeek: number | null): Promise<void>;
  activeMembers(network: HlNetworkName): Promise<ClimbMember[]>;
  latestWeek(network: HlNetworkName): Promise<ClimbWeek | null>;
  week(network: HlNetworkName, start: number): Promise<ClimbWeek | null>;
  /** Creates the week with its groups and entries at once; false when it already exists. */
  createWeek(network: HlNetworkName, start: number, groups: ReadonlyArray<{ tier: number; entries: ReadonlyArray<{ address: string; from: number }> }>, now: number): Promise<boolean>;
  /** Adds one member to the newest group of `tier` with room (or a new group). No-op when already in the week. */
  addEntry(network: HlNetworkName, start: number, address: string, tier: number, from: number): Promise<void>;
  entries(network: HlNetworkName, start: number): Promise<ClimbEntry[]>;
  group(network: HlNetworkName, groupId: number): Promise<ClimbEntry[]>;
  entry(network: HlNetworkName, start: number, address: string): Promise<ClimbEntry | null>;
  /** The member's newest final entry. */
  lastFinal(network: HlNetworkName, address: string): Promise<ClimbEntry | null>;
  saveRanks(network: HlNetworkName, start: number, rows: readonly RankRow[], at: number): Promise<void>;
  /** Final ranks, member progress and badges, and the week closed, all at once; false when it was already closed. */
  closeWeek(network: HlNetworkName, start: number, rows: readonly RankRow[],
    members: ReadonlyArray<MemberProgress & { address: string }>, badges: ReadonlyArray<{ address: string; badge: BadgeId }>, at: number): Promise<boolean>;
  badges(network: HlNetworkName, address: string): Promise<EarnedBadge[]>;
  /** The archive's fills-synced-to time is before `time` for how many of these addresses. */
  unsyncedCount(network: HlNetworkName, addresses: readonly string[], time: number): Promise<number>;
}

export const CLIMB_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS arcto_climb_members (
    network text NOT NULL, address text NOT NULL, join_seq bigserial, joined_at bigint NOT NULL,
    tier smallint NOT NULL DEFAULT 0, best_tier smallint NOT NULL DEFAULT 0, green_streak integer NOT NULL DEFAULT 0,
    weeks_with_calls integer NOT NULL DEFAULT 0, active boolean NOT NULL DEFAULT true, left_at bigint,
    PRIMARY KEY (network, address)
  );
  CREATE INDEX IF NOT EXISTS arcto_climb_members_active_idx ON arcto_climb_members (network, active);
  CREATE TABLE IF NOT EXISTS arcto_climb_weeks (
    network text NOT NULL, week_start bigint NOT NULL, status text NOT NULL DEFAULT 'open',
    created_at bigint NOT NULL, ranked_at bigint, closed_at bigint,
    PRIMARY KEY (network, week_start)
  );
  CREATE TABLE IF NOT EXISTS arcto_climb_groups (
    id bigserial PRIMARY KEY, network text NOT NULL, week_start bigint NOT NULL, tier smallint NOT NULL, idx integer NOT NULL,
    UNIQUE (network, week_start, tier, idx)
  );
  CREATE TABLE IF NOT EXISTS arcto_climb_entries (
    network text NOT NULL, week_start bigint NOT NULL, address text NOT NULL, group_id bigint NOT NULL,
    tier smallint NOT NULL, scored_from bigint NOT NULL, pct numeric, calls integer NOT NULL DEFAULT 0,
    wins integer NOT NULL DEFAULT 0, rank integer, zone text, excluded text, final boolean NOT NULL DEFAULT false,
    PRIMARY KEY (network, week_start, address)
  );
  CREATE INDEX IF NOT EXISTS arcto_climb_entries_group_idx ON arcto_climb_entries (group_id);
  CREATE INDEX IF NOT EXISTS arcto_climb_entries_address_idx ON arcto_climb_entries (network, address, week_start DESC);
  CREATE TABLE IF NOT EXISTS arcto_climb_badges (
    network text NOT NULL, address text NOT NULL, badge text NOT NULL, times integer NOT NULL DEFAULT 1,
    first_week bigint NOT NULL, last_week bigint NOT NULL,
    PRIMARY KEY (network, address, badge)
  );`;

type Row = Record<string, unknown>;
const nOrNull = (value: unknown) => (value === null || value === undefined ? null : Number(value));
const zoneOf = (value: unknown): Zone | null => (value === 'up' || value === 'down' || value === 'stay' ? value : null);
const isBadge = (value: unknown): value is BadgeId => BADGES.some((badge) => badge.id === value);

const memberFrom = (row: Row): ClimbMember => ({
  address: String(row.address), joinSeq: Number(row.join_seq), joinedAt: Number(row.joined_at), active: Boolean(row.active),
  tier: Number(row.tier) || 0, bestTier: Number(row.best_tier) || 0, greenStreak: Number(row.green_streak) || 0,
  weeksWithCalls: Number(row.weeks_with_calls) || 0,
});
const weekFrom = (row: Row): ClimbWeek => ({
  start: Number(row.week_start), status: row.status === 'closed' ? 'closed' : 'open', createdAt: Number(row.created_at),
  rankedAt: nOrNull(row.ranked_at), closedAt: nOrNull(row.closed_at),
});
const entryFrom = (row: Row): ClimbEntry => ({
  address: String(row.address), weekStart: Number(row.week_start), groupId: Number(row.group_id), tier: Number(row.tier) || 0,
  from: Number(row.scored_from), joinSeq: Number(row.join_seq ?? 0), pct: nOrNull(row.pct), calls: Number(row.calls) || 0,
  wins: Number(row.wins) || 0, rank: nOrNull(row.rank), zone: zoneOf(row.zone), excluded: row.excluded == null ? null : String(row.excluded),
  final: Boolean(row.final),
});
const ENTRY_SELECT = `SELECT e.*, m.join_seq FROM arcto_climb_entries e
  LEFT JOIN arcto_climb_members m ON m.network=e.network AND m.address=e.address`;

type Db = Pick<Pool, 'query' | 'connect'>;

async function inTransaction<T>(db: Db, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const value = await work(client);
    await client.query('COMMIT');
    return value;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Places entries in the newest group of a tier with room, else a new group (caller holds the week's lock). */
async function placeEntries(client: PoolClient, network: string, start: number, tier: number, entries: ReadonlyArray<{ address: string; from: number }>, fresh: boolean) {
  let groupId: number | null = null; let size = 0;
  if (!fresh) {
    const { rows } = await client.query(`SELECT g.id, (SELECT count(*) FROM arcto_climb_entries e WHERE e.group_id=g.id) AS n
      FROM arcto_climb_groups g WHERE g.network=$1 AND g.week_start=$2 AND g.tier=$3 ORDER BY g.idx DESC LIMIT 1`, [network, start, tier]);
    if (rows[0] && Number(rows[0].n) < GROUP_SIZE) { groupId = Number(rows[0].id); size = Number(rows[0].n); }
  }
  if (groupId === null) {
    const { rows } = await client.query(`INSERT INTO arcto_climb_groups (network, week_start, tier, idx)
      VALUES ($1, $2, $3, (SELECT coalesce(max(idx), -1) + 1 FROM arcto_climb_groups WHERE network=$1 AND week_start=$2 AND tier=$3)) RETURNING id`, [network, start, tier]);
    groupId = Number(rows[0].id); size = 0;
  }
  void size;
  await client.query(`INSERT INTO arcto_climb_entries (network, week_start, address, group_id, tier, scored_from)
    SELECT $1, $2, u.address, $3, $4, u.from_ms FROM unnest($5::text[], $6::bigint[]) AS u(address, from_ms)
    ON CONFLICT (network, week_start, address) DO NOTHING`,
  [network, start, groupId, tier, entries.map((e) => e.address), entries.map((e) => Math.floor(e.from))]);
}

const lockWeek = (client: PoolClient, network: string, start: number) =>
  client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`arcto-climb:${network}:${start}`]);

export function pgClimbStore(db: Db): ClimbStore {
  let ready: Promise<void> | null = null;
  return {
    ensureSchema() {
      ready ??= db.query(CLIMB_SCHEMA_SQL).then(() => undefined).catch((error) => { ready = null; throw error; });
      return ready;
    },
    async member(network, address) {
      const { rows } = await db.query('SELECT * FROM arcto_climb_members WHERE network=$1 AND address=$2', [network, address]);
      return rows[0] ? memberFrom(rows[0]) : null;
    },
    async join(network, address, now) {
      const { rows } = await db.query(`INSERT INTO arcto_climb_members (network, address, joined_at) VALUES ($1, $2, $3)
        ON CONFLICT (network, address) DO UPDATE SET active=true, left_at=NULL,
          joined_at=CASE WHEN arcto_climb_members.active THEN arcto_climb_members.joined_at ELSE EXCLUDED.joined_at END
        RETURNING *`, [network, address, now]);
      return memberFrom(rows[0]);
    },
    async leave(network, address, now, openWeek) {
      await inTransaction(db, async (client) => {
        await client.query('UPDATE arcto_climb_members SET active=false, left_at=$3 WHERE network=$1 AND address=$2', [network, address, now]);
        if (openWeek !== null) {
          await client.query('DELETE FROM arcto_climb_entries WHERE network=$1 AND week_start=$2 AND address=$3 AND final=false', [network, openWeek, address]);
        }
      });
    },
    async activeMembers(network) {
      const { rows } = await db.query('SELECT * FROM arcto_climb_members WHERE network=$1 AND active ORDER BY join_seq', [network]);
      return rows.map(memberFrom);
    },
    async latestWeek(network) {
      const { rows } = await db.query('SELECT * FROM arcto_climb_weeks WHERE network=$1 ORDER BY week_start DESC LIMIT 1', [network]);
      return rows[0] ? weekFrom(rows[0]) : null;
    },
    async week(network, start) {
      const { rows } = await db.query('SELECT * FROM arcto_climb_weeks WHERE network=$1 AND week_start=$2', [network, start]);
      return rows[0] ? weekFrom(rows[0]) : null;
    },
    async createWeek(network, start, groups, now) {
      return inTransaction(db, async (client) => {
        await lockWeek(client, network, start);
        const made = await client.query(`INSERT INTO arcto_climb_weeks (network, week_start, created_at) VALUES ($1, $2, $3)
          ON CONFLICT (network, week_start) DO NOTHING`, [network, start, now]);
        if (!made.rowCount) return false;
        for (const group of groups) if (group.entries.length) await placeEntries(client, network, start, group.tier, group.entries, true);
        return true;
      });
    },
    async addEntry(network, start, address, tier, from) {
      await inTransaction(db, async (client) => {
        await lockWeek(client, network, start);
        const { rows } = await client.query('SELECT 1 FROM arcto_climb_entries WHERE network=$1 AND week_start=$2 AND address=$3', [network, start, address]);
        if (!rows.length) await placeEntries(client, network, start, tier, [{ address, from }], false);
      });
    },
    async entries(network, start) {
      const { rows } = await db.query(`${ENTRY_SELECT} WHERE e.network=$1 AND e.week_start=$2`, [network, start]);
      return rows.map(entryFrom);
    },
    async group(network, groupId) {
      const { rows } = await db.query(`${ENTRY_SELECT} WHERE e.network=$1 AND e.group_id=$2`, [network, groupId]);
      return rows.map(entryFrom);
    },
    async entry(network, start, address) {
      const { rows } = await db.query(`${ENTRY_SELECT} WHERE e.network=$1 AND e.week_start=$2 AND e.address=$3`, [network, start, address]);
      return rows[0] ? entryFrom(rows[0]) : null;
    },
    async lastFinal(network, address) {
      const { rows } = await db.query(`${ENTRY_SELECT} WHERE e.network=$1 AND e.address=$2 AND e.final ORDER BY e.week_start DESC LIMIT 1`, [network, address]);
      return rows[0] ? entryFrom(rows[0]) : null;
    },
    async saveRanks(network, start, rows, at) {
      await inTransaction(db, async (client) => {
        await writeRanks(client, network, start, rows, false);
        await client.query('UPDATE arcto_climb_weeks SET ranked_at=$3 WHERE network=$1 AND week_start=$2', [network, start, at]);
      });
    },
    async closeWeek(network, start, rows, members, badges, at) {
      return inTransaction(db, async (client) => {
        await lockWeek(client, network, start);
        const closed = await client.query(`UPDATE arcto_climb_weeks SET status='closed', closed_at=$3, ranked_at=$3
          WHERE network=$1 AND week_start=$2 AND status='open'`, [network, start, at]);
        if (!closed.rowCount) return false;
        await writeRanks(client, network, start, rows, true);
        if (members.length) {
          await client.query(`UPDATE arcto_climb_members m SET tier=u.tier, best_tier=u.best_tier, green_streak=u.green, weeks_with_calls=u.weeks
            FROM unnest($2::text[], $3::smallint[], $4::smallint[], $5::integer[], $6::integer[]) AS u(address, tier, best_tier, green, weeks)
            WHERE m.network=$1 AND m.address=u.address`,
          [network, members.map((m) => m.address), members.map((m) => m.tier), members.map((m) => m.bestTier), members.map((m) => m.greenStreak), members.map((m) => m.weeksWithCalls)]);
        }
        if (badges.length) {
          await client.query(`INSERT INTO arcto_climb_badges (network, address, badge, first_week, last_week)
            SELECT $1, u.address, u.badge, $4, $4 FROM unnest($2::text[], $3::text[]) AS u(address, badge)
            ON CONFLICT (network, address, badge) DO UPDATE SET times=arcto_climb_badges.times + 1, last_week=EXCLUDED.last_week`,
          [network, badges.map((b) => b.address), badges.map((b) => b.badge), start]);
        }
        return true;
      });
    },
    async badges(network, address) {
      const { rows } = await db.query('SELECT badge, times, first_week, last_week FROM arcto_climb_badges WHERE network=$1 AND address=$2 ORDER BY first_week, badge', [network, address]);
      return rows.filter((row: Row) => isBadge(row.badge)).map((row: Row) => ({
        badge: row.badge as BadgeId, times: Number(row.times) || 1, firstWeek: Number(row.first_week), lastWeek: Number(row.last_week),
      }));
    },
    async unsyncedCount(network, addresses, time) {
      if (!addresses.length) return 0;
      const { rows: exists } = await db.query(`SELECT to_regclass('arcto_archive_state') IS NOT NULL AS ok`);
      if (!exists[0]?.ok) return addresses.length;
      const { rows } = await db.query(`SELECT count(*) AS n FROM unnest($2::text[]) AS a(address)
        LEFT JOIN arcto_archive_state s ON s.network=$1 AND s.address=a.address
        WHERE coalesce(s.fills_synced_to, 0) < $3`, [network, addresses, time]);
      return Number(rows[0]?.n) || 0;
    },
  };
}

async function writeRanks(client: PoolClient, network: string, start: number, rows: readonly RankRow[], final: boolean) {
  if (!rows.length) return;
  await client.query(`UPDATE arcto_climb_entries e SET pct=u.pct, calls=u.calls, wins=u.wins, rank=u.rank, zone=u.zone, excluded=u.excluded,
      final = e.final OR $9
    FROM unnest($3::text[], $4::numeric[], $5::integer[], $6::integer[], $7::integer[], $8::text[], $10::text[]) AS u(address, pct, calls, wins, rank, zone, excluded)
    WHERE e.network=$1 AND e.week_start=$2 AND e.address=u.address`,
  [network, start, rows.map((r) => r.address), rows.map((r) => r.pct), rows.map((r) => r.calls), rows.map((r) => r.wins), rows.map((r) => r.rank),
    rows.map((r) => r.zone), final, rows.map((r) => r.excluded)]);
}

/** In-memory store with the same rules (tests). */
export function memoryClimbStore() {
  const members = new Map<string, ClimbMember & { network: string }>();
  const weeks = new Map<string, ClimbWeek & { network: string }>();
  const groups: Array<{ id: number; network: string; start: number; tier: number; idx: number }> = [];
  const entries = new Map<string, Omit<ClimbEntry, 'joinSeq'> & { network: string }>();
  const badges = new Map<string, EarnedBadge & { network: string; address: string }>();
  const synced = new Map<string, number>();
  let seq = 0; let groupSeq = 0;
  const k = (...parts: Array<string | number>) => parts.join('|');
  const withSeq = (row: Omit<ClimbEntry, 'joinSeq'> & { network: string }): ClimbEntry => {
    const { network, ...rest } = row;
    return { ...rest, joinSeq: members.get(k(network, row.address))?.joinSeq ?? 0 };
  };
  const place = (network: string, start: number, tier: number, list: ReadonlyArray<{ address: string; from: number }>, fresh: boolean) => {
    let group = fresh ? undefined : groups.filter((g) => g.network === network && g.start === start && g.tier === tier).sort((a, b) => b.idx - a.idx)[0];
    if (group && [...entries.values()].filter((e) => e.groupId === group!.id).length >= GROUP_SIZE) group = undefined;
    if (!group) {
      const idx = groups.filter((g) => g.network === network && g.start === start && g.tier === tier).reduce((max, g) => Math.max(max, g.idx), -1) + 1;
      group = { id: ++groupSeq, network, start, tier, idx };
      groups.push(group);
    }
    for (const item of list) {
      const key = k(network, start, item.address);
      if (entries.has(key)) continue;
      entries.set(key, { network, address: item.address, weekStart: start, groupId: group.id, tier, from: item.from, pct: null, calls: 0, wins: 0, rank: null, zone: null, excluded: null, final: false });
    }
  };
  const ranks = (network: string, start: number, rows: readonly RankRow[], final: boolean) => {
    for (const row of rows) {
      const entry = entries.get(k(network, start, row.address));
      if (entry) Object.assign(entry, { pct: row.pct, calls: row.calls, wins: row.wins, rank: row.rank, zone: row.zone, excluded: row.excluded, final: entry.final || final });
    }
  };
  const store: ClimbStore & { setSynced(address: string, time: number): void; groupsOf(network: string, start: number): typeof groups } = {
    setSynced(address, time) { synced.set(address, time); },
    groupsOf(network, start) { return groups.filter((g) => g.network === network && g.start === start); },
    async ensureSchema() {},
    async member(network, address) { const m = members.get(k(network, address)); return m ? { ...m } : null; },
    async join(network, address, now) {
      const key = k(network, address);
      const old = members.get(key);
      const row = old
        ? { ...old, active: true, joinedAt: old.active ? old.joinedAt : now }
        : { network, address, joinSeq: ++seq, joinedAt: now, active: true, tier: 0, bestTier: 0, greenStreak: 0, weeksWithCalls: 0 };
      members.set(key, row);
      return { ...row };
    },
    async leave(network, address, _now, openWeek) {
      const m = members.get(k(network, address));
      if (m) m.active = false;
      if (openWeek !== null) { const e = entries.get(k(network, openWeek, address)); if (e && !e.final) entries.delete(k(network, openWeek, address)); }
    },
    async activeMembers(network) { return [...members.values()].filter((m) => m.network === network && m.active).sort((a, b) => a.joinSeq - b.joinSeq).map((m) => ({ ...m })); },
    async latestWeek(network) { return [...weeks.values()].filter((w) => w.network === network).sort((a, b) => b.start - a.start)[0] ?? null; },
    async week(network, start) { return weeks.get(k(network, start)) ?? null; },
    async createWeek(network, start, list, now) {
      if (weeks.has(k(network, start))) return false;
      weeks.set(k(network, start), { network, start, status: 'open', createdAt: now, rankedAt: null, closedAt: null });
      for (const group of list) if (group.entries.length) place(network, start, group.tier, group.entries, true);
      return true;
    },
    async addEntry(network, start, address, tier, from) { if (!entries.has(k(network, start, address))) place(network, start, tier, [{ address, from }], false); },
    async entries(network, start) { return [...entries.values()].filter((e) => e.network === network && e.weekStart === start).map(withSeq); },
    async group(network, groupId) { return [...entries.values()].filter((e) => e.network === network && e.groupId === groupId).map(withSeq); },
    async entry(network, start, address) { const e = entries.get(k(network, start, address)); return e ? withSeq(e) : null; },
    async lastFinal(network, address) {
      const list = [...entries.values()].filter((e) => e.network === network && e.address === address && e.final).sort((a, b) => b.weekStart - a.weekStart);
      return list[0] ? withSeq(list[0]) : null;
    },
    async saveRanks(network, start, rows, at) { ranks(network, start, rows, false); const w = weeks.get(k(network, start)); if (w) w.rankedAt = at; },
    async closeWeek(network, start, rows, progress, earned, at) {
      const w = weeks.get(k(network, start));
      if (!w || w.status !== 'open') return false;
      w.status = 'closed'; w.closedAt = at; w.rankedAt = at;
      ranks(network, start, rows, true);
      for (const p of progress) { const m = members.get(k(network, p.address)); if (m) Object.assign(m, { tier: p.tier, bestTier: p.bestTier, greenStreak: p.greenStreak, weeksWithCalls: p.weeksWithCalls }); }
      for (const b of earned) {
        const key = k(network, b.address, b.badge);
        const old = badges.get(key);
        badges.set(key, old ? { ...old, times: old.times + 1, lastWeek: start } : { network, address: b.address, badge: b.badge, times: 1, firstWeek: start, lastWeek: start });
      }
      return true;
    },
    async badges(network, address) {
      return [...badges.values()].filter((b) => b.network === network && b.address === address)
        .map(({ badge, times, firstWeek, lastWeek }) => ({ badge, times, firstWeek, lastWeek }));
    },
    async unsyncedCount(_network, addresses, time) { return addresses.filter((a) => (synced.get(a) ?? 0) < time).length; },
  };
  return store;
}

/* ---------- Dependencies ---------- */

export type ClimbDeps = {
  store: ClimbStore; scores: ScoresDeps; network: HlNetworkName; now: () => number;
  /** Public names (F5): only accounts whose public profile is on are in the map. */
  profiles: (addresses: readonly string[]) => Promise<Map<string, PublicProfile>>;
};

let override: Partial<ClimbDeps> | null = null;
let pgStore: { db: Pool; store: ClimbStore } | null = null;
export function setClimbDepsForTests(deps: Partial<ClimbDeps> | null) { override = deps; }

export function climbDeps(): ClimbDeps | null {
  const scores = override?.scores ?? scoresDeps();
  if (!scores) return null;
  let store = override?.store;
  if (!store) {
    const db = database();
    if (!db) return null;
    if (!pgStore || pgStore.db !== db) pgStore = { db, store: pgClimbStore(db) };
    store = pgStore.store;
  }
  return {
    store, scores, network: override?.network ?? hlNetwork().name, now: override?.now ?? Date.now,
    profiles: override?.profiles ?? publicProfiles,
  };
}

/* ---------- Ranking ---------- */

/** Scores + bot flags for a week's entries → rank rows per group. */
async function rankWeek(entries: readonly ClimbEntry[], to: number, deps: ClimbDeps, fresh: boolean): Promise<RankRow[]> {
  if (!entries.length) return [];
  const addresses = entries.map((e) => e.address);
  const [scores, bots] = await Promise.all([
    scoreAddresses(entries.map((e) => ({ address: e.address, from: e.from })), to, 'closed-in', deps.scores),
    fresh ? checkBots(addresses, deps.scores) : botReasons(addresses, deps.scores),
  ]);
  const byGroup = new Map<number, Standing[]>();
  const tierOf = new Map<number, number>();
  for (const entry of entries) {
    const score: PeriodScore | undefined = scores.get(entry.address);
    const bot: BotReason | null = bots.get(entry.address) ?? null;
    const excluded = bot ?? (score?.busy ? 'busy' : null);
    const row: Standing = { address: entry.address, joinSeq: entry.joinSeq, pct: score?.pct ?? null, calls: score?.calls ?? 0, wins: score?.wins ?? 0, excluded };
    const list = byGroup.get(entry.groupId);
    if (list) list.push(row); else byGroup.set(entry.groupId, [row]);
    tierOf.set(entry.groupId, entry.tier);
  }
  const out: RankRow[] = [];
  for (const [groupId, rows] of byGroup) {
    for (const r of rankGroup(rows, tierOf.get(groupId) ?? 0)) out.push({ address: r.address, pct: r.pct, calls: r.calls, wins: r.wins, rank: r.rank, zone: r.zone, excluded: r.excluded });
  }
  return out;
}

/** Makes the week starting at `start` (groups from the active members), unless it exists. */
async function createWeekFor(start: number, deps: ClimbDeps): Promise<boolean> {
  const members = await deps.store.activeMembers(deps.network);
  const previous = await deps.store.entries(deps.network, start - WEEK_MS);
  const activeLast = new Set(previous.filter((e) => e.calls > 0 && !e.excluded).map((e) => e.address));
  const groups = makeGroups(members.map((m) => ({ address: m.address, tier: m.tier, joinSeq: m.joinSeq, activeLastWeek: activeLast.has(m.address) })));
  const joinedAt = new Map(members.map((m) => [m.address, m.joinedAt]));
  return deps.store.createWeek(deps.network, start,
    groups.map((g) => ({ tier: g.tier, entries: g.addresses.map((address) => ({ address, from: Math.max(start, joinedAt.get(address) ?? start) })) })), deps.now());
}

export type RolloverResult =
  | { action: 'none' }
  | { action: 'waiting'; week: number; unsynced: number }
  | { action: 'closed'; week: number; members: number; created: number | null }
  | { action: 'created'; week: number };

/**
 * The week's turn (call it often: it does work only when due). Closes the newest open week once it has ended and its
 * fills are in (or FINALIZE_MAX_WAIT_MS passed): final ranks, tiers, badges. Then makes the current week's groups.
 */
export async function runClimbWeekRollover(deps: ClimbDeps | null = climbDeps()): Promise<RolloverResult> {
  if (!deps) return { action: 'none' };
  await deps.store.ensureSchema();
  const now = deps.now();
  const current = weekStart(now);
  const latest = await deps.store.latestWeek(deps.network);
  if (latest && latest.status === 'open' && latest.start < current) {
    const end = weekEnd(latest.start);
    if (now < end + FINALIZE_MIN_WAIT_MS) return { action: 'waiting', week: latest.start, unsynced: -1 };
    const entries = await deps.store.entries(deps.network, latest.start);
    const wallets = await scoreWallets(entries.map((e) => e.address), deps.scores);
    const unsynced = await deps.store.unsyncedCount(deps.network, [...new Set([...wallets.values()].flat())], end);
    if (unsynced > 0 && now < end + FINALIZE_MAX_WAIT_MS) return { action: 'waiting', week: latest.start, unsynced };
    const rows = await rankWeek(entries, end, deps, true);
    const byAddress = new Map(rows.map((r) => [r.address, r]));
    const progress: Array<MemberProgress & { address: string }> = [];
    const earned: Array<{ address: string; badge: BadgeId }> = [];
    for (const entry of entries) {
      const member = await deps.store.member(deps.network, entry.address);
      const row = byAddress.get(entry.address);
      if (!member || !row) continue;
      const base: MemberProgress = { tier: entry.tier, bestTier: member.bestTier, greenStreak: member.greenStreak, weeksWithCalls: member.weeksWithCalls };
      const done = closeForMember(base, { ...row, joinSeq: entry.joinSeq });
      progress.push({ address: entry.address, ...done.progress });
      for (const badge of done.badges) earned.push({ address: entry.address, badge });
    }
    const closed = await deps.store.closeWeek(deps.network, latest.start, rows, progress, earned, now);
    const created = closed && !(await deps.store.week(deps.network, current)) && (await createWeekFor(current, deps)) ? current : null;
    return { action: 'closed', week: latest.start, members: entries.length, created };
  }
  if (!latest || latest.start < current) {
    if (await createWeekFor(current, deps)) return { action: 'created', week: current };
  }
  return { action: 'none' };
}

export type NightlyResult = { week: number | null; ranked: number; skipped: boolean };

/** Ranks the current open week from the archive (once per UTC day unless `force`). Run the rollover first. */
export async function runClimbNightly(deps: ClimbDeps | null = climbDeps(), options: { force?: boolean } = {}): Promise<NightlyResult> {
  if (!deps) return { week: null, ranked: 0, skipped: true };
  await deps.store.ensureSchema();
  const now = deps.now();
  const week = await deps.store.week(deps.network, weekStart(now));
  if (!week || week.status !== 'open') return { week: null, ranked: 0, skipped: true };
  if (!options.force && !nightlyDue(now, week.rankedAt)) return { week: week.start, ranked: 0, skipped: true };
  const entries = await deps.store.entries(deps.network, week.start);
  const rows = await rankWeek(entries, Math.min(now, weekEnd(week.start)), deps, true);
  await deps.store.saveRanks(deps.network, week.start, rows, now);
  return { week: week.start, ranked: rows.length, skipped: false };
}

/* ---------- Joining and the member's view ---------- */

/** Opt in. Excluded addresses (bot rule) are refused with the one-line reason. */
export async function joinClimb(rawAddress: string, deps: ClimbDeps): Promise<{ ok: true } | { ok: false; reason: string }> {
  // Membership is per account (strict: an unreadable wallet table refuses rather than let a wallet join on its own).
  const address = await accountsOfDeps(deps.scores).accountOf(rawAddress);
  await deps.store.ensureSchema();
  const bot = (await botReasons([address], deps.scores)).get(address) ?? null;
  if (bot) return { ok: false, reason: botText(bot)! };
  const now = deps.now();
  const member = await deps.store.member(deps.network, address);
  if (member?.active) return { ok: true };
  const joined = await deps.store.join(deps.network, address, now);
  const current = weekStart(now);
  const latest = await deps.store.latestWeek(deps.network);
  if (latest?.start === current && latest.status === 'open') {
    await deps.store.addEntry(deps.network, current, address, joined.tier, Math.max(current, joined.joinedAt));
  } else if (!latest || (latest.status === 'closed' && latest.start < current)) {
    // No week yet (first member ever, or the job hasn't made this one): make it now.
    if (!(await createWeekFor(current, deps))) await deps.store.addEntry(deps.network, current, address, joined.tier, Math.max(current, joined.joinedAt));
  }
  // Otherwise last week is still closing: the member is placed when this week's groups are made.
  return { ok: true };
}

/** Opt out: out of this week's group at once and out of every next week. Tier and badges are kept for a re-join. */
export async function leaveClimb(rawAddress: string, deps: ClimbDeps): Promise<void> {
  const address = await accountsOfDeps(deps.scores).accountOf(rawAddress);
  await deps.store.ensureSchema();
  const now = deps.now();
  const week = await deps.store.week(deps.network, weekStart(now));
  await deps.store.leave(deps.network, address, now, week && week.status === 'open' ? week.start : null);
}

export type ClimbRow = {
  /** Public profile when that account turned it on (without its address); null = "Anonymous". */
  profile: PublicProfileView | null;
  me: boolean;
  rank: number | null;
  pct: number | null;
  calls: number;
  zone: Zone | null;
  excluded: boolean;
};

export type ClimbView = {
  network: HlNetworkName;
  tiers: ReadonlyArray<{ id: TierId; name: string }>;
  badgesList: typeof BADGES;
  week: { start: number; end: number; rankedAt: number | null; status: 'open' | 'closed' } | null;
  joined: boolean;
  /** The member's tier now (0 = Base) and when they joined; null when never joined. */
  member: { tier: number; tierName: string; joinedAt: number; active: boolean } | null;
  /** One line when the bot rule excludes this account. */
  excluded: string | null;
  group: { tier: number; tierName: string; size: number; up: number; down: number; rows: ClimbRow[] } | null;
  /** The member's newest closed week. */
  last: { week: number; rank: number | null; size: number | null; zone: Zone | null; pct: number | null; calls: number; tierName: string } | null;
  badges: EarnedBadge[];
};

/** The signed-in account's Climb page data: their group (names only through public profiles), last week, badges. */
export async function climbView(rawAddress: string, deps: ClimbDeps): Promise<ClimbView> {
  // Display only: a wallet shows its account's membership (identity when the wallet table can't be read).
  const address = await accountsOfDeps(deps.scores).accountOf(rawAddress, { lenient: true });
  await deps.store.ensureSchema();
  const now = deps.now();
  const [member, latest] = await Promise.all([deps.store.member(deps.network, address), deps.store.latestWeek(deps.network)]);
  const view: ClimbView = {
    network: deps.network, tiers: TIERS, badgesList: BADGES,
    week: latest ? { start: latest.start, end: weekEnd(latest.start), rankedAt: latest.rankedAt, status: latest.status } : null,
    joined: Boolean(member?.active), excluded: null, group: null, last: null, badges: [],
    member: member ? { tier: member.tier, tierName: tierName(member.tier), joinedAt: member.joinedAt, active: member.active } : null,
  };
  if (!member) return view;
  const [bot, badges, lastFinal] = await Promise.all([
    botReasons([address], deps.scores).then((map) => map.get(address) ?? null),
    deps.store.badges(deps.network, address),
    deps.store.lastFinal(deps.network, address),
  ]);
  view.excluded = botText(bot);
  view.badges = badges;
  if (lastFinal) {
    const size = (await deps.store.group(deps.network, lastFinal.groupId)).length;
    view.last = { week: lastFinal.weekStart, rank: lastFinal.rank, size, zone: lastFinal.zone, pct: lastFinal.pct, calls: lastFinal.calls, tierName: tierName(lastFinal.tier) };
  }
  // The group shown: this week's (or, while last week is still closing, last week's provisional one).
  const weekToShow = latest && (latest.start === weekStart(now) || latest.status === 'open') ? latest.start : null;
  const entry = weekToShow !== null ? await deps.store.entry(deps.network, weekToShow, address) : null;
  if (entry) {
    const rows = (await deps.store.group(deps.network, entry.groupId))
      .sort((a, b) => (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER) || a.joinSeq - b.joinSeq);
    const profiles = await deps.profiles(rows.map((r) => r.address)).catch(() => new Map<string, PublicProfile>());
    const { up, down } = moveCounts(rows.length);
    view.group = {
      tier: entry.tier, tierName: tierName(entry.tier), size: rows.length,
      up: entry.tier < TOP_TIER ? up : 0, down: entry.tier > 0 ? down : 0,
      rows: rows.map((r) => ({
        profile: profiles.has(r.address) ? publicView(profiles.get(r.address)!) : null, me: r.address === address, rank: r.rank, pct: r.pct, calls: r.calls, zone: r.zone,
        excluded: Boolean(r.excluded),
      })),
    };
  }
  return view;
}
