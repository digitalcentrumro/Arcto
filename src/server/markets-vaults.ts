import { cacheGet, cacheSet, cached, sharedBudget, sharedRateLimit, tryLock } from './redis';
import { isDraining } from './shutdown';
import { hlNetwork, type HlNetwork, type HlNetworkName } from '../lib/markets/network';
import {
  VAULT_RULES, vaultRoomUsd, MIN_ROOM_USD, TESTNET_VAULT_RULES, type VaultRules, downsample, isAddress, isProtocolVault, lockupDays, maxDrop, returnIndex, yearlyReturn,
  type Address, type VaultDetail, type VaultList, type VaultRow,
} from '../lib/markets/vaults';

/**
 * F7 vault stats for Mirror (Markets plan §4.1 "Mirror", vaults part; §6.8). Read-only: nothing here signs or moves money.
 *
 * Sources (Hyperliquid, public):
 *  - stats-data `<network>/vaults`: every vault with name, leader, TVL, closed flag, relationship, creation time and coarse
 *    PnL series (no API weight; ~14 MB on mainnet, read at most every 6 h). Info `vaultSummaries` only lists vaults under
 *    2 hours old, so it can't be the list.
 *  - info `vaultDetails` (weight 20): all-time account value + PnL history (return index, max drop, chart), followers,
 *    leader share, leader commission, allowDeposits / isClosed.
 *  - info `userFillsByTime` (weight 20 + 1 per 20 fills) over the last 24 h: the bot check (one page of at most 2,000).
 *
 * Ranking ("steady records", VAULT_RULES): open, not an HLP child, TVL ≥ $10k, taking deposits, all-time PnL and return
 * positive but under 300% a year, max drop ≤ 50%, not bot-like (≥ 1,000 fills in 24 h, or volume > 5× its size a day).
 * Score = yearly return (capped at 50%) ÷ max drop (at least 10%) × √(age ÷ 2 years, at most 1); vaults 30+ days old
 * first, younger ones after. Max drop is the largest fall in the all-time, month and week histories.
 * Full history is always shown on the vault page (losses included); the ranking only picks which vaults are listed.
 *
 * Weight: the list build takes its own budget (VAULT_UNITS_PER_MIN units of 20 weight, every instance through Redis) and
 * waits when refused; a cold build (~40 details + ~20 fills reads) takes about two minutes, so the route answers
 * "warming up" until the first list exists and then always serves the last good list while a rebuild runs (one
 * instance at a time). Vault pages: vaultDetails cached 2 minutes per vault, with a stale copy for an hour.
 */

export const LIST_FRESH_MS = 6 * 60 * 60_000;
const LIST_KEEP_SECONDS = 36 * 60 * 60;
/** Units of 20 weight a minute for the list build (480 weight/min, under half of the IP's 1,200). */
export const VAULT_UNITS_PER_MIN = 24;
/** Units a minute for vault pages (details reads on a cache miss). */
export const DETAIL_UNITS_PER_MIN = 30;
/** How many vaults get a details read per build (by TVL, steady ones first). */
export const SHORTLIST_SIZE = 40;
const BUILD_DEADLINE_MS = 6 * 60_000;
const DAY_MS = 86_400_000;
const WEIGHT_UNIT = 20;
const FILLS_PAGE = 2_000;

/* ---------- stats-data list ---------- */

export type StatsVault = {
  address: Address;
  name: string;
  leader: Address;
  tvlUsd: number;
  isClosed: boolean;
  relationship: string;
  createdAt: number;
  /** Last point of the all-time PnL series. */
  allTimePnlUsd: number;
};

const num = (value: unknown) => (typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN);

