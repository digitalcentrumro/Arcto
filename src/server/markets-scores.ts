import type { Pool } from 'pg';
import { database } from './db';
import { pgArchiveStore } from './markets-archive';
import { accountMap, type AccountMap } from './account-map';
import { roundTrips, type ReplayFill } from '../lib/trade-replay';
import { hlNetwork, type HlNetworkName } from '../lib/markets/network';
import { isSpotCoin, leverageFor, type ClipFill, type ClipFunding, type LeverageSpan } from '../components/markets/modes/clips/model';

/**
 * Scores for Climb and Showdown (Markets plan §4 "Climb", "Showdown"; P2 brief): the % an account made on its CLOSED calls
 * in a period, read in batches from our own fills + funding archive (server/markets-archive.ts, F7). Never per-user
 * Hyperliquid polling.
 *
 * A call = one round trip on one perps market (lib/trade-replay roundTrips, the same reconstruction Clips uses: flat →
 * position → flat, a fill crossing zero ends one call and starts the next). Calls whose opening fill isn't in the archive
 * are left out (their start is unknown).
 *
 * Per call: result = realised PnL − every fee (Hyperliquid's fee includes the builder fee) + funding paid/received on that
 * market while it was open. Money put in = largest size × entry ÷ pace (leverage). The pace comes from the server's
 * leverage snapshots (arcto_clip_leverage, written by server/markets-clips.ts) or the mode (Cruise is always 1×); when it
 * is unknown the call counts at UNKNOWN_PACE (1×: the whole position is the money put in), which never overstates a %.
 * A call counts only when the money put in is at least MIN_CALL_USD ($10).
 *
 * Period % = Σ result ÷ Σ money put in × 100 over the counted calls (a $10 call and a $10,000 call weigh by what was put in,
 * so the % is the same at any size). No counted calls = no %.
 *
 * Which calls belong to a period [from, to):
 *  - 'closed-in' (Climb): closed inside it (opened at any time the archive knows).
 *  - 'inside'   (Showdown): opened AND closed inside it (a position opened before the start can't be brought along).
 *
 * Bot rule (P2 brief): 2,000+ fills in any 10-minute window (checked over the last BOT_LOOKBACK_MS), or a median hold
 * under 60 s over the last 200 fills (only for addresses that have 200 fills), excludes an address from Climb, Showdown
 * and boards; the reason is stored (arcto_score_bots) so the account is told why in one line.
 *
 * Phase 6b (docs/phase6-wallets-design.md "6b"): one result per ACCOUNT over the fills of all its wallets
 * (server/account-map.ts, strict: an unreadable wallet table throws rather than score a part of an account). The busy
 * cap counts the fills of all wallets; the bot rule runs over the account's fills (bursts across wallets, the median hold
 * over the account's newest BOT_RECENT_FILLS fills) and is stored under the account key. An address that is a registered
 * wallet is scored as its account.
 *
 * Calls of an account (phase 6 security review #1): the fills of ALL its wallets on one coin are merged into ONE net
 * position timeline before the calls are rebuilt (netAccountFills), so a hedge across wallets (Up in one, Down in the
 * other) is flat and scores nothing but its fees: closing the winning leg inside a period while the losing one stays
 * open can't rank. Realised PnL on a merged coin is recomputed on the net position (average entry), the pace is the
 * lowest leverage any wallet showed for that coin while the call was open, funding is summed over the wallets. A coin
 * traded in one wallet only keeps that wallet's fills exactly as before. Every wallet of an account with fills in the
 * period is read (also those without fills in it: an untouched losing leg must still be seen). Per-wallet calls stay
 * for display elsewhere (Clips, public results). Known limit: a position opened more than OPEN_LOOKBACK_MS before the
 * period and never touched since is not read (no fill of it is in the window).
 */

export const MIN_CALL_USD = 10;
/** Pace used for a call whose leverage was never seen (1× = the whole position is the money put in). */
export const UNKNOWN_PACE = 1;
/** How far before a period the opening fill of a call closed in it is looked for. */
export const OPEN_LOOKBACK_MS = 90 * 86_400_000;
/** Addresses per batch query. */
export const SCORE_BATCH = 500;
/** An address with more fills than this in one period is not scored (reason 'busy'); keeps one job's memory bounded. */
export const FILLS_PER_ACCOUNT_MAX = 50_000;

export const BOT_FILLS = 2_000;
export const BOT_WINDOW_MS = 10 * 60_000;
export const BOT_RECENT_FILLS = 200;
export const BOT_MEDIAN_HOLD_MS = 60_000;
export const BOT_LOOKBACK_MS = 30 * 86_400_000;
/** A stored bot check is reused this long before it is redone. */
export const BOT_CHECK_TTL_MS = 24 * 3_600_000;

export type ScoreRule = 'closed-in' | 'inside';
export type BotReason = 'burst' | 'fast';
/** One line each, told to the excluded account. */
export const BOT_TEXT: Readonly<Record<BotReason, string>> = Object.freeze({
  burst: '2,000+ fills in 10 minutes: automated trading can’t join.',
  fast: 'Median hold under 60 s: automated trading can’t join.',
});
export const BUSY_TEXT = 'Too many fills this period to rank.';

/** Fixed pace by mode (orders of these modes always use it). */
const FIXED_PACE: Readonly<Record<string, number>> = { cruise: 1 };

