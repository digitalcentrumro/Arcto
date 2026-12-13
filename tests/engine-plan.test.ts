import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * F3 engine · plan maths, and the Packs regression: the same bucket through today's Perps code (lib/hyperliquid.ts
 * setLeverage → placeOrder → setPositionTpsl, as components/perps-app/buckets/use-buckets.ts calls them) and through
 * the engine must send the same Hyperliquid actions (same legs, sizes, prices, leverage, TP/SL, builder fee); the
 * engine only adds its cloid. Both paths go through one mocked @nktkas/hyperliquid: nothing reaches the network.
 */

const h = vi.hoisted(() => {
  process.env.PUBLIC_HL_BUILDER_ADDRESS = `0x${'b1'.repeat(20)}`;
  return { calls: [] as Array<[string, Record<string, unknown>]>, fillPx: new Map<number, number>() };
});

vi.mock('@nktkas/hyperliquid', () => {
  type Order = { a: number; s: string; t: { limit?: unknown; trigger?: unknown } };
  class ExchangeClient {
    // Like the SDK: the config (with its transport and isTestnet) is kept as config_.
    config_: unknown;
    constructor(config: unknown) { this.config_ = config; }
    async order(params: { orders: Order[] }) {
      h.calls.push(['order', params as never]);
      return {
        status: 'ok',
        response: { type: 'order', data: { statuses: params.orders.map((order) => (order.t.trigger ? 'waitingForTrigger' : { filled: { totalSz: order.s, avgPx: String(h.fillPx.get(order.a) ?? 1), oid: 1 } })) } },
      };
    }
    async updateLeverage(params: Record<string, unknown>) { h.calls.push(['updateLeverage', params]); return { status: 'ok', response: { type: 'default' } }; }
    async cancel(params: Record<string, unknown>) { h.calls.push(['cancel', params]); return { status: 'ok', response: { type: 'cancel', data: { statuses: ['success'] } } }; }
    async cancelByCloid(params: Record<string, unknown>) { h.calls.push(['cancelByCloid', params]); return { status: 'ok', response: { type: 'cancel', data: { statuses: ['success'] } } }; }
  }
  class InfoClient {
    async maxBuilderFee() { return 50; }
    async extraAgents() { return []; }
    async perpDexs() { return [null, { name: 'xyz' }]; }
    async userAbstraction() { return 'unifiedAccount'; }
  }
  class HttpTransport { async request() { return null; } }
  class SubscriptionClient {}
  class WebSocketTransport {}
  return { ExchangeClient, InfoClient, HttpTransport, SubscriptionClient, WebSocketTransport };
});

import * as today from '../src/lib/hyperliquid';
import type { Market } from '../src/lib/hyperliquid';
import { legTargets, planBucket, type LegMarket } from '../src/lib/perps-app/buckets';
import { ExchangeClient } from '@nktkas/hyperliquid';
import { engineBuilder, executePlan, sdkExchange } from '../src/lib/markets/engine/execute';
import { callPlan, clampLeverage, closePlan, packsPlanFromBucket, prepareLeg, splitMargin, triggerFromEntry, validatePlan, type EngineMarket } from '../src/lib/markets/engine/plan';
import { parseCloid } from '../src/lib/markets/engine/tags';
import type { EngineDeps, OrderPlan } from '../src/lib/markets/engine/types';

const USER = '0x00000000000000000000000000000000000000aa' as const;
const AGENT_KEY = `0x${'11'.repeat(32)}`;

beforeAll(() => {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => (key.startsWith('arcto:hl-agent:') ? AGENT_KEY : null),
    setItem: () => undefined, removeItem: () => undefined,
  });
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
});
afterAll(() => { vi.unstubAllGlobals(); });

