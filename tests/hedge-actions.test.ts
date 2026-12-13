import { describe, expect, it } from 'vitest';
import { makeCloid, parseCloid } from '../src/lib/markets/engine/tags';
import { validatePlan } from '../src/lib/markets/engine/plan';
import type { EngineDeps, OrderPlan, PlanResult } from '../src/lib/markets/engine/types';
import { openHarvest, rebalanceHarvest, stopHarvest, type HedgeRunner } from '../src/lib/markets/hedge/actions';
import { resolveSpotLinks } from '../src/lib/markets/hedge/coins';
import { harvestGroupId } from '../src/lib/markets/hedge/harvest';
import { readHedgeQuote, sendSpotOrder } from '../src/lib/markets/hedge/spot';

/**
 * A small Hyperliquid for the hedge tests (Shield / Harvest): spot meta + perp meta, mids, spot balances, perp positions,
 * fills. Spot IOC orders fill at the mid (fee taken in the coin on buys, in USDC on sells) unless `spotAnswer` says
 * otherwise; `submit` stands in for the F3 engine (opening short legs / reduce-only closes). Nothing leaves the process.
 */

const USER = '0x00000000000000000000000000000000000000aa' as const;

const SPOT_META = {
  tokens: [
    { name: 'USDC', index: 0, szDecimals: 8, fullName: null },
    { name: 'UETH', index: 221, szDecimals: 4, fullName: 'Unit Ethereum' },
    { name: 'HYPE', index: 150, szDecimals: 2, fullName: 'Hyperliquid' },
  ],
  universe: [{ name: '@151', index: 151, tokens: [221, 0] }, { name: '@107', index: 107, tokens: [150, 0] }],
};
const PERP_META = { universe: [{ name: 'BTC', szDecimals: 5, maxLeverage: 40 }, { name: 'ETH', szDecimals: 4, maxLeverage: 25 }, { name: 'HYPE', szDecimals: 2, maxLeverage: 10 }] };

type FakeFill = { coin: string; side: 'B' | 'A'; sz: string; px: string; time: number; cloid: string | null; fee: string; feeToken: string; tid: number; startPosition: string };
type SpotOrder = { a: number; b: boolean; p: string; s: string; r: boolean; t: unknown; c: string };

