import { HIP3_DEXES, marketLabel } from '../lib/hyperliquid';
import { hyperliquidCategory, type MarketCategory } from '../lib/market-categories';
import type { HubBasket, HubCoin, HubSnapshot } from '../lib/markets/hub-types';
import { BUCKETS, bucketToday } from '../lib/perps-app/buckets';
import { BASKET_LINE_DAYS, BASKET_LINE_INTERVAL, basketLine } from '../lib/markets/basket-line';
import { cached, cacheGet, sharedBudget } from './redis';

/**
 * The Markets hub's server snapshot (plan §3; v3, Arcto v2 polish): the hub's live sections from ONE cached server read,
 * never one browser feed per row (Hyperliquid limits per IP). GET /api/markets/hub serves it; pages embed it
 * (marketsHubForPage) as `<script type="application/json" id="arcto-markets-hub">` so the sections are full on the first
 * frame. What it holds (lib/markets/hub-types.ts): "Popular now" (the most traded coins with a small hourly line), the
 * ready-made baskets with today's move, and the search index of every listed market.
 *
 * Hyperliquid reads, each cached on its own (Redis, else this process's memory), single-flight, and kept as a stale copy
 * that is served when a refresh fails:
 *   metaAndAssetCtxs (main dex)     weight 20   every 10 s   prices, 24 h change, volume
 *   metaAndAssetCtxs (each HIP-3)   weight 20   every 30 s   stocks, indices, gold (PUBLIC_HIP3_DEXES: xyz, io)
 *   perpCategories                  weight 20   every 6 h    Hyperliquid's own category labels
 *   candleSnapshot 1h × 24 per coin weight 20   every 5 min  the POPULAR_COUNT most traded coins (main dex)
 *   candleSnapshot 4h × 42 per coin weight 20   every 30 min the shown baskets' coins (each basket card's 7-day line)
 * Steady state is about 9 calls (~180 weight) a minute, well under Hyperliquid's 1,200 a minute per IP. A shared budget
 * (every instance, through Redis) caps it at HL_CALLS_PER_MIN whatever happens; a refused call serves its stale copy (a
 * candle read with none gives the coin a plain 2-point line until the next rebuild). perpCategories has its own small
 * budget so it never takes a slot. The snapshot itself is rebuilt at most once per 10 s across all instances (rebuild
 * gate), and a request never waits for a rebuild when an older snapshot exists (marketsHub).
 *
 * This budget covers the hub's reads only. Other server code reads Hyperliquid from the same egress IP on its own
 * schedule and is NOT counted here: server/free-start.ts, server/news-assets.ts, server/withdraw-alerts.ts and the Perps
 * movers job (server/movers.ts). One shared server-wide Hyperliquid budget is planned
 * with the F2 worker (markets plan §6.4).
 */

const HL_INFO = 'https://api.hyperliquid.xyz/info';
/** Hard cap on Hyperliquid calls from the hub, all instances together (≈ 720 weight a minute at most). */
const HL_CALLS_PER_MIN = 36;
/** perpCategories: its own budget (it is refreshed every 6 h; this only bounds retries while it fails). */
const HL_CATEGORY_CALLS_PER_HOUR = 6;
/** A request with no snapshot to serve waits at most this long for the first one (then 503). */
const FIRST_BUILD_DEADLINE_MS = 6_000;
const SNAPSHOT_TTL = 10;
/** How long a snapshot is kept to serve when rebuilding fails. */
const SNAPSHOT_STALE = 60 * 60;
/** v3: popular coins + ready-made baskets (the per-mode cards of v2 are gone). */
/** v4 (9 Dec 2026): each basket carries its 7-day line. */
const SNAPSHOT_KEY = 'markets-hub:v4';

/** "Popular now": this many coins, the busiest of the main dex. */
export const POPULAR_COUNT = 6;
/** "Ready-made baskets": this many, the biggest moves today first. */
export const HUB_BASKETS = 4;

/** The Hyperliquid info requests the hub makes. */
export type InfoRequest =
  | { type: 'metaAndAssetCtxs'; dex?: string }
  | { type: 'perpCategories' }
  | { type: 'candleSnapshot'; req: { coin: string; interval: '1h' | '4h'; startTime: number; endTime: number } };
/** Answers one info request (raw JSON). Injected so the build is testable without the network. */
export type FetchInfo = (request: InfoRequest) => Promise<unknown>;

export type HubDeps = {
  fetchInfo: FetchInfo;
  /** Clock (ms), for tests. */
  now?: () => number;
  /** HIP-3 dexes to read (default PUBLIC_HIP3_DEXES). */
  dexes?: readonly string[];
};

