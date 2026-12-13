import { describe, expect, it } from 'vitest';
import {
  BOT_RECENT_FILLS, botReasonFrom, botReasons, callInPeriod, FILLS_PER_ACCOUNT_MAX, hasBurst, scoreAddresses, scoredCalls, scorePeriod,
} from '../src/server/markets-scores';
import { makeFill, memoryScoresStore, roundTrip, scoresDepsFor } from './fixtures/scores-memory';

const H = 3_600_000;
const T0 = Date.UTC(2026, 10, 2, 9);
const A = '0x00000000000000000000000000000000000000aa';

describe('scoredCalls', () => {
  it('result = closedPnl − fees + funding inside the call; put in = size × entry ÷ pace', () => {
    const fills = roundTrip('BTC', T0, T0 + 2 * H, 0.01, 100_000, 102_000, 1); // $1,000 at entry, +$20, −$2 fees
    const funding = [{ coin: 'BTC', time: T0 + H, usdc: -0.5 }, { coin: 'BTC', time: T0 + 5 * H, usdc: -9 }, { coin: 'ETH', time: T0 + H, usdc: -9 }];
    const [call] = scoredCalls(fills, funding, [{ coin: 'BTC', leverage: 5, firstSeen: T0, lastSeen: T0 + 2 * H }]);
    expect(call.resultUsd).toBeCloseTo(17.5, 6);
    expect(call.putInUsd).toBeCloseTo(200, 6);
    expect(call.pct).toBeCloseTo(8.75, 4);
    expect(call.paceKnown).toBe(true);
  });
  it('unknown pace counts at 1×; Cruise is always 1×', () => {
    const [unknown] = scoredCalls(roundTrip('ETH', T0, T0 + H, 1, 3_000, 3_030));
    expect(unknown).toMatchObject({ putInUsd: 3_000, paceKnown: false, pct: 1 });
    const cruise = roundTrip('ETH', T0, T0 + H, 1, 3_000, 3_030);
    cruise[0].mode = 'cruise';
    expect(scoredCalls(cruise, [], [{ coin: 'ETH', leverage: 10, firstSeen: T0, lastSeen: T0 + H }])[0]).toMatchObject({ putInUsd: 3_000, paceKnown: true });
  });
  it('spot fills and open positions are ignored', () => {
    expect(scoredCalls([makeFill('@107', T0, true, 1, 10, 0), makeFill('BTC', T0, true, 0.01, 100_000, 0)])).toEqual([]);
  });
});

describe('periods', () => {
  const calls = [
    ...scoredCalls(roundTrip('BTC', T0 - 2 * H, T0 + H, 0.01, 100_000, 101_000)), // opened before the window
    ...scoredCalls(roundTrip('ETH', T0 + H, T0 + 2 * H, 1, 3_000, 2_970)), // inside, −1%
    ...scoredCalls(roundTrip('SOL', T0 + H, T0 + 2 * H, 0.01, 200, 210)), // $2 put in: under $10
  ];
  it('closed-in counts calls closed in the window; inside also needs the open in it', () => {
    expect(callInPeriod({ openedAt: T0 - H, closedAt: T0 + H }, T0, T0 + 10 * H, 'closed-in')).toBe(true);
    expect(callInPeriod({ openedAt: T0 - H, closedAt: T0 + H }, T0, T0 + 10 * H, 'inside')).toBe(false);
    expect(callInPeriod({ openedAt: T0, closedAt: T0 + 10 * H }, T0, T0 + 10 * H, 'inside')).toBe(false); // end is exclusive
    const climb = scorePeriod(A, calls, { from: T0, to: T0 + 10 * H, rule: 'closed-in' });
    expect(climb).toMatchObject({ calls: 2, wins: 1, resultUsd: -20, putInUsd: 4_000, pct: -0.5 });
    const showdown = scorePeriod(A, calls, { from: T0, to: T0 + 10 * H, rule: 'inside' });
    expect(showdown).toMatchObject({ calls: 1, wins: 0, pct: -1, bestPct: -1 });
  });
  it('no counted calls → pct null', () => {
    expect(scorePeriod(A, [], { from: T0, to: T0 + H, rule: 'inside' }).pct).toBeNull();
  });
});

describe('bot rule', () => {
  it('burst = 2,000 fills inside 10 minutes', () => {
    const fast = Array.from({ length: 2_000 }, (_, i) => T0 + i * 100);
    const slow = Array.from({ length: 2_000 }, (_, i) => T0 + i * 1_000);
    expect(hasBurst(fast)).toBe(true);
    expect(hasBurst(slow)).toBe(false);
    expect(hasBurst(fast.slice(0, 1_999))).toBe(false);
  });
  it('fast = median hold under 60 s over the last 200 fills, only from 200 fills', () => {
    const quick = Array.from({ length: BOT_RECENT_FILLS / 2 }, (_, i) => roundTrip('BTC', T0 + i * 120_000, T0 + i * 120_000 + 10_000, 0.01, 100_000, 100_010)).flat();
    expect(botReasonFrom(false, quick)).toBe('fast');
    expect(botReasonFrom(false, quick.slice(0, 198))).toBeNull();
    expect(botReasonFrom(true, [])).toBe('burst');
    const slow = Array.from({ length: BOT_RECENT_FILLS / 2 }, (_, i) => roundTrip('BTC', T0 + i * 3 * H, T0 + i * 3 * H + H, 0.01, 100_000, 100_010)).flat();
    expect(botReasonFrom(false, slow)).toBeNull();
  });
  it('stored answers are reused for 24 h, then rechecked', async () => {
    const store = memoryScoresStore();
    let now = T0;
    const deps = scoresDepsFor(store, () => now);
    expect((await botReasons([A], deps)).get(A)).toBeNull();
    store.addFills(A, Array.from({ length: 2_000 }, (_, i) => makeFill('BTC', T0 + i * 10, i % 2 === 0, 0.001, 100_000, 0)));
    expect((await botReasons([A], deps)).get(A)).toBeNull(); // cached
    now += 24 * H + 1;
    expect((await botReasons([A], deps)).get(A)).toBe('burst');
  });
});

describe('scoreAddresses', () => {
  it('scores in batches; quiet addresses get an empty score; busy ones are flagged', async () => {
    const store = memoryScoresStore();
    const B = A.replace('aa', 'bb');
    const C = A.replace('aa', 'cc');
    store.addFills(A, roundTrip('BTC', T0 + H, T0 + 2 * H, 0.01, 100_000, 101_000));
    store.addFills(C, Array.from({ length: FILLS_PER_ACCOUNT_MAX + 1 }, (_, i) => makeFill('BTC', T0 + H + i, true, 0.0001, 100_000, i * 0.0001)));
    const scores = await scoreAddresses([{ address: A.toUpperCase().replace('0X', '0x'), from: T0 }, { address: B, from: T0 }, { address: C, from: T0 }], T0 + 10 * H, 'inside', scoresDepsFor(store, () => T0));
    expect(scores.get(A)).toMatchObject({ calls: 1, pct: 1 });
    expect(scores.get(B)).toMatchObject({ calls: 0, pct: null, busy: false });
    expect(scores.get(C)).toMatchObject({ busy: true });
  });
});
