/**
 * Trade v2 "Over time" (docs/arcto-v2-plan.md step 3): Hyperliquid's own TWAP. PURE: params, progress, history and the
 * browser's record of what it started. No React, no network. tests/twap.test.ts covers it.
 *
 * Hyperliquid splits a TWAP into a slice every 30 s over 5 min … 24 h (randomized sizes when `t`). Slices carry no cloid,
 * so a TWAP is attributed to its Calls share through the claim made before it (lib/markets/twap-client.ts): the
 * `twapId` is sent with the 'record' call (`twapRecordBody`), and the share's fills are the ones whose `twapId` matches.
 * Its progress is read from the live feed's fills (no polling): executed size ÷ ordered size.
 */

export const TWAP_MIN_MINUTES = 5;
export const TWAP_MAX_MINUTES = 1_440;
/** Hyperliquid's smallest order value; a TWAP below it is refused. */
export const TWAP_MIN_USD = 10;
/** A TWAP not seen running this long after its end is treated as finished. */
const END_GRACE_MS = 2 * 60_000;

export const TWAP_DURATIONS: ReadonlyArray<{ minutes: number; label: string }> = [
  { minutes: 5, label: '5m' },
  { minutes: 30, label: '30m' },
  { minutes: 60, label: '1h' },
  { minutes: 240, label: '4h' },
  { minutes: 1_440, label: '24h' },
];

/** Whole minutes inside Hyperliquid's 5 … 1440. */
export function clampTwapMinutes(minutes: number): number {
  const value = Math.round(Number(minutes));
  if (!Number.isFinite(value)) return TWAP_MIN_MINUTES;
  return Math.max(TWAP_MIN_MINUTES, Math.min(TWAP_MAX_MINUTES, value));
}

