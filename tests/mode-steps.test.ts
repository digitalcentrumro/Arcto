import { describe, expect, it } from 'vitest';
import { validatePlan } from '../src/lib/markets/engine/plan';
import { STEPS_MAX, buildStepsPlan, hlPrice, minDipAmount, stepOffsets, stepWeights, type BankInput, type DipInput } from '../src/lib/markets/modes/steps';

const dip: DipInput = { kind: 'dip', coin: 'BTC', price: 100_000, szDecimals: 5, count: 4, depthPct: 12, spacing: 'even', amountUsd: 200, leverage: 2, minOrderUsd: 10, groupId: 'st-test-0001' };
const bank: BankInput = { kind: 'bank', coin: 'BTC', price: 100_000, szDecimals: 5, count: 4, depthPct: 10, spacing: 'even', position: { size: 0.01, entryPx: 90_000, marginUsd: 450 }, sharePct: 100, minOrderUsd: 10, groupId: 'st-test-0002' };

describe('steps maths', () => {
  it('weights sum to 1; weighted grows with depth', () => {
    expect(stepWeights(4, 'even')).toEqual([0.25, 0.25, 0.25, 0.25]);
    expect(stepWeights(4, 'weighted').map((w) => Number(w.toFixed(2)))).toEqual([0.1, 0.2, 0.3, 0.4]);
    expect(stepWeights(6, 'weighted').reduce((a, b) => a + b, 0)).toBeCloseTo(1);
  });

  it('spaces steps evenly out to the depth', () => {
    expect(stepOffsets(4, 12)).toEqual([3, 6, 9, 12]);
    expect(stepOffsets(3, 6)).toEqual([2, 4, 6]);
  });

  it('rounds prices the way Hyperliquid accepts them', () => {
    expect(hlPrice(3366.456, 4)).toBe(3366.5);
    expect(hlPrice(0.123456789, 0)).toBe(0.12346);
    // Same as the engine (lib/hyperliquid.ts roundPrice): 5 significant figures.
    expect(hlPrice(123_456.7, 5)).toBe(123_460);
    expect(hlPrice(0.0000123456, 0)).toBe(0.000012);
    expect(hlPrice(-1, 2)).toBe(0);
  });

  it('minimum amount: the smallest step clears the minimum at this pace', () => {
    expect(minDipAmount(4, 'even', 2, 10)).toBe(22);
    expect(minDipAmount(4, 'weighted', 2, 10)).toBe(55);
    expect(minDipAmount(3, 'even', 1, 10)).toBe(33);
  });

  it('minimum adds one size step of the coin (review fix)', () => {
    // SOL: $150 × 0.01 = $1.50 a step → (10 + 1.5) ÷ 2 ÷ 0.25 = $23.
    expect(minDipAmount(4, 'even', 2, 10, { price: 150, szDecimals: 2 })).toBe(23);
    expect(minDipAmount(4, 'even', 2, 10, { price: 100_000, szDecimals: 5 })).toBe(22);
    const sol: DipInput = { ...dip, coin: 'SOL', price: 150, szDecimals: 2 };
    expect(buildStepsPlan({ ...sol, amountUsd: 22 })).toEqual({ ok: false, problem: { kind: 'below-minimum', minUsd: 23 } });
    const ok = buildStepsPlan({ ...sol, amountUsd: 23 });
    expect(ok.ok && ok.steps.every((step) => step.notionalUsd >= 10)).toBe(true);
  });
});

