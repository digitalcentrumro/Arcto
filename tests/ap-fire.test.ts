import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PingPush } from '../src/server/markets-ping';

/**
 * Catalog case ap-fire (Automate › Autopilot): when the market moves past a rule, the worker opens the trade and sets
 * its take-profit and stop, at most once a day per rule, and records an event that also reaches the account's pages
 * and devices (push). Driven end to end through the engine tick and the live open: the Auto key's orders, the share
 * claim, Hyperliquid reads and the push are fakes.
 */
const shared = vi.hoisted(() => ({
  orders: [] as Array<Record<string, unknown>>,
  next: [] as Array<(input: Record<string, unknown>) => unknown>,
  pushes: [] as Array<{ wallet: string; payload: PingPush | null }>,
  mark: 94,
}));

vi.mock('../src/server/db', () => ({ database: () => ({}), ensureDatabaseSchema: async () => undefined, normalizeAccountAddress: (a: string) => a.toLowerCase() }));
vi.mock('../src/server/server-key', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  serverOrder: async (_user: string, input: Record<string, unknown>) => {
    shared.orders.push(input);
    const step = shared.next.shift();
    return step ? step(input) : { status: 'ok', response: { type: 'order', data: { statuses: [{ resting: { oid: 1 } }] } } };
  },
  serverSetLeverage: async () => ({}),
  serverAddMargin: async () => ({}),
  cancelAutoOrders: async () => 0,
}));
vi.mock('../src/server/auto-open', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  claimFresh: async () => ({ joined: null, release: async () => 1, confirm: async () => undefined }),
}));
vi.mock('../src/server/worker-notify', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  notifyWallet: (wallet: string, payload: PingPush | null) => { shared.pushes.push({ wallet, payload }); },
}));

const hl = async (body: Record<string, unknown>) => {
  if (body.type === 'metaAndAssetCtxs') return [{ universe: [{ name: 'BTC', szDecimals: 3, maxLeverage: 40 }] }, [{ markPx: '94', midPx: '94' }]];
  if (body.type === 'allMids') return { BTC: String(shared.mark) };
  throw new Error(`unexpected ${String(body.type)}`);
};
const info = hl as <T>(body: Record<string, unknown>) => Promise<T>;

const { addRule, autopilotEngine, liveAutopilotDeps, memoryAutopilotStore, FIRE_GAP_MS } = await import('../src/server/markets-autopilot');
const { announceEvents } = await import('../src/server/worker/announce-events');
const { autopilotPush } = await import('../src/server/worker-notify');
const { subscribeAccount } = await import('../src/server/live-events');
const { WeightBudget } = await import('../src/server/worker/core');
type Ctx = Parameters<ReturnType<typeof autopilotEngine>['tick']>[0];

const U = '0x00000000000000000000000000000000000000aa';
const SPEC = { coin: 'BTC', when: 'drops', movePct: 5, isLong: true, usd: 50, leverage: 5, takePct: 10, stopPct: 5 };
const filled = (totalSz: string, avgPx: string) => () => ({ status: 'ok', response: { type: 'order', data: { statuses: [{ filled: { totalSz, avgPx, oid: 5 } }] } } });
const ctx = (now: number, mid: number): Ctx => ({ network: 'testnet', now, mids: new Map([['BTC', mid]]), budget: new WeightBudget(600, () => now), canTrade: true, info });

beforeEach(() => {
  shared.orders = [];
  shared.next = [];
  shared.pushes = [];
  shared.mark = 94;
});

describe('Autopilot fires when the market moves past the rule', () => {
  async function setup() {
    // The worker's wiring (worker/engines.ts): the live open, the store wrapped so each event also tells pages and devices.
    const store = announceEvents(memoryAutopilotStore(), 'autopilot', autopilotPush);
    const live = liveAutopilotDeps('testnet', info)!;
    const engine = autopilotEngine({ ...live, store, prevDay: async () => new Map([['BTC', 100]]) });
    await addRule(U, { ...SPEC }, { store, network: 'testnet', now: 0, newId: () => 'r1' });
    const heard: string[] = [];
    const off = subscribeAccount(U, (kind) => heard.push(kind));
    return { store, engine, heard, off };
  }

  it('not past the rule yet: nothing opens', async () => {
    const { engine, store, off } = await setup();
    expect(await engine.tick(ctx(1e9, 96))).toEqual({ acted: 0, checked: 1 });
    off();
    expect(shared.orders).toEqual([]);
    expect(await store.events('testnet', U, 10)).toEqual([]);
  });

  it('past it: one opening order, then its take-profit and stop (reduce-only triggers priced from the fill)', async () => {
    const { engine, off } = await setup();
    shared.next = [filled('2.66', '94')];
    expect(await engine.tick(ctx(1e9, 94))).toEqual({ acted: 1, checked: 1 });
    off();
    expect(shared.orders).toHaveLength(3);
    const [open, take, stop] = shared.orders;
    expect(open).toMatchObject({ isBuy: true, reduceOnly: false, tif: 'Ioc', purpose: 'autopilot' });
    expect(open.trigger).toBeUndefined();
    // +10% / −5% of the stake at 5×, from the fill at 94: 94 × 1.02 and 94 × 0.99.
    expect(take).toMatchObject({ isBuy: false, reduceOnly: true, sz: '2.660', trigger: { tpsl: 'tp', triggerPx: '95.88', isMarket: true } });
    expect(stop).toMatchObject({ isBuy: false, reduceOnly: true, sz: '2.660', trigger: { tpsl: 'sl', triggerPx: '93.06', isMarket: true } });
  });

  it('at most once a day per rule: later passes the same day open nothing; the next day it may fire again', async () => {
    const { engine, off } = await setup();
    const t0 = 1e9;
    shared.next = [filled('2.66', '94')];
    await engine.tick(ctx(t0, 94));
    expect(shared.orders).toHaveLength(3);
    expect(await engine.tick(ctx(t0 + 60_000, 93))).toEqual({ acted: 0, checked: 1 });
    expect(await engine.tick(ctx(t0 + FIRE_GAP_MS - 1, 90))).toEqual({ acted: 0, checked: 1 });
    expect(shared.orders).toHaveLength(3);
    shared.next = [filled('2.66', '94')];
    expect(await engine.tick(ctx(t0 + FIRE_GAP_MS, 94))).toEqual({ acted: 1, checked: 1 });
    expect(shared.orders).toHaveLength(6);
    off();
  });

  it('records one event, tells the account’s open pages and pushes it to the devices', async () => {
    const { engine, store, heard, off } = await setup();
    shared.next = [filled('2.66', '94')];
    await engine.tick(ctx(1e9, 94));
    await engine.tick(ctx(1e9 + 60_000, 93));
    off();
    const events = await store.events('testnet', U, 10);
    expect(events).toEqual([{ at: 1e9, ruleId: 'r1', coin: 'BTC', ok: true, note: 'Opened Up $50' }]);
    expect(heard).toEqual(['autopilot']);
    expect(shared.pushes).toHaveLength(1);
    expect(shared.pushes[0].wallet).toBe(U);
    expect(shared.pushes[0].payload).toMatchObject({ title: 'Autopilot opened BTC', body: 'Opened Up $50', tag: 'autopilot-r1' });
    // Autopilot is Automate's first tab: its plain address.
    expect(shared.pushes[0].payload?.url).toBe('/automate');
  });
});