export type ScoredCall = {
  /** tid of the fill that ended the call. */
  id: string;
  coin: string;
  openedAt: number;
  closedAt: number;
  heldMs: number;
  /** Realised PnL − fees + funding, USD. */
  resultUsd: number;
  /** Size × entry ÷ pace, USD. */
  putInUsd: number;
  /** resultUsd ÷ putInUsd × 100. */
  pct: number;
  paceKnown: boolean;
  liquidated: boolean;
  /** Up (long) or Down (short). */
  isLong: boolean;
};

export type PeriodScore = {
  address: string;
  /** Counted calls (closed, ≥ MIN_CALL_USD put in). */
  calls: number;
  wins: number;
  resultUsd: number;
  putInUsd: number;
  /** Σ result ÷ Σ put in × 100 (2 decimals); null without counted calls. */
  pct: number | null;
  bestPct: number | null;
  /** Counted calls whose pace was known (the rest count at UNKNOWN_PACE). */
  paceKnown: number;
  /** More than FILLS_PER_ACCOUNT_MAX fills in the period: not scored. */
  busy: boolean;
};

const round = (value: number, digits: number) => {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
};

/* ---------- Pure ---------- */

/** First index in `times` (sorted ascending) with times[i] > t. */
function upperBound(times: readonly number[], t: number) {
  let lo = 0; let hi = times.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (times[mid] <= t) lo = mid + 1; else hi = mid; }
  return lo;
}

/**
 * Pure: every closed call (newest first) from fills (any order), funding and leverage spans. Spot fills are ignored;
 * calls opened before the oldest fill given are left out.
 */
export function scoredCalls(fills: readonly ClipFill[], funding: readonly ClipFunding[] = [], spans: readonly LeverageSpan[] = []): ScoredCall[] {
  return callsFrom(fills, funding, (coin, openedAt, closedAt) => leverageFor(spans, coin, openedAt, closedAt));
}

const isPerpFill = (fill: ClipFill) => !isSpotCoin(fill.coin) && fill.sz > 0 && Number.isFinite(fill.px) && fill.px > 0;

function callsFrom(fills: readonly ClipFill[], funding: readonly ClipFunding[], paceOf: (coin: string, openedAt: number, closedAt: number) => number | null): ScoredCall[] {
  const perp = fills.filter(isPerpFill);
  if (!perp.length) return [];
  const modeByOid = new Map<string, string>();
  for (const fill of perp) if (fill.mode && !modeByOid.has(`${fill.coin}:${fill.oid}`)) modeByOid.set(`${fill.coin}:${fill.oid}`, fill.mode);
  const replay: ReplayFill[] = perp.map((fill) => ({
    tid: fill.tid, oid: fill.oid, coin: fill.coin, time: fill.time, buy: fill.buy, px: fill.px, sz: fill.sz,
    feeUsd: fill.feeUsd, closedPnl: fill.closedPnl, startPosition: fill.startPosition, liquidation: fill.liquidation,
  }));
  // Funding per coin as prefix sums over time, so each call's funding is two binary searches.
  const fundingByCoin = new Map<string, { times: number[]; sums: number[] }>();
  const grouped = new Map<string, ClipFunding[]>();
  for (const row of funding) { const list = grouped.get(row.coin); if (list) list.push(row); else grouped.set(row.coin, [row]); }
  for (const [coin, list] of grouped) {
    list.sort((a, b) => a.time - b.time);
    const times: number[] = []; const sums: number[] = [0];
    for (const row of list) { times.push(row.time); sums.push(sums[sums.length - 1] + (Number.isFinite(row.usdc) ? row.usdc : 0)); }
    fundingByCoin.set(coin, { times, sums });
  }
  const fundingBetween = (coin: string, after: number, upTo: number) => {
    const series = fundingByCoin.get(coin);
    if (!series) return 0;
    return series.sums[upperBound(series.times, upTo)] - series.sums[upperBound(series.times, after)];
  };
  const calls: ScoredCall[] = [];
  for (const trip of roundTrips(replay)) {
    if (trip.closedAt == null || trip.partial || trip.closeTid == null || !(trip.entryPx > 0) || !(trip.maxSize > 0)) continue;
    const mode = trip.openOid != null ? modeByOid.get(`${trip.coin}:${trip.openOid}`) : undefined;
    const known = (mode ? FIXED_PACE[mode] : undefined) ?? paceOf(trip.coin, trip.openedAt, trip.closedAt);
    const pace = known && known > 0 ? known : UNKNOWN_PACE;
    const putInUsd = (trip.maxSize * trip.entryPx) / pace;
    const resultUsd = trip.closedPnl - trip.fees + fundingBetween(trip.coin, trip.openedAt, trip.closedAt);
    calls.push({
      id: String(trip.closeTid), coin: trip.coin, openedAt: trip.openedAt, closedAt: trip.closedAt,
      heldMs: Math.max(0, trip.closedAt - trip.openedAt),
      resultUsd: round(resultUsd, 6), putInUsd: round(putInUsd, 6), pct: putInUsd > 0 ? round((resultUsd / putInUsd) * 100, 4) : 0,
      paceKnown: Boolean(known && known > 0), liquidated: trip.liquidated, isLong: trip.isLong,
    });
  }
  return calls.sort((a, b) => b.closedAt - a.closedAt || b.id.localeCompare(a.id));
}

