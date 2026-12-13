import { describe, expect, it } from 'vitest';
import { closedInFull, shareSizeText } from '../src/lib/hyperliquid';
import { isOldIndexViolation, OLD_OPEN_INDEX } from '../src/server/markets-positions';
import { versionStep } from '../src/lib/app-version';
import { sweepAccount, triggerSweepEngine } from '../src/server/markets-trigger-sweep';
import { sweepDelay, SWEEP_GAP_MS } from '../src/lib/markets/trigger-sweep-client';
import { SWEEP_SETTLE_MS } from '../src/lib/markets/engine/trigger-sweep';
import { makeCloid } from '../src/lib/markets/engine/tags';
import { WeightBudget, type EngineContext } from '../src/server/worker/core';

/** Phase 1 shares · fixes from the 6 Dec review (findings 1, 4, 7). */

describe('closes compare with what was sent (finding 4)', () => {
  it('a remainder under one size step is closed; never "partly closed" because of rounding', () => {
    // Share 0.00149 on a 0.001 step: 0.001 is sent and fills; 0.00049 left is under a step.
    expect(shareSizeText(0.00149, 3)).toBe('0.001');
    expect(closedInFull(0.00149, 0.001, 3)).toBe(true);
    // Rounded up to the nearest step (0.0026 → 0.003) and filled: closed.
    expect(closedInFull(-0.0026, 0.003, 3)).toBe(true);
    // A real partial fill: 0.003 of 0.005 left 0.002 (two steps).
    expect(closedInFull(0.005, 0.003, 3)).toBe(false);
    // Dust under half a step: nothing to send, nothing filled, closed.
    expect(shareSizeText(0.0004, 3)).toBe('0.000');
    expect(closedInFull(0.0004, 0, 3)).toBe(true);
    // Whole-trade close: roundSize floors 1.23456 to 1.2345 on 4 decimals.
    expect(closedInFull(1.23456, 1.2345, 4)).toBe(true);
    expect(closedInFull(1.23456, 1.2, 4)).toBe(false);
  });
});

describe('rolling deploy (finding 7)', () => {
  it('recognises a unique violation on the old one-row-per-coin index only', () => {
    expect(isOldIndexViolation({ code: '23505', constraint: OLD_OPEN_INDEX })).toBe(true);
    expect(isOldIndexViolation({ code: '23505', message: `duplicate key value violates unique constraint "${OLD_OPEN_INDEX}"` })).toBe(true);
    expect(isOldIndexViolation({ code: '23505', constraint: 'arcto_mode_positions_share_idx' })).toBe(false);
    expect(isOldIndexViolation({ code: '40001', constraint: OLD_OPEN_INDEX })).toBe(false);
    expect(isOldIndexViolation(null)).toBe(false);
  });

  it('app version: the first answer is ours; a new one must be seen twice in a row', () => {
    let step = versionStep({ mine: null, pending: null }, 'd1');
    expect(step).toEqual({ state: { mine: 'd1', pending: null }, outdated: false });
    step = versionStep(step.state, 'd2');
    expect(step.outdated).toBe(false);
    // The old one answers once more during the switch: not outdated, pending cleared.
    step = versionStep(step.state, 'd1');
    expect(step).toEqual({ state: { mine: 'd1', pending: null }, outdated: false });
    step = versionStep(versionStep(step.state, 'd2').state, 'd2');
    expect(step.outdated).toBe(true);
    // No version (local): never outdated.
    expect(versionStep({ mine: null, pending: null }, null).outdated).toBe(false);
  });
});