/** stats-data `vaults` → entries; malformed entries are dropped, a non-array throws. */
export function parseStatsVaults(raw: unknown): StatsVault[] {
  if (!Array.isArray(raw)) throw new Error('Vault list unreadable.');
  const out: StatsVault[] = [];
  for (const item of raw) {
    const summary = (item as { summary?: Record<string, unknown> })?.summary;
    if (!summary || !isAddress(summary.vaultAddress) || !isAddress(summary.leader)) continue;
    const pnls = (item as { pnls?: unknown }).pnls;
    const allTime = Array.isArray(pnls) ? (pnls.find((entry) => Array.isArray(entry) && entry[0] === 'allTime') as [string, unknown[]] | undefined)?.[1] : undefined;
    const lastPnl = Array.isArray(allTime) && allTime.length ? num(allTime[allTime.length - 1]) : Number.NaN;
    const tvl = num(summary.tvl);
    const createdAt = num(summary.createTimeMillis);
    if (!Number.isFinite(tvl) || !Number.isFinite(createdAt)) continue;
    out.push({
      address: summary.vaultAddress.toLowerCase() as Address,
      name: String(summary.name ?? '').trim().slice(0, 80) || 'Vault',
      leader: summary.leader.toLowerCase() as Address,
      tvlUsd: tvl,
      isClosed: summary.isClosed === true,
      relationship: String((summary.relationship as { type?: unknown } | undefined)?.type ?? 'normal'),
      createdAt,
      allTimePnlUsd: lastPnl,
    });
  }
  return out;
}

/**
 * Who gets a details read: open, not an HLP child (children can't be joined), at least $10k, all-time PnL positive.
 * Vaults 30+ days old first (by TVL), then younger ones (by TVL), at most `size`.
 */
export function shortlist(entries: readonly StatsVault[], now: number, size = SHORTLIST_SIZE, rules: VaultRules = VAULT_RULES): StatsVault[] {
  const ok = entries.filter((v) => !v.isClosed && v.relationship !== 'child' && v.tvlUsd >= rules.minTvlUsd && (!rules.requirePositive || v.allTimePnlUsd > 0) && v.createdAt <= now);
  const age = (v: StatsVault) => (now - v.createdAt) / DAY_MS;
  const byTvl = (a: StatsVault, b: StatsVault) => b.tvlUsd - a.tvlUsd;
  const steady = ok.filter((v) => age(v) >= rules.minAgeDays).sort(byTvl);
  const young = ok.filter((v) => age(v) < rules.minAgeDays).sort(byTvl);
  return [...steady, ...young].slice(0, size);
}

/* ---------- vaultDetails ---------- */

export type ParsedDetail = { detail: VaultDetail; turnoverPerDay: number };

type Portfolio = Array<[string, { accountValueHistory?: Array<[number, string]>; pnlHistory?: Array<[number, string]>; vlm?: string }]>;

/**
 * Hyperliquid's vaultDetails → the page's numbers. `createdAt` from the stats list when known (else the first history
 * point). Throws on anything unreadable (null = not a vault).
 */
