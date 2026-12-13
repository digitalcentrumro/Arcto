import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HubSnapshot } from '../src/lib/markets/hub-types';
import { parseSnapshot } from '../src/lib/markets/hub-ui';
import {
  buildHubSnapshot, HUB_BASKETS, hubBaskets, hubCacheKey, infoCachePlan, marketsHub, marketsHubForPage, parseMarkets, POPULAR_COUNT,
  type FetchInfo, type InfoRequest,
} from '../src/server/markets-hub';

/* ---------- A fake Hyperliquid ---------- */

type Row = [name: string, markPx: number, prevDayPx: number, volume: number, funding?: number, delisted?: boolean];
const metaAndCtxs = (rows: Row[]) => [
  { universe: rows.map(([name, , , , , delisted]) => ({ name, szDecimals: 2, maxLeverage: 20, ...(delisted ? { isDelisted: true } : {}) })) },
  rows.map(([, markPx, prevDayPx, volume, funding = 0.0000125]) => ({ markPx: String(markPx), prevDayPx: String(prevDayPx), dayNtlVlm: String(volume), funding: String(funding), openInterest: '1' })),
];

const MAIN: Row[] = [
  ['BTC', 97_120.4, 96_000, 5e9, 0.00001], ['ETH', 3_412.55, 3_500, 3e9, 0.00002], ['SOL', 182.34, 175, 1e9, 0.00005],
  ['XRP', 2.1, 2.0, 5e8], ['BNB', 690, 680, 3e8], ['DOGE', 0.4, 0.38, 2e8], ['kPEPE', 0.0123456, 0.012, 1e8],
  ['TAO', 500, 400, 9e7, 0.0003], ['VVV', 10, 8, 2e5], ['WLD', 2, 1.6, 8e7], ['FET', 1.5, 1.2, 7e7], ['VIRTUAL', 2, 1.6, 6e7],
  ['OLD', 1, 1, 1e9, 0, true],
];
const XYZ: Row[] = [['xyz:GOLD', 4_120.5, 4_100, 2e8], ['xyz:SP500', 6_812, 6_790, 3e8], ['xyz:NVDA', 190, 185, 1e8]];

function fakeHl(overrides: Partial<Record<InfoRequest['type'] | 'xyz' | 'io', () => unknown>> = {}) {
  const calls: InfoRequest[] = [];
  const fetchInfo: FetchInfo = async (request) => {
    calls.push(request);
    switch (request.type) {
      case 'metaAndAssetCtxs': {
        const dex = request.dex ?? '';
        if (dex && overrides[dex as 'xyz']) return overrides[dex as 'xyz']!();
        if (!dex && overrides.metaAndAssetCtxs) return overrides.metaAndAssetCtxs();
        return dex === 'xyz' ? metaAndCtxs(XYZ) : dex ? null : metaAndCtxs(MAIN);
      }
      case 'perpCategories':
        return overrides.perpCategories ? overrides.perpCategories() : [['xyz:GOLD', 'commodities'], ['xyz:SP500', 'indices'], ['xyz:NVDA', 'stocks']];
      case 'candleSnapshot':
        if (overrides.candleSnapshot) return overrides.candleSnapshot();
        return Array.from({ length: 25 }, (_, i) => ({ t: i, o: '1', h: '1', l: '1', c: String(100 + i), v: '1' }));
    }
  };
  return { fetchInfo, calls };
}

const NOW = 1_765_000_000_000;
const deps = (fetchInfo: FetchInfo) => ({ fetchInfo, now: () => NOW, dexes: ['xyz', 'io'] });

describe('parseMarkets', () => {
  it('drops delisted and unpriced markets, prefixes HIP-3 names, sorts by volume, uses Hyperliquid categories', () => {
    const main = parseMarkets(metaAndCtxs(MAIN), '');
    expect(main.map((m) => m.name)).not.toContain('OLD');
    expect(main[0].name).toBe('BTC');
    expect(main[0].change24h).toBeCloseTo((97_120.4 / 96_000 - 1) * 100, 6);
    const xyz = parseMarkets(metaAndCtxs([['GOLD', 4_120, 4_100, 1e8]]), 'xyz', new Map([['xyz:GOLD', 'commodities']]));
    expect(xyz[0]).toMatchObject({ name: 'xyz:GOLD', dex: 'xyz', category: 'metals' });
    expect(parseMarkets(null, '')).toEqual([]);
    expect(parseMarkets([{ universe: 'x' }, []], '')).toEqual([]);
  });
});

