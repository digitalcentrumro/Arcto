import { describe, expect, it } from 'vitest';
import { BUILDER_SKIPPED, CANT_CHECK_GROUP, LEVERAGE_NOT_SET, NOT_CONFIRMED, PlanError, cancelGroup, networkDexes, closeGroup, engineBuilder, executePlan, loadEngineMarkets, loadFillsSince, sdkExchange, sdkInfo } from '../src/lib/markets/engine/execute';
import { NO_SHARE, UNKNOWN_FILLS_MS, coinOwners } from '../src/lib/markets/engine/ownership';
import { callPlan, closePlan, validatePlan, type EngineMarket } from '../src/lib/markets/engine/plan';
import { makeCloid, parseCloid } from '../src/lib/markets/engine/tags';
import type { EngineDeps, ModePosition, OrderPlan } from '../src/lib/markets/engine/types';

/** F3 engine · executePlan / closeGroup against a mocked exchange and info API (nothing leaves the process). */

const USER = '0x00000000000000000000000000000000000000aa' as const;
const OTHER_USER = '0x00000000000000000000000000000000000000bb';
const m = (coin: string, asset: number, markPx: number, szDecimals = 2, maxLeverage = 20): EngineMarket => ({ coin, asset, dex: coin.includes(':') ? coin.split(':')[0] : '', szDecimals, maxLeverage, markPx });
const MARKETS = [m('BTC', 0, 100_000, 5, 40), m('ETH', 1, 3_000, 4, 25), m('SOL', 5, 150, 2, 20), m('DOGE', 12, 0.4, 0, 10), m('xyz:GOLD', 110_003, 2_600, 4, 20)];
const coinOf = (asset: unknown) => MARKETS.find((x) => x.asset === asset)!.coin;
const dexOf = (coin: string) => (coin.includes(':') ? coin.split(':')[0] : '');

type Order = Record<string, unknown> & { a: number; c: string; s: string; b: boolean; r: boolean; t: { trigger?: unknown; limit?: { tif: string } } };
type Action = { type: string; orders?: Order[]; [key: string]: unknown };
/** `leverage`: the coin's leverage on Hyperliquid (default 10× isolated; `cross` for cross margin). */
type Position = { coin: string; size: number; entryPx?: number; leverage?: number; cross?: boolean };
type Account = { positions?: Position[]; orders?: Array<{ coin: string; oid: number; cloid?: string | null; reduceOnly?: boolean; isTrigger?: boolean; orderType?: string; side?: 'B' | 'A'; isPositionTpsl?: boolean }>; fills?: unknown[];
  /** The coin's leverage setting with no position (activeAssetData); default 10× isolated. */
  coinLeverage?: Record<string, { type: 'isolated' | 'cross'; value: number }> };
/** A custom answer per order. `timeout`: the action throws with no statuses; 'filled' = it filled (orderStatus knows),
 *  'none' = it never reached Hyperliquid, 'lost' = it filled but orderStatus can't be read. */
type Answer = unknown | { timeout: 'filled' | 'none' | 'lost' } | { partial: number };

/**
 * A small Hyperliquid: positions move with every fill (opening and reduce-only), orderStatus knows each cloid,
 * clearinghouseState / frontendOpenOrders / userFillsByTime read from the account.
 */
function harness(account: Account = {}, options: {
  rows?: ModePosition[];
  respond?: (order: Order, index: number, action: Action) => Answer;
  leverageAnswer?: (coin: string) => unknown;
  marginAnswer?: (action: Action) => unknown;
  extra?: Partial<EngineDeps>;
  isTestnet?: boolean | null;
  /** The network's HIP-3 dexes (perpDexs); reads on any other dex fail like testnet's `io` (HTTP 500). */
  perpDexs?: string[];
} = {}) {
  const actions: Action[] = [];
  const infos: Array<Record<string, unknown>> = [];
  const positions = new Map((account.positions ?? []).map((p) => [p.coin, { ...p }]));
  const leverage = new Map<string, { type: 'isolated' | 'cross'; value: number }>(Object.entries(account.coinLeverage ?? {}));
  for (const p of account.positions ?? []) leverage.set(p.coin, { type: p.cross ? 'cross' : 'isolated', value: p.leverage ?? 10 });
  const known = new Map<string, { state: 'filled' | 'lost'; size: string }>();
  let sent = 0;
  const fillPx = (order: Order) => MARKETS.find((x) => x.asset === order.a)!.markPx * 1.001;
  const apply = (order: Order, size: number) => {
    const coin = coinOf(order.a);
    const before = positions.get(coin)?.size ?? 0;
    let delta = (order.b ? 1 : -1) * size;
    if (order.r) delta = Math.sign(delta) * Math.min(Math.abs(delta), Math.abs(before)) * (Math.sign(delta) === -Math.sign(before) ? 1 : 0);
    const after = Number((before + delta).toFixed(10));
    if (after === 0) positions.delete(coin); else positions.set(coin, { ...positions.get(coin), coin, size: after, entryPx: fillPx(order) });
  };
  const exchange = (async (raw: unknown) => {
    const action = raw as Action;
    actions.push(action);
    if (action.type === 'updateLeverage') {
      const answer = options.leverageAnswer?.(coinOf(action.asset));
      if (answer instanceof Error) throw answer;
      if (!answer) leverage.set(coinOf(action.asset), { type: action.isCross ? 'cross' : 'isolated', value: Number(action.leverage) });
      return answer ?? { status: 'ok', response: { type: 'default' } };
    }
    if (action.type === 'updateIsolatedMargin') return options.marginAnswer?.(action) ?? { status: 'ok', response: { type: 'default' } };
    if (action.type === 'order') {
      let timedOut = false;
      const statuses = action.orders!.map((order) => {
        const index = sent++;
        const answer = options.respond?.(order, index, action) as Record<string, unknown> | string | undefined;
        if (answer && typeof answer === 'object' && 'timeout' in answer) {
          timedOut = true;
          if (answer.timeout !== 'none') { apply(order, Number(order.s)); known.set(order.c, { state: answer.timeout as 'filled' | 'lost', size: order.s }); }
          return null;
        }
        if (answer && typeof answer === 'object' && 'partial' in answer) {
          const size = Number(order.s) * Number(answer.partial);
          apply(order, size);
          return { filled: { totalSz: String(size), avgPx: String(fillPx(order)), oid: 9 } };
        }
        if (answer !== undefined) return answer;
        if (order.t.trigger) return 'waitingForTrigger';
        if (order.t.limit?.tif === 'Gtc' || order.t.limit?.tif === 'Alo') return { resting: { oid: 7 } };
        apply(order, Number(order.s));
        return { filled: { totalSz: order.s, avgPx: String(fillPx(order)), oid: 9 } };
      });
      if (timedOut) throw new Error('timeout');
      return { status: 'ok', response: { type: 'order', data: { statuses } } };
    }
    if (action.type === 'cancelByCloid' || action.type === 'cancel') return { status: 'ok', response: { type: 'cancel', data: { statuses: (action.cancels as unknown[]).map(() => 'success') } } };
    throw new Error(`unexpected ${action.type}`);
  }) as EngineDeps['exchange'];
  if (options.isTestnet !== null) exchange.isTestnet = options.isTestnet ?? true;
  const claims: Array<{ coin: string; cloid: string }> = [];
  const info = (async (body: Record<string, unknown>) => {
      infos.push(body);
      if (body.type === 'clearinghouseState') {
        const dex = String(body.dex ?? '');
        return { assetPositions: [...positions.values()].filter((p) => dexOf(p.coin) === dex).map((p) => {
          const lev = leverage.get(p.coin) ?? { type: 'isolated', value: 10 };
          return { position: { coin: p.coin, szi: String(p.size), entryPx: String(p.entryPx ?? 0), leverage: lev.type === 'isolated' ? { ...lev, rawUsd: '0' } : lev } };
        }) };
      }
      if (body.type === 'activeAssetData') return { coin: body.coin, leverage: leverage.get(String(body.coin)) ?? { type: 'isolated', value: 10, rawUsd: '0' } };
      if (body.type === 'perpDexs') return [null, ...(options.perpDexs ?? ['xyz', 'io']).map((name) => ({ name }))];
      if ((body.type === 'clearinghouseState' || body.type === 'frontendOpenOrders') && body.dex && !(options.perpDexs ?? ['xyz', 'io']).includes(String(body.dex))) throw new Error('hyperliquid 500');
      if (body.type === 'frontendOpenOrders') return (account.orders ?? []).filter((o) => dexOf(o.coin) === String(body.dex ?? ''));
      if (body.type === 'userFillsByTime') return account.fills ?? [];
      if (body.type === 'orderStatus') {
        const hit = known.get(String(body.oid));
        if (hit?.state === 'lost') throw new Error('timeout');
        return hit ? { status: 'order', order: { order: { origSz: hit.size, sz: '0', oid: 3 }, status: 'filled' } } : { status: 'unknownOid' };
      }
      throw new Error(`unexpected info ${String(body.type)}`);
    }) as EngineDeps['info'];
  if (options.isTestnet !== null) info.isTestnet = options.isTestnet ?? true;
  const deps: EngineDeps = {
    address: USER,
    network: 'testnet',
    exchange,
    info,
    claim: async (list) => { claims.push(...list); return { refused: [] }; },
    release: async () => undefined,
    markets: async (coins) => new Map(MARKETS.filter((x) => coins.includes(x.coin)).map((x) => [x.coin, x])),
    positions: async () => options.rows ?? [],
    ...options.extra,
  };
  return { deps, actions, infos, positions, claims, leverage };
}
/** No real waiting for the orderStatus retry. */
const instant = { sleep: async () => undefined };

const row = (coin: string, mode: ModePosition['mode'], groupId?: string, openedAt = Date.now() - 3_600_000): ModePosition => ({ address: USER, coin, mode, openedAt, ...(groupId ? { groupId } : {}) });
const types = (actions: Action[]) => actions.map((a) => (a.type === 'order' ? `order:${a.grouping}` : a.type));
const cloid = (mode: Parameters<typeof makeCloid>[0]['mode'], groupId: string, leg = 0, address: string = USER) => makeCloid({ mode, groupId, leg, address });
const fill = (coin: string, start: number, side: 'B' | 'A', sz: number, time: number, c?: string) => ({ coin, startPosition: String(start), side, sz: String(sz), time, cloid: c ?? null });
const pair = (groupId = 'pair-1'): OrderPlan => ({ mode: 'rivals', groupId, linkedClose: true, legs: [
  { coin: 'BTC', side: 'up', marginUsd: 25, leverage: 3, order: { type: 'market' } },
  { coin: 'ETH', side: 'down', marginUsd: 25, leverage: 3, order: { type: 'market' } },
] });