export function parseVaultDetail(raw: unknown, network: HlNetworkName, now: number, createdAt?: number | null): ParsedDetail {
  const data = raw as Record<string, unknown> | null;
  if (!data || typeof data !== 'object' || !isAddress(data.vaultAddress) || !isAddress(data.leader)) throw new Error('Not a vault.');
  const portfolio = Array.isArray(data.portfolio) ? (data.portfolio as Portfolio) : [];
  const allTime = portfolio.find((entry) => Array.isArray(entry) && entry[0] === 'allTime')?.[1];
  const values = Array.isArray(allTime?.accountValueHistory) ? allTime!.accountValueHistory : null;
  const pnls = Array.isArray(allTime?.pnlHistory) ? allTime!.pnlHistory : null;
  if (!values || !pnls || pnls.length === 0) throw new Error('Vault history unreadable.');
  const leaderShare = num(data.leaderFraction);
  const profitShare = num(data.leaderCommission);
  if (!Number.isFinite(leaderShare) || !Number.isFinite(profitShare)) throw new Error('Vault terms unreadable.');

  const series = pnls.map(([t, v]) => ({ t: Number(t), v: num(v) })).filter((p) => Number.isFinite(p.t) && Number.isFinite(p.v)).sort((a, b) => a.t - b.t);
  if (series.length === 0) throw new Error('Vault history unreadable.');
  const index = returnIndex(values, pnls);
  // The all-time points are about a week apart; the month and week histories are finer. The drop shown is the largest
  // seen in any of them (at least this much), so a fall between two all-time points isn't hidden.
  const finer = ['month', 'week'].map((name) => portfolio.find((entry) => Array.isArray(entry) && entry[0] === name)?.[1])
    .filter((part): part is NonNullable<typeof part> => Boolean(part && Array.isArray(part.accountValueHistory) && Array.isArray(part.pnlHistory)))
    .map((part) => maxDrop(returnIndex(part.accountValueHistory!, part.pnlHistory!)));
  const accountValues = values.map(([, v]) => num(v)).filter(Number.isFinite);
  const tvl = accountValues.length ? accountValues[accountValues.length - 1] : Number.NaN;
  const start = Number.isFinite(createdAt) && createdAt! > 0 ? createdAt! : Math.min(...values.map(([t]) => Number(t)).filter(Number.isFinite), series[0].t);
  const ageDays = Math.max(0, (now - start) / DAY_MS);
  const meanValue = accountValues.length ? accountValues.reduce((sum, v) => sum + v, 0) / accountValues.length : 0;
  const volume = num(allTime?.vlm);
  const turnoverPerDay = meanValue > 0 && ageDays > 0 && Number.isFinite(volume) ? volume / meanValue / ageDays : 0;

  const followersRaw = Array.isArray(data.followers) ? (data.followers as Array<{ user?: unknown }>) : [];
  const followers = followersRaw.filter((f) => isAddress(f?.user)).length;
  const relationship = String((data.relationship as { type?: unknown } | undefined)?.type ?? 'normal');
  const address = data.vaultAddress.toLowerCase() as Address;
  const protocol = isProtocolVault(network, address, relationship);

  const detail: VaultDetail = {
    address,
    name: String(data.name ?? '').trim().slice(0, 80) || 'Vault',
    leader: data.leader.toLowerCase() as Address,
    tvlUsd: Number.isFinite(tvl) ? tvl : 0,
    ageDays,
    allTimePnlUsd: series[series.length - 1].v,
    returnAll: index.length ? index[index.length - 1].idx - 1 : 0,
    maxDrop: Math.max(maxDrop(index), ...finer),
    followers,
    followersCapped: followersRaw.length >= 100,
    leaderShare: Math.min(1, Math.max(0, leaderShare)),
    profitShare: Math.min(1, Math.max(0, profitShare)),
    protocol,
    lockupDays: lockupDays(protocol),
    spark: downsample(series.map((p) => p.v)),
    young: ageDays < VAULT_RULES.minAgeDays,
    description: String(data.description ?? '').trim().slice(0, 600),
    isClosed: data.isClosed === true,
    allowDeposits: data.allowDeposits === true,
    alwaysCloseOnWithdraw: data.alwaysCloseOnWithdraw === true,
    pnlSeries: series,
    network,
    asOf: now,
  };
  return { detail, turnoverPerDay };
}

const SCORE_YEARLY_CAP = 0.5;
const SCORE_DROP_FLOOR = 0.1;

export type Judgement = { ok: true; score: number } | { ok: false; reason: 'closed' | 'small' | 'full' | 'not-positive' | 'absurd' | 'drop' | 'bot' };