function fakeHyperliquid(options: {
  usdc?: number;
  tokens?: Record<number, number>;
  positions?: Record<string, { size: number; entryPx: number }>;
  mids?: Record<string, number>;
  fills?: FakeFill[];
  rows?: Array<{ coin: string; mode: string; openedAt: number }>;
  spotAnswer?: (order: SpotOrder) => unknown;
  isTestnet?: boolean;
  /** userAbstraction answer (default unifiedAccount: spot USDC is the one balance); a function may throw. */
  mode?: unknown;
  /** clearinghouseState.withdrawable (perp side, non-unified accounts). */
  perpUsdc?: number;
  /** Fail the engine's close (position stays). */
  closeFails?: boolean;
  /** The engine's perp fills (tagged with the plan's mode + group) are written to the fills, so shares come from them. */
  perpFills?: boolean;
  /** Open orders (frontendOpenOrders). */
  orders?: Array<{ coin: string; side: 'B' | 'A'; reduceOnly?: boolean; cloid?: string | null }>;
  now?: number;
} = {}) {
  const now = options.now ?? 1_790_000_000_000;
  let clock = now;
  const balances = new Map<number, number>(Object.entries(options.tokens ?? {}).map(([k, v]) => [Number(k), v]));
  balances.set(0, options.usdc ?? 1_000);
  const positions = new Map(Object.entries(options.positions ?? {}));
  const mids: Record<string, number> = { '@151': 3000, ETH: 3000, '@107': 50, HYPE: 50, BTC: 100_000, ...(options.mids ?? {}) };
  const fills: FakeFill[] = [...(options.fills ?? [])];
  const rows = [...(options.rows ?? [])];
  const actions: Array<Record<string, unknown>> = [];
  const infos: Array<Record<string, unknown>> = [];
  const plans: OrderPlan[] = [];
  const isTestnet = options.isTestnet ?? true;
  const apiUrl = isTestnet ? 'https://api.hyperliquid-testnet.xyz' : 'https://api.hyperliquid.xyz';
  const pairOf = (asset: number) => SPOT_META.universe.find((p) => p.index === asset - 10_000)!;
  let tid = 1;

  const info = Object.assign(async <T,>(body: Record<string, unknown>): Promise<T> => {
    infos.push(body);
    switch (body.type) {
      case 'spotMeta': return SPOT_META as T;
      case 'meta': return PERP_META as T;
      case 'allMids': return Object.fromEntries(Object.entries(mids).map(([k, v]) => [k, String(v)])) as T;
      case 'spotClearinghouseState':
        return { balances: [...balances].map(([token, total]) => ({ coin: SPOT_META.tokens.find((t) => t.index === token)?.name ?? `T${token}`, token, total: String(total), hold: '0' })) } as T;
      case 'clearinghouseState':
        return { withdrawable: String(options.perpUsdc ?? 0), assetPositions: [...positions].map(([coin, p]) => ({ position: { coin, szi: String(p.size), entryPx: String(p.entryPx) } })) } as T;
      case 'userAbstraction': return (typeof options.mode === 'function' ? options.mode() : options.mode ?? 'unifiedAccount') as T;
      case 'userFillsByTime': return fills.filter((f) => f.time >= Number(body.startTime)) as T;
      case 'frontendOpenOrders': return (options.orders ?? []).map((order, i) => ({ oid: i + 1, limitPx: '1', sz: '1', reduceOnly: false, isTrigger: false, ...order })) as T;
      case 'orderStatus': return { status: 'unknownOid' } as T;
      default: throw new Error(`unexpected info ${String(body.type)}`);
    }
  }, { isTestnet, apiUrl });

  const exchange = Object.assign(async (action: unknown) => {
    const a = action as { type: string; orders: SpotOrder[] } & Record<string, unknown>;
    actions.push(a);
    const order = a.orders[0];
    if (options.spotAnswer) return options.spotAnswer(order);
    const pair = pairOf(order.a);
    const base = pair.tokens[0];
    const px = mids[pair.name];
    const size = Number(order.s);
    clock += 1_000;
    if (order.b) {
      const fee = size * 0.0007;
      balances.set(0, (balances.get(0) ?? 0) - size * px);
      balances.set(base, (balances.get(base) ?? 0) + size - fee);
      fills.push({ coin: pair.name, side: 'B', sz: String(size), px: String(px), time: clock, cloid: order.c, fee: String(fee), feeToken: SPOT_META.tokens.find((t) => t.index === base)!.name, tid: tid++, startPosition: '0' });
    } else {
      balances.set(base, (balances.get(base) ?? 0) - size);
      balances.set(0, (balances.get(0) ?? 0) + size * px * 0.9993);
      fills.push({ coin: pair.name, side: 'A', sz: String(size), px: String(px), time: clock, cloid: order.c, fee: String(size * px * 0.0007), feeToken: 'USDC', tid: tid++, startPosition: '0' });
    }
    return { status: 'ok', response: { type: 'order', data: { statuses: [{ filled: { totalSz: String(size), avgPx: String(px), oid: tid } }] } } };
  }, { isTestnet, apiUrl });

  const deps: EngineDeps = {
    address: USER, network: isTestnet ? 'testnet' : 'mainnet', exchange, info,
    positions: async () => rows.map((r) => ({ address: USER, coin: r.coin, mode: r.mode as never, openedAt: r.openedAt })),
    allowedCoin: () => true,
    ensureHip3: async () => undefined,
  };

  /** Stands in for engine-client submit (F3): opens/reduces the perp position, answers a PlanResult. */
  const submit = async (plan: OrderPlan): Promise<PlanResult> => {
    plans.push(plan);
    const legs = plan.legs.map((leg, i) => {
      const position = positions.get(leg.coin) ?? { size: 0, entryPx: mids[leg.coin] };
      const size = leg.size ?? 0;
      const perpFill = () => {
        if (!options.perpFills) return;
        clock += 1_000;
        const cloid = makeCloid({ mode: plan.mode, groupId: plan.groupId ?? 'none', leg: i, address: USER, nonce: tid.toString(16).padStart(8, '0') });
        fills.push({ coin: leg.coin, side: leg.side === 'up' ? 'B' : 'A', sz: String(size), px: String(mids[leg.coin]), time: clock, cloid, fee: '0', feeToken: 'USDC', tid: tid++, startPosition: String(position.size) });
      };
      if (leg.reduceOnly) {
        if (options.closeFails) return { status: 'error' as const, coin: leg.coin, message: 'Not filled.', leg: i };
        perpFill();
        const next = position.size + (leg.side === 'up' ? size : -size);
        if (Math.abs(next) < 1e-12) positions.delete(leg.coin); else positions.set(leg.coin, { ...position, size: next });
      } else {
        perpFill();
        positions.set(leg.coin, { size: position.size + (leg.side === 'down' ? -size : size), entryPx: mids[leg.coin] });
        if (!rows.some((r) => r.coin === leg.coin && r.mode === plan.mode)) rows.push({ coin: leg.coin, mode: plan.mode, openedAt: clock });
      }
      return { status: 'filled' as const, coin: leg.coin, cloid: `0x${'0'.repeat(32)}`, size, avgPx: mids[leg.coin], leg: i };
    });
    return { mode: plan.mode, groupId: plan.groupId, legs, network: deps.network };
  };

  const runner = (overrides: Partial<HedgeRunner> = {}): HedgeRunner => ({
    deps: async () => deps, submit, allowMainnet: false, sleep: async () => undefined, ...overrides,
  });

  return { deps, info, exchange, submit, runner, actions, infos, plans, balances, positions, fills, rows, mids, now };
}

