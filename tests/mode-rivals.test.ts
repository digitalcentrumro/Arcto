import { describe, expect, it } from 'vitest';
import {
  RIVALS_PRESETS, SELL_PRICE_FACTOR, WATCH_CLOSE_SLIPPAGE_BPS, WATCH_GRACE_MS, resultProblem, watchStep, type Watch, closeRetryDelayMs, closeSucceeded, legSize, parseWatches, sizeStepUsd, watchLegs, buildRivalsClosePlan, buildRivalsPlan, coinName, friendlyError, gapSeries, minRivalsAmount,
  pairMaxLeverage, pairWhatIf, ratioCandles, rivalsPairs, seriesChange, tradableMatchups, watchVerdict, type Candle,
} from '../src/lib/markets/modes/rivals';
import type { ModePosition } from '../src/lib/markets/engine/types';
import { validatePlan } from '../src/lib/markets/engine/plan';

const btcEth = RIVALS_PRESETS.find((m) => m.id === 'btc-eth')!;
const base = { matchup: btcEth, back: 'a' as const, amountUsd: 50, leverage: 5, minOrderUsd: 10, groupId: 'rv-test-0001' };

describe('rivals presets', () => {
  it('has the plan matchups and keeps pack vs pack for later', () => {
    const ids = RIVALS_PRESETS.map((m) => m.id);
    expect(ids).toEqual(expect.arrayContaining(['btc-eth', 'sol-eth', 'gold-btc']));
    const packs = RIVALS_PRESETS.filter((m) => m.a.kind === 'pack');
    expect(packs.length).toBeGreaterThan(0);
    expect(packs.every((m) => m.later)).toBe(true);
  });

  it('offers only matchups whose coins are listed, never packs', () => {
    const listed = new Set(['BTC', 'ETH', 'SOL']);
    expect(tradableMatchups(listed).map((m) => m.id)).toEqual(['btc-eth', 'sol-eth']);
    expect(tradableMatchups(new Set(['BTC', 'ETH', 'SOL', 'xyz:GOLD', 'HYPE'])).map((m) => m.id)).toEqual(['btc-eth', 'sol-eth', 'gold-btc', 'hype-sol']);
  });

  it('names coins plainly', () => {
    expect(coinName('xyz:GOLD')).toBe('Gold');
    expect(coinName('BTC')).toBe('Bitcoin');
    expect(coinName('DOGE')).toBe('DOGE');
  });
});

describe('buildRivalsPlan', () => {
  it('builds two isolated legs, opposite sides, half the amount each, one group, linked close', () => {
    const built = buildRivalsPlan(base);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.plan).toEqual({
      mode: 'rivals',
      groupId: 'rv-test-0001',
      linkedClose: true,
      legs: [
        { coin: 'BTC', side: 'up', marginUsd: 25, leverage: 5, order: { type: 'market' } },
        { coin: 'ETH', side: 'down', marginUsd: 25, leverage: 5, order: { type: 'market' } },
      ],
    });
    expect(built.maxLossUsd).toBe(50);
    expect(built.notionalPerLeg).toBe(125);
  });

  it('backing B flips the sides', () => {
    const built = buildRivalsPlan({ ...base, back: 'b' });
    expect(built.ok && built.plan.legs.map((leg) => `${leg.coin}:${leg.side}`)).toEqual(['ETH:up', 'BTC:down']);
  });

  it('carries the pair goal and floor on the plan (watched in the page), never per-leg TP/SL', () => {
    const built = buildRivalsPlan({ ...base, goalUsd: 10, floorUsd: 20 });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.plan.goalUsd).toBe(10);
    expect(built.plan.floorUsd).toBe(20);
    expect(built.plan.legs.every((leg) => leg.order.type === 'market')).toBe(true);
  });

  it('refuses amounts under the per-leg minimum', () => {
    expect(minRivalsAmount(5, 10)).toBe(4.5);
    expect(minRivalsAmount(1, 10)).toBe(22.46);
    expect(buildRivalsPlan({ ...base, amountUsd: 4 })).toEqual({ ok: false, problem: { kind: 'below-minimum', minUsd: 4.5 } });
    expect(buildRivalsPlan({ ...base, amountUsd: 0 })).toEqual({ ok: false, problem: { kind: 'amount' } });
  });

  it('refuses a floor at or past the amount, and a non-positive goal', () => {
    expect(buildRivalsPlan({ ...base, floorUsd: 50 })).toEqual({ ok: false, problem: { kind: 'floor' } });
    expect(buildRivalsPlan({ ...base, goalUsd: 0 })).toEqual({ ok: false, problem: { kind: 'goal' } });
  });

  it('refuses pack matchups (later)', () => {
    const packs = RIVALS_PRESETS.find((m) => m.later)!;
    expect(buildRivalsPlan({ ...base, matchup: packs })).toEqual({ ok: false, problem: { kind: 'later' } });
  });

  it('caps the pace at the lower of the two markets', () => {
    expect(pairMaxLeverage(40, 25)).toBe(25);
    expect(pairMaxLeverage(3, 50)).toBe(3);
  });
});

