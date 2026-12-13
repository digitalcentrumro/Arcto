import { describe, expect, it } from 'vitest';
import { WeightBudget, type EngineContext } from '../src/server/worker/core';
import { memoryPingStore, pingPriceEngine, pingTick, type PingDeps, type PingPush } from '../src/server/markets-ping';

const A = '0x' + 'a'.repeat(40);
const T0 = 1_765_000_000_000;

function setup() {
  const store = memoryPingStore();
  const pushes: Array<{ address: string; payload: PingPush }> = [];
  const engine = pingPriceEngine({
    store, network: 'testnet',
    push: async (address, payload) => { pushes.push({ address, payload }); return true; },
    pushAllowed: async () => true,
  });
  const context = (mids: Record<string, number>, now = T0): EngineContext => ({
    network: 'testnet', now, mids: new Map(Object.entries(mids)), budget: new WeightBudget(600), canTrade: true,
    info: async () => { throw new Error('the fast check reads nothing itself'); },
  });
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { store, pushes, engine, context, flush };
}

describe('Ping fast price check (worker engine)', () => {
  it('asks the feed for the dexes its price rules need, and only price rules', async () => {
    const { store, engine } = setup();
    await store.addRule(A, 'testnet', { kind: 'price', coin: 'SOL', dir: 'above', level: 60, cooldown: 3600 } as never, 20);
    await store.addRule(A, 'testnet', { kind: 'price', coin: 'xyz:GOLD', dir: 'below', level: 3000, cooldown: 3600 } as never, 20);
    await store.addRule(A, 'testnet', { kind: 'move', coin: 'ETH', window: '1h', pct: 3, cooldown: 3600 } as never, 20);
    expect((await engine.dexes(T0)).sort()).toEqual(['', 'xyz']);
    expect(engine._rules().map((rule) => rule.kind)).toEqual(['price', 'price']);
  });

  it('fires on the tick the price crosses, lists the alert and pushes it, once', async () => {
    const { store, engine, context, pushes, flush } = setup();
    await store.addRule(A, 'testnet', { kind: 'price', coin: 'SOL', dir: 'above', level: 58.66, cooldown: 3600 } as never, 20);
    await engine.dexes(T0);
    expect((await engine.tick(context({ SOL: 57.76 }))).acted).toBe(0);
    await engine.dexes(T0 + 3_000);
    expect((await engine.tick(context({ SOL: 58.7 }, T0 + 3_000))).acted).toBe(1);
    await flush();
    expect(store._alerts).toHaveLength(1);
    expect(store._alerts[0]).toMatchObject({ address: A, title: 'SOL crossed $58.66' });
    expect(pushes).toHaveLength(1);
    // Still above: no second alert.
    await engine.dexes(T0 + 6_000);
    expect((await engine.tick(context({ SOL: 59 }, T0 + 6_000))).acted).toBe(0);
  });

  it('while it runs, the one-minute tick leaves price rules alone (never two alerts for one crossing)', async () => {
    const { store } = setup();
    await store.addRule(A, 'testnet', { kind: 'price', coin: 'SOL', dir: 'above', level: 58.66, cooldown: 3600 } as never, 20);
    const deps = {
      store, network: 'testnet', now: () => T0,
      info: async () => ({ SOL: '59' }),
      budget: { take: async () => true },
      ownerOf: async () => null,
      push: async () => true,
      pushAllowed: async () => true,
      memory: { ctx: new Map(), accounts: new Map(), samples: null, prunedAt: 0 },
      samples: { load: async () => null, save: async () => undefined },
    } as unknown as PingDeps;
    expect((await pingTick({ ...deps, fastPrice: () => true })).alerts).toBe(0);
    expect((await pingTick({ ...deps, fastPrice: () => false })).alerts).toBe(1);
  });
});