describe('engine · executePlan', () => {
  it('refuses mainnet unless asked, and refuses bad plans before touching Hyperliquid', async () => {
    const { deps, actions } = harness({}, { isTestnet: false });
    const plan = callPlan({ coin: 'BTC', side: 'up', marginUsd: 20, leverage: 5 });
    await expect(executePlan(plan, { ...deps, network: 'mainnet' })).rejects.toThrow(/allowMainnet/);
    await expect(executePlan({ mode: 'calls', legs: [] }, deps)).rejects.toBeInstanceOf(PlanError);
    expect(actions).toHaveLength(0);
    const ok = await executePlan(plan, { ...deps, network: 'mainnet' }, { allowMainnet: true });
    expect(ok.network).toBe('mainnet');
  });

  it('S7 · the signer must say its network (transport.isTestnet) and match the plan’s; so must the info API', async () => {
    const plan = callPlan({ coin: 'BTC', side: 'up', marginUsd: 20, leverage: 5 });
    const unknown = harness({}, { isTestnet: null });
    await expect(executePlan(plan, unknown.deps)).rejects.toThrow(/doesn’t say its network/);
    const mainnetSigner = harness({}, { isTestnet: false });
    await expect(executePlan(plan, mainnetSigner.deps)).rejects.toThrow(/signer is on mainnet/);
    await expect(executePlan(plan, mainnetSigner.deps, { allowMainnet: true })).rejects.toThrow(/signer is on mainnet/);
    const testnet = harness();
    const info = Object.assign(testnet.deps.info, { isTestnet: false });
    await expect(executePlan(plan, { ...testnet.deps, info })).rejects.toThrow(/info API is on mainnet/);
    expect([...unknown.actions, ...mainnetSigner.actions, ...testnet.actions]).toHaveLength(0);
    // The SDK adapters carry the flag from the transport.
    expect(sdkExchange({ config_: { transport: { isTestnet: true } } } as never).isTestnet).toBe(true);
    expect(sdkExchange({} as never).isTestnet).toBeUndefined();
    expect((sdkInfo({ request: async () => null, isTestnet: false }) as { isTestnet?: boolean }).isTestnet).toBe(false);
  });

  it('Calls: isolated leverage first, then the tagged IOC order, then TP/SL sized to the share, from the fill price', async () => {
    const { deps, actions } = harness();
    const plan = callPlan({ coin: 'ETH', side: 'up', marginUsd: 50, leverage: 5, goal: { usd: 25, px: 3_100 }, floor: { usd: 20, px: 2_900 } });
    const result = await executePlan(plan, deps);
    // Never 'positionTpsl' (it acts on the whole trade): sized, tagged, reduce-only triggers, grouping 'na'.
    expect(types(actions)).toEqual(['updateLeverage', 'order:na', 'order:na']);
    expect(actions[2].orders!.every((o) => parseCloid(String(o.c), USER)?.groupId === result.groupId)).toBe(true);
    expect(actions[0]).toEqual({ type: 'updateLeverage', asset: 1, isCross: false, leverage: 5 });
    const open = actions[1].orders![0];
    expect(open).toMatchObject({ a: 1, b: true, r: false, s: '0.0833', t: { limit: { tif: 'Ioc' } } });
    expect(parseCloid(String(open.c), USER)).toMatchObject({ mode: 'calls', leg: 0, groupId: result.groupId });
    // TP/SL priced from the fill (3003), for the filled size: fill ± dollars ÷ size.
    const [tp, sl] = actions[2].orders!;
    const size = 0.0833;
    expect(tp).toMatchObject({ b: false, r: true, s: '0.0833', t: { trigger: { isMarket: true, tpsl: 'tp', triggerPx: String(Number((3003 + 25 / size).toPrecision(5))) } } });
    expect(sl).toMatchObject({ b: false, r: true, t: { trigger: { tpsl: 'sl', triggerPx: String(Number((3003 - 20 / size).toPrecision(5))) } } });
    expect(result.legs.map((leg) => leg.status)).toEqual(['filled', 'placed', 'placed']);
    expect(result.legs[0]).toMatchObject({ coin: 'ETH', size: 0.0833, leg: 0 });
    expect((result.legs[0] as { avgPx: number }).avgPx).toBeCloseTo(3003, 6);
  });

  it('shares: opens on a coin another mode (or "other") holds on the same side; the other direction is refused in one line', async () => {
    const { deps, actions } = harness({ positions: [{ coin: 'BTC', size: 0.01, leverage: 2 }, { coin: 'SOL', size: -3 }] }, { rows: [row('BTC', 'packs', '11111111111111')] });
    const plan: OrderPlan = { mode: 'calls', legs: ['BTC', 'SOL', 'ETH'].map((coin) => ({ coin, side: 'up' as const, marginUsd: 20, leverage: 2, order: { type: 'market' as const } })) };
    const result = await executePlan(plan, deps);
    expect(result.legs[0]).toMatchObject({ status: 'filled', coin: 'BTC' });
    expect(result.legs[1]).toEqual({ status: 'error', coin: 'SOL', message: 'You’re Down on SOL. Pick Down, or close it first.', leg: 1 });
    expect(result.legs[2].status).toBe('filled');
    expect(actions.flatMap((a) => a.orders ?? []).map((o) => o.a)).toEqual([0, 1]);
    // BTC joins the coin's trade at its leverage (never changed under the Packs share); ETH is free and gets its own.
    expect(actions.filter((a) => a.type === 'updateLeverage').map((a) => a.asset)).toEqual([1]);
  });

  it('M1 · attributes a held coin by its opening fill, read with userFillsByTime from a start time (not the full history)', async () => {
    const now = Date.now();
    const { deps, infos } = harness({ positions: [{ coin: 'BTC', size: 0.001, entryPx: 99_000 }], fills: [fill('BTC', 0, 'B', 0.001, now - 5_000, cloid('calls', 'aaaaaaaaaaaaaa'))] });
    const result = await executePlan({ mode: 'calls', legs: [{ coin: 'BTC', side: 'down', reduceOnly: true, order: { type: 'market' } }] }, { ...deps }, { now: () => now });
    const read = infos.find((body) => body.type === 'userFillsByTime');
    expect(read).toMatchObject({ user: USER, startTime: now - UNKNOWN_FILLS_MS });
    expect(infos.some((body) => body.type === 'userFills')).toBe(false);
    expect(result.legs[0].status).toBe('filled');
  });

  it('M1 · a row loses to a newer untagged opening fill: the position was reopened outside the app and is left alone', async () => {
    const now = Date.now();
    const { deps, actions, infos } = harness(
      { positions: [{ coin: 'ETH', size: 0.1, entryPx: 3_000 }], fills: [fill('ETH', 0, 'B', 0.1, now - 10_000)] },
      { rows: [row('ETH', 'calls', 'aaaaaaaaaaaaaa', now - 600_000)] },
    );
    const result = await executePlan({ mode: 'calls', legs: [{ coin: 'ETH', side: 'down', reduceOnly: true, order: { type: 'trigger', kind: 'sl', triggerPrice: 2_800 } }] }, deps, { now: () => now });
    expect(infos.filter((body) => body.type === 'userFillsByTime')).toEqual([expect.objectContaining({ startTime: now - 601_000 })]);
    // The whole trade is the "other" share: Calls has no share to protect.
    expect(result.legs[0]).toMatchObject({ status: 'error', message: NO_SHARE });
    expect(actions).toHaveLength(0);
  });

  it('M3 · no fills read when no plan coin is held', async () => {
    const { deps, infos } = harness({ positions: [{ coin: 'SOL', size: 1 }] });
    await executePlan(callPlan({ coin: 'ETH', side: 'up', marginUsd: 20, leverage: 2 }), deps);
    expect(infos.some((body) => String(body.type).startsWith('userFills'))).toBe(false);
  });

  it('shares · two groups of one grouped mode share a coin on the same side; each claims its own share', async () => {
    const { deps, actions, claims } = harness({ positions: [{ coin: 'BTC', size: 0.001 }] }, { rows: [row('BTC', 'packs', '11111111111111')] });
    const plan: OrderPlan = { mode: 'packs', groupId: '22222222222222', legs: ['BTC', 'ETH'].map((coin) => ({ coin, side: 'up' as const, marginUsd: 20, leverage: 2, order: { type: 'market' as const } })) };
    const result = await executePlan(plan, deps);
    expect(result.legs.map((leg) => leg.status)).toEqual(['filled', 'filled']);
    expect(actions.flatMap((a) => a.orders ?? []).map((o) => o.a)).toEqual([0, 1]);
    expect(claims.map((c) => [c.coin, parseCloid(c.cloid, USER)?.groupId])).toEqual([['BTC', '22222222222222'], ['ETH', '22222222222222']]);
    // The same group may add.
    const same = harness({ positions: [{ coin: 'BTC', size: 0.001 }] }, { rows: [row('BTC', 'packs', '11111111111111')] });
    const added = await executePlan({ ...plan, groupId: '11111111111111' }, same.deps);
    expect(added.legs.map((leg) => leg.status)).toEqual(['filled', 'filled']);
  });

  it('skips legs under the minimum, unlisted coins and coins the region rules out', async () => {
    const { deps, actions } = harness({}, { extra: { allowedCoin: (coin) => coin !== 'SOL' } });
    const plan: OrderPlan = { mode: 'packs', legs: [
      { coin: 'BTC', side: 'up', marginUsd: 1, leverage: 2, order: { type: 'market' } },
      { coin: 'NOPE', side: 'up', marginUsd: 20, leverage: 2, order: { type: 'market' } },
      { coin: 'SOL', side: 'up', marginUsd: 20, leverage: 2, order: { type: 'market' } },
      { coin: 'ETH', side: 'up', marginUsd: 20, leverage: 2, order: { type: 'market' } },
    ] };
    const result = await executePlan(plan, deps);
    expect(result.legs.map((leg) => (leg.status === 'skipped' ? leg.reason : leg.status))).toEqual(['below-minimum', 'not-listed', 'region', 'filled']);
    expect(actions.filter((a) => a.type === 'order')).toHaveLength(1);
  });

  it('a coin whose leverage can’t be set gets no order', async () => {
    const { deps, actions } = harness({}, { leverageAnswer: (coin) => (coin === 'BTC' ? new Error('Leverage refused') : undefined) });
    const plan: OrderPlan = { mode: 'packs', legs: ['BTC', 'ETH'].map((coin) => ({ coin, side: 'down' as const, marginUsd: 20, leverage: 3, order: { type: 'market' as const } })) };
    const result = await executePlan(plan, deps);
    expect(result.legs[0]).toMatchObject({ status: 'error', message: expect.stringMatching(/Leverage not set/) });
    expect(result.legs[1].status).toBe('filled');
    expect(types(actions)).toEqual(['updateLeverage', 'updateLeverage', 'order:na']);
  });

  it('S10 · updateLeverage counts only when it answers status "ok"', async () => {
    const { deps, actions } = harness({}, { leverageAnswer: () => ({ status: 'err', response: 'Leverage too high' }) });
    const result = await executePlan(callPlan({ coin: 'ETH', side: 'up', marginUsd: 20, leverage: 2 }), deps);
    expect(result.legs[0]).toMatchObject({ status: 'error', message: expect.stringMatching(/Leverage not set/) });
    expect(types(actions)).toEqual(['updateLeverage']);
  });

  it('reads per-order errors from a thrown ApiRequestError (the SDK throws when any order fails)', async () => {
    const { deps } = harness();
    const failing = Object.assign(async (action: unknown) => {
      if ((action as Action).type !== 'order') return { status: 'ok' };
      throw Object.assign(new Error('Order 0: Insufficient margin'), { response: { status: 'ok', response: { type: 'order', data: { statuses: [{ error: 'Insufficient margin to place order.' }] } } } });
    }, { isTestnet: true });
    const result = await executePlan(callPlan({ coin: 'ETH', side: 'up', marginUsd: 20, leverage: 2 }), { ...deps, exchange: failing });
    expect(result.legs[0]).toMatchObject({ status: 'error', message: 'Insufficient margin to place order.' });
  });

  it('S5/S8 · the free start is spent by what filled and by resting orders when placed, never by failed orders', async () => {
    const fills: Array<{ coin: string; usd: number; opening: boolean; resting?: boolean }> = [];
    const { deps } = harness({}, { respond: (order) => (coinOf(order.a) === 'SOL' ? { error: 'No liquidity' } : undefined), extra: { onFill: (f) => fills.push(f) } });
    await executePlan({ mode: 'packs', legs: ['ETH', 'SOL'].map((coin) => ({ coin, side: 'up' as const, marginUsd: 20, leverage: 2, order: { type: 'market' as const } })) }, deps);
    await executePlan({ mode: 'steps', groupId: 'ladder', legs: [{ coin: 'BTC', side: 'up', size: 0.001, leverage: 2, order: { type: 'limit', price: 90_000 } }] }, deps);
    expect(fills).toHaveLength(2);
    expect(fills[0]).toMatchObject({ coin: 'ETH', opening: true });
    expect(fills[0].usd).toBeCloseTo(0.0133 * 3_003, 6);
    expect(fills[1]).toMatchObject({ coin: 'BTC', opening: true, resting: true, usd: 90 });
  });

  it('S8 · a linked batch prices each leg against the free start the earlier legs already use', async () => {
    const seen: Array<number | undefined> = [];
    const { deps } = harness({}, { extra: { builder: (q) => { if (!q.reduceOnly) seen.push(q.freeUsedUsd); return { b: `0x${'b1'.repeat(20)}`, f: 25 }; } } });
    await executePlan(pair(), deps);
    expect(seen).toEqual([undefined, 75]);
    // engineBuilder takes it off what is left: $100 left, $75 used by leg 1 → leg 2 ($75) is mostly charged.
    const builder = engineBuilder({ approvedTenths: 50, freeLeftUsd: () => 100 });
    const q = { coin: 'ETH', dex: '', notionalUsd: 75, postOnly: false, reduceOnly: false };
    const first = builder(q);
    const second = builder({ ...q, freeUsedUsd: 75 });
    if (first && second) expect(second.f).toBeGreaterThan(first.f);
  });

  it('S4 · a throwing onFill or storage note never stops results, claim release or TP/SL', async () => {
    let released: string[] = [];
    const { deps, actions } = harness({}, { respond: (order) => (coinOf(order.a) === 'SOL' ? { error: 'No liquidity' } : undefined), extra: {
      onFill: () => { throw new Error('storage full'); },
      release: async (cloids) => { released = cloids; },
    } });
    const plan = callPlan({ coin: 'ETH', side: 'up', marginUsd: 50, leverage: 5, goal: { usd: 25, px: 3_100 } });
    const result = await executePlan(plan, deps);
    expect(result.legs.map((leg) => leg.status)).toEqual(['filled', 'placed']);
    expect(types(actions)).toEqual(['updateLeverage', 'order:na', 'order:na']);
    const failed = await executePlan({ mode: 'packs', legs: ['SOL'].map((coin) => ({ coin, side: 'up' as const, marginUsd: 20, leverage: 2, order: { type: 'market' as const } })) }, deps);
    expect(failed.legs[0].status).toBe('error');
    expect(released).toHaveLength(1);
  });

  it('Rivals: opposite legs, half each, in ONE action; a half-open pair is closed again and checked', async () => {
    const { deps, actions, positions } = harness({}, { respond: (order, index) => (index === 1 ? { error: 'No liquidity' } : undefined) });
    const result = await executePlan(pair(), deps);
    expect(types(actions)).toEqual(['updateLeverage', 'updateLeverage', 'order:na', 'order:na']);
    expect(actions[2].orders!.map((o) => [o.a, o.b])).toEqual([[0, true], [1, false]]);
    const undo = actions[3].orders![0];
    expect(undo).toMatchObject({ a: 0, b: false, r: true, s: actions[2].orders![0].s });
    expect(result.legs[0]).toMatchObject({ status: 'error', message: expect.stringMatching(/Undone/) });
    expect(result.legs[1]).toMatchObject({ status: 'error', message: 'No liquidity' });
    expect(result.unbalanced).toBeUndefined();
    expect(positions.size).toBe(0);
  });

  it('M2 · a leg under 99% filled doesn’t count: both sides are undone', async () => {
    const { deps, positions } = harness({}, { respond: (_order, index) => (index === 1 ? { partial: 0.9 } : undefined) });
    const result = await executePlan(pair(), deps);
    expect(result.legs.map((leg) => leg.status === 'error' && leg.message)).toEqual(['Undone: the other side didn’t open.', 'Undone: the other side didn’t open.']);
    expect(result.unbalanced).toBeUndefined();
    expect(positions.size).toBe(0);
    // 99.5% is a fill.
    const ok = harness({}, { respond: (_order, index) => (index === 1 ? { partial: 0.995 } : undefined) });
    expect((await executePlan(pair(), ok.deps)).legs.map((leg) => leg.status)).toEqual(['filled', 'filled']);
  });

  it('M2 · an undo that doesn’t close is retried wider, then what is still open is returned in `unbalanced`', async () => {
    const { deps, actions, positions } = harness({}, { respond: (order, index) => (index === 1 || order.r ? { error: 'No liquidity' } : undefined) });
    const result = await executePlan(pair(), deps);
    const undos = actions.filter((a) => a.type === 'order' && a.orders![0].r);
    expect(undos).toHaveLength(3); // 2% and 5% from the answers, then once more after the account check
    const btc = positions.get('BTC')!.size;
    expect(result.unbalanced).toEqual([{ coin: 'BTC', size: btc }]);
    expect(result.legs[0]).toMatchObject({ status: 'error', message: 'Couldn’t undo: close BTC' });
  });

  it('M2/S6 · on a timeout the orders are looked up by cloid (orderStatus, asked again after 1.5 s); a filled one is undone', async () => {
    const { deps, infos, positions } = harness({}, { respond: (_order, index) => (index === 0 ? { timeout: 'filled' } : index === 1 ? { timeout: 'none' } : undefined) });
    const waits: number[] = [];
    const result = await executePlan(pair(), deps, { sleep: async (ms) => { waits.push(ms); } });
    // The unknown one is asked twice (after a 1.5 s wait); the filled one once.
    expect(infos.filter((body) => body.type === 'orderStatus')).toHaveLength(3);
    expect(waits).toEqual([1_500]);
    expect(result.legs[0]).toMatchObject({ status: 'error', message: expect.stringMatching(/Undone/) });
    // In a linked batch an unknown cloid stays unknown (never "Not placed."); the account check found nothing open.
    expect(result.legs[1]).toMatchObject({ status: 'error', message: NOT_CONFIRMED });
    expect(result.warnings).toContain('ETH not confirmed');
    expect(positions.size).toBe(0);
    expect(result.unbalanced).toBeUndefined();
  });

  it('M2 · an order with no answer at all that did fill is found on the account and closed', async () => {
    const { deps, positions } = harness({}, { respond: (_order, index) => (index === 0 ? { timeout: 'lost' } : index === 1 ? { error: 'No liquidity' } : undefined) });
    const result = await executePlan(pair(), deps, instant);
    expect(positions.size).toBe(0);
    expect(result.legs[0]).toMatchObject({ status: 'error', message: expect.stringMatching(/Undone/) });
    expect(result.unbalanced).toBeUndefined();
  });

  it('M2 · when the account can’t be read after an undo, the filled size is reported as unchecked in `unbalanced`', async () => {
    const { deps } = harness({}, { respond: (order, index) => (index === 1 || order.r ? { error: 'No liquidity' } : undefined) });
    let reads = 0;
    const info = Object.assign(async (body: Record<string, unknown>) => {
      if (body.type === 'clearinghouseState' && ++reads > 1) throw new Error('down');
      return deps.info(body);
    }, { isTestnet: true }) as EngineDeps['info'];
    const result = await executePlan(pair(), { ...deps, info });
    expect(result.unbalanced?.[0]).toMatchObject({ coin: 'BTC' });
    expect(result.unbalanced![0].size).toBeGreaterThan(0);
    expect(result.legs[0]).toMatchObject({ status: 'error', message: 'Couldn’t confirm: check BTC' });
    expect(result.warnings).toContain('Couldn’t check the undo: look at your positions');
  });

  it('Rivals: if one side can’t go before sending (against the coin’s trade), nothing is sent', async () => {
    const { deps, actions } = harness({ positions: [{ coin: 'ETH', size: 1 }] }, { rows: [row('ETH', 'packs', '11111111111111')] });
    const result = await executePlan(pair('pair-2'), deps);
    expect(actions).toHaveLength(0);
    expect(result.legs[1]).toMatchObject({ status: 'error', message: 'You’re Up on ETH. Pick Up, or close it first.' });
    expect(result.legs[0]).toMatchObject({ status: 'error', message: 'Not sent: the other side can’t open.' });
  });

  it('S9 · claim-first: free coins are claimed before leverage or orders; refused coins are skipped; unused claims released', async () => {
    const calls: string[] = [];
    let claimed: Array<{ coin: string; cloid: string }> = [];
    let released: string[] = [];
    const { deps, actions } = harness({}, {
      respond: (order) => (coinOf(order.a) === 'SOL' ? { error: 'No liquidity' } : undefined),
      extra: {
        claim: async (claims) => { calls.push('claim'); claimed = claims; return { refused: [{ coin: 'BTC', ownerMode: 'steps' }] }; },
        release: async (cloids) => { released = cloids; },
      },
    });
    const wrapped = Object.assign(async (action: unknown) => { calls.push((action as Action).type); return deps.exchange(action); }, { isTestnet: true });
    const plan: OrderPlan = { mode: 'packs', legs: ['BTC', 'ETH', 'SOL'].map((coin) => ({ coin, side: 'up' as const, marginUsd: 20, leverage: 2, order: { type: 'market' as const } })) };
    const result = await executePlan(plan, { ...deps, exchange: wrapped });
    expect(calls[0]).toBe('claim');
    expect(claimed.map((c) => c.coin)).toEqual(['BTC', 'ETH', 'SOL']);
    expect(claimed.every((c) => parseCloid(c.cloid, USER)?.mode === 'packs')).toBe(true);
    expect(result.legs[0]).toMatchObject({ status: 'skipped', reason: 'in-use', ownerMode: 'steps' });
    expect(actions.filter((a) => a.type === 'updateLeverage').map((a) => a.asset)).toEqual([1, 5]);
    // SOL's order failed: its claim is released; ETH filled and keeps it.
    expect(released).toEqual([claimed[2].cloid]);
    // A linked plan with a refused coin sends nothing.
    const linked = harness({}, { extra: { claim: async () => ({ refused: [{ coin: 'ETH', ownerMode: 'other' }] }), release: async () => undefined } });
    const none = await executePlan(pair('pair-3'), linked.deps);
    expect(linked.actions).toHaveLength(0);
    expect(none.legs[0]).toMatchObject({ status: 'error' });
  });

  it('Steps: resting limits, each tagged with its own leg', async () => {
    const { deps, actions } = harness();
    const plan: OrderPlan = { mode: 'steps', groupId: 'ladder', legs: [2_900, 2_800, 2_700].map((price) => ({ coin: 'ETH', side: 'up' as const, size: 0.01, leverage: 2, order: { type: 'limit' as const, price } })) };
    const result = await executePlan(plan, deps);
    expect(types(actions)).toEqual(['updateLeverage', 'order:na', 'order:na', 'order:na']);
    expect(result.legs.every((leg) => leg.status === 'resting')).toBe(true);
    expect(actions.slice(1).map((a) => parseCloid(String(a.orders![0].c), USER)?.leg)).toEqual([0, 1, 2]);
  });

  it('Cruise: 1× isolated on a HIP-3 market, after the unified-account check', async () => {
    let checked = 0;
    const { deps, actions } = harness({}, { extra: { ensureHip3: async () => { checked += 1; } } });
    const result = await executePlan({ mode: 'cruise', legs: [{ coin: 'xyz:GOLD', side: 'up', marginUsd: 50, leverage: 1, order: { type: 'market' } }] }, deps);
    expect(checked).toBe(1);
    expect(actions[0]).toEqual({ type: 'updateLeverage', asset: 110_003, isCross: false, leverage: 1 });
    expect(result.legs[0].status).toBe('filled');
  });

  it('adds the builder fee from deps.builder: the opening value for opens, 0 for closes', async () => {
    const seen: Array<{ notionalUsd: number; reduceOnly: boolean }> = [];
    const { deps, actions } = harness({}, { extra: { builder: (q) => { seen.push({ notionalUsd: q.notionalUsd, reduceOnly: q.reduceOnly }); return { b: `0x${'b1'.repeat(20)}`, f: 25 }; } } });
    await executePlan(callPlan({ coin: 'SOL', side: 'down', marginUsd: 20, leverage: 5, goal: { usd: 10, px: 140 } }), deps);
    expect(seen).toEqual([{ notionalUsd: 100, reduceOnly: false }, { notionalUsd: 0, reduceOnly: true }]);
    expect(actions.filter((a) => a.type === 'order').every((a) => (a.builder as { f: number }).f === 25)).toBe(true);
  });

  it('S3 · TP/SL: the new one is placed first, then only OUR older one of that kind (same mode and group) is cancelled', async () => {
    const group = 'aaaaaaaaaaaaaa';
    const { deps, actions } = harness(
      {
        positions: [{ coin: 'ETH', size: 0.1, entryPx: 3_000 }],
        fills: [fill('ETH', 0, 'B', 0.1, Date.now() - 3_000_000, cloid('calls', group))],
        orders: [
          { coin: 'ETH', oid: 55, isTrigger: true, reduceOnly: true, orderType: 'Take Profit Market', cloid: cloid('calls', group, 1) },
          { coin: 'ETH', oid: 56, isTrigger: true, reduceOnly: true, orderType: 'Take Profit Market', cloid: null },
          { coin: 'ETH', oid: 57, isTrigger: true, reduceOnly: true, orderType: 'Take Profit Market', cloid: cloid('calls', group, 1, OTHER_USER) },
          { coin: 'ETH', oid: 58, isTrigger: true, reduceOnly: true, orderType: 'Stop Market', cloid: cloid('calls', group, 2) },
        ],
      },
      { rows: [row('ETH', 'calls', group)] },
    );
    const result = await executePlan({ mode: 'calls', legs: [{ coin: 'ETH', side: 'down', reduceOnly: true, order: { type: 'trigger', kind: 'tp', triggerPrice: 3_300 } }] }, deps);
    expect(types(actions)).toEqual(['order:na', 'cancel']);
    expect(actions[0].orders![0]).toMatchObject({ r: true, s: '0.1000' });
    expect(parseCloid(String(actions[0].orders![0].c), USER)?.groupId).toBe(group);
    expect(actions[1].cancels).toEqual([{ a: 1, o: 55 }]);
    expect(result.legs[0].status).toBe('placed');
  });

  it('S3 · if the new TP/SL fails, the old one stays', async () => {
    const group = 'aaaaaaaaaaaaaa';
    const { deps, actions } = harness(
      { positions: [{ coin: 'ETH', size: 0.1, entryPx: 3_000 }], orders: [{ coin: 'ETH', oid: 55, isTrigger: true, reduceOnly: true, orderType: 'Take Profit Market', cloid: cloid('calls', group, 1) }] },
      { rows: [row('ETH', 'calls', group)], respond: () => ({ error: 'Invalid TP/SL price.' }) },
    );
    const result = await executePlan({ mode: 'calls', legs: [{ coin: 'ETH', side: 'down', reduceOnly: true, order: { type: 'trigger', kind: 'tp', triggerPrice: 3_300 } }] }, deps);
    expect(types(actions)).toEqual(['order:na']);
    expect(result.legs[0]).toMatchObject({ status: 'error', message: 'Invalid TP/SL price.' });
    expect(result.warnings).toBeUndefined();
  });

  it('reads markets from the info API when the page doesn’t pass them (HIP-3 ids offset)', async () => {
    const info = (async (body: Record<string, unknown>) => {
      if (body.type === 'perpDexs') return [null, { name: 'abc' }, { name: 'xyz' }];
      if (body.type === 'metaAndAssetCtxs' && !body.dex) return [{ universe: [{ name: 'BTC', szDecimals: 5, maxLeverage: 40 }, { name: 'OLD', szDecimals: 1, maxLeverage: 3, isDelisted: true }] }, [{ markPx: '100000', midPx: '100010' }, { markPx: '1' }]];
      if (body.type === 'metaAndAssetCtxs' && body.dex === 'xyz') return [{ universe: [{ name: 'xyz:TSLA', szDecimals: 3, maxLeverage: 10 }, { name: 'xyz:GOLD', szDecimals: 4, maxLeverage: 20, growthMode: 'enabled' }] }, [{ markPx: '400', midPx: null }, { markPx: '2600' }]];
      throw new Error('unexpected');
    }) as EngineDeps['info'];
    const markets = await loadEngineMarkets(info, ['BTC', 'xyz:GOLD', 'OLD']);
    expect(markets.get('BTC')).toMatchObject({ asset: 0, markPx: 100_010, dex: '' });
    expect(markets.get('xyz:GOLD')).toMatchObject({ asset: 120_001, markPx: 2_600, dex: 'xyz', growthMode: true });
    expect(markets.has('OLD')).toBe(false);
  });
});