describe('closing and watching', () => {
  it('closes both legs reduce-only, opposite side, full size; no linked close (a close is never undone)', () => {
    expect(buildRivalsClosePlan('rv-1', [{ coin: 'BTC', size: 0.002 }, { coin: 'ETH', size: -0.05 }])).toEqual({
      mode: 'rivals', groupId: 'rv-1',
      legs: [
        { coin: 'BTC', side: 'down', size: 0.002, reduceOnly: true, order: { type: 'market' } },
        { coin: 'ETH', side: 'up', size: 0.05, reduceOnly: true, order: { type: 'market' } },
      ],
    });
    expect(buildRivalsClosePlan('rv-1', [{ coin: 'BTC', size: 0 }])).toBeNull();
  });

  it('fires at the goal or the floor only', () => {
    expect(watchVerdict(10, 10, 20)).toBe('goal');
    expect(watchVerdict(-20, 10, 20)).toBe('floor');
    expect(watchVerdict(5, 10, 20)).toBeNull();
    expect(watchVerdict(50, null, null)).toBeNull();
  });

  it('what-if: half the amount × pace × the gap', () => {
    expect(pairWhatIf(50, 5, 10)).toBeCloseTo(12.5);
    expect(pairWhatIf(50, 5, -10)).toBeCloseTo(-12.5);
  });
});

describe('ratio candles (F7)', () => {
  const a: Candle[] = [{ t: 1, o: 100, h: 110, l: 90, c: 110 }, { t: 2, o: 110, h: 130, l: 100, c: 120 }, { t: 3, o: 120, h: 125, l: 115, c: 120 }];
  const b: Candle[] = [{ t: 1, o: 50, h: 55, l: 45, c: 50 }, { t: 3, o: 50, h: 70, l: 50, c: 60 }];

  it('divides matched candles and skips unmatched ones, without invented wicks', () => {
    const ratio = ratioCandles(a, b);
    expect(ratio.map((c) => c.t)).toEqual([1, 3]);
    expect(ratio[0]).toEqual({ t: 1, o: 2, c: 2.2, h: 2.2, l: 2 });
    expect(ratio[1].o).toBeCloseTo(2.4);
    expect(ratio[1].c).toBeCloseTo(2);
  });

  it('gap series in % for either side', () => {
    const ratio = ratioCandles(a, b);
    const forA = gapSeries(ratio, 'a').map((p) => Number(p.v.toFixed(2)));
    const forB = gapSeries(ratio, 'b').map((p) => Number(p.v.toFixed(2)));
    expect(forA).toEqual([0, 10, 0]);
    expect(forB).toEqual([0, -9.09, 0]);
    expect(gapSeries([], 'a')).toEqual([]);
  });

  it('series change from first open to last close', () => {
    expect(seriesChange(a)).toBeCloseTo(20);
    expect(seriesChange([])).toBeNull();
  });
});