/** Steady-record check for one vault (fills24h: null = not read yet; the bot fill rule then waits for it). */
export function judgeVault(parsed: ParsedDetail, fills24h: number | null = null, rules: VaultRules = VAULT_RULES): Judgement {
  const { detail, turnoverPerDay } = parsed;
  if (detail.isClosed || !detail.allowDeposits) return { ok: false, reason: 'closed' };
  if (detail.tvlUsd < rules.minTvlUsd) return { ok: false, reason: 'small' };
  // Its leader is at Hyperliquid's 5% floor: no deposit can go in (they're refused), so it isn't listed.
  if (vaultRoomUsd(detail) < MIN_ROOM_USD) return { ok: false, reason: 'full' };
  const yearly = yearlyReturn(detail.returnAll, Math.max(detail.ageDays, 1));
  if (rules.requirePositive && (!(detail.allTimePnlUsd > 0) || !(detail.returnAll > 0) || !(yearly > 0))) return { ok: false, reason: 'not-positive' };
  if (yearly > rules.maxYearlyReturn) return { ok: false, reason: 'absurd' };
  if (detail.maxDrop > rules.maxDrop) return { ok: false, reason: 'drop' };
  if (turnoverPerDay > rules.botTurnoverPerDay) return { ok: false, reason: 'bot' };
  if (fills24h !== null && fills24h >= rules.botFillsPerDay) return { ok: false, reason: 'bot' };
  // Return per unit of drop (capped at 50%/yr and floored at a 10% drop, so thin or lucky records don't lead), longer
  // records weigh more (full weight from two years).
  const score = (Math.min(Math.max(yearly, 0), SCORE_YEARLY_CAP) / Math.max(detail.maxDrop, SCORE_DROP_FLOOR)) * Math.sqrt(Math.min(detail.ageDays, 730) / 730)
    // Testnet (no gains required): bigger vaults first among the zero scores.
    + (rules.requirePositive ? 0 : detail.tvlUsd * 1e-12);
  return { ok: true, score };
}

/** Steady (30+ days) first, each part by score. */
export function rankRows(items: ReadonlyArray<{ row: VaultRow; score: number }>, size: number = VAULT_RULES.listSize): VaultRow[] {
  const order = (a: { row: VaultRow; score: number }, b: { row: VaultRow; score: number }) => (Number(a.row.young) - Number(b.row.young)) || (b.score - a.score);
  return [...items].sort(order).slice(0, size).map((item) => item.row);
}

/** A VaultDetail without the page-only fields (what the list carries). */
export function toRow(detail: VaultDetail): VaultRow {
  const { description: _d, isClosed: _c, allowDeposits: _a, alwaysCloseOnWithdraw: _w, pnlSeries: _p, network: _n, asOf: _t, ...row } = detail;
  return row;
}

/* ---------- Building the list ---------- */

export type FetchInfo = (body: Record<string, unknown>) => Promise<unknown>;
export type VaultBudget = { gate(): Promise<number>; charge(units: number): Promise<void> };
export type VaultDeps = {
  network: HlNetwork;
  fetchStats: () => Promise<unknown>;
  fetchInfo: FetchInfo;
  budget: VaultBudget;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
};

const extraUnits = (items: number) => Math.ceil(Math.ceil(Math.max(0, items) / 20) / WEIGHT_UNIT);

/** One info call inside the budget: waits out short refusals until the deadline, then throws. */
async function budgeted<T>(deps: VaultDeps, deadline: number, call: () => Promise<T>): Promise<T> {
  for (;;) {
    const wait = await deps.budget.gate().catch(() => 0);
    if (!wait) return call();
    if (deps.now() + wait * 1000 > deadline || isDraining()) throw new Error('Vault stats budget used up.');
    await deps.sleep(wait * 1000);
  }
}

