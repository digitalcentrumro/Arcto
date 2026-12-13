import { beforeEach, describe, expect, it } from 'vitest';
import {
  guardSpace, lossGuardEngine, openingOrders, resetGuardForTests, runningOpeningTwaps, STILL_WORKING_TITLE, STOPPED_TITLE, type GuardDeps, type WorkingOpens,
} from '../src/server/loss-limit-guard';
import { LOSS_LIMIT_MESSAGE, memorySafetyStore, twapRoomMessage, type LimitRow } from '../src/server/safety';
import { claimCoins, type InfoFn, type ModePositionsStore, type PositionsDeps } from '../src/server/markets-positions';
import { makeCloid } from '../src/lib/markets/engine/tags';
import { WeightBudget } from '../src/server/worker/core';

/** Safety: a Space past its daily loss limit — working opens stopped (Auto trading) or flagged, and TWAP claims sized. */

const W = '0x00000000000000000000000000000000000000aa';
const ACCOUNT = '0x00000000000000000000000000000000000000ac';
const NOW = Date.UTC(2026, 11, 6, 15);
const row = (limitUsd: number | null): LimitRow => ({ wallet: W, account: ACCOUNT, limitUsd, nextLimitUsd: null, nextFrom: null, notifiedDay: null });

function setup(opts: { loss?: number; auto?: boolean; working?: WorkingOpens; limit?: number | null } = {}) {
  const store = memorySafetyStore();
  const limit = opts.limit === undefined ? 50 : opts.limit;
  store.limits.set(W, row(limit));
  const cancelled: string[] = [];
  const alerts: string[] = [];
  const deps: GuardDeps = {
    store,
    limited: async () => [...store.limits.values()],
    loss: async () => opts.loss ?? 60,
    working: async () => opts.working ?? { twaps: [{ coin: 'BTC', twapId: 7 }], orders: [{ coin: 'ETH', oid: 11 }] },
    autoKey: async () => opts.auto ?? true,
    cancelTwap: async (_w, coin, id) => { cancelled.push(`twap:${coin}:${id}`); },
    cancelOrder: async (_w, coin, oid) => { cancelled.push(`order:${coin}:${oid}`); },
    alert: async (_a, title) => { alerts.push(title); },
  };
  const ctx = { network: 'testnet' as const, now: NOW, canTrade: true, info: async <T,>() => [] as T };
  return { deps, store, cancelled, alerts, ctx };
}

beforeEach(() => resetGuardForTests());