describe('shares: several products and pairs per coin', () => {
  const positions: ModePosition[] = [
    { address: '0x1', coin: 'BTC', mode: 'packs', openedAt: 1 },
    { address: '0x1', coin: 'SOL', mode: 'rivals', groupId: 'rv-a', openedAt: 5 },
    { address: '0x1', coin: 'ETH', mode: 'rivals', groupId: 'rv-a', openedAt: 4 },
    { address: '0x1', coin: 'HYPE', mode: 'other', openedAt: 2 },
  ];

  it('a coin another product holds never stops a pair; a leg against its trade gets the engine’s line', async () => {
    const { legsAgainst } = await import('../src/lib/markets/modes/shares');
    const held = [{ coin: 'BTC', size: 0.01, entryPx: 100_000 }, { coin: 'ETH', size: -1, entryPx: 3_000 }];
    // BTC Up (Packs) + ETH Down (another pair): a new BTC-over-ETH pair goes the same way on both.
    expect(legsAgainst([{ coin: 'BTC', side: 'up' }, { coin: 'ETH', side: 'down' }], held)).toEqual([]);
    // The swapped pair goes against both trades.
    expect(legsAgainst([{ coin: 'ETH', side: 'up' }, { coin: 'BTC', side: 'down' }], held)).toEqual([
      { coin: 'ETH', message: 'You’re Down on ETH. Pick Down, or close it first.' },
      { coin: 'BTC', message: 'You’re Up on BTC. Pick Up, or close it first.' },
    ]);
    // A waiting opening sell on a flat coin counts too; reduce-only orders never do.
    expect(legsAgainst([{ coin: 'SOL', side: 'up' }], [], [{ coin: 'SOL', side: 'down', reduceOnly: false }])).toHaveLength(1);
    expect(legsAgainst([{ coin: 'SOL', side: 'up' }], [], [{ coin: 'SOL', side: 'A', reduceOnly: true }])).toEqual([]);
  });

  it('the engine’s wrong-side line passes friendlyError as it is (9 words)', () => {
    expect(friendlyError('You’re Up on BTC. Pick Up, or close it first.')).toBe('You’re Up on BTC. Pick Up, or close it first');
    expect(friendlyError('Cancel the open orders on BTC first.')).toBe('Cancel the open orders on BTC first');
  });

  it('groups Rivals legs into pairs', () => {
    expect(rivalsPairs(positions)).toEqual([{ groupId: 'rv-a', coins: ['SOL', 'ETH'], openedAt: 4 }]);
  });
});

describe('engine contract', () => {
  it('open and close plans pass the engine validator', () => {
    const open = buildRivalsPlan({ ...base, goalUsd: 10, floorUsd: 20 });
    expect(open.ok && validatePlan(open.plan)).toEqual([]);
    expect(validatePlan(buildRivalsClosePlan('rv-1', [{ coin: 'BTC', size: 0.002 }, { coin: 'ETH', size: -0.05 }])!)).toEqual([]);
  });
});

describe('real size steps (review fix)', () => {
  const sol = { price: 150, szDecimals: 2 };
  const eth = { price: 3000, szDecimals: 4 };

  it('minimum adds one size step of the coarser coin', () => {
    expect(sizeStepUsd(sol)).toBeCloseTo(1.5);
    expect(sizeStepUsd(eth)).toBeCloseTo(0.3);
    // (10 + 1.5) ÷ 0.99 (sell price) × 1.01 (drift) ÷ 5 = 2.35 a leg.
    expect(minRivalsAmount(5, 10, [sol, eth])).toBe(4.7);
    const solEth = RIVALS_PRESETS.find((m) => m.id === 'sol-eth')!;
    expect(buildRivalsPlan({ ...base, matchup: solEth, amountUsd: 4.6, markets: { up: sol, down: eth } })).toEqual({ ok: false, problem: { kind: 'below-minimum', minUsd: 4.7 } });
    expect(buildRivalsPlan({ ...base, matchup: solEth, amountUsd: 4.7, markets: { up: sol, down: eth } }).ok).toBe(true);
  });

  it('sizes round down like the engine; legs floor to the cent', () => {
    expect(legSize(2.3, 5, sol)).toBe(0.07);
    const built = buildRivalsPlan({ ...base, amountUsd: 50.05 });
    expect(built.ok && built.legUsd).toBe(25.02);
  });
});