describe('buy the dip', () => {
  it('builds 3–6 resting limit buys below the price, isolated, explicit sizes', () => {
    const built = buildStepsPlan(dip);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.plan.mode).toBe('steps');
    expect(built.plan.groupId).toBe('st-test-0001');
    expect(built.plan.legs).toEqual([
      { coin: 'BTC', side: 'up', size: 0.00103, leverage: 2, order: { type: 'limit', price: 97_000, postOnly: true } },
      { coin: 'BTC', side: 'up', size: 0.00106, leverage: 2, order: { type: 'limit', price: 94_000, postOnly: true } },
      { coin: 'BTC', side: 'up', size: 0.00109, leverage: 2, order: { type: 'limit', price: 91_000, postOnly: true } },
      { coin: 'BTC', side: 'up', size: 0.00113, leverage: 2, order: { type: 'limit', price: 88_000, postOnly: true } },
    ]);
    expect(built.plan.legs.every((leg) => !leg.reduceOnly)).toBe(true);
    expect(built.steps.map((s) => Number(s.offsetPct.toFixed(1)))).toEqual([-3, -6, -9, -12]);
    expect(built.steps.every((s) => s.notionalUsd >= 10)).toBe(true);
    if (built.summary.kind !== 'dip') return;
    expect(built.summary.maxLossUsd).toBe(200);
    expect(built.summary.avgPx).toBeLessThan(100_000);
    expect(built.summary.avgPx).toBeGreaterThan(88_000);
    expect(built.summary.backToTodayUsd).toBeGreaterThan(0);
    // Money actually put in never exceeds the amount (sizes round down).
    expect(built.summary.totalUsd).toBeLessThanOrEqual(200);
  });

  it('weighted puts more money on the deeper steps', () => {
    const built = buildStepsPlan({ ...dip, spacing: 'weighted' });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const sizes = built.steps.map((s) => s.size);
    expect([...sizes].sort((a, b) => a - b)).toEqual(sizes);
  });

  it('caps the steps at 6 and needs at least 3', () => {
    expect(STEPS_MAX).toBe(6);
    expect(buildStepsPlan({ ...dip, count: 7 })).toEqual({ ok: false, problem: { kind: 'count' } });
    expect(buildStepsPlan({ ...dip, count: 2 })).toEqual({ ok: false, problem: { kind: 'count' } });
    expect(buildStepsPlan({ ...dip, count: 6 }).ok).toBe(true);
  });

  it('refuses steps under the minimum', () => {
    expect(buildStepsPlan({ ...dip, amountUsd: 20 })).toEqual({ ok: false, problem: { kind: 'below-minimum', minUsd: 22 } });
    expect(buildStepsPlan({ ...dip, amountUsd: 0 })).toEqual({ ok: false, problem: { kind: 'amount' } });
    expect(buildStepsPlan({ ...dip, price: 0 })).toEqual({ ok: false, problem: { kind: 'price' } });
    expect(buildStepsPlan({ ...dip, depthPct: 0 })).toEqual({ ok: false, problem: { kind: 'depth' } });
  });
});

describe('bank gains', () => {
  it('sells an Up position in reduce-only limit steps above the price, adding up to the share', () => {
    const built = buildStepsPlan(bank);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.plan.legs).toEqual([102_500, 105_000, 107_500, 110_000].map((price) => (
      { coin: 'BTC', side: 'down', size: 0.0025, reduceOnly: true, order: { type: 'limit', price } }
    )));
    if (built.summary.kind !== 'bank') return;
    expect(built.summary.totalSize).toBe(0.01);
    expect(built.summary.bankedUsd).toBeCloseTo(162.5);
    expect(built.summary.lastPx).toBe(110_000);
    expect(built.summary.maxLossUsd).toBe(450);
  });

  it('buys back a Down position in steps below the price', () => {
    const built = buildStepsPlan({ ...bank, position: { size: -0.01, entryPx: 110_000 } });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.plan.legs.map((leg) => [leg.side, leg.reduceOnly, leg.order.type === 'limit' && leg.order.price])).toEqual([
      ['up', true, 97_500], ['up', true, 95_000], ['up', true, 92_500], ['up', true, 90_000],
    ]);
  });

  it('splits odd sizes exactly (the last step takes the remainder)', () => {
    const built = buildStepsPlan({ ...bank, count: 3, spacing: 'weighted', sharePct: 50, position: { size: 0.00999, entryPx: 90_000 } });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.steps.map((s) => s.size)).toEqual([0.00083, 0.00166, 0.0025]);
  });

  it('needs the mode’s own position and steps over the minimum', () => {
    expect(buildStepsPlan({ ...bank, position: { size: 0, entryPx: 0 } })).toEqual({ ok: false, problem: { kind: 'no-position' } });
    const tiny = buildStepsPlan({ ...bank, position: { size: 0.0002, entryPx: 90_000 } });
    expect(tiny.ok).toBe(false);
    expect(!tiny.ok && tiny.problem.kind).toBe('below-minimum');
  });
});