describe('engine · strict review fixes', () => {
  it('MUST-1 · fills are paged by 2,000 from the last fill’s time; an incomplete read fails closed (plan refused)', async () => {
    const page = (from: number, count: number) => Array.from({ length: count }, (_, i) => ({ ...fill('ETH', 0, 'B', 1, from + i), tid: from + i }));
    const asked: number[] = [];
    const info = (async (body: Record<string, unknown>) => {
      const from = Number(body.startTime);
      asked.push(from);
      return asked.length < 3 ? page(from, 2_000) : page(from, 10);
    }) as EngineDeps['info'];
    const fills = await loadFillsSince(info, USER, 1_000);
    expect(asked).toEqual([1_000, 2_999, 4_998]);
    expect(fills).toHaveLength(2_000 + 1_999 + 9); // the boundary fill comes back on the next page and is dropped
    // Always full: after 5 pages (Hyperliquid's 10,000-fill history) the read throws.
    const endless = (async (body: Record<string, unknown>) => page(Number(body.startTime), 2_000)) as EngineDeps['info'];
    await expect(loadFillsSince(endless, USER, 0)).rejects.toThrow(/Too many fills/);
    // A full page all at one millisecond makes no progress: throws.
    const stuck = (async () => Array.from({ length: 2_000 }, (_, i) => ({ ...fill('ETH', 0, 'B', 1, 5), tid: i }))) as EngineDeps['info'];
    await expect(loadFillsSince(stuck, USER, 5)).rejects.toThrow(/Too many fills/);
    // executePlan on a held coin whose fills can't be read completely sends nothing.
    const h = harness({ positions: [{ coin: 'ETH', size: 0.1 }], fills: page(0, 2_000) });
    const infoAll = Object.assign(async (body: Record<string, unknown>) => (body.type === 'userFillsByTime' ? page(Number(body.startTime), 2_000) : h.deps.info(body)), { isTestnet: true }) as EngineDeps['info'];
    await expect(executePlan({ mode: 'calls', legs: [{ coin: 'ETH', side: 'down', reduceOnly: true, order: { type: 'market' } }] }, { ...h.deps, info: infoAll })).rejects.toThrow(/Too many fills/);
    expect(h.actions).toHaveLength(0);
  });

  it('MUST-2 · an info API that doesn’t state its network is refused, like the signer', async () => {
    const { deps, actions } = harness();
    const info = (async (body: Record<string, unknown>) => deps.info(body)) as EngineDeps['info'];
    await expect(executePlan(callPlan({ coin: 'BTC', side: 'up', marginUsd: 20, leverage: 5 }), { ...deps, info })).rejects.toThrow(/info API doesn’t say its network/);
    await expect(closeGroup('rivals', 'x', { ...deps, info })).rejects.toThrow(/info API/);
    await expect(cancelGroup('rivals', 'x', { ...deps, info })).rejects.toThrow(/info API/);
    expect(actions).toHaveLength(0);
  });

  it('shares · a fresh claim of another plan no longer blocks; its waiting orders in the other direction do', async () => {
    const now = Date.now();
    const tabA = row('BTC', 'steps', 'aaaaaaaaaaaaaa', now - 2_000);
    const { deps, claims } = harness({}, { rows: [tabA] });
    const result = await executePlan(callPlan({ coin: 'BTC', side: 'up', marginUsd: 20, leverage: 5 }), deps, { now: () => now });
    expect(result.legs[0].status).toBe('filled');
    expect(claims.map((c) => parseCloid(c.cloid, USER)?.mode)).toEqual(['calls']);
    // Steps' waiting buys on BTC: a Down open is refused; an Up one joins at the coin's leverage (not set again).
    const waiting = { orders: [{ coin: 'BTC', oid: 9, cloid: cloid('steps', 'aaaaaaaaaaaaaa'), side: 'B' as const }], coinLeverage: { BTC: { type: 'isolated' as const, value: 3 } } };
    const down = harness(waiting, { rows: [tabA] });
    const refused = await executePlan(callPlan({ coin: 'BTC', side: 'down', marginUsd: 20, leverage: 5 }), down.deps, { now: () => now });
    expect(refused.legs[0]).toMatchObject({ status: 'error', message: 'You’re Up on BTC. Pick Up, or close it first.' });
    expect(down.actions).toHaveLength(0);
    const up = harness(waiting, { rows: [tabA] });
    expect((await executePlan(callPlan({ coin: 'BTC', side: 'up', marginUsd: 20, leverage: 2 }), up.deps, { now: () => now })).legs[0].status).toBe('filled');
    expect(types(up.actions)).toEqual(['order:na', 'updateIsolatedMargin']);
    expect(up.infos.some((body) => body.type === 'activeAssetData' && body.coin === 'BTC')).toBe(true);
    // An untagged waiting order in the other direction refuses too; one of unknown direction fails closed.
    const untagged = harness({ orders: [{ coin: 'ETH', oid: 3, cloid: null, side: 'A' }, { coin: 'SOL', oid: 4, cloid: null }] });
    const both = await executePlan({ mode: 'calls', legs: ['ETH', 'SOL'].map((coin) => ({ coin, side: 'up' as const, marginUsd: 20, leverage: 2, order: { type: 'market' as const } })) }, untagged.deps);
    expect(both.legs.map((leg) => leg.status === 'error' && leg.message)).toEqual(['You’re Down on ETH. Pick Down, or close it first.', 'Cancel the open orders on SOL first.']);
  });

  it('S9 · plans with opening legs need deps.claim; closes don’t', async () => {
    const { deps, actions } = harness({ positions: [{ coin: 'ETH', size: 0.1 }] }, { rows: [row('ETH', 'calls', 'aaaaaaaaaaaaaa')] });
    await expect(executePlan(callPlan({ coin: 'BTC', side: 'up', marginUsd: 20, leverage: 5 }), { ...deps, claim: undefined })).rejects.toThrow(/deps\.claim/);
    expect(actions).toHaveLength(0);
    const close = await executePlan({ mode: 'calls', legs: [{ coin: 'ETH', side: 'down', reduceOnly: true, order: { type: 'market' } }] }, { ...deps, claim: undefined });
    expect(close.legs[0].status).toBe('filled');
  });

  it('S2 · on a free coin ALL our leftover reduce-only orders (any mode or group) are cancelled first; untagged ones refuse the leg', async () => {
    const mine = harness({ orders: [
      { coin: 'ETH', oid: 41, isTrigger: true, reduceOnly: true, orderType: 'Stop Market', cloid: cloid('packs', 'dddddddddddddd', 3) },
      { coin: 'ETH', oid: 44, isTrigger: true, reduceOnly: true, orderType: 'Stop Market', cloid: cloid('calls', 'eeeeeeeeeeeeee', 1) },
      { coin: 'SOL', oid: 42, isTrigger: true, reduceOnly: true, orderType: 'Stop Market', cloid: cloid('calls', 'aaaaaaaaaaaaaa', 1, OTHER_USER) },
    ] });
    const result = await executePlan({ mode: 'packs', groupId: 'dddddddddddddd', legs: ['ETH', 'SOL'].map((coin) => ({ coin, side: 'up' as const, marginUsd: 20, leverage: 2, order: { type: 'market' as const } })) }, mine.deps);
    // Another mode's leftover stop (44) would sell part of the new trade: it goes too.
    expect(mine.actions[0]).toEqual({ type: 'cancel', cancels: [{ a: 1, o: 41 }, { a: 1, o: 44 }] });
    expect(result.legs[0].status).toBe('filled');
    expect(result.legs[1]).toMatchObject({ status: 'error', message: 'Cancel the open orders on SOL first.' });
    expect(mine.actions.flatMap((a) => a.orders ?? []).map((o) => o.a)).toEqual([1]);
    // A linked plan with a blocked coin sends nothing.
    const linked = harness({ orders: [{ coin: 'ETH', oid: 43, isTrigger: true, reduceOnly: true, orderType: 'Take Profit Market', cloid: null }] });
    const none = await executePlan(pair('pair-9'), linked.deps);
    expect(linked.actions).toHaveLength(0);
    expect(none.legs.every((leg) => leg.status === 'error')).toBe(true);
  });

  it('review 6 Dec · a second share never joins a trade with a legacy whole-position target/stop (positionTpsl)', async () => {
    const now = Date.now();
    const account = {
      positions: [{ coin: 'ETH', size: 0.1, entryPx: 3_000 }], fills: [fill('ETH', 0, 'B', 0.1, now - 60_000, cloid('calls', 'aaaaaaaaaaaaaa'))],
      orders: [{ coin: 'ETH', oid: 51, cloid: null, reduceOnly: true, isTrigger: true, orderType: 'Stop Market', side: 'A' as const, isPositionTpsl: true }],
    };
    const h = harness(account);
    const result = await executePlan({ mode: 'packs', groupId: 'dddddddddddddd', legs: [{ coin: 'ETH', side: 'up', marginUsd: 20, leverage: 2, order: { type: 'market' } }] }, h.deps);
    expect(result.legs[0]).toMatchObject({ status: 'error', message: 'Remove the old target/stop on ETH first.' });
    expect(h.actions).toHaveLength(0);
    // The coin's only share adds to itself (its own old target/stop).
    const own = harness(account);
    const added = await executePlan(callPlan({ coin: 'ETH', side: 'up', marginUsd: 20, leverage: 2, groupId: 'aaaaaaaaaaaaaa' }), own.deps);
    expect(added.legs[0].status).toBe('filled');
  });

  it('S6 · an order Hyperliquid doesn’t know after the retry is "Not placed." outside linked batches', async () => {
    const { deps, infos } = harness({}, { respond: () => ({ timeout: 'none' }) });
    const result = await executePlan(callPlan({ coin: 'ETH', side: 'up', marginUsd: 20, leverage: 2 }), deps, instant);
    expect(infos.filter((body) => body.type === 'orderStatus')).toHaveLength(2);
    expect(result.legs[0]).toMatchObject({ status: 'error', message: 'Not placed.' });
  });

  it('NIT · validatePlan(garbage) is a refusal, not a TypeError', async () => {
    const { deps } = harness();
    await expect(executePlan(null as never, deps)).rejects.toBeInstanceOf(PlanError);
    await expect(executePlan({ mode: 'calls', legs: [null, { coin: 'BTC' }] } as never, deps)).rejects.toBeInstanceOf(PlanError);
  });

  it('NIT · a target or stop on the wrong side of the price is refused', async () => {
    const group = 'aaaaaaaaaaaaaa';
    const { deps, actions } = harness({ positions: [{ coin: 'ETH', size: 0.1, entryPx: 3_000 }] }, { rows: [row('ETH', 'calls', group)] });
    const result = await executePlan({ mode: 'calls', legs: [
      { coin: 'ETH', side: 'down', reduceOnly: true, order: { type: 'trigger', kind: 'tp', triggerPrice: 2_800 } },
      { coin: 'ETH', side: 'down', reduceOnly: true, order: { type: 'trigger', kind: 'sl', triggerPrice: 3_200 } },
    ] }, deps);
    expect(result.legs[0]).toMatchObject({ status: 'error', message: 'Target is on the wrong side of the price.' });
    expect(result.legs[1]).toMatchObject({ status: 'error', message: 'Stop is on the wrong side of the price.' });
    expect(actions).toHaveLength(0);
  });
});

