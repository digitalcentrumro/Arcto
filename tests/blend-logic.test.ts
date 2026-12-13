import { describe, expect, it } from 'vitest';
import {
  BLEND_RANGES, blendAgainst, blendGroups, blendHistory, blendMinAmount, blendSummary, buildBlendPlan, parseBlendTrades, rangeStart, type BlendMarket,
} from '../src/components/markets/modes/blend/logic';
import { validatePlan } from '../src/lib/markets/engine/plan';
import type { ModePosition, PlanResult } from '../src/lib/markets/engine/types';
import type { Candle } from '../src/lib/markets/modes/rivals';
import type { BlendLeg } from '../src/components/markets/modes/blend/rules';

const market = (name: string, markPx: number, szDecimals: number, maxLeverage: number, index = 0, dex = ''): BlendMarket => ({ name, markPx, szDecimals, maxLeverage, index, dex });
const MARKETS = new Map<string, BlendMarket>([
  ['BTC', market('BTC', 100_000, 5, 40, 0)],
  ['ETH', market('ETH', 3_000, 4, 25, 1)],
  ['DOGE', market('DOGE', 0.2, 0, 10, 2)],
  ['xyz:GOLD', market('xyz:GOLD', 4_000, 4, 3, 110_000, 'xyz')],
]);
const leg = (coin: string, weight: number, side: 'up' | 'down' = 'up'): BlendLeg => ({ coin, side, weight });
const base = { pace: 'steady' as const, markets: MARKETS, groupId: 'bl-test-0001', minOrderUsd: 10 };

describe('buildBlendPlan', () => {
  it('builds one blend group: an isolated market leg per market, margin = amount × weight, pace capped per market', () => {
    const built = buildBlendPlan({ ...base, legs: [leg('BTC', 50), leg('ETH', 30, 'down'), leg('xyz:GOLD', 20)], amountUsd: 100 });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.plan).toEqual({
      mode: 'blend',
      groupId: 'bl-test-0001',
      legs: [
        { coin: 'BTC', side: 'up', marginUsd: 50, leverage: 5, order: { type: 'market', slippageBps: 100 } },
        { coin: 'ETH', side: 'down', marginUsd: 30, leverage: 5, order: { type: 'market', slippageBps: 100 } },
        // Gold allows 3× at most: Steady (5×) is capped there.
        { coin: 'xyz:GOLD', side: 'up', marginUsd: 20, leverage: 3, order: { type: 'market', slippageBps: 100 } },
      ],
    });
    expect(validatePlan(built.plan)).toEqual([]);
    expect(built.going).toBe(3);
    expect(built.goingUsd).toBe(100);
    expect(built.legs.every((l) => l.status === 'go' && l.notionalUsd > 0)).toBe(true);
  });

  it('names legs under the $10 minimum before the button and never sends them', () => {
    // Easy (2×) on $50: DOGE gets $2.50 → $5 of DOGE, under $10.
    const built = buildBlendPlan({ ...base, pace: 'easy', legs: [leg('BTC', 80), leg('ETH', 15), leg('DOGE', 5, 'down')], amountUsd: 50 });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.legs.map((l) => l.status)).toEqual(['go', 'go', 'below-minimum']);
    expect(built.plan.legs.map((l) => l.coin)).toEqual(['BTC', 'ETH']);
    expect(built.going).toBe(2);
    expect(built.goingUsd).toBe(47.5);
  });

  it('with no leg over the minimum: a refusal with the amount from which every leg goes', () => {
    const legs = [leg('BTC', 50), leg('ETH', 30), leg('DOGE', 20)];
    const built = buildBlendPlan({ ...base, legs, amountUsd: 3 });
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.problem.kind).toBe('below-minimum');
    const min = (built.problem as { minUsd: number }).minUsd;
    expect(min).toBe(blendMinAmount(legs, MARKETS, 'steady'));
    const again = buildBlendPlan({ ...base, legs, amountUsd: min });
    expect(again.ok && again.legs.every((l) => l.status === 'go')).toBe(true);
  });

  it('shares: a coin another product or blend holds the same way goes; a leg against its coin’s trade is held back', () => {
    // BTC Up (Packs), ETH Up (an open blend), DOGE Up (made elsewhere).
    const account = [{ coin: 'BTC', size: 0.01, entryPx: 100_000 }, { coin: 'ETH', size: 1, entryPx: 3_000 }, { coin: 'DOGE', size: 500, entryPx: 0.2 }];
    const same = [leg('BTC', 40), leg('ETH', 30), leg('DOGE', 20), leg('NOPE', 10)];
    expect(blendAgainst(same, account)).toEqual([]);
    const built = buildBlendPlan({ ...base, legs: same, amountUsd: 200, busy: blendAgainst(same, account) });
    expect(built.legs.map((l) => l.status)).toEqual(['go', 'go', 'go', 'not-listed']);
    // ETH Down against the ETH Up trade: named with the engine's line and never sent.
    const mixed = [leg('BTC', 40), leg('ETH', 30, 'down'), leg('DOGE', 20), leg('NOPE', 10)];
    const busy = blendAgainst(mixed, account);
    expect(busy).toEqual([{ coin: 'ETH', message: 'You’re Up on ETH. Pick Up, or close it first.' }]);
    const held = buildBlendPlan({ ...base, legs: mixed, amountUsd: 200, busy });
    expect(held.legs.map((l) => l.status)).toEqual(['go', 'wrong-side', 'go', 'not-listed']);
    expect(held.legs[1].message).toBe('You’re Up on ETH. Pick Up, or close it first.');
    expect(held.ok && held.plan.legs.map((l) => l.coin)).toEqual(['BTC', 'DOGE']);
    expect(held.ok && held.goingUsd).toBe(120);
    // A waiting opening buy on a flat coin counts too.
    expect(blendAgainst([leg('xyz:GOLD', 100, 'down')], [], [{ coin: 'xyz:GOLD', side: 'up', reduceOnly: false }])).toHaveLength(1);
  });

  it('the plan never puts in more than "Most you can lose": sent margins = goingUsd ≤ amount, leverage ≤ each market max', () => {
    const coins = ['BTC', 'ETH', 'DOGE', 'xyz:GOLD'];
    const weightsSets = [[25, 25, 25, 25], [70, 10, 10, 10], [5, 5, 5, 85], [35, 35, 30, 0]];
    for (const pace of ['easy', 'steady', 'bold'] as const) {
      for (const amountUsd of [7, 33.33, 50, 101.01, 250, 1_000]) {
        for (const weights of weightsSets) {
          for (const busy of [[], [{ coin: 'ETH', message: 'You’re Up on ETH. Pick Up, or close it first.' }]]) {
            const legs = coins.map((coin, i) => leg(coin, weights[i], i % 2 ? 'down' : 'up')).filter((l) => l.weight > 0);
            const built = buildBlendPlan({ ...base, pace, legs, amountUsd, busy });
            if (!built.ok) continue;
            const sent = built.plan.legs.reduce((sum, l) => sum + (l.marginUsd ?? 0), 0);
            expect(Math.abs(sent - built.goingUsd)).toBeLessThan(0.005);
            expect(sent).toBeLessThanOrEqual(amountUsd + 1e-9);
            expect(built.plan.legs.length).toBe(built.going);
            for (const planned of built.plan.legs) {
              expect(planned.leverage).toBeLessThanOrEqual(MARKETS.get(planned.coin)!.maxLeverage);
              expect(built.legs.find((l) => l.coin === planned.coin)?.status).toBe('go');
            }
            expect(validatePlan(built.plan)).toEqual([]);
          }
        }
      }
    }
  });

  it('refuses weights that are not 100, no markets, no amount, and every market held', () => {
    expect(buildBlendPlan({ ...base, legs: [leg('BTC', 50), leg('ETH', 45)], amountUsd: 100 })).toMatchObject({ ok: false, problem: { kind: 'weights', total: 95 } });
    expect(buildBlendPlan({ ...base, legs: [], amountUsd: 100 })).toMatchObject({ ok: false, problem: { kind: 'empty' } });
    expect(buildBlendPlan({ ...base, legs: [leg('BTC', 100)], amountUsd: Number.NaN })).toMatchObject({ ok: false, problem: { kind: 'amount' } });
    expect(buildBlendPlan({ ...base, legs: [leg('BTC', 100)], amountUsd: 100, busy: [{ coin: 'BTC', message: 'You’re Up on BTC. Pick Up, or close it first.' }] })).toMatchObject({ ok: false, problem: { kind: 'none-free' } });
  });
});