const UETH = resolveSpotLinks(SPOT_META, PERP_META, ['UETH'])[0];
const GROUP = harvestGroupId('ETH');
const ORDER = { link: UETH, side: 'buy' as const, size: 0.02, refPx: 3000, groupId: GROUP };

describe('Spot leg: the same guards as the engine', () => {
  it('testnet: one IOC order, tagged "harvest" for this account, no builder fee, spot price rules', async () => {
    const hl = fakeHyperliquid();
    const result = await sendSpotOrder(hl.deps, ORDER);
    expect(result).toMatchObject({ status: 'filled', size: 0.02, avgPx: 3000 });
    const action = hl.actions[0] as { orders: Array<Record<string, unknown>>; builder?: unknown; grouping: string };
    expect(action.builder).toBeUndefined();
    expect(action.grouping).toBe('na');
    expect(action.orders[0]).toMatchObject({ a: 10_151, b: true, p: '3030', s: '0.0200', r: false, t: { limit: { tif: 'Ioc' } } });
    expect(parseCloid(String(action.orders[0].c), USER)).toMatchObject({ mode: 'harvest', leg: 0 });
    expect(parseCloid(String(action.orders[0].c), '0x00000000000000000000000000000000000000bb')).toBeNull();
  });

  it('mainnet is refused unless allowed, before anything is sent', async () => {
    const hl = fakeHyperliquid({ isTestnet: false });
    await expect(sendSpotOrder(hl.deps, ORDER)).rejects.toThrow(/allowMainnet/);
    expect(hl.actions).toHaveLength(0);
  });

  it('a signer that does not state its network, or talks to the other host, is refused', async () => {
    const hl = fakeHyperliquid();
    const silent = { ...hl.deps, exchange: (async () => ({})) as EngineDeps['exchange'] };
    await expect(sendSpotOrder(silent, ORDER)).rejects.toThrow(/network/);
    const wrongHost = { ...hl.deps, exchange: Object.assign(async () => ({}), { isTestnet: true, apiUrl: 'https://api.hyperliquid.xyz' }) };
    await expect(sendSpotOrder(wrongHost, ORDER)).rejects.toThrow(/api.hyperliquid-testnet.xyz/);
    expect(hl.actions).toHaveLength(0);
  });

  it('region: a buy where perps are not allowed is refused (a throw counts as no); a sale always goes', async () => {
    const hl = fakeHyperliquid({ tokens: { 221: 1 } });
    expect(await sendSpotOrder({ ...hl.deps, allowedCoin: () => false }, ORDER)).toMatchObject({ status: 'error', message: 'Not available where you are.' });
    expect(await sendSpotOrder({ ...hl.deps, allowedCoin: () => { throw new Error('x'); } }, ORDER)).toMatchObject({ status: 'error' });
    expect(hl.actions).toHaveLength(0);
    expect(await sendSpotOrder({ ...hl.deps, allowedCoin: () => false }, { ...ORDER, side: 'sell' })).toMatchObject({ status: 'filled' });
  });

  it('under 10 USDC (on the order\'s own price for a sale) is refused locally', async () => {
    const hl = fakeHyperliquid();
    expect(await sendSpotOrder(hl.deps, { ...ORDER, size: 0.0033 })).toMatchObject({ status: 'error', message: 'Under the $10 minimum.' });
    // 0.0034 at 2,950 is $10.03 at the mid, but $9.93 at the sale's own limit (mid − 1%).
    expect(await sendSpotOrder(hl.deps, { ...ORDER, side: 'sell', size: 0.0034, refPx: 2950 })).toMatchObject({ status: 'error', message: 'Under the $10 minimum.' });
    expect(await sendSpotOrder(hl.deps, { ...ORDER, size: 0.0034, refPx: 2950 })).toMatchObject({ status: 'filled' });
    expect(hl.actions).toHaveLength(1);
  });

  it('an exchange refusal is the result (short), never a throw', async () => {
    const hl = fakeHyperliquid({ spotAnswer: () => ({ status: 'ok', response: { type: 'order', data: { statuses: [{ error: 'Insufficient spot balance asset=10151' }] } } }) });
    expect(await sendSpotOrder(hl.deps, ORDER)).toMatchObject({ status: 'error', message: 'Insufficient spot balance asset=10151' });
    const refused = fakeHyperliquid({ spotAnswer: () => ({ status: 'err', response: 'User or API Wallet does not exist.' }) });
    expect(await sendSpotOrder(refused.deps, ORDER)).toMatchObject({ status: 'error', message: 'User or API Wallet does not exist.' });
  });

  it('no answer: looked up by cloid (twice), then "Not placed."', async () => {
    const hl = fakeHyperliquid({ spotAnswer: () => { throw new Error('timeout'); } });
    const result = await sendSpotOrder(hl.deps, ORDER, { sleep: async () => undefined });
    expect(result).toMatchObject({ status: 'error', message: 'Not placed.' });
    expect(hl.infos.filter((b) => b.type === 'orderStatus')).toHaveLength(2);
  });

  it('quotes are re-read from THIS network (a token missing there is refused)', async () => {
    const hl = fakeHyperliquid();
    const quote = await readHedgeQuote(hl.info, 'UETH');
    expect(quote).toMatchObject({ spotPx: 3000, perpPx: 3000, link: { perp: 'ETH', asset: 10_151 } });
    await expect(readHedgeQuote(hl.info, 'UBTC')).rejects.toThrow(/isn’t available/);
  });
});