/** "5 min", "1 h", "1 h 30 min", "24 h". */
export function durationLabel(minutes: number): string {
  const m = clampTwapMinutes(minutes);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

/** "12 min left", "3 h 20 min left", "ending". */
export function timeLeft(endsAt: number, now: number): string {
  const minutes = Math.ceil((endsAt - now) / 60_000);
  if (!(minutes > 0)) return 'ending';
  if (minutes < 60) return `${minutes} min left`;
  const h = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${h} h ${rest} min left` : `${h} h left`;
}

/** Over time is sent only where the build may trade on this network: the engine's testnet-first guard
 *  (lib/markets/engine-client.ts ENGINE_MAINNET_ALLOWED). */
export const twapAllowed = (network: { isTestnet: boolean }, mainnetAllowed: boolean) => Boolean(network.isTestnet || mainnetAllowed);

/** Rounds a size down to the market's step (same rule as lib/hyperliquid.ts roundSize). */
export function twapSize(size: number, szDecimals: number): string {
  const factor = 10 ** Math.max(0, Math.floor(szDecimals));
  return (Math.floor(size * factor + 1e-6) / factor).toFixed(Math.max(0, Math.floor(szDecimals)));
}

export type TwapInput = {
  /** Hyperliquid asset index. */
  asset: number;
  isBuy: boolean;
  /** Position value to build, dollars (amount × leverage). */
  notionalUsd: number;
  markPx: number;
  szDecimals: number;
  minutes: number;
  /** Randomized slice sizes (default on). */
  randomize?: boolean;
};
/** The exchange action's params (ExchangeClient.twapOrder): never reduce-only (it opens or adds). */
export type TwapParams = { twap: { a: number; b: boolean; s: string; r: false; m: number; t: boolean } };

export function twapOrderParams(input: TwapInput): { ok: true; params: TwapParams; size: number } | { ok: false; problem: string } {
  if (!Number.isInteger(input.asset) || input.asset < 0) return { ok: false, problem: 'Pick a market' };
  if (!(input.markPx > 0)) return { ok: false, problem: 'No price yet' };
  if (!(input.notionalUsd >= TWAP_MIN_USD)) return { ok: false, problem: `At least $${TWAP_MIN_USD} in size` };
  const minutes = Math.round(Number(input.minutes));
  if (!(minutes >= TWAP_MIN_MINUTES && minutes <= TWAP_MAX_MINUTES)) return { ok: false, problem: 'From 5 min to 24 h' };
  const size = twapSize(input.notionalUsd / input.markPx, input.szDecimals);
  if (!(Number(size) > 0)) return { ok: false, problem: 'Too small for this market' };
  return {
    ok: true,
    size: Number(size),
    params: { twap: { a: input.asset, b: input.isBuy, s: size, r: false, m: minutes, t: input.randomize !== false } },
  };
}

/** The twapId from Hyperliquid's answer, or throws its error line. */
export function twapIdOf(result: unknown): number {
  const status = (result as { response?: { data?: { status?: { running?: { twapId?: unknown }; error?: unknown } } } })?.response?.data?.status;
  const id = Number(status?.running?.twapId);
  if (Number.isSafeInteger(id) && id >= 0) return id;
  throw new Error(typeof status?.error === 'string' && status.error ? status.error : 'Couldn’t start it. Try again.');
}

/** True when Hyperliquid confirmed the cancel; throws its error line otherwise. */
export function twapCancelled(result: unknown): true {
  const status = (result as { response?: { data?: { status?: unknown } } })?.response?.data?.status;
  if (status === 'success') return true;
  const error = (status as { error?: unknown } | undefined)?.error;
  throw new Error(typeof error === 'string' && error ? error : 'Couldn’t stop it. Try again.');
}

/** The 'record' call that ties a TWAP to its claim (the cloid the claim reserved). Server: docs in the Trade v2 report. */
export const twapRecordBody = (cloid: string, twapId: number, coin: string) => ({ action: 'record' as const, cloid, twapId, coin });

/* ---------- What this browser started ---------- */

export type TwapRecord = {
  twapId: number;
  coin: string;
  isBuy: boolean;
  /** Ordered size (coins). */
  size: number;
  minutes: number;
  startedAt: number;
  address: string;
  network: 'mainnet' | 'testnet';
  /** The Calls claim it belongs to. */
  cloid?: string;
  groupId?: string;
};

export const TWAP_STORAGE_KEY = 'arcto:twaps';
const MAX_RECORDS = 40;

const isRecord = (r: Partial<TwapRecord> | null): r is TwapRecord => Boolean(r)
  && Number.isSafeInteger(r!.twapId) && r!.twapId! >= 0
  && typeof r!.coin === 'string' && r!.coin.length > 0 && r!.coin.length <= 32
  && typeof r!.isBuy === 'boolean'
  && typeof r!.size === 'number' && r!.size > 0 && Number.isFinite(r!.size)
  && typeof r!.minutes === 'number' && r!.minutes >= TWAP_MIN_MINUTES && r!.minutes <= TWAP_MAX_MINUTES
  && typeof r!.startedAt === 'number' && r!.startedAt > 0
  && typeof r!.address === 'string' && /^0x[0-9a-f]{40}$/.test(r!.address)
  && (r!.network === 'mainnet' || r!.network === 'testnet');

/** Stored records → the valid ones for this address and network (malformed entries dropped). */
export function parseTwapRecords(raw: unknown, scope?: { address: string | null; network: 'mainnet' | 'testnet' }): TwapRecord[] {
  if (!Array.isArray(raw)) return [];
  const list = raw.filter((item) => isRecord(item as Partial<TwapRecord>)) as TwapRecord[];
  if (!scope) return list;
  if (!scope.address) return [];
  const address = scope.address.toLowerCase();
  return list.filter((r) => r.address === address && r.network === scope.network);
}

/** Adds (or replaces, same twapId + network) one record; newest first, capped. */
export function addTwapRecord(list: readonly TwapRecord[], record: TwapRecord): TwapRecord[] {
  const clean = { ...record, address: record.address.toLowerCase() };
  return [clean, ...list.filter((r) => !(r.twapId === clean.twapId && r.network === clean.network))].slice(0, MAX_RECORDS);
}

/** Drops records whose TWAP ended long ago (a day after its end). */
export function pruneTwapRecords(list: readonly TwapRecord[], now: number): TwapRecord[] {
  return list.filter((r) => r.startedAt + r.minutes * 60_000 + 86_400_000 > now);
}

/* ---------- Progress ---------- */

type FillLike = { coin: string; sz: string | number; twapId?: number | null };

/** Size filled by a TWAP's slices, from fills (the live feed's recent fills). */
export function executedFromFills(fills: readonly FillLike[], twapId: number): number {
  let total = 0;
  for (const fill of fills) {
    if (fill.twapId !== twapId) continue;
    const size = Math.abs(Number(fill.sz));
    if (Number.isFinite(size)) total += size;
  }
  return total;
}

export type TwapRun = {
  twapId: number;
  coin: string;
  isBuy: boolean;
  size: number;
  minutes: number;
  startedAt: number;
  endsAt: number;
  executed: number;
  /** 0 … 100, whole. */
  pct: number;
  /** Still running (not finished, cancelled or past its end). */
  running: boolean;
};

/** One TWAP's state: executed = the most known (history or fills), capped at the size. */
export function twapRun(record: Pick<TwapRecord, 'twapId' | 'coin' | 'isBuy' | 'size' | 'minutes' | 'startedAt'>, input: { executed?: number; status?: string | null; now: number }): TwapRun {
  const endsAt = record.startedAt + record.minutes * 60_000;
  const executed = Math.min(record.size, Math.max(0, Number(input.executed) || 0));
  const ratio = record.size > 0 ? executed / record.size : 0;
  // Within one size step of the whole: done (rounding of the slices).
  const full = ratio >= 0.999;
  const status = input.status ?? null;
  const stopped = status != null && status !== 'activated' && status !== 'waitingForTrigger';
  const running = !full && !stopped && input.now < endsAt + END_GRACE_MS;
  const pct = full ? 100 : Math.min(99, Math.max(0, Math.floor(ratio * 100 + 1e-9)));
  return { twapId: record.twapId, coin: record.coin, isBuy: record.isBuy, size: record.size, minutes: record.minutes, startedAt: record.startedAt, endsAt, executed, pct, running };
}

/** "Over time · 37% done". */
export const twapLabel = (pct: number) => `Over time · ${Math.max(0, Math.min(100, Math.round(pct)))}% done`;

/** Hyperliquid's twapHistory (one row per status change) → the latest state per twapId. */
export type TwapHistoryRow = { twapId: number; coin: string; isBuy: boolean; size: number; executed: number; minutes: number; startedAt: number; status: string; time: number };
export function parseTwapHistory(raw: unknown): TwapHistoryRow[] {
  if (!Array.isArray(raw)) return [];
  const latest = new Map<number, TwapHistoryRow>();
  for (const item of raw) {
    const row = item as { time?: unknown; twapId?: unknown; state?: Record<string, unknown>; status?: { status?: unknown } } | null;
    const state = row?.state;
    const twapId = Number(row?.twapId ?? state?.twapId);
    if (!state || !Number.isSafeInteger(twapId) || twapId < 0) continue;
    const size = Number(state.sz);
    const executed = Number(state.executedSz);
    const minutes = Number(state.minutes);
    const time = Number(row?.time) || 0;
    const startedAt = Number(state.timestamp) || time * 1000;
    if (typeof state.coin !== 'string' || !(size > 0) || !Number.isFinite(executed) || !(minutes > 0)) continue;
    const next: TwapHistoryRow = {
      twapId, coin: state.coin, isBuy: state.side === 'B', size, executed, minutes, startedAt,
      status: typeof row?.status?.status === 'string' ? row.status.status : 'activated', time,
    };
    const known = latest.get(twapId);
    if (!known || next.time >= known.time) latest.set(twapId, next);
  }
  return [...latest.values()];
}

/**
 * This browser's records merged with Hyperliquid's history and the live fills: every TWAP of the account still running
 * (TWAPs started elsewhere too, from the history), newest first. `coin` narrows it to one market.
 */
export function runningTwaps(records: readonly TwapRecord[], history: readonly TwapHistoryRow[], fills: readonly FillLike[], now: number, coin?: string): TwapRun[] {
  const byId = new Map<number, TwapRun>();
  const historyById = new Map(history.map((row) => [row.twapId, row] as const));
  for (const record of records) {
    const row = historyById.get(record.twapId);
    byId.set(record.twapId, twapRun(record, { executed: Math.max(row?.executed ?? 0, executedFromFills(fills, record.twapId)), status: row?.status ?? null, now }));
  }
  for (const row of history) {
    if (byId.has(row.twapId)) continue;
    byId.set(row.twapId, twapRun(row, { executed: Math.max(row.executed, executedFromFills(fills, row.twapId)), status: row.status, now }));
  }
  return [...byId.values()]
    .filter((run) => run.running && (!coin || run.coin === coin))
    .sort((a, b) => b.startedAt - a.startedAt || b.twapId - a.twapId);
}