const day = 86_400_000;
const candles = (start: number, closes: number[], lows?: number[], highs?: number[]): Candle[] =>
  closes.map((c, i) => ({ t: start + i * day, o: c, h: highs?.[i] ?? c, l: lows?.[i] ?? c, c }));

describe('blendHistory', () => {
  it('weights each market’s move in its direction from one start, losses included', () => {
    const history = blendHistory([
      { coin: 'A', side: 'up', weight: 50, candles: candles(0, [100, 90, 120]) },
      { coin: 'B', side: 'down', weight: 50, candles: candles(0, [50, 55, 45]) },
    ]);
    expect(history).not.toBeNull();
    if (!history) return;
    // A: −10%, +20%. B Down: −10%, +10%. Blend: 0, −10%, +15%.
    expect(history.points.map((p) => Number(p.v.toFixed(6)))).toEqual([0, -10, 15]);
    expect(history.returnPct).toBeCloseTo(15);
    expect(history.worstDipPct).toBeCloseTo(-10);
    expect(history.legs.map((l) => Number(l.movePct.toFixed(6)))).toEqual([20, 10]);
    expect(history.latestStart).toBeNull();
    expect(history.atPace).toBeNull();
  });

  it('starts where every market has a price and names the market that sets it', () => {
    const history = blendHistory([
      { coin: 'OLD', side: 'up', weight: 50, candles: candles(0, [10, 20, 30, 40]) },
      { coin: 'NEW', side: 'up', weight: 50, candles: candles(2 * day, [5, 5]) },
    ]);
    expect(history?.start).toBe(2 * day);
    expect(history?.latestStart).toBe('NEW');
    // OLD from 30 → 40: +33.3%, NEW flat: blend +16.7%.
    expect(history?.returnPct).toBeCloseTo(100 / 6);
  });

  it('leaves out markets with no history and says which', () => {
    const history = blendHistory([
      { coin: 'A', side: 'up', weight: 60, candles: candles(0, [100, 110]) },
      { coin: 'B', side: 'up', weight: 40, candles: [] },
    ], { amountUsd: 100 });
    expect(history?.missing).toEqual(['B']);
    expect(history?.returnPct).toBeCloseTo(10);
    // A dollar result with a market missing would not be the blend's: none.
    expect(history?.atPace).toBeNull();
    expect(blendHistory([{ coin: 'B', side: 'up', weight: 100, candles: [] }])).toBeNull();
  });

  it('at the pace: each market at its leverage, a market whose move reached its end counts as its margin lost', () => {
    const history = blendHistory([
      // Up at 2× (max 10×): ends near −47%; its low touches −60% on day 2 even though it closes back up.
      { coin: 'A', side: 'up', weight: 50, candles: candles(0, [100, 90, 110], [100, 40, 100]), leverage: 2, maxLeverage: 10 },
      { coin: 'B', side: 'up', weight: 50, candles: candles(0, [100, 105, 110]), leverage: 2, maxLeverage: 10 },
    ], { amountUsd: 100 });
    expect(history?.atPace?.ended).toEqual(['A']);
    // A: −$50 (its margin). B: $50 × 2 × 10% = +$10.
    expect(history?.atPace?.pnlUsd).toBeCloseTo(-40);
    expect(history?.atPace?.pct).toBeCloseTo(-40);
    expect(history?.legs.find((l) => l.coin === 'A')?.ended).toBe(true);
  });

  it('ranges: All asks from 2022, the others the last days', () => {
    const now = Date.UTC(2026, 11, 5);
    expect(rangeStart('All', now)).toBe(Date.UTC(2022, 0, 1));
    expect(rangeStart('1M', now)).toBe(now - 30 * day);
    expect(BLEND_RANGES.map((r) => r.id)).toEqual(['1M', '3M', '1Y', 'All']);
  });
});