describe('Harvest: open', () => {
  it('buys with half the amount, then shorts 1× exactly the coins received (fee taken in the coin), mode "harvest"', async () => {
    const hl = fakeHyperliquid({ usdc: 500 });
    const outcome = await openHarvest(hl.runner(), { token: 'UETH', totalUsd: 120 });
    expect(outcome).toMatchObject({ tone: 'up', text: 'Harvesting ETH · testnet' });
    expect(hl.actions).toHaveLength(1);
    expect((hl.actions[0] as { orders: Array<{ s: string }> }).orders[0].s).toBe('0.0200');
    const plan = hl.plans[0];
    expect(validatePlan(plan)).toEqual([]);
    expect(plan).toMatchObject({ mode: 'harvest', groupId: GROUP, legs: [{ coin: 'ETH', side: 'down', leverage: 1, size: 0.0199, order: { type: 'market' } }] });
  });

  it('refused before any order: spot and perp prices more than 1% apart', async () => {
    const hl = fakeHyperliquid({ mids: { '@151': 3100 } });
    expect(await openHarvest(hl.runner(), { token: 'UETH', totalUsd: 100 })).toMatchObject({ tone: 'down', text: 'Spot and perp prices are apart. Try later' });
    expect(hl.actions).toHaveLength(0);
    expect(hl.plans).toHaveLength(0);
  });

  it('refused before any order: the perp coin’s trade (or a waiting opening buy) points Up — the engine’s line', async () => {
    const packs = fakeHyperliquid({ rows: [{ coin: 'ETH', mode: 'packs', openedAt: 1 }], positions: { ETH: { size: 1, entryPx: 3000 } } });
    expect(await openHarvest(packs.runner(), { token: 'UETH', totalUsd: 100 })).toMatchObject({ tone: 'down', text: 'You’re Up on ETH. Pick Up, or close it first.' });
    const buying = fakeHyperliquid({ orders: [{ coin: 'ETH', side: 'B' }] });
    expect(await openHarvest(buying.runner(), { token: 'UETH', totalUsd: 100 })).toMatchObject({ tone: 'down', text: 'You’re Up on ETH. Pick Up, or close it first.' });
    expect(packs.actions.length + buying.actions.length + packs.plans.length + buying.plans.length).toBe(0);
  });

  it('shares: a coin another product (or a trade made elsewhere) already holds Down is fine: Harvest adds its own share', async () => {
    const elsewhere = fakeHyperliquid({ positions: { ETH: { size: -1, entryPx: 3000 } } });
    expect(await openHarvest(elsewhere.runner(), { token: 'UETH', totalUsd: 120 })).toMatchObject({ tone: 'up', text: 'Harvesting ETH · testnet' });
    expect(elsewhere.plans[0]).toMatchObject({ mode: 'harvest', legs: [{ coin: 'ETH', side: 'down', size: 0.0199 }] });
    // A waiting reduce-only buy (another share's target) never counts as "Up".
    const target = fakeHyperliquid({ positions: { ETH: { size: -1, entryPx: 3000 } }, orders: [{ coin: 'ETH', side: 'B', reduceOnly: true }] });
    expect(await openHarvest(target.runner(), { token: 'UETH', totalUsd: 120 })).toMatchObject({ tone: 'up' });
  });

  it('refused before any order: not enough USDC for the purchase; under the minimum amount; mainnet not allowed', async () => {
    const poor = fakeHyperliquid({ usdc: 20 });
    expect(await openHarvest(poor.runner(), { token: 'UETH', totalUsd: 100 })).toMatchObject({ text: 'Not enough USDC on Hyperliquid' });
    expect(await openHarvest(poor.runner(), { token: 'UETH', totalUsd: 20 })).toMatchObject({ text: 'From $25' });
    const main = fakeHyperliquid({ isTestnet: false });
    expect((await openHarvest(main.runner(), { token: 'UETH', totalUsd: 100 })).tone).toBe('down');
    expect(poor.actions.length + main.actions.length).toBe(0);
  });

  it('the purchase fails: no short is opened', async () => {
    const hl = fakeHyperliquid({ spotAnswer: () => ({ status: 'ok', response: { type: 'order', data: { statuses: [{ error: 'Order could not immediately match against any resting orders.' }] } } }) });
    expect(await openHarvest(hl.runner(), { token: 'UETH', totalUsd: 100 })).toMatchObject({ tone: 'down', text: 'No match near this price. Nothing traded' });
    expect(hl.plans).toHaveLength(0);
  });

  it('the short fails: the coins stay, and the line says plainly they are NOT hedged', async () => {
    const hl = fakeHyperliquid();
    const runner = hl.runner({ submit: async (plan) => ({ mode: plan.mode, legs: [{ status: 'skipped', coin: 'ETH', reason: 'in-use', ownerMode: 'packs', leg: 0 }], network: 'testnet' }) });
    expect(await openHarvest(runner, { token: 'UETH', totalUsd: 100 })).toMatchObject({ tone: 'down', text: 'ETH bought, not hedged: Ethereum couldn’t be reserved. Try again' });
    expect(hl.balances.get(221)).toBeGreaterThan(0);
    const threw = fakeHyperliquid();
    expect(await openHarvest(threw.runner({ submit: async () => { throw new Error('Busy. Try again in a moment.'); } }), { token: 'UETH', totalUsd: 100 }))
      .toMatchObject({ tone: 'down', text: 'ETH bought, not hedged: busy' });
  });

  it('the short is not confirmed: never called unhedged (it may be open), the user is sent to look', async () => {
    const hl = fakeHyperliquid();
    const runner = hl.runner({ submit: async (plan) => ({ mode: plan.mode, legs: [{ status: 'error', coin: 'ETH', message: 'Not confirmed.', leg: 0 }], warnings: ['ETH not confirmed'], network: 'testnet' }) });
    expect(await openHarvest(runner, { token: 'UETH', totalUsd: 100 })).toMatchObject({ tone: 'down', text: 'ETH bought, hedge not confirmed: check Harvest' });
  });

  it('the short fills in part: "partly hedged", not "Harvesting"', async () => {
    const hl = fakeHyperliquid();
    const runner = hl.runner({ submit: async (plan) => ({ mode: plan.mode, legs: [{ status: 'filled', coin: 'ETH', cloid: '0x', size: 0.005, leg: 0 }], network: 'testnet' }) });
    expect(await openHarvest(runner, { token: 'UETH', totalUsd: 100 })).toMatchObject({ tone: 'none', text: 'ETH bought, partly hedged: Rebalance' });
  });

  it('USDC must cover BOTH legs before the purchase (unified: the spot balance; otherwise spot + perp sides)', async () => {
    // Unified, $70 free, $100 asked: the old check (purchase only, $50) would have bought and left the short unpaid.
    const unified = fakeHyperliquid({ usdc: 70 });
    expect(await openHarvest(unified.runner(), { token: 'UETH', totalUsd: 100 })).toMatchObject({ tone: 'down', text: 'Not enough USDC on Hyperliquid' });
    // Not unified (unify failed): $60 spot, nothing on the perp side → refused; $60 + $60 → goes.
    const split = fakeHyperliquid({ usdc: 60, mode: 'default', perpUsdc: 0 });
    expect(await openHarvest(split.runner(), { token: 'UETH', totalUsd: 100 })).toMatchObject({ text: 'Not enough USDC on Hyperliquid' });
    const both = fakeHyperliquid({ usdc: 60, mode: 'default', perpUsdc: 60 });
    expect(await openHarvest(both.runner(), { token: 'UETH', totalUsd: 100 })).toMatchObject({ tone: 'up' });
    // The account mode can't be read: refused (fail closed).
    const unknown = fakeHyperliquid({ mode: () => { throw new Error('down'); } });
    expect((await openHarvest(unknown.runner(), { token: 'UETH', totalUsd: 100 })).tone).toBe('down');
    const garbage = fakeHyperliquid({ mode: 42 });
    expect((await openHarvest(garbage.runner(), { token: 'UETH', totalUsd: 100 })).tone).toBe('down');
    expect(unified.actions.length + split.actions.length + unknown.actions.length + garbage.actions.length).toBe(0);
    expect(unified.plans.length + split.plans.length).toBe(0);
  });

  it('a purchase whose outcome is unknown says so (coins may be bought)', async () => {
    const hl = fakeHyperliquid({ spotAnswer: () => { throw new Error('timeout'); } });
    const info = hl.info;
    const deps = { ...hl.deps, info: Object.assign(async <T,>(body: Record<string, unknown>) => {
      if (body.type === 'orderStatus') throw new Error('down');
      return info<T>(body);
    }, { isTestnet: true, apiUrl: 'https://api.hyperliquid-testnet.xyz' }) };
    expect(await openHarvest(hl.runner({ deps: async () => deps }), { token: 'UETH', totalUsd: 100 })).toMatchObject({ tone: 'down', text: 'ETH purchase not confirmed: check Harvest' });
    expect(hl.plans).toHaveLength(0);
  });
});