/** A market in both shapes: today's Market and the engine's EngineMarket. */
function market(name: string, index: number, markPx: number, szDecimals: number, maxLeverage: number): Market & EngineMarket {
  const dex = name.includes(':') ? name.split(':')[0] : '';
  return { coin: name, asset: index, index, dex, name, szDecimals, maxLeverage, markPx, prevDayPx: markPx, change24h: 0, funding: 0, openInterestUsd: 0, volume24hUsd: 0 };
}

const MAJORS = [
  market('BTC', 0, 97_123.4, 5, 40),
  market('ETH', 1, 3_456.78, 4, 25),
  market('SOL', 5, 187.654, 2, 20),
  market('XRP', 25, 2.34567, 0, 20),
  market('BNB', 7, 712.31, 3, 10),
];
const METALS = [
  market('xyz:GOLD', 110_003, 2_654.3, 4, 20),
  market('xyz:SILVER', 110_004, 31.234, 2, 10),
  market('xyz:PLATINUM', 110_007, 987.65, 3, 10),
];

/** Today's bucket flow (use-buckets.ts openBucket, minus React): leverage for every coin, market orders, then TP/SL. */
async function todayOpenBucket(markets: Market[], plan: ReturnType<typeof planBucket>) {
  const byName = new Map(markets.map((m) => [m.name, m]));
  for (const leg of plan.legs) await today.setLeverage(USER, byName.get(leg.coin)!, leg.leverage, false);
  const filled: Array<{ market: Market; leverage: number; stopPct: number; px: number; size: number }> = [];
  for (const leg of plan.legs) {
    const m = byName.get(leg.coin)!;
    const result = await today.placeOrder(USER, m, { isBuy: plan.isLong, sizeUsd: leg.notional, type: 'market' });
    const fill = (result as { response: { data: { statuses: Array<{ filled: { totalSz: string; avgPx: string } }> } } }).response.data.statuses[0].filled;
    const size = Math.abs(Number(fill.totalSz) || leg.size);
    filled.push({ market: m, leverage: leg.leverage, stopPct: leg.stopPct, px: Number(fill.avgPx) || m.markPx, size: plan.isLong ? size : -size });
  }
  for (const leg of filled) {
    const { goalPx, floorPx } = legTargets(leg.px, plan.isLong, leg.leverage, plan.targetPct, leg.stopPct);
    if (!goalPx && !floorPx) continue;
    await today.setPositionTpsl(USER, leg.market, leg.size, { tpPx: goalPx, slPx: floorPx });
  }
}

function engineDeps(markets: EngineMarket[], extra: Partial<EngineDeps> = {}): EngineDeps {
  return {
    address: USER, network: 'testnet',
    exchange: sdkExchange(new ExchangeClient({ transport: { isTestnet: true } } as never) as never),
    info: Object.assign(async (body: Record<string, unknown>) => (body.type === 'clearinghouseState' ? { assetPositions: [] } : []), { isTestnet: true }) as EngineDeps['info'],
    markets: async () => new Map(markets.map((m) => [m.coin, m])),
    positions: async () => [],
    claim: async () => ({ refused: [] }),
    release: async () => undefined,
    ...extra,
  };
}

const stripCloids = (calls: Array<[string, Record<string, unknown>]>) => calls.map(([method, params]) => {
  if (method !== 'order') return [method, params];
  const orders = (params.orders as Array<Record<string, unknown>>).map(({ c: _c, ...order }) => order);
  return [method, { ...params, orders }];
});