describe('open blends and the result line', () => {
  it('groups blend rows by group, newest first; rows of other modes are not blends', () => {
    const rows: ModePosition[] = [
      { address: '0x1', coin: 'BTC', mode: 'blend', groupId: 'aaaaaaaaaaaaaa', openedAt: 10 },
      { address: '0x1', coin: 'ETH', mode: 'blend', groupId: 'aaaaaaaaaaaaaa', openedAt: 12 },
      { address: '0x1', coin: 'SOL', mode: 'blend', groupId: 'bbbbbbbbbbbbbb', openedAt: 20 },
      { address: '0x1', coin: 'DOGE', mode: 'packs', groupId: 'cccccccccccccc', openedAt: 30 },
    ];
    expect(blendGroups(rows)).toEqual([
      { groupId: 'bbbbbbbbbbbbbb', coins: ['SOL'], openedAt: 20 },
      { groupId: 'aaaaaaaaaaaaaa', coins: ['BTC', 'ETH'], openedAt: 10 },
    ]);
  });

  it('names the legs skipped under the minimum', () => {
    const result: PlanResult = {
      mode: 'blend', network: 'testnet', groupId: 'g',
      legs: [
        { status: 'filled', coin: 'BTC', cloid: '0x1', leg: 0 },
        { status: 'filled', coin: 'ETH', cloid: '0x2', leg: 1 },
        { status: 'skipped', coin: 'DOGE', reason: 'below-minimum', leg: 2 },
        { status: 'skipped', coin: 'xyz:GOLD', reason: 'below-minimum', leg: 3 },
      ],
    };
    expect(blendSummary(result)).toEqual({ tone: 'warn', text: '2 filled · DOGE, GOLD under $10: skipped · testnet', alert: false });
    expect(blendSummary({ ...result, legs: result.legs.slice(2) })).toEqual({ tone: 'down', text: 'DOGE, GOLD under $10: skipped · testnet', alert: true });
    // Without such legs: the shared line.
    expect(blendSummary({ ...result, network: 'mainnet', legs: result.legs.slice(0, 2) }).text).toBe('2 filled');
  });

  it('reads stored trade names for this account and network only', () => {
    const raw = [
      { groupId: 'aaaaaaaaaaaaaa', name: 'Mix', address: '0xAbC', network: 'testnet', at: 1 },
      { groupId: 'bbbbbbbbbbbbbb', name: 'Other', address: '0xdef', network: 'testnet', at: 1 },
      { groupId: 'cccccccccccccc', name: 'Main', address: '0xabc', network: 'mainnet', at: 1 },
      { groupId: '', name: 'Bad', address: '0xabc', network: 'testnet', at: 1 },
    ];
    expect(parseBlendTrades(raw, { address: '0xabc', network: 'testnet' }).map((t) => t.name)).toEqual(['Mix']);
    expect(parseBlendTrades('x')).toEqual([]);
  });
});