describe('Harvest: stop and rebalance', () => {
  const opened = async () => {
    const hl = fakeHyperliquid({ usdc: 500, tokens: { 221: 0.5 } }); // 0.5 UETH held BEFORE Harvest: never Harvest's to sell
    await openHarvest(hl.runner(), { token: 'UETH', totalUsd: 120 });
    return hl;
  };

  it('closes the short first, then sells only the coins Harvest bought (not the 0.5 held before)', async () => {
    const hl = await opened();
    const outcome = await stopHarvest(hl.runner(), { token: 'UETH', since: hl.now - 60_000 });
    expect(outcome).toMatchObject({ tone: 'up', text: 'Harvest stopped · testnet' });
    expect(hl.plans[1]).toMatchObject({ mode: 'harvest', legs: [{ coin: 'ETH', side: 'up', reduceOnly: true, size: 0.0199 }] });
    expect(hl.positions.has('ETH')).toBe(false);
    const sale = hl.actions[1] as { orders: Array<{ b: boolean; s: string; c: string }> };
    expect(sale.orders[0]).toMatchObject({ b: false, s: '0.0199' });
    expect(parseCloid(sale.orders[0].c, USER)).toMatchObject({ mode: 'harvest', leg: 1 });
    expect(hl.balances.get(221)).toBeCloseTo(0.5 + 0.0199860 - 0.0199, 6);
  });

  it('a sale that fills in part says "Stop again" (not "stopped")', async () => {
    const hl = await opened();
    hl.positions.delete('ETH');
    const exchange = hl.exchange;
    const partial = Object.assign(async (action: unknown) => {
      const a = action as { orders: Array<{ s: string }> };
      a.orders[0].s = '0.0050';
      return exchange(a);
    }, { isTestnet: true, apiUrl: 'https://api.hyperliquid-testnet.xyz' });
    const outcome = await stopHarvest(hl.runner({ deps: async () => ({ ...hl.deps, exchange: partial }) }), { token: 'UETH', since: hl.now - 60_000 });
    expect(outcome).toMatchObject({ tone: 'none', text: 'Hedge closed · part of UETH sold: Stop again' });
  });

  it("rebalance never shrinks the short when Harvest's coins can't be found in the fills (window or tags missing)", async () => {
    const hl = await opened();
    // The read starts after the purchase: Harvest's coins look like 0, the short like an excess.
    expect(await rebalanceHarvest(hl.runner(), { token: 'UETH', since: hl.now + 60_000 })).toMatchObject({ tone: 'down', text: 'Couldn’t find Harvest’s coins. Try again' });
    expect(hl.plans).toHaveLength(1);
    // The coins left the balance (Harvest's tagged buy is in the fills): the short is reduced to match.
    hl.balances.set(221, 0);
    const outcome = await rebalanceHarvest(hl.runner(), { token: 'UETH', since: hl.now - 60_000 });
    expect(outcome).toMatchObject({ tone: 'up', text: 'Rebalanced' });
    expect(hl.plans.at(-1)).toMatchObject({ legs: [{ coin: 'ETH', side: 'up', reduceOnly: true, size: 0.0199 }] });
  });

  it('the short does not close: the coins are kept (never left short without them)', async () => {
    const hl = fakeHyperliquid({ usdc: 500, closeFails: true });
    await openHarvest(hl.runner(), { token: 'UETH', totalUsd: 120 });
    expect(await stopHarvest(hl.runner(), { token: 'UETH', since: hl.now - 60_000 })).toMatchObject({ tone: 'down', text: 'Hedge not fully closed: ETH kept' });
    expect(hl.actions).toHaveLength(1);
  });

  it('rebalance: spot bigger than the short → add the difference (1× short); legs within 5% → nothing', async () => {
    const hl = await opened();
    expect(await rebalanceHarvest(hl.runner(), { token: 'UETH', since: hl.now - 60_000 })).toMatchObject({ text: 'Legs already match' });
    hl.positions.set('ETH', { size: -0.01, entryPx: 3000 });
    // 0.0199 spot vs 0.01 short: $29.7 apart, over the minimum.
    const outcome = await rebalanceHarvest(hl.runner(), { token: 'UETH', since: hl.now - 60_000 });
    expect(outcome).toMatchObject({ tone: 'up', text: 'Rebalanced' });
    expect(hl.plans.at(-1)).toMatchObject({ mode: 'harvest', legs: [{ coin: 'ETH', side: 'down', size: 0.0099, leverage: 1 }] });
  });
});

