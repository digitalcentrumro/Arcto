import { hlInfo, type TradeFill } from './hyperliquid';

/**
 * One store of a wallet's Hyperliquid perp fills, shared by History, Trade Replay, Guardrails' weekly loss and anything
 * else that needs fills (perps newcomer plan, step 0). The first read takes the 2,000 newest; after that each refresh
 * asks only for fills from the newest time held (inclusive, de-duplicated by tid), so a poll costs about 20 weight
 * instead of 20 + 100. Older fills are paged in on demand (`ensureFillsSince`), back to Hyperliquid's 10,000-fill cap.
 * Spot fills are left out, as History always did. Partial fills of one order at the same time are merged
 * (`aggregateByTime`). `fee` already includes the builder fee (Hyperliquid's docs: "the total fee, inclusive of
 * builderFee").
 */
export type StoreFill = TradeFill & { tid: number; oid: number; startPosition: number; twapId: number | null; crossed: boolean };

type RawFill = Awaited<ReturnType<typeof hlInfo.userFills>>[number];
/** `coveredFrom`: every fill from this time (ms) to now is held (0 = the wallet's whole history). */
type Store = { fills: StoreFill[]; coveredFrom: number; loading?: Promise<StoreFill[]> };

/** Hyperliquid returns at most this many fills per response; a full page may have more behind it. */
export const FILLS_PAGE = 2000;
/** Hyperliquid keeps only this many of a wallet's most recent fills. */
export const FILLS_CAP = 10_000;

const stores = new Map<string, Store>();

const isSpotCoin = (coin: string) => coin.startsWith('@') || coin.includes('/');

export function toStoreFill(fill: RawFill): StoreFill {
  const px = Number(fill.px);
  const sz = Number(fill.sz);
  return {
    id: `${fill.tid}`, tid: fill.tid, oid: fill.oid, coin: fill.coin, time: fill.time, dir: fill.dir, buy: fill.side === 'B', px, sz, valueUsd: px * sz,
    liquidation: Boolean((fill as { liquidation?: unknown }).liquidation) || /liquidat/i.test(fill.dir),
    feeUsd: Number(fill.fee), closedPnl: Number(fill.closedPnl), hash: fill.hash,
    startPosition: Number(fill.startPosition), twapId: fill.twapId ?? null, crossed: Boolean(fill.crossed),
  };
}

/** Newest first, one entry per tid (a later copy of a tid replaces the earlier one). Exported for tests. */
export function mergeFills(held: StoreFill[], incoming: StoreFill[]): StoreFill[] {
  const byTid = new Map<number, StoreFill>();
  for (const fill of held) byTid.set(fill.tid, fill);
  for (const fill of incoming) byTid.set(fill.tid, fill);
  return [...byTid.values()].sort((a, b) => b.time - a.time || b.tid - a.tid).slice(0, FILLS_CAP);
}

const perpsOnly = (fills: RawFill[]) => fills.filter((fill) => !isSpotCoin(fill.coin)).map(toStoreFill);

async function readNewer(user: `0x${string}`, fromTime: number): Promise<StoreFill[]> {
  const out: StoreFill[] = [];
  let start = fromTime;
  for (let page = 0; page < 5; page += 1) {
    const raw = await hlInfo.userFillsByTime({ user, startTime: start, aggregateByTime: true });
    out.push(...perpsOnly(raw));
    if (raw.length < FILLS_PAGE) break;
    const last = raw.reduce((max, fill) => Math.max(max, fill.time), start);
    if (last <= start) break;
    start = last;
  }
  return out;
}

/** Reads what's new (or the first 2,000) and returns the wallet's fills, newest first. */
export async function refreshFills(user: `0x${string}`): Promise<StoreFill[]> {
  const key = user.toLowerCase();
  const store = stores.get(key);
  if (store?.loading) return store.loading;
  const loading = (async () => {
    if (!store || !store.fills.length) {
      const raw = await hlInfo.userFills({ user, aggregateByTime: true });
      const fills = mergeFills([], perpsOnly(raw));
      const oldestRaw = raw.reduce((min, fill) => Math.min(min, fill.time), Date.now());
      stores.set(key, { fills, coveredFrom: raw.length < FILLS_PAGE ? 0 : oldestRaw });
      return fills;
    }
    const newest = store.fills[0].time;
    const fills = mergeFills(store.fills, await readNewer(user, newest));
    stores.set(key, { fills, coveredFrom: store.coveredFrom, loading: undefined });
    return fills;
  })();
  stores.set(key, { fills: store?.fills ?? [], coveredFrom: store?.coveredFrom ?? Date.now(), loading });
  try {
    return await loading;
  } finally {
    const now = stores.get(key);
    if (now?.loading === loading) stores.set(key, { ...now, loading: undefined });
  }
}

/**
 * Makes sure the store reaches back to `since` (ms), paging older fills in newest-first (`reversed`). Returns the
 * fills and whether they truly reach `since` (false past Hyperliquid's 10,000-fill cap).
 */
export async function ensureFillsSince(user: `0x${string}`, since: number): Promise<{ fills: StoreFill[]; reaches: boolean }> {
  const key = user.toLowerCase();
  let fills = await refreshFills(user);
  let store = stores.get(key)!;
  for (let page = 0; page < 5 && store.coveredFrom > since; page += 1) {
    if (fills.length >= FILLS_CAP) break;
    const endTime = store.coveredFrom;
    const raw = await hlInfo.userFillsByTime({ user, startTime: since, endTime, aggregateByTime: true, reversed: true });
    fills = mergeFills(fills, perpsOnly(raw));
    const oldestRaw = raw.reduce((min, fill) => Math.min(min, fill.time), endTime);
    // A short page reached `since`; a full one reached only its own oldest fill (fills at that same ms may continue).
    const coveredFrom = raw.length < FILLS_PAGE ? since : oldestRaw;
    if (coveredFrom >= endTime && raw.length >= FILLS_PAGE) break;
    store = { ...stores.get(key)!, fills, coveredFrom };
    stores.set(key, store);
  }
  return { fills, reaches: store.coveredFrom <= since };
}

/** Test helper: forget every store. */
export function resetFillsStores() { stores.clear(); }