describe('loss limit guard · working opens', () => {
  it('limit reached + Auto trading: cancels running TWAPs and resting opening orders, notifies', async () => {
    const { deps, cancelled, alerts, ctx, store } = setup();
    expect(await guardSpace(row(50), deps, ctx)).toEqual({ reached: true, stopped: 2 });
    expect(cancelled).toEqual(['twap:BTC:7', 'order:ETH:11']);
    expect(alerts).toContain(STOPPED_TITLE);
    expect(store.limits.get(W)?.notifiedDay).toBe('2026-12-06');
  });

  it('without Auto trading (or with trading switched off): nothing cancelled, told once a day', async () => {
    const { deps, cancelled, alerts, ctx } = setup({ auto: false });
    await guardSpace(row(50), deps, ctx);
    await guardSpace(row(50), deps, ctx);
    expect(cancelled).toEqual([]);
    expect(alerts).toEqual([STILL_WORKING_TITLE]);
    const off = setup();
    expect(await guardSpace(row(50), off.deps, { ...off.ctx, canTrade: false })).toEqual({ reached: true, stopped: 0 });
    expect(off.cancelled).toEqual([]);
  });

  it('under the limit or no limit: nothing read past the loss, nothing done', async () => {
    const under = setup({ loss: 49.99 });
    expect(await guardSpace(row(50), under.deps, under.ctx)).toEqual({ reached: false, stopped: 0 });
    expect(under.cancelled).toEqual([]);
    expect(under.alerts).toEqual([]);
    const none = setup({ limit: null });
    expect(await guardSpace(row(null), none.deps, none.ctx)).toEqual({ reached: false, stopped: 0 });
  });

  it('parses: only running, opening TWAPs (latest status); only non-reduce-only orders', () => {
    const history = [
      { time: 1, twapId: 1, state: { coin: 'BTC', reduceOnly: false }, status: { status: 'activated' } },
      { time: 2, twapId: 1, state: { coin: 'BTC', reduceOnly: false }, status: { status: 'finished' } },
      { time: 1, twapId: 2, state: { coin: 'ETH', reduceOnly: false }, status: { status: 'activated' } },
      { time: 1, twapId: 3, state: { coin: 'SOL', reduceOnly: true }, status: { status: 'activated' } },
    ];
    expect(runningOpeningTwaps(history)).toEqual([{ coin: 'ETH', twapId: 2 }]);
    expect(() => runningOpeningTwaps(null)).toThrow();
    expect(openingOrders([[{ coin: 'BTC', oid: 1, reduceOnly: false }, { coin: 'BTC', oid: 2, reduceOnly: true }], [{ coin: 'xyz:GOLD', oid: 3 }]]))
      .toEqual([{ coin: 'BTC', oid: 1 }, { coin: 'xyz:GOLD', oid: 3 }]);
    expect(() => openingOrders([{}])).toThrow();
  });

  it('the engine ticks over the limited Spaces within the weight budget', async () => {
    const { deps, cancelled } = setup();
    const engine = lossGuardEngine(deps);
    const result = await engine.tick({ network: 'testnet', now: NOW, mids: new Map(), budget: new WeightBudget(1_000, () => NOW), canTrade: true, info: async <T,>() => [] as T });
    expect(result).toEqual({ acted: 2, checked: 1 });
    expect(cancelled).toHaveLength(2);
  });
});

describe('loss limit · new TWAP claims must fit the room left today', () => {
  const store: ModePositionsStore = {
    async open() { return []; }, async insert() { return { result: 'saved' }; }, async close() {}, async releaseClaims() { return 0; },
  };
  const info: InfoFn = async <T,>(_n: string, body: Record<string, unknown>) => {
    if (body.type === 'clearinghouseState') return { assetPositions: [] } as T;
    if (body.type === 'frontendOpenOrders') return [] as T;
    if (body.type === 'perpDexs') return [null] as T;
    throw new Error(String(body.type));
  };
  const deps = (room: number | null): PositionsDeps => ({ store, info, now: () => NOW, cache: false, limit: false, budget: false, lossLimit: async () => null, lossRoom: async () => room });
  const claim = (extra: Record<string, unknown>) => ({ coin: 'BTC', cloid: makeCloid({ mode: 'calls', groupId: '11111111111111', leg: 0, address: W }), side: 'up' as const, ...extra });

  it('a TWAP bigger than the room is refused with the line; within it, or with no limit, it is claimed', async () => {
    expect(await claimCoins(W, 'testnet', [claim({ twap: true, marginUsd: 30 })], deps(20))).toEqual({
      claimed: [], refused: [{ coin: 'BTC', ownerMode: 'other', reason: 'loss-limit', message: twapRoomMessage(20) }],
    });
    expect(twapRoomMessage(20)).toBe('Only $20 left under today’s loss limit. Use a smaller amount.');
    expect(twapRoomMessage(0)).toBe(LOSS_LIMIT_MESSAGE);
    expect((await claimCoins(W, 'testnet', [claim({ twap: true })], deps(20))).refused).toHaveLength(1); // amount unknown
    expect((await claimCoins(W, 'testnet', [claim({ twap: true, marginUsd: 20 })], deps(20))).claimed).toEqual(['BTC']);
    expect((await claimCoins(W, 'testnet', [claim({ twap: true, marginUsd: 500 })], deps(null))).claimed).toEqual(['BTC']);
    // A plain (not TWAP) claim is not sized against the room.
    expect((await claimCoins(W, 'testnet', [claim({ marginUsd: 500 })], deps(20))).claimed).toEqual(['BTC']);
  });
});