describe('engine · cancelGroup(mode, groupId)', () => {
  it('cancels only our tagged resting orders of that mode + group on every dex, leaves positions, releases free claims', async () => {
    const group = 'cccccccccccccc';
    let released: string[] = [];
    const ladder = [cloid('steps', group, 0), cloid('steps', group, 1)];
    const bank = cloid('steps', group, 2);
    const { deps, actions, infos } = harness(
      {
        positions: [{ coin: 'BTC', size: 0.002 }],
        orders: [
          { coin: 'ETH', oid: 1, cloid: ladder[0] },
          { coin: 'ETH', oid: 2, cloid: ladder[1] },
          { coin: 'BTC', oid: 3, cloid: bank, reduceOnly: true },
          { coin: 'xyz:GOLD', oid: 4, cloid: cloid('steps', 'dddddddddddddd') },
          { coin: 'SOL', oid: 5, cloid: cloid('steps', group, 3, OTHER_USER) },
          { coin: 'DOGE', oid: 6, cloid: cloid('packs', group) },
          { coin: 'SOL', oid: 7, cloid: null },
        ],
      },
      { extra: { dexes: ['xyz'], release: async (cloids) => { released = cloids; } } },
    );
    const result = await cancelGroup('steps', group, deps);
    expect(infos.filter((body) => body.type === 'frontendOpenOrders').map((body) => body.dex ?? '')).toEqual(['', 'xyz']);
    // Only the waiting OPENING orders; BTC's stop keeps protecting the ladder's share.
    expect(types(actions)).toEqual(['cancelByCloid']);
    expect((actions[0].cancels as Array<{ cloid: string }>).map((c) => c.cloid)).toEqual(ladder);
    expect(result).toMatchObject({ mode: 'steps', groupId: group, legs: [], cancelled: 2, network: 'testnet' });
    // ETH holds no position: its claim goes.
    expect(released).toEqual(ladder);
    expect(result.warnings).toBeUndefined();
  });

  it('shares · a leftover TP/SL of the group on a coin with no position is cancelled once no entry is left there', async () => {
    const group = 'cccccccccccccc';
    const [entry, stop, solStop, btcStop] = [0, 4, 5, 6].map((leg) => cloid('steps', group, leg));
    const { deps, actions } = harness({ positions: [{ coin: 'BTC', size: 0.002 }], orders: [
      { coin: 'ETH', oid: 1, cloid: entry }, { coin: 'ETH', oid: 2, cloid: stop, reduceOnly: true, isTrigger: true },
      { coin: 'SOL', oid: 3, cloid: solStop, reduceOnly: true, isTrigger: true }, { coin: 'BTC', oid: 4, cloid: btcStop, reduceOnly: true, isTrigger: true },
    ] });
    const result = await cancelGroup('steps', group, deps);
    expect(types(actions)).toEqual(['cancelByCloid', 'cancelByCloid']);
    // BTC is held: its stop stays.
    expect((actions[1].cancels as Array<{ cloid: string }>).map((c) => c.cloid)).toEqual([stop, solStop]);
    expect(result.cancelled).toBe(3);
  });

  it('same network guard; says when there is nothing to cancel', async () => {
    const { deps, actions } = harness();
    await expect(cancelGroup('steps', 'x', { ...deps, network: 'mainnet' })).rejects.toThrow(/allowMainnet/);
    expect(await cancelGroup('steps', 'x', deps)).toMatchObject({ legs: [], cancelled: 0, warnings: ['Nothing to cancel in this group.'] });
    expect(actions).toHaveLength(0);
  });
});