describe('watcher (review fix)', () => {
  it('acts only when both legs are open, one Up and one Down', () => {
    const both = watchLegs(['BTC', 'ETH'], [{ coin: 'BTC', size: 0.002, pnlUsd: 8 }, { coin: 'ETH', size: -0.05, pnlUsd: 3 }]);
    expect(both).toEqual({ state: 'both', pnlUsd: 11, legs: [{ coin: 'BTC', size: 0.002 }, { coin: 'ETH', size: -0.05 }] });
    expect(watchLegs(['BTC', 'ETH'], [{ coin: 'BTC', size: 0.002, pnlUsd: 50 }])).toEqual({ state: 'partial', legs: [{ coin: 'BTC', size: 0.002 }] });
    expect(watchLegs(['BTC', 'ETH'], [{ coin: 'BTC', size: 0.002, pnlUsd: 1 }, { coin: 'ETH', size: 0.05, pnlUsd: 1 }]).state).toBe('partial');
    expect(watchLegs(['BTC', 'ETH'], [])).toEqual({ state: 'none' });
  });

  it('a close counts only when every leg FILLED for its full size (less one size step)', () => {
    const want = [{ coin: 'BTC', size: 0.002, szDecimals: 5 }, { coin: 'ETH', size: -0.05, szDecimals: 4 }];
    const filled = (coin: string, size: number, leg: number) => ({ status: 'filled' as const, coin, cloid: '0x1', size, leg });
    const res = (legs: Parameters<typeof closeSucceeded>[0] extends infer R ? R extends { legs: infer L } ? L : never : never) => ({ mode: 'rivals' as const, network: 'testnet' as const, legs });
    expect(closeSucceeded(res([filled('BTC', 0.002, 0), filled('ETH', 0.05, 1)]), want)).toBe(true);
    // One size step short is still a full close (rounding); more is not.
    expect(closeSucceeded(res([filled('BTC', 0.00199, 0), filled('ETH', 0.0499, 1)]), want)).toBe(true);
    expect(closeSucceeded(res([filled('BTC', 0.001, 0), filled('ETH', 0.05, 1)]), want)).toBe(false);
    // Placed / resting is not filled.
    expect(closeSucceeded(res([filled('BTC', 0.002, 0), { status: 'placed', coin: 'ETH', cloid: '0x2', leg: 1 }]), want)).toBe(false);
    expect(closeSucceeded(res([filled('BTC', 0.002, 0), { status: 'resting', coin: 'ETH', cloid: '0x2', leg: 1 }]), want)).toBe(false);
    expect(closeSucceeded(res([filled('BTC', 0.002, 0), { status: 'error', coin: 'ETH', message: 'x', leg: 1 }]), want)).toBe(false);
    expect(closeSucceeded(res([filled('BTC', 0.002, 0)]), want)).toBe(false);
    expect(closeSucceeded(null, want)).toBe(false);
    expect(closeSucceeded(res([]), [])).toBe(false);
  });

  it('retries back off and stop', () => {
    expect([1, 2, 3, 4, 5].map((n) => closeRetryDelayMs(n))).toEqual([5_000, 10_000, 20_000, 40_000, 60_000]);
    expect(closeRetryDelayMs(6)).toBeNull();
  });

  it('goal/floor closes allow wider slippage', () => {
    const plan = buildRivalsClosePlan('rv-1', [{ coin: 'BTC', size: 0.002 }, { coin: 'ETH', size: -0.05 }], { slippageBps: WATCH_CLOSE_SLIPPAGE_BPS })!;
    expect(plan.legs.every((leg) => leg.order.type === 'market' && leg.order.slippageBps === 300)).toBe(true);
    expect(validatePlan(plan)).toEqual([]);
  });

  it('stored watches: malformed dropped, other accounts and networks filtered', () => {
    const good = { groupId: 'a1b2c3d4e5f607', coins: ['BTC', 'ETH'], goalUsd: 10, floorUsd: null, at: 1, address: '0xAbC', network: 'mainnet' };
    const raw = [good, { ...good, network: 'testnet' }, { ...good, address: '0xdef' }, { ...good, coins: ['BTC'] }, { ...good, goalUsd: null }, { ...good, goalUsd: -1 }, null, 'x'];
    expect(parseWatches(raw, { address: '0xabc', network: 'mainnet' })).toEqual([good]);
    expect(parseWatches(raw).length).toBe(3);
    expect(parseWatches('nope')).toEqual([]);
  });

  it('two pairs on one coin are two groups: each pair closes only its own share', async () => {
    const { modeShares } = await import('../src/lib/markets/modes/shares');
    const rows: ModePosition[] = [
      { address: '0x1', coin: 'ETH', mode: 'rivals', groupId: 'aaaaaaaaaaaaaa', openedAt: 1, size: -0.3, entryPx: 3_000 },
      { address: '0x1', coin: 'ETH', mode: 'rivals', groupId: 'bbbbbbbbbbbbbb', openedAt: 2, size: -0.2, entryPx: 3_100 },
      { address: '0x1', coin: 'ETH', mode: 'calls', groupId: 'cccccccccccccc', openedAt: 3, size: -0.5, entryPx: 2_900 },
    ];
    const list = modeShares({ rows, positions: [{ coin: 'ETH', size: -1, entryPx: 2_970, pnlUsd: -30 }] }, 'rivals');
    expect(list.map((share) => [share.groupId, share.size])).toEqual([['aaaaaaaaaaaaaa', -0.3], ['bbbbbbbbbbbbbb', -0.2]]);
    // Mark 3,000 (entry 2,970 + 30 ÷ 1): the second pair's own result is (3,000 − 3,100) × −0.2 = +20.
    expect(list[1].pnlUsd).toBeCloseTo(20);
    const plan = buildRivalsClosePlan('bbbbbbbbbbbbbb', list.filter((share) => share.groupId === 'bbbbbbbbbbbbbb'))!;
    expect(plan.legs).toEqual([{ coin: 'ETH', side: 'up', size: 0.2, reduceOnly: true, order: { type: 'market' } }]);
    expect(rivalsPairs(rows).map((pair) => pair.groupId)).toEqual(['bbbbbbbbbbbbbb', 'aaaaaaaaaaaaaa']);
  });
});