/** One wallet's history for account scoring: its fills (oldest first or any order) as read from `from`. */
export type WalletHistory = { from: number; fills: readonly ClipFill[]; funding?: readonly ClipFunding[]; spans?: readonly LeverageSpan[] };

const sideOf = (value: number, tol: number) => (Math.abs(value) <= tol ? 0 : value > 0 ? 1 : -1);

/**
 * Pure (phase 6 security review #1): the perps fills of all an account's wallets as ONE net position per coin.
 *
 * A coin traded in one wallet only keeps that wallet's fills unchanged. For a coin traded in several, each fill's
 * startPosition becomes the account's NET position before it (Σ every wallet's position, each wallet's own from its
 * fills' startPosition) and its closedPnl is recomputed on the net position (average entry, as Hyperliquid does per
 * wallet). A wallet's position is known only from where its fills were read: from its first fill, or from its `from`
 * when that fill is later (the store reads every fill from there). So the merged timeline of a coin starts at the
 * latest such point over its wallets; fills before it are dropped, and a net position already open there is a partial
 * call (left out, as a call whose opening fill isn't in the archive).
 */
export function netAccountFills(wallets: ReadonlyArray<Pick<WalletHistory, 'from' | 'fills'>>): ClipFill[] {
  type Tagged = { wallet: number; fill: ClipFill };
  const byCoin = new Map<string, Tagged[]>();
  wallets.forEach((history, wallet) => {
    for (const fill of history.fills) if (isPerpFill(fill)) push(byCoin, fill.coin, { wallet, fill });
  });
  const out: ClipFill[] = [];
  for (const list of byCoin.values()) {
    list.sort((a, b) => a.fill.time - b.fill.time || a.fill.tid - b.fill.tid);
    const firstOf = new Map<number, ClipFill>();
    for (const item of list) if (!firstOf.has(item.wallet)) firstOf.set(item.wallet, item.fill);
    if (firstOf.size === 1) { out.push(...list.map((item) => item.fill)); continue; }
    // Every wallet's position is known from here on.
    let start = Number.NEGATIVE_INFINITY;
    for (const [wallet, first] of firstOf) start = Math.max(start, Math.min(first.time, wallets[wallet].from));
    const position = new Map<number, number>();
    for (const [wallet, first] of firstOf) position.set(wallet, first.startPosition);
    let avg = 0;
    for (const { wallet, fill } of list) {
      const signed = fill.buy ? fill.sz : -fill.sz;
      position.set(wallet, fill.startPosition);
      let net = 0; let gross = 0;
      for (const value of position.values()) { net += value; gross += Math.abs(value); }
      const tol = Math.max(1e-12, gross * 1e-9, fill.sz * 1e-9);
      if (Math.abs(net) <= tol) net = 0;
      position.set(wallet, fill.startPosition + signed);
      if (fill.time < start) continue;
      const startSide = sideOf(net, tol);
      let closedPnl = 0;
      if (startSide === 0 || Math.sign(signed) === startSide) {
        // Opening or adding: a new average entry. A net position already open at the start has no known entry (its
        // call is partial and left out), so its average starts at this fill.
        const held = startSide === 0 || !(avg > 0) ? 0 : Math.abs(net);
        avg = (held * avg + fill.sz * fill.px) / (held + fill.sz);
      } else {
        const closing = Math.min(fill.sz, Math.abs(net));
        const entry = avg > 0 ? avg : fill.px;
        closedPnl = closing * (fill.px - entry) * startSide;
        const endSide = sideOf(net + signed, tol);
        if (endSide === 0) avg = 0;
        else if (endSide !== startSide) avg = fill.px;
      }
      out.push({ ...fill, startPosition: net, closedPnl });
    }
  }
  return out.sort((a, b) => a.time - b.time || a.tid - b.tid);
}

/**
 * Pure: an account's closed calls (newest first) over all its wallets, on the NET position per coin (netAccountFills).
 * Funding is summed over the wallets; the pace of a call is the lowest leverage any wallet showed on that coin while it
 * was open (never overstates a %). One wallet = scoredCalls of that wallet.
 */
export function accountScoredCalls(wallets: readonly WalletHistory[]): ScoredCall[] {
  if (wallets.length === 1) return scoredCalls(wallets[0].fills, wallets[0].funding ?? [], wallets[0].spans ?? []);
  const funding = wallets.flatMap((w) => w.funding ?? []);
  return callsFrom(netAccountFills(wallets), funding, (coin, openedAt, closedAt) => {
    let low: number | null = null;
    for (const w of wallets) {
      const lev = leverageFor(w.spans ?? [], coin, openedAt, closedAt);
      if (lev && lev > 0) low = low === null ? lev : Math.min(low, lev);
    }
    return low;
  });
}

/** Pure: does a call belong to [from, to) under `rule`? */
export const callInPeriod = (call: Pick<ScoredCall, 'openedAt' | 'closedAt'>, from: number, to: number, rule: ScoreRule) =>
  call.closedAt >= from && call.closedAt < to && (rule === 'closed-in' || call.openedAt >= from);