async function compare(markets: Array<Market & EngineMarket>, input: Parameters<typeof planBucket>[0], extra: Partial<EngineDeps> = {}) {
  // Fills land a little off the mark, so TP/SL re-pricing from the fill is exercised too.
  for (const m of markets) h.fillPx.set(m.index, Number((m.markPx * (input.isLong ? 1.0007 : 0.9993)).toPrecision(6)));
  const bucket = planBucket(input);
  h.calls.length = 0;
  await todayOpenBucket(markets, bucket);
  const todays = stripCloids(h.calls.splice(0));
  const result = await executePlan(packsPlanFromBucket(bucket, { groupId: 'pack-test' }), engineDeps(markets, extra));
  const engines = h.calls.splice(0);
  // Phase 1 (shares, decision 5): the engine's TP/SL are sized, tagged triggers with grouping 'na' (a 'positionTpsl'
  // acts on the whole trade, other shares included). Everything else in them is today's: sizes, prices, builder fee.
  const triggerActions = engines.filter(([method, params]) => method === 'order' && (params.orders as Array<{ t: { trigger?: unknown } }>).every((order) => order.t.trigger));
  expect(triggerActions.every(([, params]) => params.grouping === 'na')).toBe(true);
  const asToday = engines.map(([method, params]) => (triggerActions.some(([, p]) => p === params) ? [method, { ...params, grouping: 'positionTpsl' }] : [method, params]) as [string, Record<string, unknown>]);
  expect(stripCloids(asToday)).toEqual(todays);
  // Every engine order is tagged Packs, one group, the leg's own index.
  const tags = engines.filter(([method]) => method === 'order').flatMap(([, params]) => (params.orders as Array<{ c: string }>).map((order) => parseCloid(order.c)));
  expect(tags.every((tag) => tag?.mode === 'packs' && tag.groupId === result.groupId)).toBe(true);
  return { bucket, result, todays };
}

describe('engine · Packs regression vs today’s Buckets', () => {
  it('Majors, Up, Steady, target and stop: same leverage calls, orders and TP/SL', async () => {
    const { result, todays } = await compare(MAJORS, { legs: MAJORS as LegMarket[], isLong: true, stake: 100, pace: 'steady', targetPct: 25, stopPct: 20 });
    expect(todays.filter(([m]) => m === 'updateLeverage')).toHaveLength(5);
    expect(result.legs.filter((leg) => leg.status === 'filled')).toHaveLength(5);
    expect(result.legs.filter((leg) => leg.status === 'placed')).toHaveLength(10);
  });

  it('Down, Bold with a stop past the end point (clamped per coin)', async () => {
    const { bucket } = await compare(MAJORS, { legs: MAJORS as LegMarket[], isLong: false, stake: 260, pace: 'bold', targetPct: 50, stopPct: 95 });
    expect(bucket.floorClamped).toBe(true);
  });

  it('a chosen leverage (Pace → More), no target or stop: orders only', async () => {
    const { todays } = await compare(MAJORS.slice(0, 3), { legs: MAJORS.slice(0, 3) as LegMarket[], isLong: true, stake: 75, pace: 'easy', leverage: 15, targetPct: 0, stopPct: 0 });
    expect(todays.filter(([m]) => m === 'order')).toHaveLength(3);
    expect(todays.filter(([m]) => m === 'updateLeverage').map(([, p]) => (p as { leverage: number }).leverage)).toEqual([15, 15, 15]);
  });

  it('HIP-3 metals with target only, and an odd stake that doesn’t split evenly', async () => {
    await compare(METALS, { legs: METALS as LegMarket[], isLong: true, stake: 100.01, pace: 'easy', targetPct: 10, stopPct: 0 });
  });

  it('with our builder fee on and part of the free start left: same fee on each leg', async () => {
    // Today's module: approval read (maxBuilderFee 50 → active) and $150 of free start left.
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).startsWith('/api/free-start')
      ? { ok: true, json: async () => ({ perpsLeftUsd: 150 }) }
      : { ok: false, json: async () => ({}) })));
    await today.approvalStatus(USER);
    await today.refreshFreePerps(USER);
    expect(today.freePerpsLeft()).toBe(150);
    // Engine side: the same $150, lowered only by what FILLED (S5: onFill), never before an order is answered.
    let left = 150;
    const spent: number[] = [];
    const { todays } = await compare(MAJORS, { legs: MAJORS as LegMarket[], isLong: true, stake: 200, pace: 'steady', targetPct: 25, stopPct: 10 }, {
      builder: engineBuilder({ approvedTenths: 50, freeLeftUsd: () => left }),
      onFill: (fill) => { spent.push(fill.usd); if (fill.opening) left = Math.max(0, left - fill.usd); },
    });
    expect(spent).toHaveLength(5);
    // $200 at 5× = $200 a coin: the first coin is $50 over the free $150, the rest pay the full rate; TP/SL pay it too.
    const fees = todays.filter(([m]) => m === 'order').map(([, p]) => (p as { builder?: { f: number } }).builder?.f ?? 0);
    expect(fees[0]).toBeGreaterThan(0);
    expect(fees[0]).toBeLessThan(fees[1]);
    expect(new Set(fees.slice(1)).size).toBe(1);
  });
});