describe('engine · closeGroup(mode, groupId) (linked close)', () => {
  it('S2/S8 · cancels the group’s resting orders by cloid on every dex, then closes its positions in full', async () => {
    const group = 'cccccccccccccc';
    const { deps, actions, infos } = harness(
      {
        positions: [{ coin: 'BTC', size: 0.002 }, { coin: 'ETH', size: -0.5 }, { coin: 'SOL', size: 4 }],
        orders: [
          { coin: 'ETH', oid: 1, cloid: cloid('rivals', group, 1) },
          { coin: 'xyz:GOLD', oid: 3, cloid: cloid('rivals', group, 2) },
          { coin: 'SOL', oid: 2, cloid: cloid('packs', 'dddddddddddddd') },
          { coin: 'DOGE', oid: 4, cloid: cloid('steps', group) },
        ],
      },
      { rows: [row('BTC', 'rivals', group), row('ETH', 'rivals', group), row('SOL', 'packs', 'dddddddddddddd')], extra: { dexes: ['xyz'] } },
    );
    const result = await closeGroup('rivals', group, deps);
    // closeGroup reads every dex the app shows (then executePlan reads the close plan's own).
    expect(infos.filter((body) => body.type === 'frontendOpenOrders').map((body) => body.dex ?? '').slice(0, 2)).toEqual(['', 'xyz']);
    expect(result).toMatchObject({ mode: 'rivals', groupId: group, cancelled: 2 });
    expect(actions[0]).toMatchObject({ type: 'cancelByCloid', cancels: [{ asset: 1 }, { asset: 110_003 }] });
    const orders = actions.filter((a) => a.type === 'order').map((a) => a.orders![0]);
    expect(orders.map((o) => [o.a, o.b, o.r, o.s])).toEqual([[0, false, true, '0.00200'], [1, true, true, '0.5000']]);
    expect(actions.some((a) => a.type === 'updateLeverage')).toBe(false);
    expect(result.legs.map((leg) => leg.status)).toEqual(['filled', 'filled']);
  });

  it('S3/S2 · closes first, then cancels the TP/SL only where the position is gone; a coin still open keeps its TP/SL', async () => {
    const group = 'cccccccccccccc';
    const btcStop = cloid('rivals', group, 2);
    const { deps, actions } = harness(
      {
        positions: [{ coin: 'BTC', size: 0.002 }, { coin: 'ETH', size: -0.5 }],
        orders: [
          { coin: 'BTC', oid: 1, cloid: btcStop, isTrigger: true, reduceOnly: true, orderType: 'Stop Market' },
          { coin: 'ETH', oid: 2, cloid: cloid('rivals', group, 3), isTrigger: true, reduceOnly: true, orderType: 'Stop Market' },
        ],
      },
      { rows: [row('BTC', 'rivals', group), row('ETH', 'rivals', group)], respond: (order) => (coinOf(order.a) === 'ETH' ? { partial: 0.5 } : undefined) },
    );
    const result = await closeGroup('rivals', group, deps);
    expect(types(actions)).toEqual(['order:na', 'order:na', 'cancelByCloid']);
    // Only BTC's stop goes: ETH is still half open and keeps its stop.
    expect((actions[2].cancels as Array<{ cloid: string }>).map((c) => c.cloid)).toEqual([btcStop]);
    expect(result.cancelled).toBe(1);
    expect(result.warnings).toEqual(['ETH not fully closed']);
  });

  it('M4 · leaves a coin whose position another group of the mode reopened (the group has no share)', async () => {
    const group = 'cccccccccccccc';
    const now = Date.now();
    const { deps, actions } = harness(
      { positions: [{ coin: 'BTC', size: 0.002 }], fills: [fill('BTC', 0, 'B', 0.002, now - 1_000, cloid('rivals', 'eeeeeeeeeeeeee'))] },
      { rows: [row('BTC', 'rivals', group, now - 600_000)] },
    );
    const result = await closeGroup('rivals', group, deps);
    expect(actions).toHaveLength(0);
    expect(result).toMatchObject({ legs: [], warnings: ['Nothing open in this group.'] });
  });

  it('needs the testnet guard, and says when nothing is open', async () => {
    const { deps, actions } = harness();
    await expect(closeGroup('rivals', 'x', { ...deps, network: 'mainnet' })).rejects.toThrow(/allowMainnet/);
    expect(await closeGroup('rivals', 'x', deps)).toMatchObject({ legs: [], cancelled: 0, warnings: ['Nothing open in this group.'] });
    expect(actions).toHaveLength(0);
  });
});