describe('sell leg minimum (review fix)', () => {
  it('checks the Down leg at its slippage-bounded price', () => {
    expect(SELL_PRICE_FACTOR).toBeCloseTo(0.99);
    const eth = { price: 1000, szDecimals: 4 };
    // (10 + 0.1) ÷ 0.99 × 1.01 = 10.31 a leg.
    expect(minRivalsAmount(1, 10, [eth])).toBe(20.62);
    // $20.20 cleared the old minimum: the ETH sell is $10.10 at the mark but $10.00 − at 0.99× → refused.
    const built = buildRivalsPlan({ ...base, leverage: 1, amountUsd: 20.2, markets: { down: eth } });
    expect(built).toEqual({ ok: false, problem: { kind: 'below-minimum', minUsd: 20.62 } });
    expect(buildRivalsPlan({ ...base, leverage: 1, amountUsd: 20.62, markets: { down: eth } }).ok).toBe(true);
  });
});

describe('watch step (review fix)', () => {
  const watch: Watch = { groupId: 'g1', coins: ['BTC', 'ETH'], goalUsd: 10, floorUsd: 5, at: 0, address: '0xa', network: 'testnet' };
  const both = [{ coin: 'BTC', size: 0.002, pnlUsd: 8 }, { coin: 'ETH', size: -0.05, pnlUsd: 4 }];
  const alone = [{ coin: 'BTC', size: 0.002, pnlUsd: 50 }];
  const now = WATCH_GRACE_MS * 2;

  it('the first trigger needs both legs; one side is never closed alone', () => {
    expect(watchStep(watch, both, { now })).toEqual({ act: 'close', why: 'goal', legs: [{ coin: 'BTC', size: 0.002 }, { coin: 'ETH', size: -0.05 }] });
    expect(watchStep(watch, alone, { now })).toEqual({ act: 'wait' });
    expect(watchStep(watch, [{ coin: 'BTC', size: 0.002, pnlUsd: 1 }, { coin: 'ETH', size: -0.05, pnlUsd: 1 }], { now })).toEqual({ act: 'wait' });
  });

  it('once a close started, the leg left alone is closed too', () => {
    expect(watchStep({ ...watch, closing: 'floor' }, alone, { now })).toEqual({ act: 'close', why: 'floor', legs: [{ coin: 'BTC', size: 0.002 }] });
    // A retry pending (in-page book-keeping) counts as started; it waits for its time.
    expect(watchStep(watch, alone, { now, retryAt: now + 1 })).toEqual({ act: 'wait' });
    expect(watchStep(watch, alone, { now, retryAt: now - 1 })).toEqual({ act: 'close', why: 'goal', legs: [{ coin: 'BTC', size: 0.002 }] });
    // Retries ran out: waits for the user.
    expect(watchStep({ ...watch, closing: 'goal' }, alone, { now, retryAt: Number.POSITIVE_INFINITY })).toEqual({ act: 'wait' });
  });

  it('drops the watch only when no leg is open', () => {
    expect(watchStep({ ...watch, closing: 'goal' }, [], { now: 1 })).toEqual({ act: 'drop' });
    expect(watchStep(watch, [], { now: 1 })).toEqual({ act: 'wait' });
    expect(watchStep(watch, [], { now })).toEqual({ act: 'drop' });
    expect(watchStep({ ...watch, closing: 'goal' }, alone, { now }).act).toBe('close');
  });

  it('keeps the closing flag in storage', () => {
    const stored = { ...watch, at: 1, closing: 'floor' };
    expect(parseWatches([stored])[0].closing).toBe('floor');
    expect(parseWatches([{ ...stored, closing: 'x' }])[0].closing).toBeUndefined();
  });
});