/** Six significant digits: enough for a small line, small in the page HTML. */
const sig = (value: number) => Number(value.toPrecision(6));
const round = (value: number, digits: number) => Number(value.toFixed(digits));
/** "xyz:GOLD" → "GOLD". */
const ticker = (coin: string) => (coin.includes(':') ? coin.split(':')[1] : coin);

/* ---------- Hyperliquid data ---------- */

export type HubMarket = {
  name: string; dex: string; markPx: number; prevDayPx: number;
  /** 24 h change in percent; 0 and changeKnown false when Hyperliquid gives no previous-day price. */
  change24h: number; changeKnown: boolean;
  volume24hUsd: number; category: MarketCategory;
};

type RawAsset = { name?: unknown; isDelisted?: unknown };
type RawCtx = { markPx?: unknown; prevDayPx?: unknown; dayNtlVlm?: unknown };

/** One dex's metaAndAssetCtxs → live markets (delisted and unpriced ones dropped), busiest first. */
export function parseMarkets(raw: unknown, dex: string, labels: Map<string, string> = new Map()): HubMarket[] {
  if (!Array.isArray(raw) || raw.length < 2) return [];
  const universe = (raw[0] as { universe?: unknown })?.universe;
  const ctxs = raw[1];
  if (!Array.isArray(universe) || !Array.isArray(ctxs)) return [];
  return (universe as RawAsset[]).flatMap((asset, position): HubMarket[] => {
    const ctx = ctxs[position] as RawCtx | undefined;
    if (!ctx || asset?.isDelisted || typeof asset?.name !== 'string') return [];
    const markPx = Number(ctx.markPx);
    if (!(markPx > 0)) return [];
    const prevDayPx = Number(ctx.prevDayPx) || 0;
    const name = dex && !asset.name.includes(':') ? `${dex}:${asset.name}` : asset.name;
    return [{
      name, dex, markPx, prevDayPx,
      change24h: prevDayPx > 0 ? (markPx / prevDayPx - 1) * 100 : 0,
      changeKnown: prevDayPx > 0,
      volume24hUsd: Number(ctx.dayNtlVlm) || 0,
      category: hyperliquidCategory(dex, name, labels.get(name)),
    }];
  }).sort((a, b) => b.volume24hUsd - a.volume24hUsd);
}

const parseLabels = (raw: unknown) => new Map((Array.isArray(raw) ? raw : [])
  .filter((row): row is [string, string] => Array.isArray(row) && typeof row[0] === 'string' && typeof row[1] === 'string'));

const parseCloses = (raw: unknown) => (Array.isArray(raw) ? raw : [])
  .map((row) => Number((row as { c?: unknown })?.c)).filter((value) => Number.isFinite(value) && value > 0);

/* ---------- Sections ---------- */

const SERIES_POINTS = 24;

/**
 * A coin for "Popular now": up to 24 hourly closes, ending at the live price. With fewer than 2 real closes it is the
 * 2-point line previous day → now, marked `approx`; an unknown 24 h change is marked `changeKnown: false`.
 */
export function hubCoin(market: HubMarket, closes: number[] | null | undefined): HubCoin {
  const real = Boolean(closes && closes.length >= 2);
  const points = real ? closes!.slice(-SERIES_POINTS) : [market.prevDayPx > 0 ? market.prevDayPx : market.markPx, market.markPx];
  points[points.length - 1] = market.markPx;
  return {
    symbol: market.name, price: sig(market.markPx), change24h: round(market.change24h, 2),
    volume24hUsd: Math.round(market.volume24hUsd), points: points.map(sig),
    ...(real ? {} : { approx: true }), ...(market.changeKnown ? {} : { changeKnown: false }),
  };
}

/**
 * The ready-made baskets with today's move (the average 24 h change of their listed coins whose change is known; at
 * least 2 such coins), the biggest moves first (up or down), at most `limit`.
 */
export function hubBaskets(byName: Map<string, HubMarket>, limit = HUB_BASKETS): HubBasket[] {
  const out: HubBasket[] = [];
  for (const bucket of BUCKETS) {
    const legs = bucket.coins.flatMap((coin) => {
      const market = byName.get(coin);
      return market?.changeKnown ? [market] : [];
    });
    if (legs.length < 2) continue;
    out.push({
      id: bucket.id, name: bucket.name, change24h: round(bucketToday(legs), 2),
      coins: legs.map((leg) => ({ symbol: leg.name, change24h: round(leg.change24h, 2) })),
    });
  }
  return out.sort((a, b) => Math.abs(b.change24h) - Math.abs(a.change24h)).slice(0, limit);
}