describe('engine · pre-mainnet SHOULDs (S1–S4 + nits)', () => {
  const G = 'abababababab01';
  /** deps.exchange that answers some actions itself and passes the rest on (keeps the network flag). */
  const wrapExchange = (deps: EngineDeps, answer: (action: Action) => unknown) => Object.assign(async (raw: unknown) => {
    const own = answer(raw as Action);
    return own === undefined ? deps.exchange(raw) : own;
  }, { isTestnet: true }) as EngineDeps['exchange'];

  it('S1 · a close goes on when the position table can’t be read (rows = [], ownership from the fills); an opening plan fails closed', async () => {
    const now = Date.now();
    const { deps, actions } = harness(
      { positions: [{ coin: 'BTC', size: 0.002 }], fills: [fill('BTC', 0, 'B', 0.002, now - 60_000, cloid('calls', G))] },
      { extra: { positions: async () => { throw new Error('Too many requests.'); } } },
    );
    const close = await executePlan(closePlan('calls', [{ coin: 'BTC', size: 0.002 }]), deps);
    expect(close.legs[0]).toMatchObject({ status: 'filled', coin: 'BTC' });
    expect(actions.filter((a) => a.type === 'order')[0].orders![0]).toMatchObject({ r: true, b: false });
    // A close on a position opened outside the app is still refused (fills say "other": Calls has no share).
    const outside = harness({ positions: [{ coin: 'ETH', size: 1 }], fills: [fill('ETH', 0, 'B', 1, now - 60_000)] }, { extra: { positions: async () => { throw new Error('busy'); } } });
    expect((await executePlan(closePlan('calls', [{ coin: 'ETH', size: 1 }]), outside.deps)).legs[0]).toMatchObject({ status: 'error', message: NO_SHARE });
    expect(outside.actions).toHaveLength(0);
    await expect(executePlan(callPlan({ coin: 'SOL', side: 'up', marginUsd: 20, leverage: 2 }), deps)).rejects.toThrow(/Too many requests/);
  });

  it('S1 · closeGroup falls back to the fills when the table is missing or can’t be read', async () => {
    const now = Date.now();
    for (const positions of [undefined, async () => { throw new Error('busy'); }]) {
      const { deps, actions } = harness(
        {
          positions: [{ coin: 'BTC', size: 0.002 }, { coin: 'ETH', size: -0.5 }, { coin: 'SOL', size: 2 }],
          fills: [
            fill('BTC', 0, 'B', 0.002, now - 60_000, cloid('rivals', G, 0)),
            fill('ETH', 0, 'A', 0.5, now - 60_000),
            fill('SOL', 0, 'B', 2, now - 60_000, cloid('rivals', 'eeeeeeeeeeeeee', 0)),
          ],
          orders: [{ coin: 'BTC', oid: 1, cloid: cloid('rivals', G, 2), isTrigger: true, reduceOnly: true, orderType: 'Stop Market' }],
        },
        { extra: { positions } },
      );
      const result = await closeGroup('rivals', G, deps);
      const orders = actions.filter((a) => a.type === 'order').map((a) => a.orders![0]);
      expect(orders.map((o) => coinOf(o.a))).toEqual(['BTC']);
      expect(result.legs).toMatchObject([{ status: 'filled', coin: 'BTC' }]);
      expect(types(actions)).toEqual(['order:na', 'cancelByCloid']);
      expect(result.cancelled).toBe(1);
    }
  });

  it('S2 · the region rule stops opening legs only: closes and TP/SL on an open position still go (geo blocked)', async () => {
    const now = Date.now();
    const blocked = { allowedCoin: () => false };
    const held = () => harness({ positions: [{ coin: 'BTC', size: 0.002, entryPx: 100_000 }] }, { rows: [row('BTC', 'calls', G, now - 600_000)], extra: blocked });
    const close = held();
    const closed = await executePlan(closePlan('calls', [{ coin: 'BTC', size: 0.002 }]), close.deps);
    expect(closed.legs.map((leg) => leg.status)).toEqual(['filled']);
    const stop = held();
    const stopped = await executePlan({ mode: 'calls', legs: [{ coin: 'BTC', side: 'down', order: { type: 'trigger', triggerPrice: 90_000, kind: 'sl' } }] }, stop.deps);
    expect(stopped.legs.map((leg) => leg.status)).toEqual(['placed']);
    // Opening legs are still refused, and an allowedCoin that throws counts as not allowed.
    const open = harness({}, { extra: { allowedCoin: () => { throw new Error('geo down'); } } });
    const opened = await executePlan(callPlan({ coin: 'ETH', side: 'up', marginUsd: 20, leverage: 2 }), open.deps);
    expect(opened.legs[0]).toMatchObject({ status: 'skipped', reason: 'region' });
    expect(open.actions).toHaveLength(0);
  });

  it('S2 · closeGroup keeps nothing it can’t keep: a coin still open with no TP/SL is flagged unprotected', async () => {
    const { deps } = harness({ positions: [{ coin: 'ETH', size: -0.5 }] }, { rows: [row('ETH', 'rivals', G)], respond: () => ({ partial: 0.5 }) });
    const result = await closeGroup('rivals', G, deps);
    expect(result.warnings).toEqual(['ETH unprotected: not fully closed']);
  });

  it('S3 · sdkExchange refuses a client that acts for a vault or another account, and copies the transport host', async () => {
    const calls: string[] = [];
    const base = { order: async () => { calls.push('order'); return { status: 'ok' }; }, updateLeverage: async () => ({}), cancel: async () => ({}), cancelByCloid: async () => ({}) };
    const transport = { isTestnet: true, apiUrl: 'https://api.hyperliquid-testnet.xyz' };
    expect(() => sdkExchange({ ...base, config_: { transport, defaultVaultAddress: '0x00000000000000000000000000000000000000cc' } } as never)).toThrow(/vault/);
    expect(() => sdkExchange({ ...base, config_: { transport, multiSigUser: '0x00000000000000000000000000000000000000cc' } } as never)).toThrow(/vault/);
    const client = { ...base, config_: { transport } as Record<string, unknown> };
    const exchange = sdkExchange(client as never);
    expect([exchange.isTestnet, exchange.apiUrl]).toEqual([true, 'https://api.hyperliquid-testnet.xyz']);
    await exchange({ type: 'order', orders: [] });
    await expect(exchange({ type: 'order', orders: [], vaultAddress: '0x00000000000000000000000000000000000000cc' })).rejects.toThrow(/vault/);
    // Set later on the same client: refused on send.
    client.config_.defaultVaultAddress = '0x00000000000000000000000000000000000000cc';
    await expect(exchange({ type: 'order', orders: [] })).rejects.toThrow(/vault/);
    expect(calls).toEqual(['order']);
    expect(sdkInfo({ request: async () => null, isTestnet: true, apiUrl: new URL('https://api.hyperliquid-testnet.xyz') }).apiUrl).toBe('https://api.hyperliquid-testnet.xyz/');
  });

  it('NIT · apiUrl check: a signer or info API pointed at the other network’s host is refused before any read', async () => {
    const plan = callPlan({ coin: 'BTC', side: 'up', marginUsd: 20, leverage: 5 });
    const wrong = harness();
    Object.assign(wrong.deps.exchange, { apiUrl: 'https://api.hyperliquid.xyz' });
    await expect(executePlan(plan, wrong.deps)).rejects.toThrow(/signer talks to api\.hyperliquid\.xyz/);
    const wrongInfo = harness();
    Object.assign(wrongInfo.deps.info, { apiUrl: 'https://evil.example' });
    await expect(executePlan(plan, wrongInfo.deps)).rejects.toThrow(/info API talks to evil\.example/);
    await expect(cancelGroup('steps', G, wrongInfo.deps)).rejects.toThrow(/info API/);
    expect([...wrong.infos, ...wrongInfo.infos]).toHaveLength(0);
    const right = harness();
    Object.assign(right.deps.exchange, { apiUrl: 'https://api.hyperliquid-testnet.xyz' });
    Object.assign(right.deps.info, { apiUrl: 'https://api.hyperliquid-testnet.xyz/' });
    expect((await executePlan(plan, right.deps)).legs[0].status).toBe('filled');
  });

  it('S4 · closeGroup keeps a coin’s TP/SL when its entry orders couldn’t be cancelled', async () => {
    const entry = cloid('rivals', G, 1);
    const stopOrder = { coin: 'BTC', oid: 2, cloid: cloid('rivals', G, 2), isTrigger: true, reduceOnly: true, orderType: 'Stop Market' };
    const { deps, actions } = harness({ positions: [{ coin: 'BTC', size: 0.002 }], orders: [{ coin: 'BTC', oid: 1, cloid: entry }, stopOrder] }, { rows: [row('BTC', 'rivals', G)] });
    const exchange = wrapExchange(deps, (action) => (action.type === 'cancelByCloid' && (action.cancels as Array<{ cloid: string }>).some((c) => c.cloid === entry)
      ? (actions.push(action), { status: 'ok', response: { type: 'cancel', data: { statuses: [{ error: 'Something went wrong' }] } } })
      : undefined));
    const result = await closeGroup('rivals', G, { ...deps, exchange });
    // Entry cancel (failed), the close; the stop is NOT cancelled.
    expect(types(actions)).toEqual(['cancelByCloid', 'order:na']);
    expect(result.legs[0].status).toBe('filled');
    expect(result.cancelled).toBe(0);
    expect(result.warnings).toEqual(['1 resting order(s) not cancelled']);
    // Same, with no TP/SL at all: the order still resting may open without one.
    const bare = harness({ positions: [{ coin: 'BTC', size: 0.002 }], orders: [{ coin: 'BTC', oid: 1, cloid: entry }] }, { rows: [row('BTC', 'rivals', G)] });
    const bareResult = await closeGroup('rivals', G, { ...bare.deps, exchange: wrapExchange(bare.deps, (action) => (action.type === 'cancelByCloid' ? { status: 'ok', response: { type: 'cancel', data: { statuses: [{ error: 'x' }] } } } : undefined)) });
    expect(bareResult.warnings).toEqual(['BTC unprotected: order still open', '1 resting order(s) not cancelled']);
  });

  it('NIT · release keeps the claim of a `placed` order and of an order whose outcome is unknown ("Not confirmed")', async () => {
    let released: string[] = [];
    const placed = harness({}, { respond: () => 'waitingForFill', extra: { release: async (cloids) => { released = cloids; } } });
    const placedResult = await executePlan(callPlan({ coin: 'ETH', side: 'up', marginUsd: 20, leverage: 2 }), placed.deps);
    expect(placedResult.legs[0].status).toBe('placed');
    expect(released).toEqual([]);
    const lost = harness({}, { respond: () => ({ timeout: 'lost' }), extra: { release: async (cloids) => { released = cloids; } } });
    const lostResult = await executePlan(callPlan({ coin: 'ETH', side: 'up', marginUsd: 20, leverage: 2 }), lost.deps, instant);
    expect(lostResult.legs[0]).toMatchObject({ status: 'error', message: NOT_CONFIRMED });
    expect(lostResult.warnings).toEqual(['ETH not confirmed']);
    expect(released).toEqual([]);
    // A plain refusal still releases.
    const refused = harness({}, { respond: () => ({ error: 'Insufficient margin' }), extra: { release: async (cloids) => { released = cloids; } } });
    await executePlan(callPlan({ coin: 'ETH', side: 'up', marginUsd: 20, leverage: 2 }), refused.deps);
    expect(released).toHaveLength(1);
  });

  it('NIT · a builder that throws or answers garbage means no builder, never a failed order', async () => {
    for (const builder of [() => { throw new Error('storage'); }, () => ({ b: 'nope', f: 5 }), () => ({ b: '0x0000000000000000000000000000000000000001', f: Number.NaN })]) {
      const { deps, actions } = harness({}, { extra: { builder: builder as never } });
      const result = await executePlan(callPlan({ coin: 'ETH', side: 'up', marginUsd: 20, leverage: 2 }), deps);
      expect(result.legs[0].status).toBe('filled');
      expect(actions.find((a) => a.type === 'order')).not.toHaveProperty('builder');
    }
    expect(engineBuilder({ approvedTenths: 50, freeLeftUsd: () => { throw new Error('storage'); } })({ coin: 'ETH', dex: '', notionalUsd: 100, postOnly: false, reduceOnly: false })).toBeNull();
  });
});