/** Pure: the period score of one address from its scored calls. */
export function scorePeriod(address: string, calls: readonly ScoredCall[], period: { from: number; to: number; rule: ScoreRule }): PeriodScore {
  let count = 0; let wins = 0; let result = 0; let putIn = 0; let best: number | null = null; let paceKnown = 0;
  for (const call of calls) {
    if (!callInPeriod(call, period.from, period.to, period.rule) || !(call.putInUsd >= MIN_CALL_USD)) continue;
    count += 1;
    if (call.resultUsd > 0) wins += 1;
    if (call.paceKnown) paceKnown += 1;
    result += call.resultUsd; putIn += call.putInUsd;
    best = best === null ? call.pct : Math.max(best, call.pct);
  }
  return {
    address, calls: count, wins, resultUsd: round(result, 6), putInUsd: round(putIn, 6),
    pct: count && putIn > 0 ? round((result / putIn) * 100, 2) : null,
    bestPct: best === null ? null : round(best, 2), paceKnown, busy: false,
  };
}

export const emptyScore = (address: string, busy = false): PeriodScore => ({
  address, calls: 0, wins: 0, resultUsd: 0, putInUsd: 0, pct: null, bestPct: null, paceKnown: 0, busy,
});

/** Pure: 2,000+ fills inside some 10-minute window (`times` ascending). */
export function hasBurst(times: readonly number[], fills = BOT_FILLS, windowMs = BOT_WINDOW_MS): boolean {
  for (let i = 0; i + fills - 1 < times.length; i += 1) if (times[i + fills - 1] - times[i] < windowMs) return true;
  return false;
}

/** Pure: median hold (ms) of the closed calls rebuilt from `fills`; null without any. */
export function medianHoldMs(fills: readonly ClipFill[]): number | null {
  const holds = scoredCalls(fills).map((call) => call.heldMs).sort((a, b) => a - b);
  if (!holds.length) return null;
  const mid = holds.length >> 1;
  return holds.length % 2 ? holds[mid] : (holds[mid - 1] + holds[mid]) / 2;
}

/** Pure: the bot rule for one address. `recent` = its newest fills (up to BOT_RECENT_FILLS). */
export function botReasonFrom(burst: boolean, recent: readonly ClipFill[]): BotReason | null {
  return botReasonFromWallets(burst, [recent]);
}

/**
 * Pure: the bot rule for one account from each wallet's newest fills (oldest first, up to BOT_RECENT_FILLS each). The
 * account's newest BOT_RECENT_FILLS fills overall are taken; holds are rebuilt per wallet (a position lives in one
 * wallet) and the median is over all of them.
 */
export function botReasonFromWallets(burst: boolean, recentByWallet: ReadonlyArray<readonly ClipFill[]>): BotReason | null {
  if (burst) return 'burst';
  const tagged = recentByWallet.flatMap((list, wallet) => list.map((fill) => ({ wallet, fill })));
  if (tagged.length < BOT_RECENT_FILLS) return null;
  const newest = tagged.sort((a, b) => b.fill.time - a.fill.time || b.fill.tid - a.fill.tid).slice(0, BOT_RECENT_FILLS);
  const holds: number[] = [];
  for (let wallet = 0; wallet < recentByWallet.length; wallet += 1) {
    const fills = newest.filter((item) => item.wallet === wallet).map((item) => item.fill).sort((a, b) => a.time - b.time || a.tid - b.tid);
    if (fills.length) for (const call of scoredCalls(fills)) holds.push(call.heldMs);
  }
  if (!holds.length) return null;
  holds.sort((a, b) => a - b);
  const mid = holds.length >> 1;
  const median = holds.length % 2 ? holds[mid] : (holds[mid - 1] + holds[mid]) / 2;
  return median < BOT_MEDIAN_HOLD_MS ? 'fast' : null;
}

/* ---------- Storage (batched reads of the archive) ---------- */

export type ScoreRequest = { address: string; from: number };
export type BotCheck = { reason: BotReason | null; checkedAt: number };

export interface ScoresStore {
  ensureSchema(): Promise<void>;
  /** Fills in the period per address, counted (for the busy cap). */
  fillCounts(network: HlNetworkName, requests: readonly ScoreRequest[], to: number): Promise<Map<string, number>>;
  /** Fills needed to score [from, to): per (address, coin) from its last flat start before `from` (≤ OPEN_LOOKBACK_MS
   *  back), else from `from`, up to `to`. Oldest first. */
  fills(network: HlNetworkName, requests: readonly ScoreRequest[], to: number): Promise<Map<string, ClipFill[]>>;
  funding(network: HlNetworkName, requests: readonly ScoreRequest[], to: number): Promise<Map<string, ClipFunding[]>>;
  spans(network: HlNetworkName, addresses: readonly string[], from: number, to: number): Promise<Map<string, LeverageSpan[]>>;
  /** Addresses with BOT_FILLS+ fills inside some BOT_WINDOW_MS since `since`. */
  burstAddresses(network: HlNetworkName, addresses: readonly string[], since: number): Promise<Set<string>>;
  /**
   * Phase 6b: the keys (accounts) whose wallets together have BOT_FILLS+ fills inside some BOT_WINDOW_MS since `since`.
   * Optional: without it a key bursts when one of its wallets does (burstAddresses).
   */
  burstGroups?(network: HlNetworkName, groups: ReadonlyArray<{ key: string; addresses: readonly string[] }>, since: number): Promise<Set<string>>;
  /** Newest `n` fills per address (oldest first). */
  recentFills(network: HlNetworkName, addresses: readonly string[], n: number): Promise<Map<string, ClipFill[]>>;
  /** The archive's fills-synced-to time per address (absent = never pulled). */
  syncedTo(network: HlNetworkName, addresses: readonly string[]): Promise<Map<string, number>>;
  saveBots(network: HlNetworkName, checks: ReadonlyMap<string, BotReason | null>, at: number): Promise<void>;
  bots(network: HlNetworkName, addresses: readonly string[]): Promise<Map<string, BotCheck>>;
}