describe('result line (review fix)', () => {
  const filled = { status: 'filled' as const, coin: 'BTC', cloid: '0x1' };
  it('unbalanced: says which leg could not be undone', () => {
    const legs = [filled, { status: 'error' as const, coin: 'ETH', message: 'Not enough margin' }];
    expect(resultProblem({ mode: 'rivals', network: 'testnet', legs, unbalanced: [{ coin: 'BTC', size: 0.002 }] })).toBe('Couldn’t undo: close BTC');
    expect(resultProblem({ mode: 'rivals', network: 'testnet', legs, unbalanced: [{ coin: 'BTC', size: 0.002 }, { coin: 'xyz:GOLD', size: 1 }] })).toBe('Couldn’t undo: close BTC · Couldn’t undo: close GOLD');
  });

  it('only a whole failure is a problem; a partly placed result shows its parts (null here)', () => {
    expect(resultProblem({ mode: 'steps', network: 'testnet', legs: [filled, { status: 'error', coin: 'ETH', message: 'Not enough margin' }] })).toBeNull();
    expect(resultProblem({ mode: 'rivals', network: 'testnet', legs: [filled] })).toBeNull();
    expect(resultProblem({ mode: 'rivals', network: 'testnet', legs: [filled], unbalanced: [] })).toBeNull();
    expect(resultProblem({ mode: 'rivals', network: 'testnet', legs: [] })).toBeNull();
    expect(resultProblem(null)).toBeNull();
    expect(resultProblem({ mode: 'rivals', network: 'testnet', legs: [{ status: 'error', coin: 'ETH', message: 'Insufficient margin to place order. asset=1' }] })).toBe('Not enough money');
  });

  it('a skipped leg’s reason wins over "Not sent: the other side can’t open"', () => {
    const legs = [
      { status: 'error' as const, coin: 'BTC', message: 'Not sent: the other side can’t open.' },
      { status: 'skipped' as const, coin: 'ETH', reason: 'in-use' as const, ownerMode: 'packs' as const },
    ];
    expect(resultProblem({ mode: 'rivals', network: 'testnet', legs })).toBe('Ethereum couldn’t be reserved. Try again');
    expect(resultProblem({ mode: 'rivals', network: 'testnet', legs: [legs[0], { status: 'skipped', coin: 'ETH', reason: 'region' }] })).toBe('Not available where you are');
  });
});