describe('engine · final strict review (M1, M2, SHOULDs, NITs)', () => {
  const G = 'cdcdcdcdcdcdcd';
  const btcStop = () => ({ coin: 'BTC', oid: 2, cloid: cloid('rivals', G, 2), isTrigger: true, reduceOnly: true, orderType: 'Stop Market' });

  it('M1 · a HIP-3 dex the network doesn’t have (io on testnet) is never read: closeGroup, cancelGroup, executePlan', async () => {
    const { deps, infos } = harness(
      { positions: [{ coin: 'BTC', size: 0.002 }], orders: [{ coin: 'ETH', oid: 1, cloid: cloid('steps', G) }] },
      { rows: [row('BTC', 'rivals', G)], perpDexs: ['xyz'], extra: { dexes: ['xyz', 'io'] } },
    );
    await cancelGroup('steps', G, deps);
    await closeGroup('rivals', G, deps);
    await executePlan(callPlan({ coin: 'io:OAI', side: 'up', marginUsd: 20, leverage: 2 }), deps);
    const reads = infos.filter((body) => body.type === 'clearinghouseState' || body.type === 'frontendOpenOrders');
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.some((body) => body.dex === 'io')).toBe(false);
    expect(reads.some((body) => body.dex === 'xyz')).toBe(true);
    // One perpDexs read per info API (cached).
    expect(infos.filter((body) => body.type === 'perpDexs')).toHaveLength(1);
    // Default dexes (HIP3_DEXES = xyz,io) are filtered the same way.
    const plain = harness({}, { perpDexs: ['xyz'] });
    await cancelGroup('steps', G, plain.deps);
    expect(plain.infos.some((body) => body.dex === 'io')).toBe(false);
    // An unreadable perpDexs answer fails closed; no HIP-3 dex wanted → no read at all.
    const broken = Object.assign(async () => ({ nope: true }), { isTestnet: true }) as EngineDeps['info'];
    await expect(networkDexes(broken, ['xyz'])).rejects.toThrow(/markets list/);
    expect(await networkDexes(broken, ['', ''])).toEqual([]);
  });

  it('M2 · a stale table without the coin: the group’s TP/SL + open position → the position is closed first, its TP/SL only then', async () => {
    const now = Date.now();
    const account = () => ({ positions: [{ coin: 'BTC', size: 0.002 }], orders: [btcStop()], fills: [fill('BTC', 0, 'B', 0.002, now - 60_000, cloid('rivals', G, 0))] });
    const { deps, actions } = harness(account(), { rows: [] });
    const result = await closeGroup('rivals', G, deps);
    expect(types(actions)).toEqual(['order:na', 'cancelByCloid']);
    expect(result.legs[0]).toMatchObject({ status: 'filled', coin: 'BTC' });
    expect(result.cancelled).toBe(1);
    // Same, but the close fails: nothing is cancelled and the coin is named.
    const failing = harness(account(), { rows: [], respond: () => ({ error: 'No liquidity' }) });
    const failed = await closeGroup('rivals', G, failing.deps);
    expect(types(failing.actions)).toEqual(['order:na']);
    expect(failed.cancelled).toBe(0);
    expect(failed.warnings).toContain('BTC not fully closed');
  });

  it('shares · the group’s TP/SL on a coin where it has no share (someone else holds the trade) are leftovers: cancelled, the trade untouched', async () => {
    const now = Date.now();
    const other = harness({ positions: [{ coin: 'BTC', size: 0.002 }], orders: [btcStop()], fills: [fill('BTC', 0, 'B', 0.002, now - 60_000)] }, { rows: [] });
    const left = await closeGroup('rivals', G, other.deps);
    expect(types(other.actions)).toEqual(['cancelByCloid']);
    expect(left).toMatchObject({ legs: [], cancelled: 1 });
    expect(other.positions.get('BTC')?.size).toBe(0.002);
  });

  it('M2 · re-read fails after the close: a share the answer says is closed loses its TP/SL; one not confirmed keeps them', async () => {
    const make = () => harness({ positions: [{ coin: 'BTC', size: 0.002 }], orders: [btcStop()] }, { rows: [row('BTC', 'rivals', G)] });
    const downAfter = (deps: EngineDeps) => {
      let reads = 0;
      return Object.assign(async (body: Record<string, unknown>) => {
        if (body.type === 'clearinghouseState' && !body.dex && ++reads > 1) throw new Error('down');
        return deps.info(body);
      }, { isTestnet: true }) as EngineDeps['info'];
    };
    const filled = make();
    const result = await closeGroup('rivals', G, { ...filled.deps, info: downAfter(filled.deps) });
    expect(types(filled.actions)).toEqual(['order:na', 'cancelByCloid']);
    expect(result.warnings).toContain('Couldn’t check the close: look at your positions');
    const lost = harness({ positions: [{ coin: 'BTC', size: 0.002 }], orders: [btcStop()] }, { rows: [row('BTC', 'rivals', G)], respond: () => ({ timeout: 'lost' }) });
    const kept = await closeGroup('rivals', G, { ...lost.deps, info: downAfter(lost.deps) }, instant);
    expect(types(lost.actions)).toEqual(['order:na']);
    expect(kept.warnings).toEqual(expect.arrayContaining(['Couldn’t check the close: look at your positions', 'BTC not fully closed', 'BTC not confirmed']));
  });

  it('N5 · no table and a position whose opening fill can’t be found: "Couldn’t check this group."', async () => {
    const { deps, actions } = harness({ positions: [{ coin: 'BTC', size: 0.002 }], fills: [] }, { extra: { positions: undefined } });
    const result = await closeGroup('rivals', G, deps);
    expect(result.warnings).toEqual([CANT_CHECK_GROUP]);
    expect(actions).toHaveLength(0);
  });

  it('S1 · an untagged trigger that can open (not reduce-only) makes a free coin "other"; reduce-only orders never claim', () => {
    const owners = coinOwners({ address: USER, positions: [], openOrders: [
      { coin: 'BTC', cloid: null, isTrigger: true, reduceOnly: false },
      { coin: 'ETH', cloid: null, isTrigger: true, reduceOnly: true },
      { coin: 'SOL', cloid: cloid('steps', G), isTrigger: true, reduceOnly: false },
    ] });
    expect(owners.get('BTC')).toMatchObject([{ mode: 'other' }]);
    expect(owners.has('ETH')).toBe(false);
    expect(owners.get('SOL')).toMatchObject([{ mode: 'steps', resting: true }]);
  });

  it('S5 · an action refused over its builder fee is sent once more without it; other action-level refusals are every order’s error', async () => {
    const builder = () => ({ b: '0x0000000000000000000000000000000000000001' as const, f: 5 });
    const { deps, actions, infos } = harness({}, { extra: { builder } });
    const exchange = Object.assign(async (raw: unknown) => {
      const action = raw as Action;
      if (action.type === 'order' && action.builder) { actions.push(action); return { status: 'err', response: 'Builder fee has not been approved.' }; }
      return deps.exchange(raw);
    }, { isTestnet: true }) as EngineDeps['exchange'];
    const result = await executePlan(callPlan({ coin: 'ETH', side: 'up', marginUsd: 20, leverage: 2 }), { ...deps, exchange });
    expect(result.legs[0].status).toBe('filled');
    expect(result.warnings).toEqual([BUILDER_SKIPPED]);
    const orders = actions.filter((a) => a.type === 'order');
    expect(orders.map((a) => Boolean(a.builder))).toEqual([true, false]);
    expect(orders[0].orders![0].c).toBe(orders[1].orders![0].c);
    // Any other action-level refusal: a short error on each order, no orderStatus lookups.
    const refused = harness();
    const refusing = Object.assign(async (raw: unknown) => ((raw as Action).type === 'order' ? { status: 'err', response: 'User or API Wallet does not exist.' } : refused.deps.exchange(raw)), { isTestnet: true }) as EngineDeps['exchange'];
    const answer = await executePlan(callPlan({ coin: 'ETH', side: 'up', marginUsd: 20, leverage: 2 }), { ...refused.deps, exchange: refusing });
    expect(answer.legs[0]).toMatchObject({ status: 'error', message: 'User or API Wallet does not exist.' });
    expect(refused.infos.some((body) => body.type === 'orderStatus')).toBe(false);
    expect(infos.some((body) => body.type === 'orderStatus')).toBe(false);
  });

  it('S6 · a linked plan opens each coin once', () => {
    const plan: OrderPlan = { mode: 'rivals', groupId: G, linkedClose: true, legs: [
      { coin: 'BTC', side: 'up', marginUsd: 25, leverage: 3, order: { type: 'market' } },
      { coin: 'BTC', side: 'up', marginUsd: 25, leverage: 3, order: { type: 'market' } },
      { coin: 'ETH', side: 'down', marginUsd: 25, leverage: 3, order: { type: 'market' } },
    ] };
    expect(validatePlan(plan)).toContain('BTC: a linked plan opens each coin once');
    expect(validatePlan(pair())).toEqual([]);
  });

  it('S7 · an old TP/SL already gone (filled, cancelled, never placed) counts as removed', async () => {
    const group = 'aaaaaaaaaaaaaa';
    const { deps } = harness(
      { positions: [{ coin: 'ETH', size: 0.1, entryPx: 3_000 }], orders: [{ coin: 'ETH', oid: 55, isTrigger: true, reduceOnly: true, orderType: 'Take Profit Market', cloid: cloid('calls', group, 1) }] },
      { rows: [row('ETH', 'calls', group)] },
    );
    const exchange = Object.assign(async (raw: unknown) => ((raw as Action).type === 'cancel'
      ? { status: 'ok', response: { type: 'cancel', data: { statuses: [{ error: 'Order was never placed, already canceled, or filled. asset=1' }] } } }
      : deps.exchange(raw)), { isTestnet: true }) as EngineDeps['exchange'];
    const result = await executePlan({ mode: 'calls', legs: [{ coin: 'ETH', side: 'down', reduceOnly: true, order: { type: 'trigger', kind: 'tp', triggerPrice: 3_300 } }] }, { ...deps, exchange });
    expect(result.legs[0].status).toBe('placed');
    expect(result.warnings).toBeUndefined();
  });

  it('N2 · stable short leg messages', async () => {
    const one = harness({}, { leverageAnswer: () => new Error('Leverage refused: something long from the API') });
    expect((await executePlan(callPlan({ coin: 'ETH', side: 'up', marginUsd: 20, leverage: 2 }), one.deps)).legs[0]).toMatchObject({ status: 'error', message: LEVERAGE_NOT_SET });
    const linked = harness({}, { leverageAnswer: (coin) => (coin === 'BTC' ? new Error('no') : undefined) });
    const pairResult = await executePlan(pair(), linked.deps);
    expect(pairResult.legs.map((leg) => (leg.status === 'error' ? leg.message : leg.status))).toEqual(['Not sent: BTC leverage not set.', 'Not sent: BTC leverage not set.']);
  });

  it('N4 · a release that throws synchronously is a warning, never a crash', async () => {
    const { deps } = harness({}, { respond: () => ({ error: 'Insufficient margin' }), extra: { release: (() => { throw new Error('sync'); }) as never } });
    const result = await executePlan(callPlan({ coin: 'ETH', side: 'up', marginUsd: 20, leverage: 2 }), deps);
    expect(result.warnings).toEqual(['Some coins stay reserved for a minute.']);
  });
});