describe('engine contract', () => {
  it('dip and bank ladders pass the engine validator (6 resting orders max per coin)', () => {
    for (const input of [dip, { ...dip, count: 6, spacing: 'weighted' as const, amountUsd: 500 }, bank, { ...bank, position: { size: -0.01, entryPx: 110_000 } }]) {
      const built = buildStepsPlan(input);
      expect(built.ok && validatePlan(built.plan)).toEqual([]);
    }
  });
});

describe('bank with resting orders', () => {
  it('subtracts coins already on resting bank steps before the share', () => {
    const built = buildStepsPlan({ ...bank, restingSize: 0.004, sharePct: 100 });
    expect(built.ok).toBe(true);
    if (!built.ok || built.summary.kind !== 'bank') return;
    expect(built.summary.totalSize).toBe(0.006);
    expect(built.steps.map((s) => s.size)).toEqual([0.0015, 0.0015, 0.0015, 0.0015]);
  });

  it('says nothing is left when every coin already rests on a step', () => {
    expect(buildStepsPlan({ ...bank, restingSize: 0.01 })).toEqual({ ok: false, problem: { kind: 'nothing-left' } });
    expect(buildStepsPlan({ ...bank, restingSize: 0.02 })).toEqual({ ok: false, problem: { kind: 'nothing-left' } });
  });

  it('bank with unknown margin reports no most-you-can-lose', () => {
    const built = buildStepsPlan({ ...bank, position: { size: 0.01, entryPx: 90_000 } });
    expect(built.ok && built.summary.kind === 'bank' && built.summary.maxLossUsd).toBeNull();
  });
});

describe('review fixes', () => {
  it('dip steps are post-only (they wait, never buy at once)', () => {
    const built = buildStepsPlan(dip);
    expect(built.ok && built.plan.legs.every((leg) => leg.order.type === 'limit' && leg.order.postOnly === true)).toBe(true);
  });

  it('bank gains start from the entry when it is above today’s price, so nothing banks below it', () => {
    const built = buildStepsPlan({ ...bank, position: { size: 0.01, entryPx: 105_000 } });
    expect(built.ok).toBe(true);
    if (!built.ok || built.summary.kind !== 'bank') return;
    expect(built.steps.every((step) => step.price > 105_000)).toBe(true);
    expect(built.summary.bankedUsd).toBeGreaterThan(0);
    const short = buildStepsPlan({ ...bank, position: { size: -0.01, entryPx: 95_000 } });
    expect(short.ok && short.steps.every((step) => step.price < 95_000)).toBe(true);
  });
});

describe('ladder results (review fix)', () => {
  it('a partly placed ladder shows its parts, not the first error; a whole refusal shows a short reason', async () => {
    const { resultProblem } = await import('../src/lib/markets/modes/rivals');
    const resting = (i: number) => ({ status: 'resting' as const, coin: 'BTC', cloid: `0x${i}` });
    const partly = { mode: 'steps' as const, network: 'testnet' as const, legs: [resting(1), resting(2), resting(3), { status: 'error' as const, coin: 'BTC', message: 'Post only order would have immediately matched, bbo was 1@2. asset=0' }] };
    expect(resultProblem(partly)).toBeNull();
    expect(resultProblem({ ...partly, legs: [partly.legs[3]] })).toBe('Price moved. Try again');
    // A cancel (engine cancelGroup): no legs, a count of cancelled orders: not a problem.
    expect(resultProblem({ mode: 'steps', network: 'testnet', legs: [], cancelled: 4 })).toBeNull();
  });
});