/* ---------- Build ---------- */

const settle = <T>(promise: Promise<T>) => promise.then((value) => value, () => null);

/**
 * One snapshot. The main dex's markets are required (a failure throws, and the caller serves the last good snapshot);
 * everything else degrades: a HIP-3 dex that fails drops its markets (and baskets lose those coins), missing candles give
 * a 2-point line.
 */
export async function buildHubSnapshot(deps: HubDeps): Promise<HubSnapshot> {
  const now = deps.now ?? Date.now;
  const dexes = deps.dexes ?? HIP3_DEXES;

  const [mainRaw, labelsRaw, ...dexRaws] = await Promise.all([
    deps.fetchInfo({ type: 'metaAndAssetCtxs' }),
    settle(deps.fetchInfo({ type: 'perpCategories' })),
    ...dexes.map((dex) => settle(deps.fetchInfo({ type: 'metaAndAssetCtxs', dex }))),
  ]);
  const labels = parseLabels(labelsRaw);
  const main = parseMarkets(mainRaw, '', labels);
  if (!main.length) throw new Error('No Hyperliquid markets');
  const all = [...main, ...dexes.flatMap((dex, i) => parseMarkets(dexRaws[i], dex, labels))];
  const byName = new Map(all.map((market) => [market.name, market]));

  // Candles only for the coins "Popular now" draws.
  const popular = main.slice(0, POPULAR_COUNT);
  const end = now();
  const candleRaws = await Promise.all(popular.map((market) =>
    settle(deps.fetchInfo({ type: 'candleSnapshot', req: { coin: market.name, interval: '1h', startTime: end - SERIES_POINTS * 3_600_000, endTime: end } }))));

  // Each shown basket's own 7-day line (its card's background, owner 9 Dec 2026): its coins' 4-hour closes, averaged.
  // Missing candles leave a basket without a line (the card falls back to its icon).
  const baskets = hubBaskets(byName);
  const lineCoins = [...new Set(baskets.flatMap((basket) => basket.coins.map((coin) => coin.symbol)))];
  const lineRaws = await Promise.all(lineCoins.map((coin) =>
    settle(deps.fetchInfo({ type: 'candleSnapshot', req: { coin, interval: BASKET_LINE_INTERVAL, startTime: end - BASKET_LINE_DAYS * 86_400_000, endTime: end } }))));
  const closesOf = new Map(lineCoins.map((coin, i) => [coin, lineRaws[i] == null ? [] : parseCloses(lineRaws[i])]));
  for (const basket of baskets) {
    const line = basketLine(basket.coins.map((coin) => closesOf.get(coin.symbol) ?? []));
    if (line) basket.line = line;
  }

  return {
    at: now(),
    popular: popular.map((market, i) => hubCoin(market, candleRaws[i] == null ? null : parseCloses(candleRaws[i]))),
    baskets,
    markets: all.map((market) => ({ symbol: market.name, name: marketLabel(market.name), category: market.category })),
  };
}

/* ---------- Hyperliquid access: budgeted, cached per request ---------- */

async function rawInfo(request: InfoRequest): Promise<unknown> {
  const wait = request.type === 'perpCategories'
    ? await sharedBudget('markets-hub-hl-categories', HL_CATEGORY_CALLS_PER_HOUR, 3600).catch(() => 0)
    : await sharedBudget('markets-hub-hl', HL_CALLS_PER_MIN, 60).catch(() => 0);
  if (wait) throw new Error(`Hyperliquid budget: wait ${wait}s`);
  // Market lists are required (5 s); candles are extras that must not hold a rebuild up (4 s).
  const timeout = request.type === 'candleSnapshot' ? 4_000 : 5_000;
  const response = await fetch(HL_INFO, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request), signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) throw new Error(`Hyperliquid ${response.status}`);
  // Hyperliquid answers null for an unknown dex or coin: kept as [] so the empty answer is cached too.
  return (await response.json()) ?? [];
}