describe('Harvest: closes never depend on the positions budget', () => {
  const PERP_CLOID = (mode: 'harvest' | 'packs') => makeCloid({ mode, groupId: mode === 'harvest' ? GROUP : 'pack-1', leg: 0, address: USER, nonce: '00000001' });
  /** Harvest opened (spot + short); then the server's table answers 429. `opener`: whose cloid opened the ETH perp. */
  const opened = async (opener: 'harvest' | 'packs' | 'untagged' | 'none' = 'harvest') => {
    const hl = fakeHyperliquid({ usdc: 500 });
    await openHarvest(hl.runner(), { token: 'UETH', totalUsd: 120 });
    if (opener !== 'none') {
      hl.fills.push({ coin: 'ETH', side: 'A', sz: '0.0199', px: '3000', time: hl.now + 5_000, cloid: opener === 'untagged' ? null : PERP_CLOID(opener), fee: '0.02', feeToken: 'USDC', tid: 900, startPosition: '0' });
    }
    const noTable = { ...hl.deps, positions: async () => { throw new Error('Too many requests. Try again shortly.'); } };
    const runner = (overrides: Partial<HedgeRunner> = {}) => hl.runner({ deps: async () => noTable, now: () => hl.now + 60_000, ...overrides });
    return { hl, runner };
  };

  it('Stop without the table: the short is proven Harvest’s by its tagged opening fill, closed, then the coins are sold', async () => {
    const { hl, runner } = await opened('harvest');
    const outcome = await stopHarvest(runner(), { token: 'UETH', since: hl.now - 60_000 });
    expect(outcome).toMatchObject({ tone: 'up', text: 'Harvest stopped · testnet' });
    expect(hl.plans.at(-1)).toMatchObject({ mode: 'harvest', legs: [{ coin: 'ETH', reduceOnly: true, size: 0.0199 }] });
    expect(hl.positions.has('ETH')).toBe(false);
    // The ownership read went back 30 days (the engine's no-row window).
    expect(hl.infos.some((b) => b.type === 'userFillsByTime' && Number(b.startTime) === hl.now + 60_000 - 30 * 86_400_000)).toBe(true);
  });

  it('Stop without the table: a short opened by another mode is its share, never touched; only Harvest’s coins are sold', async () => {
    const { hl, runner } = await opened('packs');
    const outcome = await stopHarvest(runner(), { token: 'UETH', since: hl.now - 60_000 });
    expect(outcome).toMatchObject({ tone: 'up', text: 'Harvest stopped · testnet' });
    expect(hl.plans).toHaveLength(1); // only the opening short; no close
    expect(hl.positions.get('ETH')?.size).toBeCloseTo(-0.0199);
    expect((hl.actions.at(-1) as { orders: Array<{ b: boolean }> }).orders[0].b).toBe(false);
  });

  it('Stop without the table: a position whose opening fill can’t be found is not proven: nothing is done', async () => {
    const { hl, runner } = await opened('none');
    expect(await stopHarvest(runner(), { token: 'UETH', since: hl.now - 60_000 })).toMatchObject({ tone: 'down', text: 'Couldn’t check your positions' });
    expect(hl.plans).toHaveLength(1);
    expect(hl.actions).toHaveLength(1);
  });

  it('Stop without the table: an untagged opening fill is a trade made elsewhere: left open, Harvest’s coins sold', async () => {
    const { hl, runner } = await opened('untagged');
    expect(await stopHarvest(runner(), { token: 'UETH', since: hl.now - 60_000 })).toMatchObject({ tone: 'up', text: 'Harvest stopped · testnet' });
    expect(hl.positions.has('ETH')).toBe(true);
  });

  it('Rebalance without the table: shrinking the short goes (reduce-only); growing it does not (opening stays fail closed)', async () => {
    const { hl, runner } = await opened('harvest');
    hl.balances.set(221, 0.01); // Harvest's coins partly gone: the short is bigger than the spot leg
    expect(await rebalanceHarvest(runner(), { token: 'UETH', since: hl.now - 60_000 })).toMatchObject({ tone: 'up', text: 'Rebalanced' });
    expect(hl.plans.at(-1)).toMatchObject({ legs: [{ coin: 'ETH', side: 'up', reduceOnly: true }] });
    const plans = hl.plans.length;
    hl.balances.set(221, 0.04);
    hl.positions.set('ETH', { size: -0.01, entryPx: 3000 });
    expect(await rebalanceHarvest(runner(), { token: 'UETH', since: hl.now - 60_000 })).toMatchObject({ tone: 'down', text: 'Couldn’t check your positions' });
    expect(hl.plans).toHaveLength(plans);
  });

  it('Open without the table is refused before any order', async () => {
    const hl = fakeHyperliquid({ usdc: 500 });
    const noTable = { ...hl.deps, positions: async () => { throw new Error('Too many requests. Try again shortly.'); } };
    expect(await openHarvest(hl.runner({ deps: async () => noTable }), { token: 'UETH', totalUsd: 120 })).toMatchObject({ tone: 'down', text: 'Too many requests' });
    expect(hl.actions.length + hl.plans.length).toBe(0);
  });
});

