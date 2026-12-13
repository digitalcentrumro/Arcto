import { describe, expect, it } from 'vitest';
import { accountFromStates, cleanRule, decide, distanceToEnd, lifelineEngine, memoryLifelineStore, type Account, type LifelineRule } from '../src/server/markets-lifeline';
import { WeightBudget, type EngineContext } from '../src/server/worker/core';

const U = '0x00000000000000000000000000000000000000aa';
const RULE: LifelineRule = { enabled: true, nearPct: 3, addUsd: 25, perDay: 2 };

describe('lifeline rules', () => {
  it('distance to the end, both sides', () => {
    expect(distanceToEnd(true, 100, 97)).toBeCloseTo(0.03);
    expect(distanceToEnd(false, 100, 104)).toBeCloseTo(0.04);
    expect(distanceToEnd(true, 100, 0)).toBe(Infinity);
  });
  it('cleans input to the fixed choices', () => {
    expect(cleanRule({ enabled: true, nearPct: 3, addUsd: 25, perDay: 3 })).toEqual({ enabled: true, nearPct: 3, addUsd: 25, perDay: 3 });
    expect(cleanRule({ enabled: true, nearPct: 7, addUsd: 25, perDay: 3 })).toBeNull();
    expect(cleanRule({ enabled: 'yes', nearPct: 3, addUsd: 25, perDay: 3 })).toBeNull();
  });
  it('acts only near the end, isolated, within caps and balance', () => {
    const held = { coin: 'BTC', isLong: true, liqPx: 97, isolated: true };
    const base = { rule: RULE, held, mid: 99.5, todayCount: 0, freeUsd: 100, lastAt: null, now: 1e6 };
    expect(decide(base)).toEqual({ act: true, usd: 25 });
    expect(decide({ ...base, mid: 105 })).toEqual({ act: false, reason: null });
    expect(decide({ ...base, held: { ...held, isolated: false } })).toEqual({ act: false, reason: null });
    expect(decide({ ...base, todayCount: 2 })).toMatchObject({ act: false, reason: expect.stringMatching(/Daily limit/) });
    expect(decide({ ...base, freeUsd: 10 })).toMatchObject({ reason: 'Not enough free balance' });
    expect(decide({ ...base, lastAt: 1e6 - 10_000 })).toEqual({ act: false, reason: null });
    expect(decide({ ...base, rule: { ...RULE, enabled: false } })).toEqual({ act: false, reason: null });
  });
  it('one balance (unified account): free spot USDC counts as free money for a rescue', () => {
    const main = { withdrawable: '0.0', assetPositions: [] };
    const spot = { balances: [{ coin: 'USDC', total: '979.2', hold: '49.1' }] };
    expect(accountFromStates([main], { mode: 'unifiedAccount', spot }).freeUsd).toBeCloseTo(930.1);
    expect(accountFromStates([main], { mode: 'default', spot }).freeUsd).toBe(0);
    expect(accountFromStates([main], { mode: null, spot: null }).freeUsd).toBe(0);
  });

  it('reads clearinghouse answers (main dex first for free balance)', () => {
    const acc = accountFromStates([
      { withdrawable: '120.5', assetPositions: [{ position: { coin: 'BTC', szi: '0.01', liquidationPx: '90000', leverage: { type: 'isolated' } } }] },
      { withdrawable: '0', assetPositions: [{ position: { coin: 'xyz:TSLA', szi: '-2', liquidationPx: null, leverage: { type: 'cross' } } }] },
    ]);
    expect(acc).toEqual({ freeUsd: 120.5, held: [{ coin: 'BTC', isLong: true, liqPx: 90000, isolated: true }, { coin: 'xyz:TSLA', isLong: false, liqPx: null, isolated: false }] });
  });
});