export async function buildVaultList(deps: VaultDeps): Promise<VaultList> {
  const started = deps.now();
  const deadline = started + BUILD_DEADLINE_MS;
  const entries = parseStatsVaults(await deps.fetchStats());
  const rules = deps.network.isTestnet ? TESTNET_VAULT_RULES : VAULT_RULES;
  const picks = shortlist(entries, started, SHORTLIST_SIZE, rules);
  const passed: Array<{ parsed: ParsedDetail; score: number }> = [];
  for (const entry of picks) {
    let raw: unknown;
    try { raw = await budgeted(deps, deadline, () => deps.fetchInfo({ type: 'vaultDetails', vaultAddress: entry.address })); }
    catch (error) { if (/budget/i.test(error instanceof Error ? error.message : '')) throw error; continue; }
    let parsed: ParsedDetail;
    try { parsed = parseVaultDetail(raw, deps.network.name, deps.now(), entry.createdAt); } catch { continue; }
    if (parsed.detail.address !== entry.address) continue; // an answer for another vault is never listed
    const judged = judgeVault(parsed, null, rules);
    if (judged.ok) passed.push({ parsed, score: judged.score });
  }
  // Fills (the bot check) only for vaults that passed everything else, best first, until the list is full.
  const ordered = rankRows(passed.map((item) => ({ row: toRow(item.parsed.detail), score: item.score })), passed.length);
  const byAddress = new Map(passed.map((item) => [item.parsed.detail.address, item]));
  const accepted: Array<{ row: VaultRow; score: number }> = [];
  for (const row of ordered) {
    if (accepted.length >= VAULT_RULES.listSize) break;
    const item = byAddress.get(row.address)!;
    let fills: number;
    try {
      const answer = await budgeted(deps, deadline, () => deps.fetchInfo({ type: 'userFillsByTime', user: row.address, startTime: deps.now() - DAY_MS }));
      if (!Array.isArray(answer)) continue; // unreadable → not listed (fail closed)
      fills = answer.length;
      await deps.budget.charge(extraUnits(fills)).catch(() => undefined);
    } catch (error) {
      if (/budget/i.test(error instanceof Error ? error.message : '')) throw error;
      continue;
    }
    const judged = judgeVault(item.parsed, Math.min(fills, FILLS_PAGE), rules);
    if (judged.ok) accepted.push({ row, score: judged.score });
  }
  return { network: deps.network.name, builtAt: deps.now(), vaults: rankRows(accepted) };
}

/* ---------- Live dependencies, cache, the routes' calls ---------- */

const sharedVaultBudget = (name: string, units: number): VaultBudget => ({
  gate: () => sharedBudget(name, units, 60).catch(() => 0),
  async charge(extra) {
    for (let i = 0; i < extra; i += 1) {
      await sharedRateLimit(name, 'all', units, 60).catch(() => 0);
      await sharedRateLimit(`${name}-slice`, 'all', Math.max(1, Math.floor(units / 6)), 10).catch(() => 0);
    }
  },
});

/** stats-data `vaults` is ~14 MB on mainnet (Dec 2026); anything past this is refused before parsing. */
export const STATS_MAX_BYTES = 32 * 1024 * 1024;
/** vaultDetails / one 2,000-fill page are well under 2 MB. */
export const INFO_MAX_BYTES = 8 * 1024 * 1024;

/**
 * A JSON body read with a hard size cap (counted after decompression, so a small compressed body can't blow up memory):
 * a declared Content-Length over the cap is refused at once, a stream that grows past it is cancelled.
 */
export async function readJsonCapped(response: Response, maxBytes: number): Promise<unknown> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error('Response too large.');
  }
  if (!response.body) throw new Error('Empty response.');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error('Response too large.');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder().decode(bytes));
}