describe('Harvest: Stop when the perp coin is now another product’s (table known)', () => {
  it('sells Harvest’s own leftover coins, no perp action, one clear line', async () => {
    const hl = fakeHyperliquid({ usdc: 500, tokens: { 221: 0.5 } });
    await openHarvest(hl.runner(), { token: 'UETH', totalUsd: 120 });
    // Harvest's short is gone (liquidated); Packs now holds ETH.
    hl.rows.splice(0, hl.rows.length, { coin: 'ETH', mode: 'packs', openedAt: hl.now + 10_000 });
    hl.positions.set('ETH', { size: 0.3, entryPx: 3000 });
    const outcome = await stopHarvest(hl.runner(), { token: 'UETH', since: hl.now - 60_000 });
    expect(outcome).toMatchObject({ tone: 'up', text: 'Harvest stopped · testnet' });
    expect(hl.plans).toHaveLength(1);
    expect(hl.positions.get('ETH')).toEqual({ size: 0.3, entryPx: 3000 });
    expect(hl.balances.get(221)).toBeCloseTo(0.5 + 0.0199860 - 0.0199, 6); // only Harvest's coins
  });

  it('nothing of Harvest’s left to sell: nothing to stop, the other product’s trade untouched', async () => {
    const hl = fakeHyperliquid({ rows: [{ coin: 'ETH', mode: 'packs', openedAt: 1 }], positions: { ETH: { size: 1, entryPx: 3000 } } });
    expect(await stopHarvest(hl.runner(), { token: 'UETH', since: hl.now - 60_000 })).toMatchObject({ tone: 'none', text: 'Nothing to stop' });
    expect(hl.actions.length + hl.plans.length).toBe(0);
  });
});