export const SCORES_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS arcto_score_bots (
    network text NOT NULL, address text NOT NULL, reason text, checked_at bigint NOT NULL,
    PRIMARY KEY (network, address)
  );`;

type Queryable = Pick<Pool, 'query'>;
type Row = Record<string, unknown>;

const FILL_COLUMNS = `f.address, f.tid::text AS tid, f.oid::text AS oid, f.coin, f.px::text AS px, f.sz::text AS sz, f.side, f.time::text AS time,
  f.fee::text AS fee, f.fee_token, f.closed_pnl::text AS closed_pnl, f.start_position::text AS start_position, f.liquidation, f.mode`;

/** An archive row → ClipFill (the same reading as server/markets-clips.ts); null when broken. */
export function fillFromRow(row: Row): ClipFill | null {
  const fill: ClipFill = {
    tid: Number(row.tid), oid: Number(row.oid ?? 0), coin: String(row.coin), time: Number(row.time), buy: row.side === 'B',
    px: Number(row.px), sz: Number(row.sz),
    feeUsd: row.fee_token && row.fee_token !== 'USDC' ? 0 : Number(row.fee) || 0,
    closedPnl: Number(row.closed_pnl) || 0, startPosition: Number(row.start_position ?? 0), liquidation: Boolean(row.liquidation),
    mode: typeof row.mode === 'string' ? row.mode : null,
  };
  return Number.isFinite(fill.tid) && Number.isFinite(fill.time) && Number.isFinite(fill.startPosition) ? fill : null;
}

const push = <T>(map: Map<string, T[]>, key: string, value: T) => {
  const list = map.get(key);
  if (list) list.push(value); else map.set(key, [value]);
};

/** The Postgres store: reads arcto_fill_archive / arcto_funding_archive / arcto_clip_leverage, one query per batch. */
export function pgScoresStore(db: Queryable): ScoresStore {
  let ready: Promise<void> | null = null;
  const unnestArgs = (requests: readonly ScoreRequest[]) => [requests.map((r) => r.address), requests.map((r) => Math.floor(r.from))];
  return {
    ensureSchema() {
      ready ??= (async () => {
        await pgArchiveStore(db).ensureSchema();
        await db.query(SCORES_SCHEMA_SQL);
      })().catch((error) => { ready = null; throw error; });
      return ready;
    },
    async fillCounts(network, requests, to) {
      if (!requests.length) return new Map();
      const [addresses, froms] = unnestArgs(requests);
      const { rows } = await db.query(`SELECT r.address, (SELECT count(*) FROM arcto_fill_archive f
          WHERE f.network=$1 AND f.address=r.address AND f.time >= r.from_ms AND f.time < $4) AS n
        FROM unnest($2::text[], $3::bigint[]) AS r(address, from_ms)`, [network, addresses, froms, to]);
      return new Map(rows.map((row: Row) => [String(row.address), Number(row.n) || 0]));
    },
    async fills(network, requests, to) {
      const out = new Map<string, ClipFill[]>();
      if (!requests.length) return out;
      const [addresses, froms] = unnestArgs(requests);
      const { rows } = await db.query(`WITH r(address, from_ms) AS (SELECT * FROM unnest($2::text[], $3::bigint[])),
        starts AS (
          SELECT r.address, s.coin, s.time AS t FROM r CROSS JOIN LATERAL (
            SELECT DISTINCT ON (coin) coin, time FROM arcto_fill_archive
            WHERE network=$1 AND address=r.address AND time < r.from_ms AND time >= r.from_ms - $5 AND start_position = 0
            ORDER BY coin, time DESC) s)
        SELECT ${FILL_COLUMNS} FROM r JOIN arcto_fill_archive f ON f.network=$1 AND f.address=r.address
        LEFT JOIN starts s ON s.address=f.address AND s.coin=f.coin
        WHERE f.time >= COALESCE(s.t, r.from_ms) AND f.time < $4
        ORDER BY f.address, f.time, f.tid`, [network, addresses, froms, to, OPEN_LOOKBACK_MS]);
      for (const row of rows as Row[]) { const fill = fillFromRow(row); if (fill) push(out, String(row.address), fill); }
      return out;
    },
    async funding(network, requests, to) {
      const out = new Map<string, ClipFunding[]>();
      if (!requests.length) return out;
      const [addresses, froms] = unnestArgs(requests);
      const { rows } = await db.query(`SELECT g.address, g.coin, g.time::text AS time, g.usdc::text AS usdc
        FROM unnest($2::text[], $3::bigint[]) AS r(address, from_ms)
        JOIN arcto_funding_archive g ON g.network=$1 AND g.address=r.address AND g.time >= r.from_ms AND g.time < $4`, [network, addresses, froms, to]);
      for (const row of rows as Row[]) push(out, String(row.address), { coin: String(row.coin), time: Number(row.time), usdc: Number(row.usdc) || 0 });
      return out;
    },
    async spans(network, addresses, from, to) {
      const out = new Map<string, LeverageSpan[]>();
      if (!addresses.length) return out;
      const { rows: exists } = await db.query(`SELECT to_regclass('arcto_clip_leverage') IS NOT NULL AS ok`);
      if (!exists[0]?.ok) return out;
      const { rows } = await db.query(`SELECT address, coin, leverage::text AS leverage, first_seen::text AS first_seen, last_seen::text AS last_seen
        FROM arcto_clip_leverage WHERE network=$1 AND address = ANY($2::text[]) AND last_seen >= $3 AND first_seen < $4`, [network, addresses, from, to]);
      for (const row of rows as Row[]) {
        push(out, String(row.address), { coin: String(row.coin), leverage: Number(row.leverage), firstSeen: Number(row.first_seen), lastSeen: Number(row.last_seen) });
      }
      return out;
    },
    async burstAddresses(network, addresses, since) {
      if (!addresses.length) return new Set();
      // Cheap filter first (enough fills at all), then the exact sliding window only for those.
      const { rows: busy } = await db.query(`SELECT address FROM arcto_fill_archive WHERE network=$1 AND address = ANY($2::text[]) AND time >= $3
        GROUP BY address HAVING count(*) >= $4`, [network, addresses, since, BOT_FILLS]);
      const candidates = busy.map((row: Row) => String(row.address));
      if (!candidates.length) return new Set();
      const { rows } = await db.query(`SELECT DISTINCT address FROM (
          SELECT address, time, lead(time, $4) OVER (PARTITION BY address ORDER BY time, tid) AS later
          FROM arcto_fill_archive WHERE network=$1 AND address = ANY($2::text[]) AND time >= $3) x
        WHERE later IS NOT NULL AND later - time < $5`, [network, candidates, since, BOT_FILLS - 1, BOT_WINDOW_MS]);
      return new Set(rows.map((row: Row) => String(row.address)));
    },
    async burstGroups(network, groups, since) {
      const wallets: string[] = []; const keys: string[] = [];
      for (const group of groups) for (const address of group.addresses) { wallets.push(address); keys.push(group.key); }
      if (!wallets.length) return new Set();
      // Same two steps as burstAddresses, over each key's wallets together.
      const { rows: busy } = await db.query(`SELECT g.key FROM unnest($2::text[], $3::text[]) AS g(address, key)
          JOIN arcto_fill_archive f ON f.network=$1 AND f.address=g.address AND f.time >= $4
        GROUP BY g.key HAVING count(*) >= $5`, [network, wallets, keys, since, BOT_FILLS]);
      const candidates = new Set(busy.map((row: Row) => String(row.key)));
      if (!candidates.size) return new Set();
      const keep = wallets.map((_, i) => candidates.has(keys[i]));
      const { rows } = await db.query(`SELECT DISTINCT key FROM (
          SELECT g.key, f.time, lead(f.time, $5) OVER (PARTITION BY g.key ORDER BY f.time, f.address, f.tid) AS later
          FROM unnest($2::text[], $3::text[]) AS g(address, key)
          JOIN arcto_fill_archive f ON f.network=$1 AND f.address=g.address AND f.time >= $4) x
        WHERE later IS NOT NULL AND later - time < $6`,
      [network, wallets.filter((_, i) => keep[i]), keys.filter((_, i) => keep[i]), since, BOT_FILLS - 1, BOT_WINDOW_MS]);
      return new Set(rows.map((row: Row) => String(row.key)));
    },
    async recentFills(network, addresses, n) {
      const out = new Map<string, ClipFill[]>();
      if (!addresses.length) return out;
      const { rows } = await db.query(`SELECT ${FILL_COLUMNS} FROM unnest($2::text[]) AS a(address) CROSS JOIN LATERAL (
          SELECT * FROM arcto_fill_archive WHERE network=$1 AND address=a.address ORDER BY time DESC, tid DESC LIMIT $3) f
        ORDER BY f.address, f.time, f.tid`, [network, addresses, n]);
      for (const row of rows as Row[]) { const fill = fillFromRow(row); if (fill) push(out, String(row.address), fill); }
      return out;
    },
    async syncedTo(network, addresses) {
      if (!addresses.length) return new Map();
      const { rows } = await db.query(`SELECT address, fills_synced_to::text AS t FROM arcto_archive_state WHERE network=$1 AND address = ANY($2::text[])`, [network, addresses]);
      return new Map(rows.map((row: Row) => [String(row.address), Number(row.t) || 0]));
    },
    async saveBots(network, checks, at) {
      if (!checks.size) return;
      const addresses = [...checks.keys()];
      await db.query(`INSERT INTO arcto_score_bots (network, address, reason, checked_at)
        SELECT $1, u.address, u.reason, $4 FROM unnest($2::text[], $3::text[]) AS u(address, reason)
        ON CONFLICT (network, address) DO UPDATE SET reason=EXCLUDED.reason, checked_at=EXCLUDED.checked_at`,
      [network, addresses, addresses.map((a) => checks.get(a) ?? null), at]);
    },
    async bots(network, addresses) {
      if (!addresses.length) return new Map();
      const { rows } = await db.query(`SELECT address, reason, checked_at::text AS at FROM arcto_score_bots WHERE network=$1 AND address = ANY($2::text[])`, [network, addresses]);
      return new Map(rows.map((row: Row) => [String(row.address), {
        reason: row.reason === 'burst' || row.reason === 'fast' ? row.reason : null, checkedAt: Number(row.at) || 0,
      } satisfies BotCheck]));
    },
  };
}

/* ---------- Dependencies ---------- */

export type ScoresDeps = {
  store: ScoresStore; network: HlNetworkName; now: () => number;
  /** Phase 6b: account ↔ wallets (server/account-map.ts). Absent = the live map. */
  accounts?: AccountMap;
};

let override: Partial<ScoresDeps> | null = null;
let pgStore: { db: Pool; store: ScoresStore } | null = null;
/** Tests: replace the store, network or clock. */
export function setScoresDepsForTests(deps: Partial<ScoresDeps> | null) { override = deps; }

/** The live dependencies, or null without a database. */
export function scoresDeps(): ScoresDeps | null {
  let store = override?.store;
  if (!store) {
    const db = database();
    if (!db) return null;
    if (!pgStore || pgStore.db !== db) pgStore = { db, store: pgScoresStore(db) };
    store = pgStore.store;
  }
  return { store, network: override?.network ?? hlNetwork().name, now: override?.now ?? Date.now, accounts: override?.accounts ?? accountMap() };
}

/** The account map of these deps (the live one when none was given). */
export const accountsOfDeps = (deps: Pick<ScoresDeps, 'accounts'>): AccountMap => deps.accounts ?? accountMap();

/* ---------- Batched scoring ---------- */

const chunks = <T>(list: readonly T[], size: number) => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};

const normal = (address: string) => address.toLowerCase();

/**
 * Every wallet of each given address's account (strict: throws when the wallet table can't be read). Keyed by the given
 * address (lower case); the account itself first.
 */
export async function scoreWallets(addresses: readonly string[], deps: Pick<ScoresDeps, 'accounts'>): Promise<Map<string, string[]>> {
  const list = [...new Set(addresses.map(normal))];
  if (!list.length) return new Map();
  return accountsOfDeps(deps).walletsOfAll(list);
}

type AccountCalls = { busy: Set<string>; counts: Map<string, number>; calls: Map<string, ScoredCall[]> };

/**
 * Closed calls of each key (an account) over all its wallets, from its own `from` up to `to`, rebuilt on the account's
 * NET position per coin (accountScoredCalls), newest first. A key whose wallets together have more than
 * FILLS_PER_ACCOUNT_MAX fills in the period is `busy` (no calls read). Every wallet of a key with fills in the period is
 * read, also a wallet without fills in it (its open losing leg of a hedge must be seen). Keys are read in groups of at
 * most SCORE_BATCH wallets, all the wallets of a key in the same group.
 */
async function accountCalls(requests: ReadonlyArray<ScoreRequest & { wallets: readonly string[] }>, to: number, deps: ScoresDeps): Promise<AccountCalls> {
  const out: AccountCalls = { busy: new Set(), counts: new Map(), calls: new Map() };
  // One read per wallet, from the earliest `from` any key asks it for.
  const walletFrom = new Map<string, number>();
  for (const r of requests) for (const w of r.wallets) walletFrom.set(w, Math.min(walletFrom.get(w) ?? r.from, r.from));
  const walletRequests = [...walletFrom].map(([address, from]) => ({ address, from }));
  const walletCounts = new Map<string, number>();
  for (const batch of chunks(walletRequests, SCORE_BATCH)) {
    for (const [address, n] of await deps.store.fillCounts(deps.network, batch, to)) walletCounts.set(address, n);
  }
  const active: Array<ScoreRequest & { wallets: readonly string[] }> = [];
  for (const r of requests) {
    const total = r.wallets.reduce((sum, w) => sum + (walletCounts.get(w) ?? 0), 0);
    out.counts.set(r.address, total);
    if (total > FILLS_PER_ACCOUNT_MAX) { out.busy.add(r.address); continue; }
    if (total > 0) active.push(r);
  }
  // Groups of keys, each with at most SCORE_BATCH wallets (a key's wallets never split across groups).
  const groups: Array<typeof active> = [];
  let group: typeof active = []; let size = 0;
  for (const r of active) {
    if (group.length && size + r.wallets.length > SCORE_BATCH) { groups.push(group); group = []; size = 0; }
    group.push(r); size += r.wallets.length;
  }
  if (group.length) groups.push(group);
  for (const keys of groups) {
    const batch = [...new Set(keys.flatMap((r) => r.wallets))].map((address) => ({ address, from: walletFrom.get(address)! }));
    const fills = await deps.store.fills(deps.network, batch, to);
    // Funding from each wallet's oldest fill read (nothing before it can belong to a call rebuilt here).
    const fundingFrom = batch.map((r) => ({ address: r.address, from: (fills.get(r.address) ?? []).reduce((min, f) => Math.min(min, f.time), r.from) }));
    const minFrom = fundingFrom.reduce((min, r) => Math.min(min, r.from), to);
    const [funding, spans] = await Promise.all([
      deps.store.funding(deps.network, fundingFrom, to),
      deps.store.spans(deps.network, batch.map((r) => r.address), minFrom, to),
    ]);
    for (const r of keys) {
      const histories: WalletHistory[] = r.wallets.map((w) => ({
        from: walletFrom.get(w)!, fills: fills.get(w) ?? [], funding: funding.get(w) ?? [], spans: spans.get(w) ?? [],
      }));
      out.calls.set(r.address, accountScoredCalls(histories));
    }
  }
  return out;
}

/**
 * Scores many accounts for [from, to) (each with its own `from`, e.g. its Climb join time) over all their wallets,
 * SCORE_BATCH wallets at a time: a handful of queries per batch, whatever the number of accounts. One result per given
 * address (an address that is a registered wallet is scored as its whole account). Accounts whose wallets together have
 * more than FILLS_PER_ACCOUNT_MAX fills are `busy`.
 */
export async function scoreAddresses(requests: readonly ScoreRequest[], to: number, rule: ScoreRule, deps: ScoresDeps): Promise<Map<string, PeriodScore>> {
  const out = new Map<string, PeriodScore>();
  const clean = requests.filter((r) => r.from < to).map((r) => ({ address: normal(r.address), from: Math.floor(r.from) }));
  for (const r of requests) if (!(r.from < to)) out.set(normal(r.address), emptyScore(normal(r.address)));
  if (!clean.length) return out;
  await deps.store.ensureSchema();
  const wallets = await scoreWallets(clean.map((r) => r.address), deps);
  const found = await accountCalls(clean.map((r) => ({ ...r, wallets: wallets.get(r.address) ?? [r.address] })), to, deps);
  for (const r of clean) {
    if (found.busy.has(r.address)) { out.set(r.address, emptyScore(r.address, true)); continue; }
    if (!(found.counts.get(r.address) ?? 0)) { out.set(r.address, emptyScore(r.address)); continue; }
    out.set(r.address, scorePeriod(r.address, found.calls.get(r.address) ?? [], { from: r.from, to, rule }));
  }
  return out;
}

/**
 * Counted closed calls (≥ MIN_CALL_USD put in) that closed in [from, to), newest first, per account over all its wallets
 * (Crews feed). Busy accounts (over FILLS_PER_ACCOUNT_MAX) get an empty list.
 */
export async function closedCalls(addresses: readonly string[], from: number, to: number, deps: ScoresDeps): Promise<Map<string, ScoredCall[]>> {
  const out = new Map<string, ScoredCall[]>();
  const list = [...new Set(addresses.map(normal))];
  for (const address of list) out.set(address, []);
  if (!list.length || !(from < to)) return out;
  await deps.store.ensureSchema();
  const wallets = await scoreWallets(list, deps);
  const found = await accountCalls(list.map((address) => ({ address, from: Math.floor(from), wallets: wallets.get(address) ?? [address] })), to, deps);
  for (const address of list) {
    if (found.busy.has(address)) continue;
    out.set(address, (found.calls.get(address) ?? []).filter((c) => c.closedAt >= from && c.closedAt < to && c.putInUsd >= MIN_CALL_USD));
  }
  return out;
}

/** Runs the bot rule for these accounts (over all their wallets, batched) and stores every answer under the account. */
export async function checkBots(addresses: readonly string[], deps: ScoresDeps): Promise<Map<string, BotReason | null>> {
  const out = new Map<string, BotReason | null>();
  const list = [...new Set(addresses.map(normal))];
  if (!list.length) return out;
  await deps.store.ensureSchema();
  const now = deps.now();
  const since = now - BOT_LOOKBACK_MS;
  const walletsOf = await scoreWallets(list, deps);
  for (const batch of chunks(list, SCORE_BATCH)) {
    const groups = batch.map((key) => ({ key, addresses: walletsOf.get(key) ?? [key] }));
    const flat = [...new Set(groups.flatMap((g) => g.addresses))];
    const [burstKeys, recent] = await Promise.all([
      deps.store.burstGroups
        ? deps.store.burstGroups(deps.network, groups, since)
        : deps.store.burstAddresses(deps.network, flat, since).then((hit) => new Set(groups.filter((g) => g.addresses.some((a) => hit.has(a))).map((g) => g.key))),
      deps.store.recentFills(deps.network, flat, BOT_RECENT_FILLS),
    ]);
    const checks = new Map<string, BotReason | null>();
    for (const group of groups) checks.set(group.key, botReasonFromWallets(burstKeys.has(group.key), group.addresses.map((a) => recent.get(a) ?? [])));
    await deps.store.saveBots(deps.network, checks, now);
    for (const [address, reason] of checks) out.set(address, reason);
  }
  return out;
}

/** The stored bot answers, rechecking those missing or older than BOT_CHECK_TTL_MS. */
export async function botReasons(addresses: readonly string[], deps: ScoresDeps): Promise<Map<string, BotReason | null>> {
  const list = [...new Set(addresses.map(normal))];
  if (!list.length) return new Map();
  await deps.store.ensureSchema();
  const stored = await deps.store.bots(deps.network, list);
  const now = deps.now();
  const out = new Map<string, BotReason | null>();
  const stale: string[] = [];
  for (const address of list) {
    const check = stored.get(address);
    if (check && now - check.checkedAt < BOT_CHECK_TTL_MS) out.set(address, check.reason); else stale.push(address);
  }
  if (stale.length) for (const [address, reason] of await checkBots(stale, deps)) out.set(address, reason);
  return out;
}

export const botText = (reason: BotReason | null | undefined) => (reason ? BOT_TEXT[reason] : null);
