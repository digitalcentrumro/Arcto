import { describe, expect, it } from 'vitest';
import { copyEngine, memoryCopyStore, startFollow, stopFollow, type CopyAction, type CopyEvent, type MyPos } from '../src/server/markets-mirror-copy';
import {
  followView, leaderWeightsOfWallets, memoryOptInStore, NO_TRACK_RECORD, setAllowCopy, startTraderFollow, trackRecordOk, traderLeaderRead, type FollowDeps,
} from '../src/server/social-follow';
import { ONE_COPY } from '../src/server/markets-mirror-copy';
import { WeightBudget, type EngineContext } from '../src/server/worker/core';

const LEADER = '0x' + '1e'.repeat(20);
const LEADER_W2 = '0x' + '2e'.repeat(20);
const FOLLOWER = '0x' + 'f0'.repeat(20);
const SPACE2 = '0x' + 'f2'.repeat(20);
/** 20 closed calls over 19 days (enough), or `n` calls over `days`. */
const calls = (n = 20, days = 19) => Array.from({ length: n }, (_, i) => ({ closedDay: new Date(Date.UTC(2026, 10, 1) + Math.round((i * days) / Math.max(1, n - 1)) * 86_400_000).toISOString().slice(0, 10) }));
const state = (value: string, positions: Array<[string, string, string, number]>) => ({
  marginSummary: { accountValue: value },
  assetPositions: positions.map(([coin, szi, positionValue, lev]) => ({ position: { coin, szi, positionValue, leverage: { value: lev } } })),
});

describe('leader weights over all the leader’s wallets (pure)', () => {
  it('sums values and positions; main dex only; nets opposite sides; unreadable throws', () => {
    const w = leaderWeightsOfWallets([
      state('600', [['BTC', '0.01', '600', 4], ['xyz:TSLA', '1', '100', 2]]),
      state('400', [['BTC', '0.005', '300', 2], ['ETH', '-1', '200', 10], ['SOL', '1', '100', 1]]),
      state('0', [['SOL', '-1', '100', 1]]),
    ]);
    expect(w.find((p) => p.coin === 'BTC')).toEqual({ coin: 'BTC', frac: 0.9, leverage: (600 * 4 + 300 * 2) / 900 });
    expect(w.find((p) => p.coin === 'ETH')!.frac).toBeCloseTo(-0.2);
    expect(w.some((p) => p.coin === 'SOL' || p.coin.includes(':'))).toBe(false);
    expect(() => leaderWeightsOfWallets([state('1', []), { error: 'x' }])).toThrow();
    expect(leaderWeightsOfWallets([state('0', [])])).toEqual([]);
  });
});

function setup(extra: Partial<FollowDeps> = {}) {
  const store = memoryCopyStore();
  const vaultStore = memoryCopyStore();
  const optIn = memoryOptInStore();
  const copyable = new Set([LEADER]);
  const deps: FollowDeps = {
    store, vaultStore, optIn, network: 'testnet', now: () => 1_000, mainnetAllowed: false,
    leaderByName: async (name) => (name === 'lea' && copyable.has(LEADER) ? { account: LEADER, name: 'lea' } : name === 'myself' ? { account: FOLLOWER, name: 'myself' } : null),
    copyable: async (a) => copyable.has(a),
    accountOf: async (w) => (w === SPACE2 ? FOLLOWER : w),
    followers: async () => 0,
    trackRecord: async () => calls(),
    ...extra,
  };
  return { deps, store, vaultStore, optIn, copyable };
}