/** Cache key, freshness and stale lifetime (seconds) of one request. */
export function infoCachePlan(request: InfoRequest): { key: string; ttl: number; stale: number } {
  switch (request.type) {
    case 'metaAndAssetCtxs':
      return request.dex
        ? { key: `markets-hub:hl:v1:ctx:${request.dex}`, ttl: 30, stale: 10 * 60 }
        : { key: 'markets-hub:hl:v1:ctx:main', ttl: 10, stale: 10 * 60 };
    case 'perpCategories':
      return { key: 'markets-hub:hl:v1:categories', ttl: 6 * 3600, stale: 7 * 86_400 };
    case 'candleSnapshot':
      // 4-hour candles (basket lines) move slowly: 30 minutes.
      return { key: `markets-hub:hl:v1:candles:${request.req.coin}:${request.req.interval}`, ttl: request.req.interval === '4h' ? 30 * 60 : 5 * 60, stale: 6 * 3600 };
  }
}

/** The production fetcher: each request cached on its own (single-flight, stale copy on failure) and budgeted. */
export const hubFetchInfo: FetchInfo = (request) => {
  const plan = infoCachePlan(request);
  return cached(plan.key, plan.ttl, () => rawInfo(request), { staleSeconds: plan.stale });
};

/* ---------- The snapshot, cached ---------- */

/** One cache entry (every instance shares it; a new snapshot shape gets a new key). */
export const hubCacheKey = () => SNAPSHOT_KEY;

export type MarketsHubOptions = {
  fetchInfo?: FetchInfo;
  /** Seconds to wait before another rebuild may start (0 = go). Default: one rebuild per 10 s across all instances. */
  gate?: () => Promise<number>;
  /** Rebuild now and wait for it (within the deadline) even when a copy exists; a failure still serves the last good one. */
  refresh?: boolean;
  /** Cache key override (tests). */
  key?: string;
  now?: () => number;
  /** Longest wait when there is nothing to serve yet (ms). */
  deadlineMs?: number;
};

const rebuildGate = () => sharedBudget('markets-hub-rebuild', 1, SNAPSHOT_TTL).catch(() => 0);

/** One rebuild (single-flight per key in this process, gated across instances); a failure serves the last good copy. */
function rebuild(key: string, options: MarketsHubOptions): Promise<HubSnapshot> {
  const gate = options.gate ?? rebuildGate;
  return cached(key, SNAPSHOT_TTL, async () => {
    const wait = await gate();
    if (wait) throw new Error(`Hub rebuild busy: wait ${wait}s`);
    return buildHubSnapshot({ fetchInfo: options.fetchInfo ?? hubFetchInfo, now: options.now });
  }, { staleSeconds: SNAPSHOT_STALE, refresh: true });
}

function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Hub snapshot deadline')), ms);
    (timer as { unref?: () => void }).unref?.();
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

/**
 * The snapshot for the API, never waiting on a whole rebuild when there is something to serve:
 *  - a fresh copy (≤ 10 s old) is served as is;
 *  - else the last good copy (up to an hour old) is served at once and one rebuild starts in the background;
 *  - with nothing at all (first visitor after a cold start), it waits for the first rebuild at most `deadlineMs`
 *    (6 s; the rebuild carries on for the next visitor) and then throws (the route answers 503).
 */
export async function marketsHub(options: MarketsHubOptions = {}): Promise<HubSnapshot> {
  const key = options.key ?? hubCacheKey();
  const deadline = options.deadlineMs ?? FIRST_BUILD_DEADLINE_MS;
  if (!options.refresh) {
    const fresh = await cacheGet<HubSnapshot>(key).catch(() => null);
    if (fresh?.at) return fresh;
    const stale = await cacheGet<HubSnapshot>(`stale:${key}`).catch(() => null);
    if (stale?.at) {
      void rebuild(key, options).catch(() => undefined);
      return stale;
    }
  }
  const pending = rebuild(key, options);
  pending.catch(() => undefined);
  return withDeadline(pending, deadline);
}

/**
 * The snapshot for a page's HTML: cache reads only (fresh, else the last good copy), so a page never waits on
 * Hyperliquid. When no fresh copy exists it starts one rebuild in the background for the next visitor. Null when
 * nothing is cached yet. Embed it as:
 *   <script is:inline type="application/json" id={HUB_SCRIPT_ID} set:html={scriptJson(snapshot)} />   (id "arcto-markets-hub")
 */
export async function marketsHubForPage(options: { warm?: boolean } = {}): Promise<HubSnapshot | null> {
  const key = hubCacheKey();
  const fresh = await cacheGet<HubSnapshot>(key).catch(() => null);
  if (fresh?.at) return fresh;
  if (options.warm !== false) void rebuild(key, {}).catch(() => undefined);
  const stale = await cacheGet<HubSnapshot>(`stale:${key}`).catch(() => null);
  return stale?.at ? stale : null;
}

export { HUB_SCRIPT_ID } from '../lib/markets/hub-types';