describe('engine · shares (phase 1): several modes on one coin', () => {
  const CALLS = 'aaaaaaaaaaaaaa';
  const PACK = 'bbbbbbbbbbbbbb';
  const t0 = Date.now() - 600_000;
  /** BTC long 0.003 at 10×: Calls 0.002 (with its target), then a pack 0.001 (with its stop). */
  const twoShares = () => {
    const callsTp = cloid('calls', CALLS, 1);
    const packStop = cloid('packs', PACK, 2);
    const h = harness({
      positions: [{ coin: 'BTC', size: 0.003, entryPx: 100_000, leverage: 10 }],
      fills: [
        { ...fill('BTC', 0, 'B', 0.002, t0, cloid('calls', CALLS)), px: '100000' },
        { ...fill('BTC', 0.002, 'B', 0.001, t0 + 1_000, cloid('packs', PACK)), px: '100000' },
      ],
      orders: [
        { coin: 'BTC', oid: 11, cloid: callsTp, isTrigger: true, reduceOnly: true, orderType: 'Take Profit Market' },
        { coin: 'BTC', oid: 12, cloid: packStop, isTrigger: true, reduceOnly: true, orderType: 'Stop Market' },
      ],
    }, { rows: [row('BTC', 'calls', CALLS, t0 - 500), row('BTC', 'packs', PACK, t0 + 500)] });
    return { ...h, callsTp, packStop };
  };

  it('two modes, same coin, same side: both open (the second joins at the coin’s leverage, no leverage change)', async () => {
    const { deps, actions } = harness();
    expect((await executePlan(callPlan({ coin: 'BTC', side: 'up', marginUsd: 20, leverage: 10 }), deps)).legs[0].status).toBe('filled');
    const pack = await executePlan({ mode: 'packs', groupId: PACK, legs: [{ coin: 'BTC', side: 'up', marginUsd: 20, leverage: 10, order: { type: 'market' } }] }, deps);
    expect(pack.legs[0].status).toBe('filled');
    expect(types(actions)).toEqual(['updateLeverage', 'order:na', 'order:na']);
    // The opposite side is refused with one line, whoever asks.
    const down = await executePlan({ mode: 'rivals', groupId: 'cccccccccccccc', legs: [{ coin: 'BTC', side: 'down', marginUsd: 20, leverage: 3, order: { type: 'market' } }] }, deps);
    expect(down.legs[0]).toMatchObject({ status: 'error', message: 'You’re Up on BTC. Pick Up, or close it first.' });
    expect(actions).toHaveLength(3);
  });

  it('closing one share leaves the other share and its TP/SL', async () => {
    const { deps, actions, positions, packStop } = twoShares();
    const result = await closeGroup('packs', PACK, deps);
    expect(types(actions)).toEqual(['order:na', 'cancelByCloid']);
    const close = actions[0].orders![0];
    expect(close).toMatchObject({ a: 0, b: false, r: true, s: '0.00100' });
    expect(parseCloid(String(close.c), USER)).toMatchObject({ mode: 'packs', groupId: PACK });
    // Only the pack's stop is cancelled; the Calls target and share stay.
    expect((actions[1].cancels as Array<{ cloid: string }>).map((c) => c.cloid)).toEqual([packStop]);
    expect(positions.get('BTC')?.size).toBe(0.002);
    expect(result).toMatchObject({ cancelled: 1 });
    expect(result.warnings).toBeUndefined();
    // A Calls close (no size: its whole share; or a size past it) never takes more than the Calls share.
    const calls = twoShares();
    const closed = await executePlan(closePlan('calls', [{ coin: 'BTC', size: 0.003 }]), calls.deps);
    expect(closed.legs[0]).toMatchObject({ status: 'filled', size: 0.002 });
    expect(calls.actions[0].orders![0]).toMatchObject({ s: '0.00200', r: true });
  });

  it('TP/SL are sized to the share after the fill, never the whole trade, and re-priced from the share’s entry', async () => {
    const { deps, actions } = twoShares();
    // Calls adds $20 at 10× (0.002 BTC filled at 100,100) with a +$10 goal: its share is now 0.004 of a 0.005 trade.
    const result = await executePlan(callPlan({ coin: 'BTC', side: 'up', marginUsd: 20, leverage: 10, goal: { usd: 10, px: 105_000 } }), deps);
    expect(types(actions)).toEqual(['order:na', 'order:na', 'cancel']);
    const tp = actions[1].orders![0];
    expect(tp).toMatchObject({ b: false, r: true, s: '0.00400', t: { trigger: { tpsl: 'tp' } } });
    expect(parseCloid(String(tp.c), USER)).toMatchObject({ mode: 'calls', groupId: CALLS });
    const entry = (0.002 * 100_000 + 0.002 * 100_100) / 0.004;
    expect(Number((tp.t.trigger as { triggerPx: string }).triggerPx)).toBe(Number((entry + 10 / 0.004).toPrecision(5)));
    // Only the Calls share's older target is replaced; the pack's stop is not touched.
    expect(actions[2].cancels).toEqual([{ a: 0, o: 11 }]);
    expect(result.legs.map((leg) => leg.status)).toEqual(['filled', 'placed']);
    // A target on an existing share with a size past it is capped at the share.
    const capped = twoShares();
    await executePlan({ mode: 'packs', groupId: PACK, legs: [{ coin: 'BTC', side: 'down', size: 0.003, order: { type: 'trigger', kind: 'sl', triggerPrice: 90_000 } }] }, capped.deps);
    expect(capped.actions[0].orders![0]).toMatchObject({ s: '0.00100', r: true });
    expect(capped.actions[0].grouping).toBe('na');
  });

  it('leverage: a share joining at a higher coin leverage gets isolated margin so its margin is what the user put in', async () => {
    const { deps, actions } = twoShares();
    // Cruise-like 2× $20 on a 10× coin: 0.0004 BTC filled at 100,100 → margin 40.04 ÷ 2 = 20.02, Hyperliquid holds 4.004.
    const result = await executePlan({ mode: 'cruise', legs: [{ coin: 'BTC', side: 'up', marginUsd: 20, leverage: 2, order: { type: 'market' } }] }, deps);
    expect(result.legs[0]).toMatchObject({ status: 'filled', size: 0.0004 });
    expect(types(actions)).toEqual(['order:na', 'updateIsolatedMargin']);
    expect(actions[1]).toEqual({ type: 'updateIsolatedMargin', asset: 0, isBuy: true, ntli: Math.round(0.0004 * 100_100 * (1 / 2 - 1 / 10) * 1e6) });
    // A coin at a LOWER leverage than the plan's: no top-up (and no leverage change).
    const low = harness({ positions: [{ coin: 'ETH', size: 0.1, leverage: 2 }] });
    await executePlan(callPlan({ coin: 'ETH', side: 'up', marginUsd: 20, leverage: 5 }), low.deps);
    expect(types(low.actions)).toEqual(['order:na']);
    // The top-up refused: the trade stays, one warning.
    const refused = harness({ positions: [{ coin: 'ETH', size: 0.1, leverage: 10 }] }, { marginAnswer: () => ({ status: 'err', response: 'Insufficient margin' }) });
    const warned = await executePlan(callPlan({ coin: 'ETH', side: 'up', marginUsd: 20, leverage: 2 }), refused.deps);
    expect(warned.legs[0].status).toBe('filled');
    expect(warned.warnings).toEqual(['ETH margin not added']);
  });

  it('leverage: a coin on cross margin, or whose leverage can’t be read, gets no joining order', async () => {
    const cross = harness({ positions: [{ coin: 'ETH', size: 0.1, cross: true }] });
    const result = await executePlan(callPlan({ coin: 'ETH', side: 'up', marginUsd: 20, leverage: 2 }), cross.deps);
    expect(result.legs[0]).toMatchObject({ status: 'error', message: 'Your ETH trade uses cross margin. Close it first.' });
    expect(cross.actions).toHaveLength(0);
    const unread = harness({ orders: [{ coin: 'SOL', oid: 1, cloid: null, side: 'B' }] });
    const info = Object.assign(async (body: Record<string, unknown>) => (body.type === 'activeAssetData' ? { nope: true } : unread.deps.info(body)), { isTestnet: true }) as EngineDeps['info'];
    const refused = await executePlan(callPlan({ coin: 'SOL', side: 'up', marginUsd: 20, leverage: 2 }), { ...unread.deps, info });
    expect(refused.legs[0]).toMatchObject({ status: 'error', message: LEVERAGE_NOT_SET });
    expect(unread.actions).toHaveLength(0);
  });

  it('a manual close on Hyperliquid shrinks every share pro rata: each close takes back only what is left of its share', async () => {
    const { deps, actions } = harness({
      positions: [{ coin: 'BTC', size: 0.002 }],
      fills: [
        fill('BTC', 0, 'B', 0.002, t0, cloid('calls', CALLS)),
        fill('BTC', 0.002, 'B', 0.002, t0 + 1_000, cloid('packs', PACK)),
        fill('BTC', 0.004, 'A', 0.002, t0 + 2_000), // closed half on Hyperliquid's own page
      ],
    }, { rows: [row('BTC', 'calls', CALLS, t0 - 500), row('BTC', 'packs', PACK, t0 + 500)] });
    await closeGroup('packs', PACK, deps);
    expect(actions.find((a) => a.type === 'order')!.orders![0]).toMatchObject({ s: '0.00100', r: true });
  });
});