const postInfo = (network: HlNetwork): FetchInfo => async (body) => {
  const response = await fetch(network.infoUrl, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Hyperliquid info ${String(body.type)} returned ${response.status}`);
  return readJsonCapped(response, INFO_MAX_BYTES);
};

let depsOverride: Partial<VaultDeps> | null = null;
/** Tests: replace any dependency. */
export function setVaultDepsForTests(deps: Partial<VaultDeps> | null) { depsOverride = deps; }

export function vaultDeps(): VaultDeps {
  const network = depsOverride?.network ?? hlNetwork();
  return {
    network,
    fetchStats: depsOverride?.fetchStats ?? (async () => {
      // Fixed host (network.ts constants), no redirects, 45 s for the whole body, size-capped before parsing.
      const response = await fetch(`${network.statsDataUrl}/vaults`, { redirect: 'error', signal: AbortSignal.timeout(45_000) });
      if (!response.ok) throw new Error(`Vault list returned ${response.status}`);
      return readJsonCapped(response, STATS_MAX_BYTES);
    }),
    fetchInfo: depsOverride?.fetchInfo ?? postInfo(network),
    budget: depsOverride?.budget ?? sharedVaultBudget('hl-vaults', VAULT_UNITS_PER_MIN),
    now: depsOverride?.now ?? Date.now,
    sleep: depsOverride?.sleep ?? ((ms) => new Promise<void>((resolve) => { setTimeout(resolve, ms); })),
  };
}

const listKey = (network: HlNetworkName) => `markets:vaults:list:v4:${network}`;
let building: Promise<VaultList | null> | null = null;

/** Rebuilds the list now (one per instance; one instance at a time through a Redis lock). Keeps the old list on failure. */
export function refreshVaultList(deps: VaultDeps = vaultDeps()): Promise<VaultList | null> {
  if (building) return building;
  building = (async () => {
    try {
      if (isDraining() || !(await tryLock(`markets-vaults-build:${deps.network.name}`, 8 * 60))) return null;
      const list = await buildVaultList(deps);
      await cacheSet(listKey(deps.network.name), list, LIST_KEEP_SECONDS);
      console.info(`[markets-vaults] ${list.vaults.length} vaults listed (${deps.network.name})`);
      return list;
    } catch (error) {
      console.error('[markets-vaults] build failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
      return null;
    } finally {
      building = null;
    }
  })();
  return building;
}

/**
 * The ranked list for the server's network: the last good list (a rebuild starts in the background once it is 6 hours
 * old). `warming`: no list yet, a build is running (the route answers 503 + Retry-After).
 */
export async function vaultList(deps: VaultDeps = vaultDeps()): Promise<{ list: VaultList | null; warming: boolean }> {
  const list = await cacheGet<VaultList>(listKey(deps.network.name));
  const valid = list && list.network === deps.network.name && Array.isArray(list.vaults) ? list : null;
  if (!valid || deps.now() - valid.builtAt > LIST_FRESH_MS) void refreshVaultList(deps);
  return { list: valid, warming: !valid };
}

/** Vault page budget refused and no copy to serve. */
export class VaultsBusyError extends Error {}

/** One vault's page: vaultDetails cached 2 min (stale copy for an hour). Null: not a vault. */
export async function vaultDetail(rawAddress: string, deps: VaultDeps = vaultDeps()): Promise<VaultDetail | null> {
  if (!isAddress(rawAddress)) return null;
  const address = rawAddress.toLowerCase() as Address;
  const network = deps.network.name;
  const budget = depsOverride?.budget ?? sharedVaultBudget('hl-vaults-detail', DETAIL_UNITS_PER_MIN);
  const list = await cacheGet<VaultList>(listKey(network)).catch(() => null);
  const listed = list?.vaults?.find((row) => row.address === address);
  try {
    return await cached<VaultDetail | null>(`markets:vaults:detail:v1:${network}:${address}`, 120, async () => {
      const wait = await budget.gate().catch(() => 0);
      if (wait) throw new VaultsBusyError('busy');
      const raw = await deps.fetchInfo({ type: 'vaultDetails', vaultAddress: address });
      if (raw === null) return null;
      const now = deps.now();
      // Age from the list's creation time when listed; else the first history point.
      const createdAt = listed && list ? list.builtAt - listed.ageDays * DAY_MS : null;
      const detail = parseVaultDetail(raw, network, now, createdAt).detail;
      // Never cache another vault's record under this address.
      if (detail.address !== address) throw new Error('Vault mismatch.');
      return detail;
    }, { staleSeconds: 3600 });
  } catch (error) {
    if (error instanceof VaultsBusyError) throw error;
    throw new Error('Vault unavailable.');
  }
}