describe('trigger sweep · executors (finding 1)', () => {
  it('browser: each sweep settles after the activity and keeps its gap', () => {
    expect(sweepDelay(100_000, 0)).toBe(SWEEP_SETTLE_MS + 2_000);
    expect(sweepDelay(100_000, 99_000)).toBe(Math.max(SWEEP_SETTLE_MS + 2_000, 99_000 + SWEEP_GAP_MS - 100_000));
  });

  const U = '0x00000000000000000000000000000000000000aa';
  const NOW = 2_000_000_000_000;
  const GA = 'aaaaaaaaaaaaaa';
  const GB = 'bbbbbbbbbbbbbb';
  const tag = (mode: 'calls' | 'packs', groupId: string, leg: number) => makeCloid({ mode, groupId, leg, address: U });
  const order = (oid: number, cloid: string, type: 'Take Profit Market' | 'Stop Market', sz: string) => ({
    coin: 'BTC', oid, cloid, side: 'A', sz, limitPx: '90', triggerPx: type === 'Stop Market' ? '95' : '110', isTrigger: true, reduceOnly: true,
    isPositionTpsl: false, orderType: type, tif: null, timestamp: NOW - 120_000,
  });
  // Packs A (0.5) and Calls B (1.0); A's target filled; then a manual close on Hyperliquid took 0.5 pro rata.
  const fills = [
    { coin: 'BTC', cloid: tag('packs', GA, 0), startPosition: '0', side: 'B', sz: '0.5', time: NOW - 600_000, px: '100', tid: 1 },
    { coin: 'BTC', cloid: tag('calls', GB, 0), startPosition: '0.5', side: 'B', sz: '1', time: NOW - 500_000, px: '100', tid: 2 },
    { coin: 'BTC', cloid: tag('packs', GA, 64), startPosition: '1.5', side: 'A', sz: '0.5', time: NOW - 400_000, px: '110', tid: 3 },
    { coin: 'BTC', cloid: null, startPosition: '1', side: 'A', sz: '0.5', time: NOW - 300_000, px: '105', tid: 4 },
  ];
  const info = (orders: unknown[]) => (async (body: Record<string, unknown>) => {
    if (body.type === 'frontendOpenOrders') return orders;
    if (body.type === 'clearinghouseState') return { assetPositions: [{ position: { coin: 'BTC', szi: '0.5', entryPx: '100', leverage: { type: 'isolated', value: 5 } } }] };
    if (body.type === 'userFillsByTime') return fills;
    if (body.type === 'metaAndAssetCtxs') return [{ universe: [{ name: 'BTC', szDecimals: 3, maxLeverage: 40 }] }, [{ markPx: '105', midPx: '105' }]];
    throw new Error(`unexpected ${String(body.type)}`);
  }) as <T>(body: Record<string, unknown>) => Promise<T>;
  const orders = [order(1, tag('packs', GA, 128), 'Stop Market', '0.5'), order(2, tag('calls', GB, 1), 'Take Profit Market', '1'), order(3, tag('calls', GB, 2), 'Stop Market', '1')];

  it('server: A’s stop is cancelled; B’s target and stop are re-placed at B’s size (new first, then the old cancelled)', async () => {
    const calls: string[] = [];
    const deps = {
      rows: async () => [{ address: U, coin: 'BTC', mode: 'calls' as const, groupId: GB, openedAt: NOW - 700_000 }],
      place: async (_u: string, o: { sz: string; trigger: { tpsl: string } | null; cloid: string }) => { calls.push(`place ${o.trigger?.tpsl} ${o.sz}`); },
      cancel: async (_u: string, o: { oid: number }) => { calls.push(`cancel ${o.oid}`); },
      log: () => undefined,
    };
    const { done } = await sweepAccount(U, info(orders), deps, NOW);
    expect(done.map((a) => a.type)).toEqual(['cancel', 'resize', 'resize']);
    expect(calls).toEqual(['cancel 1', 'place tp 0.500', 'cancel 2', 'place sl 0.500', 'cancel 3']);
  });

  it('server engine: nothing with the kill switch off; reads stop when the weight budget is spent', async () => {
    let reads = 0;
    const counted = (async (body: Record<string, unknown>) => { reads += 1; return info(orders)(body); }) as EngineContext['info'];
    const engine = triggerSweepEngine({
      network: 'testnet', accounts: async () => [U], rows: async () => [],
      place: async () => undefined, cancel: async () => undefined,
    });
    const ctx = (budget: number, canTrade = true): EngineContext => {
      const b = new WeightBudget(600, () => NOW);
      b.take(600 - budget);
      return { network: 'testnet', now: NOW, mids: new Map(), budget: b, canTrade, info: counted };
    };
    expect(await engine.tick(ctx(600, false))).toEqual({ acted: 0, checked: 0 });
    expect(reads).toBe(0);
    expect(await engine.tick(ctx(10))).toEqual({ acted: 0, checked: 0 });
    expect(reads).toBe(0);
    expect((await engine.tick(ctx(600))).acted).toBe(3);
  });

  it('server engine pages through every account with a cursor (no fixed cap), then wraps to the start (review 7 Dec)', async () => {
    const all = Array.from({ length: 10 }, (_, i) => `0x${String(i).padStart(40, '0')}`);
    const swept: string[] = [];
    const engine = triggerSweepEngine({
      network: 'testnet',
      accounts: async (after, limit) => all.filter((a) => after === null || a > after).slice(0, limit),
      rows: async (address) => { swept.push(address); return []; },
      place: async () => undefined, cancel: async () => undefined,
    });
    const empty = (async () => []) as EngineContext['info'];
    const ctx = (): EngineContext => ({ network: 'testnet', now: NOW, mids: new Map(), budget: new WeightBudget(600, () => NOW), canTrade: true, info: empty });
    for (let i = 0; i < 4; i += 1) await engine.tick(ctx());
    expect(swept.slice(0, 10)).toEqual(all);
    // The third tick reached the end (8, 9) and wrapped to the start (0, 1); the next one goes on from there.
    expect(swept.slice(10)).toEqual([all[0], all[1], all[2], all[3], all[4], all[5]]);
  });
});