describe('buildHubSnapshot', () => {
  it('Popular now: the most traded coins of the main dex, busiest first, each with 24 hourly closes ending at the price', async () => {
    const { fetchInfo, calls } = fakeHl();
    const snapshot = await buildHubSnapshot(deps(fetchInfo));
    expect(snapshot.at).toBe(NOW);
    expect(snapshot.popular.map((c) => c.symbol)).toEqual(['BTC', 'ETH', 'SOL', 'XRP', 'BNB', 'DOGE']);
    expect(snapshot.popular).toHaveLength(POPULAR_COUNT);
    const btc = snapshot.popular[0];
    expect(btc).toMatchObject({ price: 97_120.4, volume24hUsd: 5e9 });
    expect(btc.change24h).toBeCloseTo((97_120.4 / 96_000 - 1) * 100, 2);
    expect(btc.points).toHaveLength(24);
    expect(btc.points.at(-1)).toBe(97_120.4);
    expect(btc).not.toHaveProperty('approx');
    expect(btc).not.toHaveProperty('changeKnown');
    // Hourly candles only for the coins Popular now draws; 4-hour ones only for the shown baskets' coins (their lines,
    // owner 9 Dec 2026), each coin read once; no other reads.
    const candles = calls.filter((c) => c.type === 'candleSnapshot') as Array<{ req: { coin: string; interval: string } }>;
    expect(candles.filter((c) => c.req.interval === '1h').map((c) => c.req.coin)).toEqual(['BTC', 'ETH', 'SOL', 'XRP', 'BNB', 'DOGE']);
    const lineCoins = candles.filter((c) => c.req.interval === '4h').map((c) => c.req.coin);
    expect(new Set(lineCoins)).toEqual(new Set(snapshot.baskets.flatMap((basket) => basket.coins.map((coin) => coin.symbol))));
    expect(lineCoins).toHaveLength(new Set(lineCoins).size);
    expect(candles.every((c) => c.req.interval === '1h' || c.req.interval === '4h')).toBe(true);
    for (const basket of snapshot.baskets) expect(basket.line?.length, basket.name).toBeGreaterThan(1);
    expect(new Set(calls.map((c) => c.type))).toEqual(new Set(['metaAndAssetCtxs', 'perpCategories', 'candleSnapshot']));
  });

  it('Ready-made baskets: today’s move of each basket, the biggest moves first', async () => {
    const snapshot = await buildHubSnapshot(deps(fakeHl().fetchInfo));
    expect(snapshot.baskets.length).toBeGreaterThan(0);
    expect(snapshot.baskets.length).toBeLessThanOrEqual(HUB_BASKETS);
    // AI (TAO, VVV, WLD, FET, VIRTUAL) is up 25% on average: the biggest move today.
    expect(snapshot.baskets[0]).toMatchObject({ id: 'ai', name: 'AI', change24h: 25 });
    expect(snapshot.baskets[0].coins.map((c) => c.symbol)).toEqual(['TAO', 'VVV', 'WLD', 'FET', 'VIRTUAL']);
    const moves = snapshot.baskets.map((b) => Math.abs(b.change24h));
    expect(moves).toEqual([...moves].sort((x, y) => y - x));
    // HIP-3 coins count (Metals: gold).
    const byName = new Map([...parseMarkets(metaAndCtxs(MAIN), ''), ...parseMarkets(metaAndCtxs(XYZ), 'xyz')].map((m) => [m.name, m]));
    expect(hubBaskets(byName, 99).every((b) => b.coins.length >= 2)).toBe(true);
  });

  it('search index: every live market with its display name and category', async () => {
    const snapshot = await buildHubSnapshot(deps(fakeHl().fetchInfo));
    expect(snapshot.markets).toHaveLength(MAIN.length - 1 + XYZ.length);
    expect(snapshot.markets).toContainEqual({ symbol: 'BTC', name: 'BTC', category: 'crypto' });
    expect(snapshot.markets).toContainEqual({ symbol: 'xyz:GOLD', name: 'GOLD', category: 'metals' });
    expect(snapshot.markets).toContainEqual({ symbol: 'xyz:SP500', name: 'SP500', category: 'indices' });
  });

  it('degrades: no HIP-3 data → no HIP-3 markets; no candles → plain 2-point lines', async () => {
    const { fetchInfo } = fakeHl({
      xyz: () => { throw new Error('down'); },
      candleSnapshot: () => { throw new Error('429'); },
      perpCategories: () => { throw new Error('down'); },
    });
    const snapshot = await buildHubSnapshot(deps(fetchInfo));
    expect(snapshot.popular[0]).toMatchObject({ symbol: 'BTC', points: [96_000, 97_120.4], approx: true });
    expect(snapshot.markets.some((m) => m.symbol.startsWith('xyz:'))).toBe(false);
    expect(snapshot.baskets.length).toBeGreaterThan(0);
  });

  it('unknown 24 h change (no previous-day price): flagged on the coin, left out of baskets', async () => {
    const rows = MAIN.map((row): Row => (row[0] === 'BTC' || row[0] === 'TAO' ? [row[0], row[1], 0, row[3], row[4]] : row));
    const snapshot = await buildHubSnapshot(deps(fakeHl({ metaAndAssetCtxs: () => metaAndCtxs(rows), candleSnapshot: () => [] }).fetchInfo));
    expect(snapshot.popular[0]).toMatchObject({ symbol: 'BTC', changeKnown: false, approx: true, points: [97_120.4, 97_120.4] });
    expect(snapshot.popular[1]).not.toHaveProperty('changeKnown');
    const ai = snapshot.baskets.find((b) => b.id === 'ai')!;
    expect(ai.coins.map((c) => c.symbol)).toEqual(['VVV', 'WLD', 'FET', 'VIRTUAL']);
  });

  it('the snapshot survives the client’s own check unchanged', async () => {
    const snapshot = await buildHubSnapshot(deps(fakeHl().fetchInfo));
    expect(parseSnapshot(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot);
  });

  it('throws when the main markets cannot be read', async () => {
    await expect(buildHubSnapshot(deps(fakeHl({ metaAndAssetCtxs: () => { throw new Error('down'); } }).fetchInfo))).rejects.toThrow();
    await expect(buildHubSnapshot(deps(fakeHl({ metaAndAssetCtxs: () => [{ universe: [] }, []] }).fetchInfo))).rejects.toThrow();
  });
});

describe('caching', () => {
  it('caches each Hyperliquid read on its own schedule', () => {
    expect(infoCachePlan({ type: 'metaAndAssetCtxs' }).ttl).toBe(10);
    expect(infoCachePlan({ type: 'metaAndAssetCtxs', dex: 'xyz' })).toMatchObject({ key: 'markets-hub:hl:v1:ctx:xyz', ttl: 30 });
    const candles = infoCachePlan({ type: 'candleSnapshot', req: { coin: 'BTC', interval: '1h', startTime: 1, endTime: 2 } });
    expect(candles).toMatchObject({ key: 'markets-hub:hl:v1:candles:BTC:1h', ttl: 300 });
    expect(hubCacheKey()).toBe('markets-hub:v4');
  });

  it('one rebuild for many readers; a failed rebuild serves the last good snapshot', async () => {
    const key = `test-hub:${Math.random()}`;
    const good = fakeHl();
    const [a, b] = await Promise.all([
      marketsHub({ key, fetchInfo: good.fetchInfo, gate: async () => 0, now: () => NOW }),
      marketsHub({ key, fetchInfo: good.fetchInfo, gate: async () => 0, now: () => NOW }),
    ]);
    expect(a).toEqual(b);
    expect(good.calls.filter((c) => c.type === 'metaAndAssetCtxs' && !c.dex)).toHaveLength(1);

    const broken = fakeHl({ metaAndAssetCtxs: () => { throw new Error('down'); } });
    const again = await marketsHub({ key, fetchInfo: broken.fetchInfo, gate: async () => 0, refresh: true, now: () => NOW + 60_000 });
    expect(again).toEqual(a);
    expect(broken.calls.length).toBeGreaterThan(0);

    // A refused rebuild (another instance is building) also serves the last good copy, without calling Hyperliquid.
    const idle = fakeHl();
    expect(await marketsHub({ key, fetchInfo: idle.fetchInfo, gate: async () => 5, refresh: true })).toEqual(a);
    expect(idle.calls).toHaveLength(0);
  });

  it('serves the last good snapshot at once and rebuilds in the background', async () => {
    const key = `test-hub:${Math.random()}`;
    const first = await marketsHub({ key, fetchInfo: fakeHl().fetchInfo, gate: async () => 0, now: () => NOW });
    // Let the fresh copy lapse but keep the stale one.
    const { cacheGet, cacheSet } = await import('../src/server/redis');
    await cacheSet(key, null, 1);
    expect(await cacheGet(`stale:${key}`)).toEqual(first);
    const slow: FetchInfo = (request) => new Promise((resolve) => setTimeout(() => resolve(fakeHl().fetchInfo(request)), 300));
    const started = Date.now();
    const served = await marketsHub({ key, fetchInfo: slow, gate: async () => 0, now: () => NOW + 30_000 });
    expect(served).toEqual(first);
    expect(Date.now() - started).toBeLessThan(250);
    await vi.waitFor(async () => expect((await cacheGet<HubSnapshot>(key))?.at).toBe(NOW + 30_000));
  });

  it('with nothing to serve, waits at most the deadline', async () => {
    const hang: FetchInfo = () => new Promise(() => undefined);
    const started = Date.now();
    await expect(marketsHub({ key: `test-hub:${Math.random()}`, fetchInfo: hang, gate: async () => 0, deadlineMs: 200 })).rejects.toThrow(/deadline/);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('throws when the rebuild fails and nothing was ever built', async () => {
    const broken = fakeHl({ metaAndAssetCtxs: () => { throw new Error('down'); } });
    await expect(marketsHub({ key: `test-hub:${Math.random()}`, fetchInfo: broken.fetchInfo, gate: async () => 0 })).rejects.toThrow();
  });

  it('page embed: null until something is cached; the cached copy after', async () => {
    const { cacheSet } = await import('../src/server/redis');
    await cacheSet(hubCacheKey(), null, 1);
    await cacheSet(`stale:${hubCacheKey()}`, null, 1);
    expect(await marketsHubForPage({ warm: false })).toBeNull();
    const built = await marketsHub({ fetchInfo: fakeHl().fetchInfo, gate: async () => 0, now: () => NOW, refresh: true });
    expect(await marketsHubForPage({ warm: false })).toEqual(built);
  });
});

describe('GET /api/markets/hub', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
  const call = async () => {
    const { GET } = await import('../src/pages/api/markets/hub');
    const request = new Request('http://localhost/api/markets/hub', { headers: { 'x-real-ip': '203.0.113.7' } });
    return GET({ request, clientAddress: '203.0.113.7' } as unknown as Parameters<typeof GET>[0]) as Promise<Response>;
  };

  it('always answers 200 with the hub’s sections (no hub switch), short public caching', async () => {
    // Old switch values set anywhere change nothing.
    vi.stubEnv('PUBLIC_MARKETS_HUB', 'false');
    vi.stubEnv('PUBLIC_MODE_RIVALS', 'false');
    const { cacheSet } = await import('../src/server/redis');
    await cacheSet(hubCacheKey(), null, 1);
    const hl = fakeHl();
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => Response.json(await hl.fetchInfo(JSON.parse(init.body) as InfoRequest))));
    const response = await call();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('public, max-age=10, stale-while-revalidate=30');
    const body = await response.json() as HubSnapshot;
    expect(body.popular.map((c) => c.symbol)).toEqual(['BTC', 'ETH', 'SOL', 'XRP', 'BNB', 'DOGE']);
    expect(body.baskets.length).toBeGreaterThan(0);
    expect(body.markets.length).toBeGreaterThan(0);
  });
});