describe('short error lines (review fix)', () => {
  it('maps raw Hyperliquid errors; never raw text over ~8 words', async () => {
    const { friendlyError, GENERIC_ERROR } = await import('../src/lib/markets/modes/rivals');
    expect(friendlyError('Post only order would have immediately matched, bbo was 95000@95001. asset=0')).toBe('Price moved. Try again');
    expect(friendlyError('Order could not immediately match against any resting orders. asset=0')).toBe('No match near this price. Nothing traded');
    expect(friendlyError('Insufficient margin to place order. asset=0')).toBe('Not enough money');
    expect(friendlyError('Order must have minimum value of $10. asset=0')).toBe('Below the $10 minimum');
    expect(friendlyError('Under the $10 minimum.')).toBe('Below the $10 minimum');
    expect(friendlyError('Reduce only order would increase position. asset=0')).toBe('Nothing to close');
    expect(friendlyError('Close the open trade on this coin first.')).toBe('Close the open trade on this coin first');
    expect(friendlyError('L1 error: User or API Wallet 0xabc does not exist.')).toBe(GENERIC_ERROR);
    expect(friendlyError('Something odd happened while the request was being handled by the node')).toBe(GENERIC_ERROR);
    expect(friendlyError('')).toBe('Didn’t go through');
  });
});

describe('user close (review fix)', () => {
  it('a reduce-only close that filled the ACTUAL position, or found nothing left, is a success', async () => {
    const { userCloseSucceeded } = await import('../src/lib/markets/modes/rivals');
    const base = { mode: 'rivals' as const, network: 'testnet' as const };
    // Requested 0.002 from a stale read; the position was 0.0015: filled 0.0015.
    expect(userCloseSucceeded({ ...base, legs: [{ status: 'filled', coin: 'BTC', cloid: '0x1', size: 0.0015 }, { status: 'filled', coin: 'ETH', cloid: '0x2', size: 0.05 }] })).toBe(true);
    expect(userCloseSucceeded({ ...base, legs: [{ status: 'filled', coin: 'BTC', cloid: '0x1' }, { status: 'error', coin: 'ETH', message: 'Reduce only order would increase position. asset=1' }] })).toBe(true);
    expect(userCloseSucceeded({ ...base, legs: [] })).toBe(true);
    expect(userCloseSucceeded({ ...base, legs: [{ status: 'filled', coin: 'BTC', cloid: '0x1' }, { status: 'error', coin: 'ETH', message: 'Insufficient margin' }] })).toBe(false);
    expect(userCloseSucceeded({ ...base, legs: [{ status: 'resting', coin: 'BTC', cloid: '0x1' }] })).toBe(false);
    expect(userCloseSucceeded({ ...base, legs: [{ status: 'filled', coin: 'BTC', cloid: '0x1' }], unbalanced: [{ coin: 'ETH', size: 1 }] })).toBe(false);
    expect(userCloseSucceeded(null)).toBe(false);
  });

  it('groupless legs are their own pair and have no group to close by', async () => {
    const { isSoloPair } = await import('../src/lib/markets/modes/rivals');
    const rows: ModePosition[] = [{ address: '0x1', coin: 'BTC', mode: 'rivals', openedAt: 1 }, { address: '0x1', coin: 'ETH', mode: 'rivals', groupId: '', openedAt: 2 }];
    const pairs = rivalsPairs(rows);
    expect(pairs.map((p) => p.groupId).sort()).toEqual(['solo-BTC', 'solo-ETH']);
    expect(pairs.every((p) => isSoloPair(p.groupId))).toBe(true);
    expect(isSoloPair('rv-a')).toBe(false);
    expect(isSoloPair(undefined)).toBe(true);
  });
});

describe('region fails closed on Rivals and Steps (review fix)', () => {
  it('ready only after a yes; no, failed or bad answer → blocked; checking → loading; markets first', async () => {
    const { m1Status } = await import('../src/components/markets/modes/rivals/region');
    const ready = { status: 'ready' as const, retry: () => undefined };
    expect(m1Status(ready, { data: { perpsAllowed: true }, error: false })).toEqual({ kind: 'ready' });
    expect(m1Status(ready, { data: { perpsAllowed: false }, error: false })).toEqual({ kind: 'region-blocked' });
    // loadGeo turns a network error / HTTP error / bad answer into { perpsAllowed: false, failed: true }.
    expect(m1Status(ready, { data: { perpsAllowed: false, failed: true } as { perpsAllowed: boolean }, error: false })).toEqual({ kind: 'region-blocked' });
    expect(m1Status(ready, { data: null, error: true })).toEqual({ kind: 'region-blocked' });
    expect(m1Status(ready, { data: null, error: false })).toEqual({ kind: 'loading' });
    expect(m1Status({ status: 'loading', retry: () => undefined }, { data: { perpsAllowed: true }, error: false })).toEqual({ kind: 'loading' });
    expect(m1Status({ status: 'error', retry: () => undefined }, { data: { perpsAllowed: true }, error: false })).toMatchObject({ kind: 'error' });
  });

  it('uses the shared fail-closed check: a failed check is blocked and retried in 30 s (mocked fetch)', async () => {
    const live = await import('../src/components/markets/modes/debut/live');
    const { vi } = await import('vitest');
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.now() + 60 * 60_000); // past any cached answer
      vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('network'); }));
      const geo = await live.loadGeo();
      expect(geo).toEqual({ perpsAllowed: false, failed: true });
      expect(live.GEO_POLL.retryIf(geo)).toBe(true);
      expect(live.GEO_POLL.retryMs).toBe(30_000);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
    // Rivals/Steps no longer carry their own (fail-open) check.
    const data = await import('../src/components/markets/modes/rivals/market-data');
    expect('useRegionBlocked' in data).toBe(false);
  });
});