describe('engine · plan maths', () => {
  const BTC = MAJORS[0];
  const min = { minOrderUsd: 10 };

  it('splits money by weight, rounded down to the cent', () => {
    expect(splitMargin(100, 3)).toEqual([33.33, 33.33, 33.33]);
    expect(splitMargin(100, [2, 1, 1])).toEqual([50, 25, 25]);
    expect(splitMargin(10, [1, 0, 1])).toEqual([5, 0, 5]);
    expect(splitMargin(0, 2)).toEqual([0, 0]);
    expect(splitMargin(99.99, [1, 1]).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(99.99);
  });

  it('keeps leverage whole and inside the market', () => {
    expect(clampLeverage(5, 40)).toBe(5);
    expect(clampLeverage(50, 40)).toBe(40);
    expect(clampLeverage(0, 40)).toBe(1);
    // Rounded down: never more risk than asked.
    expect(clampLeverage(2.6, 3)).toBe(2);
  });

  it('sizes a market leg from margin × leverage ÷ price, IOC at 1% slippage', () => {
    const prepared = prepareLeg({ coin: 'BTC', side: 'up', marginUsd: 20, leverage: 5, order: { type: 'market' } }, BTC, min);
    expect(prepared).toMatchObject({ ok: true, isBuy: true, opening: true, leverage: 5 });
    if (!prepared.ok) return;
    expect(prepared.wire).toEqual({ b: true, p: today.roundPrice(BTC.markPx * 1.01, 5), s: today.roundSize(100 / BTC.markPx, 5), r: false, t: { limit: { tif: 'Ioc' } } });
    const down = prepareLeg({ coin: 'BTC', side: 'down', marginUsd: 20, leverage: 5, order: { type: 'market', slippageBps: 50 } }, BTC, min);
    expect(down.ok && down.wire.p).toBe(today.roundPrice(BTC.markPx * 0.995, 5));
  });

  it('S4 · checks the $10 minimum at the order’s own price: the limit price, or a sell’s slippage-bounded price', () => {
    const ETH = MAJORS[1];
    // 0.0031 ETH is $10.72 at the mark but $9.92 at a 3,200 limit: refused.
    expect(prepareLeg({ coin: 'ETH', side: 'up', size: 0.0031, leverage: 2, order: { type: 'limit', price: 3_200 } }, ETH, min)).toMatchObject({ ok: false, reason: 'below-minimum' });
    expect(prepareLeg({ coin: 'ETH', side: 'up', size: 0.0032, leverage: 2, order: { type: 'limit', price: 3_200 } }, ETH, min)).toMatchObject({ ok: true });
    // A market sell worth $10.03 at the mark is under $10 at mark − 1%.
    const coins = Number(today.roundSize(10.03 / ETH.markPx, 4)) + 0.0001;
    const at = (bps: number) => prepareLeg({ coin: 'ETH', side: 'down', size: coins, leverage: 2, order: { type: 'market', slippageBps: bps } }, ETH, min);
    expect(coins * ETH.markPx).toBeGreaterThan(10);
    expect(at(500)).toMatchObject({ ok: false, reason: 'below-minimum' });
  });

  it('skips legs under the minimum, but never a close', () => {
    expect(prepareLeg({ coin: 'BTC', side: 'up', marginUsd: 1.5, leverage: 5, order: { type: 'market' } }, BTC, min)).toMatchObject({ ok: false, reason: 'below-minimum' });
    expect(prepareLeg({ coin: 'BTC', side: 'down', size: 0.00005, reduceOnly: true, order: { type: 'market' } }, BTC, min)).toMatchObject({ ok: true });
  });

  it('rests a ladder step at its price (GTC; ALO when post-only), sized at that price', () => {
    const step = prepareLeg({ coin: 'ETH', side: 'up', marginUsd: 50, leverage: 2, order: { type: 'limit', price: 3_200 } }, MAJORS[1], min);
    expect(step.ok && step.wire).toEqual({ b: true, p: '3200', s: today.roundSize(100 / 3_200, 4), r: false, t: { limit: { tif: 'Gtc' } } });
    const alo = prepareLeg({ coin: 'ETH', side: 'up', size: 0.05, leverage: 2, order: { type: 'limit', price: 3_200, postOnly: true } }, MAJORS[1], min);
    expect(alo.ok && alo.wire.t).toEqual({ limit: { tif: 'Alo' } });
    const bank = prepareLeg({ coin: 'ETH', side: 'down', size: 0.0123, reduceOnly: true, order: { type: 'limit', price: 3_900 } }, MAJORS[1], { ...min, positionSize: 0.05 });
    expect(bank.ok && bank.wire).toMatchObject({ b: false, r: true, s: '0.0123', t: { limit: { tif: 'Gtc' } } });
  });

  it('closes the whole position when a reduce-only market leg has no size', () => {
    const close = prepareLeg({ coin: 'SOL', side: 'up', reduceOnly: true, order: { type: 'market', slippageBps: 200 } }, MAJORS[2], { ...min, positionSize: -3.217 });
    expect(close.ok && close.wire).toMatchObject({ b: true, r: true, s: '3.21', p: today.roundPrice(MAJORS[2].markPx * 1.02, 2) });
  });

  it('re-prices triggers from the entry: dollars (Calls) or a move (Packs)', () => {
    const tp = { type: 'trigger' as const, kind: 'tp' as const, triggerPrice: 1, pnlUsd: 10 };
    expect(triggerFromEntry(tp, 100, 2)).toBe(105);
    expect(triggerFromEntry({ ...tp, kind: 'sl' }, 100, 2)).toBe(95);
    expect(triggerFromEntry(tp, 100, -2)).toBe(95);
    expect(triggerFromEntry({ type: 'trigger', kind: 'tp', triggerPrice: 1, move: 0.05 }, 100, -1)).toBe(100 * (1 - 0.05));
    expect(triggerFromEntry({ type: 'trigger', kind: 'sl', triggerPrice: 1, move: 0.05 }, 100, -1)).toBe(100 * (1 + 0.05));
    expect(triggerFromEntry({ type: 'trigger', kind: 'tp', triggerPrice: 42 }, 100, 1)).toBe(42);
    expect(triggerFromEntry({ type: 'trigger', kind: 'tp', triggerPrice: 1, move: 2 }, 100, -1)).toBeNull();
  });

  it('builds TP/SL like today’s setPositionTpsl: market trigger, 10% room, whole position', () => {
    const sl = prepareLeg({ coin: 'BTC', side: 'down', reduceOnly: true, order: { type: 'trigger', kind: 'sl', triggerPrice: 90_000 } }, BTC, { ...min, positionSize: 0.00123 });
    expect(sl.ok && sl.wire).toEqual({ b: false, r: true, s: '0.00123', p: today.roundPrice(81_000, 5), t: { trigger: { isMarket: true, triggerPx: '90000', tpsl: 'sl' } } });
  });

  it('validates plans', () => {
    const ok: OrderPlan = callPlan({ coin: 'BTC', side: 'up', marginUsd: 20, leverage: 5, goal: { usd: 5, px: 98_000 }, floor: { usd: 4, px: 96_000 } });
    expect(validatePlan(ok)).toEqual([]);
    expect(validatePlan({ ...ok, mode: 'ping' })).toEqual(['mode places no orders: ping']);
    expect(validatePlan({ ...ok, mode: 'nope' as never })[0]).toMatch(/unknown mode/);
    expect(validatePlan({ mode: 'calls', legs: [] })).toContain('plan has no legs');
    expect(validatePlan({ mode: 'calls', legs: [{ coin: 'BTC', side: 'up', marginUsd: 10, size: 1, leverage: 2, order: { type: 'market' } }] })[0]).toMatch(/one of them/);
    expect(validatePlan({ mode: 'calls', legs: [{ coin: 'BTC', side: 'up', marginUsd: 10, order: { type: 'market' } }] })[0]).toMatch(/leverage/);
    expect(validatePlan({ mode: 'rivals', linkedClose: true, legs: [{ coin: 'BTC', side: 'up', marginUsd: 10, leverage: 2, order: { type: 'market' } }] })).toContain('linkedClose needs legs on at least two coins');
    expect(validatePlan({ mode: 'rivals', linkedClose: true, legs: [{ coin: 'BTC', side: 'down', size: 1, reduceOnly: true, order: { type: 'market' } }] })).toEqual([]);
    expect(validatePlan({ mode: 'calls', legs: [
      { coin: 'BTC', side: 'up', marginUsd: 10, leverage: 2, order: { type: 'market' } },
      { coin: 'BTC', side: 'down', marginUsd: 10, leverage: 2, order: { type: 'market' } },
    ] }).join()).toMatch(/share a side/);
    const ladder = (n: number): OrderPlan => ({ mode: 'steps', legs: Array.from({ length: n }, (_, i) => ({ coin: 'ETH', side: 'up' as const, size: 0.01, leverage: 2, order: { type: 'limit' as const, price: 3000 - i * 10 } })) });
    expect(validatePlan(ladder(6))).toEqual([]);
    expect(validatePlan(ladder(7)).join()).toMatch(/at most 6 resting/);
    expect(validatePlan({ mode: 'calls', legs: [{ coin: 'BTC', side: 'up', reduceOnly: true, order: { type: 'trigger', kind: 'tp', triggerPrice: 1 } }, { coin: 'BTC', side: 'up', marginUsd: 10, leverage: 2, order: { type: 'market' } }] }).join()).toMatch(/opposite of the opening side/);
  });

  it('accepts the shapes the P1a modes build (Rivals pair + close, Steps dip + bank, Cruise buy + sell)', () => {
    const pair: OrderPlan = { mode: 'rivals', groupId: 'g1', linkedClose: true, legs: [
      { coin: 'BTC', side: 'up', marginUsd: 25, leverage: 3, order: { type: 'market' } },
      { coin: 'ETH', side: 'down', marginUsd: 25, leverage: 3, order: { type: 'market' } },
    ] };
    expect(validatePlan(pair)).toEqual([]);
    expect(validatePlan(closePlan('rivals', [{ coin: 'BTC', size: 0.001 }, { coin: 'ETH', size: -0.02 }], { groupId: 'g1' }))).toEqual([]);
    expect(validatePlan({ mode: 'steps', groupId: 'g2', legs: [{ coin: 'ETH', side: 'down', size: 0.01, reduceOnly: true, order: { type: 'limit', price: 4_000 } }] })).toEqual([]);
    expect(validatePlan({ mode: 'cruise', legs: [{ coin: 'xyz:GOLD', side: 'up', marginUsd: 50, leverage: 1, order: { type: 'market' } }] })).toEqual([]);
    expect(validatePlan({ mode: 'cruise', legs: [{ coin: 'xyz:GOLD', side: 'down', size: 0.01, reduceOnly: true, order: { type: 'market' } }] })).toEqual([]);
  });
});