describe('Harvest: shares (several products on one coin, same direction)', () => {
  const SHIELD = makeCloid({ mode: 'shield', groupId: 'shield:ETH', leg: 0, address: USER, nonce: '000000aa' });
  const withShield = () => {
    const now = 1_790_000_000_000;
    return fakeHyperliquid({
      usdc: 500, perpFills: true, now,
      positions: { ETH: { size: -0.5, entryPx: 3000 } },
      rows: [{ coin: 'ETH', mode: 'shield', openedAt: now - 100_000 }],
      fills: [{ coin: 'ETH', side: 'A', sz: '0.5', px: '3000', time: now - 100_000, cloid: SHIELD, fee: '0', feeToken: 'USDC', tid: 500, startPosition: '0' }],
    });
  };

  it('opens on a coin Shield already shorts; Stop closes ONLY Harvest’s share, Shield’s stays', async () => {
    const hl = withShield();
    expect(await openHarvest(hl.runner(), { token: 'UETH', totalUsd: 120 })).toMatchObject({ tone: 'up' });
    expect(hl.positions.get('ETH')?.size).toBeCloseTo(-0.5199);
    const outcome = await stopHarvest(hl.runner(), { token: 'UETH', since: hl.now - 60_000 });
    expect(outcome).toMatchObject({ tone: 'up', text: 'Harvest stopped · testnet' });
    expect(hl.plans.at(-1)).toMatchObject({ mode: 'harvest', legs: [{ coin: 'ETH', side: 'up', reduceOnly: true, size: 0.0199 }] });
    expect(hl.positions.get('ETH')?.size).toBeCloseTo(-0.5);
  });

  it('rebalance sizes to Harvest’s share, never the whole position', async () => {
    const hl = withShield();
    await openHarvest(hl.runner(), { token: 'UETH', totalUsd: 120 });
    // The legs match (Harvest: 0.0199 short vs its ~0.01999 coins): Shield's 0.5 is not Harvest's to rebalance.
    expect(await rebalanceHarvest(hl.runner(), { token: 'UETH', since: hl.now - 60_000 })).toMatchObject({ text: 'Legs already match' });
  });

  it('Stop: Harvest one of several rows on a trade whose opening fill can’t be found → nothing is done (never left short)', async () => {
    const hl = fakeHyperliquid({
      usdc: 500, tokens: { 221: 0.02 },
      positions: { ETH: { size: -0.5, entryPx: 3000 } },
      rows: [{ coin: 'ETH', mode: 'shield', openedAt: 1 }, { coin: 'ETH', mode: 'harvest', openedAt: 2 }],
    });
    expect(await stopHarvest(hl.runner(), { token: 'UETH', since: hl.now - 60_000 })).toMatchObject({ tone: 'down', text: 'Couldn’t check your positions' });
    expect(hl.actions.length + hl.plans.length).toBe(0);
  });
});