describe('start / stop a trader follow', () => {
  it('starts with the leader’s public name only; refuses bad choices, non-copyable, self, mainnet', async () => {
    const { deps, store } = setup();
    const f = await startTraderFollow(FOLLOWER, { leader: '@Lea', budgetUsd: 250, lossLimitPct: 20 }, deps);
    expect(f).toMatchObject({ address: FOLLOWER, vault: LEADER, vaultName: 'lea', status: 'active', budgetUsd: 250 });
    const view = followView(f);
    expect(view).toMatchObject({ leader: 'lea', budgetUsd: 250 });
    expect(JSON.stringify(view)).not.toContain(LEADER.slice(2));
    expect(JSON.stringify(view)).not.toContain(f.groupId);
    await expect(startTraderFollow(SPACE2, { leader: 'lea', budgetUsd: 77, lossLimitPct: 20 }, deps)).rejects.toMatchObject({ status: 400 });
    await expect(startTraderFollow(SPACE2, { leader: 'nobody', budgetUsd: 100, lossLimitPct: 20 }, deps)).rejects.toMatchObject({ status: 404 });
    await expect(startTraderFollow(SPACE2, { leader: 'myself', budgetUsd: 100, lossLimitPct: 20 }, deps)).rejects.toMatchObject({ message: 'You can’t follow yourself.' });
    await expect(startTraderFollow(SPACE2, { leader: 'lea', budgetUsd: 100, lossLimitPct: 20 }, { ...deps, network: 'mainnet' })).rejects.toMatchObject({ status: 409, message: /testnet-only/ });
    await stopFollow(FOLLOWER, f.id, deps);
    expect((await store.mine('testnet', FOLLOWER))[0].status).toBe('stopping');
  });

  it('leaders need ≥ 20 closed calls over ≥ 14 days; unreadable archive → 503', async () => {
    expect(trackRecordOk(calls(20, 14))).toBe(true);
    expect(trackRecordOk(calls(19, 30))).toBe(false);
    expect(trackRecordOk(calls(40, 13))).toBe(false);
    expect(trackRecordOk([])).toBe(false);
    const few = setup({ trackRecord: async () => calls(19, 30) });
    await expect(startTraderFollow(FOLLOWER, { leader: 'lea', budgetUsd: 100, lossLimitPct: 10 }, few.deps)).rejects.toMatchObject({ status: 409, message: NO_TRACK_RECORD });
    expect(few.store.rows.size).toBe(0);
    const burst = setup({ trackRecord: async () => calls(50, 2) });
    await expect(startTraderFollow(FOLLOWER, { leader: 'lea', budgetUsd: 100, lossLimitPct: 10 }, burst.deps)).rejects.toMatchObject({ message: 'Not enough track record yet.' });
    const down = setup({ trackRecord: async () => { throw new Error('db'); } });
    await expect(startTraderFollow(FOLLOWER, { leader: 'lea', budgetUsd: 100, lossLimitPct: 10 }, down.deps)).rejects.toMatchObject({ status: 503 });
  });

  it('one copy per Space across both tables: a vault copy blocks a trader follow and the other way round', async () => {
    const { deps, store, vaultStore } = setup();
    const f = await startTraderFollow(FOLLOWER, { leader: 'lea', budgetUsd: 100, lossLimitPct: 10 }, deps);
    const V = '0x' + 'cc'.repeat(20);
    await expect(startFollow(FOLLOWER, { vault: V, budgetUsd: 100, lossLimitPct: 10 }, { store: vaultStore, others: [store], network: 'testnet', now: 0, listed: async () => ({ name: 'Vault' }) }))
      .rejects.toMatchObject({ status: 409, message: ONE_COPY });
    // A race past the code check: the table's unique index (memory store: the same rule) still refuses.
    await expect(store.insert({ ...f, id: 'race' })).rejects.toMatchObject({ status: 409 });
  });

  it('one copy per Space: a running trader follow or vault copy blocks another', async () => {
    const { deps, vaultStore } = setup();
    await startTraderFollow(FOLLOWER, { leader: 'lea', budgetUsd: 100, lossLimitPct: 10 }, deps);
    await expect(startTraderFollow(FOLLOWER, { leader: 'lea', budgetUsd: 100, lossLimitPct: 10 }, deps)).rejects.toMatchObject({ status: 409 });
    const V = '0x' + 'cc'.repeat(20);
    await startFollow(SPACE2, { vault: V, budgetUsd: 100, lossLimitPct: 10 }, { store: vaultStore, network: 'testnet', now: 0, listed: async () => ({ name: 'Vault' }) });
    await expect(startTraderFollow(SPACE2, { leader: 'lea', budgetUsd: 100, lossLimitPct: 10 }, deps)).rejects.toMatchObject({ status: 409 });
  });

  it('one copy per Space holds when a vault copy and a trader follow start at the same moment (Space lock, review 7 Dec)', async () => {
    const { deps, store, vaultStore } = setup();
    // Slow reads, so both checks would run before either insert without the lock.
    const slow = (s: typeof store) => ({ ...s, mine: async (n: string, a: string) => { await new Promise((r) => setTimeout(r, 5)); return s.mine(n, a); } });
    let queue: Promise<unknown> = Promise.resolve();
    const lock: NonNullable<FollowDeps['lock']> = (_n, _a, run) => { const next = queue.then(run); queue = next.catch(() => undefined); return next; };
    const both = await Promise.allSettled([
      startTraderFollow(FOLLOWER, { leader: 'lea', budgetUsd: 100, lossLimitPct: 10 }, { ...deps, store: slow(store), vaultStore: slow(vaultStore), lock }),
      startFollow(FOLLOWER, { vault: '0x' + 'cc'.repeat(20), budgetUsd: 100, lossLimitPct: 10 }, { store: slow(vaultStore), others: [slow(store)], network: 'testnet', now: 0, listed: async () => ({ name: 'Vault' }), lock }),
    ]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(both.find((r) => r.status === 'rejected')).toMatchObject({ reason: { message: ONE_COPY, status: 409 } });
  });

  it('wallet map unreadable → 503 (fail closed)', async () => {
    const { deps } = setup({ accountOf: async () => { throw new Error('down'); } });
    await expect(startTraderFollow(FOLLOWER, { leader: 'lea', budgetUsd: 100, lossLimitPct: 10 }, deps)).rejects.toMatchObject({ status: 503 });
  });

  it('"Allow copying": off by default, on needs a public profile', async () => {
    const { optIn } = setup();
    expect(await optIn.get(LEADER)).toBe(false);
    await expect(setAllowCopy(LEADER, true, { optIn, now: () => 1, isPublic: async () => false })).rejects.toMatchObject({ status: 409 });
    expect(await setAllowCopy(LEADER, true, { optIn, now: () => 1, isPublic: async () => true })).toEqual({ allowCopy: true });
    await expect(setAllowCopy(LEADER, 'yes', { optIn, now: () => 1, isPublic: async () => true })).rejects.toMatchObject({ status: 400 });
    expect(await setAllowCopy(LEADER, false, { optIn, now: () => 1, isPublic: async () => false })).toEqual({ allowCopy: false });
  });
});

describe('trader copy engine (Mirror copy’s engine, leader = an account)', () => {
  const leaderStates: Record<string, unknown> = {
    [LEADER]: state('1000', [['BTC', '0.01', '500', 3]]),
    [LEADER_W2]: state('1000', [['ETH', '-1', '500', 20]]),
  };
  const ctx = (budget = 600, info?: EngineContext['info']): EngineContext => ({
    network: 'testnet', now: 1e6, mids: new Map([['BTC', 100_000], ['ETH', 3_000]]), budget: new WeightBudget(budget), canTrade: true,
    info: info ?? (async (body: Record<string, unknown>) => leaderStates[String(body.user)] as never),
  });

  async function run(opts: { copyable?: () => Promise<boolean>; walletsOf?: () => Promise<string[]>; mine?: () => MyPos[]; trade?: (a: CopyAction) => Promise<void> } = {}) {
    const { deps, store } = setup();
    const f = await startTraderFollow(FOLLOWER, { leader: 'lea', budgetUsd: 100, lossLimitPct: 20 }, deps);
    const trades: CopyAction[] = [];
    const notes: CopyEvent[] = [];
    const engine = copyEngine({
      id: 'trader-copy', store, network: 'testnet',
      myPositions: async () => opts.mine?.() ?? [],
      trade: async (_f, a) => { if (opts.trade) await opts.trade(a); trades.push(a); },
      leader: traderLeaderRead({ copyable: opts.copyable ?? (async () => true), walletsOf: opts.walletsOf ?? (async () => [LEADER, LEADER_W2]) }),
      notify: async (_f, e) => { notes.push(e); },
    });
    return { engine, store, f, trades, notes };
  }

  it('copies the leader’s positions across their wallets into the follower’s budget, leverage capped', async () => {
    const { engine, trades } = await run();
    expect(engine.id).toBe('trader-copy');
    await engine.tick(ctx());
    expect(trades).toEqual([
      { coin: 'BTC', deltaUsd: 25, reduceOnly: false, leverage: 3 },
      { coin: 'ETH', deltaUsd: -25, reduceOnly: false, leverage: 5 },
    ]);
  });

  it('leader unreadable, wallet map down or no weight budget → skipped (no trade, no stop)', async () => {
    for (const variant of [
      { copyable: async () => { throw new Error('db'); } },
      { walletsOf: async () => { throw new Error('map'); } },
    ]) {
      const { engine, trades, store } = await run(variant);
      await engine.tick(ctx());
      expect(trades).toEqual([]);
      expect((await store.mine('testnet', FOLLOWER))[0].status).toBe('active');
    }
    const { engine, trades } = await run();
    await engine.tick(ctx(5)); // 4 for the follow, 4 more needed for two leader wallets
    expect(trades).toEqual([]);
    const broken = await run();
    await broken.engine.tick(ctx(600, async () => ({ nope: true }) as never));
    expect(broken.trades).toEqual([]);
  });

  it('leader turns copying (or the profile) off → the copy is closed and the follow stops', async () => {
    let mine: MyPos[] = [{ coin: 'BTC', notional: 25, upnl: 1, size: 0.00025 }];
    const { engine, trades, store } = await run({ copyable: async () => false, mine: () => mine });
    await engine.tick(ctx());
    expect(trades).toEqual([{ coin: 'BTC', deltaUsd: -25, reduceOnly: true, leverage: 1 }]);
    expect((await store.mine('testnet', FOLLOWER))[0]).toMatchObject({ status: 'stopping', note: '@lea stopped sharing.' });
    mine = [];
    await engine.tick(ctx());
    expect((await store.mine('testnet', FOLLOWER))[0].status).toBe('stopped');
  });

  it('loss limit closes and stops; wrong side is skipped and the follower notified', async () => {
    const { engine, trades, store, notes } = await run({
      trade: async (a) => { if (a.coin === 'ETH') throw new Error('You’re Up on ETH. Skipped.'); },
    });
    await engine.tick(ctx());
    expect(trades.map((t) => t.coin)).toEqual(['BTC']);
    expect(notes).toEqual([expect.objectContaining({ coin: 'ETH', ok: false, note: 'You’re Up on ETH. Skipped.' })]);
    expect((await store.events('testnet', FOLLOWER, 10)).some((e) => e.note.includes('Skipped'))).toBe(true);

    const loss = await run({ mine: () => [{ coin: 'BTC', notional: 25, upnl: -21, size: 0.00025 }] });
    await loss.engine.tick(ctx());
    expect(loss.trades.every((t) => t.reduceOnly)).toBe(true);
    expect((await loss.store.mine('testnet', FOLLOWER))[0]).toMatchObject({ status: 'stopping', note: 'Loss limit (20%) reached' });
  });

  it('the kill switch (canTrade false) plans but never trades', async () => {
    const { engine, trades } = await run();
    await engine.tick({ ...ctx(), canTrade: false });
    expect(trades).toEqual([]);
  });
});