describe('engine warnings (security review)', () => {
  const base = { mode: 'rivals' as const, network: 'testnet' as const };
  const filled = (coin: string, size: number, leg: number) => ({ status: 'filled' as const, coin, cloid: '0x1', size, leg });
  const want = [{ coin: 'BTC', size: 0.002, szDecimals: 5 }, { coin: 'ETH', size: -0.05, szDecimals: 4 }];
  const legs = [filled('BTC', 0.002, 0), filled('ETH', 0.05, 1)];

  it('a "not done" warning keeps the goal/floor watch (closeSucceeded / userCloseSucceeded false)', async () => {
    const { userCloseSucceeded } = await import('../src/lib/markets/modes/rivals');
    expect(closeSucceeded({ ...base, legs }, want)).toBe(true);
    expect(userCloseSucceeded({ ...base, legs })).toBe(true);
    for (const warning of ['Bitcoin unprotected: not fully closed', '2 resting order(s) not cancelled', 'BTC not confirmed', 'BTC Not confirmed']) {
      expect(closeSucceeded({ ...base, legs, warnings: [warning] }, want)).toBe(false);
      expect(userCloseSucceeded({ ...base, legs, warnings: ['Something else', warning] })).toBe(false);
    }
    // Other warnings don't undo a full close; an empty closeGroup ("Nothing open") is still a success.
    expect(closeSucceeded({ ...base, legs, warnings: ['Some coins stay reserved for a minute.'] }, want)).toBe(true);
    expect(userCloseSucceeded({ ...base, legs: [], warnings: ['Nothing open in this group.'] })).toBe(true);
  });

  it('the result line shows the first warning, warn tone when something went through, else down', async () => {
    const { resultSummary } = await import('../src/lib/markets/modes/rivals');
    expect(resultSummary({ ...base, legs, warnings: ['Bitcoin unprotected: stop not set.', 'second'] }))
      .toEqual({ tone: 'warn', text: 'Bitcoin unprotected: stop not set · testnet', alert: true });
    expect(resultSummary({ ...base, legs: [], cancelled: 0, warnings: ['2 resting order(s) not cancelled'] }))
      .toEqual({ tone: 'down', text: '2 resting order(s) not cancelled · testnet', alert: true });
    expect(resultSummary({ ...base, legs: [{ status: 'skipped', coin: 'BTC', reason: 'in-use', ownerMode: 'other', leg: 0 }], warnings: ['Couldn’t reserve the coins. Try again.'] }))
      .toEqual({ tone: 'down', text: 'Couldn’t reserve the coins. Try again · testnet', alert: true });
    // An unbalanced pair still says so first; no warning → the parts as before.
    expect(resultSummary({ ...base, legs, unbalanced: [{ coin: 'ETH', size: 0.05 }], warnings: ['x'] }).text).toBe('Couldn’t undo: close ETH · testnet');
    expect(resultSummary({ ...base, legs })).toEqual({ tone: 'up', text: '2 filled · testnet', alert: false });
    expect(resultSummary({ ...base, network: 'mainnet', legs: [] }, 'Nothing to close')).toEqual({ tone: 'none', text: 'Nothing to close', alert: false });
  });
});