describe('lifeline engine', () => {
  const setup = (opts: { canTrade?: boolean; coins?: string[] } = {}) => {
    const store = memoryLifelineStore();
    const added: Array<{ coin: string; usd: number }> = [];
    let account: Account = { held: [{ coin: 'BTC', isLong: true, liqPx: 97, isolated: true }, { coin: 'ETH', isLong: true, liqPx: 50, isolated: true }], freeUsd: 100 };
    let reads = 0;
    const engine = lifelineEngine({
      store, appCoins: async () => opts.coins ?? ['BTC', 'ETH'],
      account: async () => { reads += 1; return account; },
      addMargin: async (_a, input) => { added.push({ coin: input.coin, usd: input.usd }); },
    });
    const ctx = (now: number, mids: Record<string, number>): EngineContext => ({
      network: 'testnet', now, mids: new Map(Object.entries(mids)), budget: new WeightBudget(600, () => now), canTrade: opts.canTrade ?? true, info: async () => ({}) as never,
    });
    return { store, engine, ctx, added, setAccount: (a: Account) => { account = a; }, reads: () => reads };
  };

  it('rescues the near call only, once per cooldown, logs it; respects the kill switch', async () => {
    const { store, engine, ctx, added } = setup();
    await store.setRule('testnet', U, RULE, 0);
    await engine.tick(ctx(1_000_000, { BTC: 99, ETH: 3000 }));
    expect(added).toEqual([{ coin: 'BTC', usd: 25 }]);
    await engine.tick(ctx(1_003_000, { BTC: 99, ETH: 3000 }));
    expect(added).toHaveLength(1);
    expect((await store.events('testnet', U, 0, 10))[0]).toMatchObject({ coin: 'BTC', usd: 25, ok: true });

    const off = setup({ canTrade: false });
    await off.store.setRule('testnet', U, RULE, 0);
    await off.engine.tick(off.ctx(1_000_000, { BTC: 99 }));
    expect(off.added).toEqual([]);
  });

  it('never touches coins the app did not open', async () => {
    const { store, engine, ctx, added } = setup({ coins: ['ETH'] });
    await store.setRule('testnet', U, RULE, 0);
    await engine.tick(ctx(1_000_000, { BTC: 97.5, ETH: 3000 }));
    expect(added).toEqual([]);
  });

  it('stops at the daily count', async () => {
    const { store, engine, ctx, added } = setup();
    await store.setRule('testnet', U, { ...RULE, perDay: 1 }, 0);
    await engine.tick(ctx(86_400_000 * 10 + 1_000, { BTC: 99 }));
    await engine.tick(ctx(86_400_000 * 10 + 200_000, { BTC: 99 }));
    expect(added).toHaveLength(1);
    expect((await store.events('testnet', U, 0, 10)).some((e) => /Daily limit/.test(e.note))).toBe(true);
  });

  it('two coins near their end in one tick share the daily count', async () => {
    const { store, engine, ctx, added, setAccount } = setup();
    setAccount({ held: [{ coin: 'BTC', isLong: true, liqPx: 97, isolated: true }, { coin: 'ETH', isLong: true, liqPx: 2950, isolated: true }], freeUsd: 100 });
    await store.setRule('testnet', U, { ...RULE, perDay: 1 }, 0);
    await engine.tick(ctx(86_400_000 * 10 + 1_000, { BTC: 99, ETH: 3000 }));
    expect(added).toHaveLength(1);
  });

  it('a refusal that keeps happening is logged once an hour, not at every check', async () => {
    const { store, engine, ctx, setAccount } = setup();
    setAccount({ held: [{ coin: 'BTC', isLong: true, liqPx: 97, isolated: true }], freeUsd: 0 });
    await store.setRule('testnet', U, RULE, 0);
    const day = 86_400_000 * 20;
    for (let minute = 0; minute < 30; minute += 2) await engine.tick(ctx(day + minute * 60_000, { BTC: 99 }));
    const notes = (await store.events('testnet', U, 0, 50)).filter((e) => !e.ok);
    expect(notes).toHaveLength(1);
    await engine.tick(ctx(day + 61 * 60_000, { BTC: 99 }));
    expect((await store.events('testnet', U, 0, 50)).filter((e) => !e.ok)).toHaveLength(2);
  });
});

describe('lifeline: the day’s count in the database, the loss limit (review 7 Dec)', () => {
  const account: Account = { held: [{ coin: 'BTC', isLong: true, liqPx: 97, isolated: true }], freeUsd: 100 };
  const ctx = (now: number): EngineContext => ({
    network: 'testnet', now, mids: new Map([['BTC', 99]]), budget: new WeightBudget(600, () => now), canTrade: true, info: async () => ({}) as never,
  });
  const DAY = 86_400_000 * 30;

  it('two workers at once can’t both use the last rescue of the day (taken atomically before signing)', async () => {
    const store = memoryLifelineStore();
    await store.setRule('testnet', U, { ...RULE, perDay: 1 }, 0);
    const added: string[] = [];
    const worker = () => lifelineEngine({ store, appCoins: async () => ['BTC'], account: async () => account, addMargin: async (_a, input) => { added.push(input.coin); } });
    await Promise.all([worker().tick(ctx(DAY + 1_000)), worker().tick(ctx(DAY + 1_000))]);
    expect(added).toEqual(['BTC']);
    expect(store.days.get(`testnet:${U}:${DAY}`)).toBe(1);
  });

  it('a rescue that fails gives its count back', async () => {
    const store = memoryLifelineStore();
    await store.setRule('testnet', U, { ...RULE, perDay: 1 }, 0);
    const engine = lifelineEngine({ store, appCoins: async () => ['BTC'], account: async () => account, addMargin: async () => { throw new Error('Insufficient margin'); } });
    await engine.tick(ctx(DAY + 1_000));
    expect(store.days.get(`testnet:${U}:${DAY}`)).toBe(0);
  });

  it('past the Space’s daily loss limit no margin is added (a check that fails adds none either)', async () => {
    for (const lossLimit of [async () => 'Daily loss limit reached in this Space. Resets 00:00 UTC.', async (): Promise<string | null> => { throw new Error('down'); }]) {
      const store = memoryLifelineStore();
      await store.setRule('testnet', U, RULE, 0);
      const added: string[] = [];
      const engine = lifelineEngine({ store, appCoins: async () => ['BTC'], account: async () => account, addMargin: async (_a, input) => { added.push(input.coin); }, lossLimit });
      await engine.tick(ctx(DAY + 1_000));
      expect(added).toEqual([]);
      expect((await store.events('testnet', U, 0, 10))[0]).toMatchObject({ ok: false, note: expect.stringMatching(/loss limit/) });
    }
  });
});
