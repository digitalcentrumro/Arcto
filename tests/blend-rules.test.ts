import { describe, expect, it } from 'vitest';
import {
  BLEND_MAX_LEGS, addLeg, checkBlendInput, checkLegs, cleanBlendName, evenOut, evenWeights, flipSide, maxWeight, parseSavedBlends, removeLeg, stepWeight, weightTotal,
  type BlendLeg,
} from '../src/components/markets/modes/blend/rules';

const leg = (coin: string, weight: number, side: 'up' | 'down' = 'up'): BlendLeg => ({ coin, side, weight });

describe('blend weights', () => {
  it('splits evenly in 5% steps that add up to 100, the first legs taking the rest', () => {
    expect(evenWeights(1)).toEqual([100]);
    expect(evenWeights(3)).toEqual([35, 35, 30]);
    expect(evenWeights(6)).toEqual([20, 20, 15, 15, 15, 15]);
    expect(evenWeights(8)).toEqual([15, 15, 15, 15, 10, 10, 10, 10]);
    for (let n = 1; n <= BLEND_MAX_LEGS; n += 1) {
      const weights = evenWeights(n);
      expect(weights).toHaveLength(n);
      expect(weights.reduce((a, b) => a + b, 0)).toBe(100);
      expect(weights.every((w) => w >= 5 && w % 5 === 0)).toBe(true);
    }
    expect(evenWeights(0)).toEqual([]);
    expect(evenWeights(9)).toHaveLength(8);
  });

  it('adds and removes markets, re-splitting evenly; never the same coin twice or a ninth', () => {
    let legs = addLeg([], 'BTC');
    legs = addLeg(legs, 'ETH', 'down');
    expect(legs).toEqual([leg('BTC', 50), leg('ETH', 50, 'down')]);
    expect(addLeg(legs, 'BTC')).toEqual(legs);
    for (const coin of ['SOL', 'HYPE', 'DOGE', 'xyz:GOLD', 'XRP', 'SUI']) legs = addLeg(legs, coin);
    expect(legs).toHaveLength(8);
    expect(addLeg(legs, 'AVAX')).toHaveLength(8);
    expect(weightTotal(legs)).toBe(100);
    const fewer = removeLeg(legs, 'ETH');
    expect(fewer.map((l) => l.coin)).not.toContain('ETH');
    expect(weightTotal(fewer)).toBe(100);
  });

  it('steps one weight by 5, between 5% and what the others leave', () => {
    const legs = [leg('BTC', 50), leg('ETH', 30), leg('SOL', 20)];
    expect(stepWeight(legs, 'BTC', 1)[0].weight).toBe(55);
    expect(stepWeight(legs, 'SOL', -1)[2].weight).toBe(15);
    expect(stepWeight([leg('BTC', 5), leg('ETH', 95)], 'BTC', -1)[0].weight).toBe(5);
    expect(maxWeight(3)).toBe(90);
    expect(stepWeight([leg('BTC', 90), leg('ETH', 5), leg('SOL', 5)], 'BTC', 1)[0].weight).toBe(90);
    // The input is never changed.
    expect(legs[0].weight).toBe(50);
    expect(evenOut(legs).map((l) => l.weight)).toEqual([35, 35, 30]);
    expect(flipSide(legs, 'ETH')[1].side).toBe('down');
  });
});

describe('checkLegs', () => {
  it('accepts up to 8 markets in 5% steps adding up to 100, returning clean copies', () => {
    const result = checkLegs([{ coin: 'BTC', side: 'up', weight: 60, extra: 'x' }, { coin: 'xyz:GOLD', side: 'down', weight: 40 }]);
    expect(result).toEqual({ ok: true, legs: [leg('BTC', 60), leg('xyz:GOLD', 40, 'down')] });
  });

  it('refuses everything else with one short line', () => {
    const bad: unknown[] = [
      null, 'x', [], {}, [null],
      [{ coin: 'BTC', side: 'up', weight: 95 }],
      [{ coin: 'BTC', side: 'up', weight: 97 }, { coin: 'ETH', side: 'up', weight: 3 }],
      [{ coin: 'BTC', side: 'up', weight: 50.5 }, { coin: 'ETH', side: 'up', weight: 49.5 }],
      [{ coin: 'BTC', side: 'long', weight: 100 }],
      [{ coin: 'BTC', side: 'up', weight: 50 }, { coin: 'BTC', side: 'down', weight: 50 }],
      [{ coin: 'BTC; DROP', side: 'up', weight: 100 }],
      [{ coin: 'BTC', side: 'up', weight: '100' }],
      Array.from({ length: 9 }, (_, i) => ({ coin: `C${i}`, side: 'up', weight: i ? 10 : 20 })),
    ];
    for (const raw of bad) {
      const result = checkLegs(raw);
      expect(result.ok, JSON.stringify(raw)).toBe(false);
      if (!result.ok) expect(result.error.length).toBeLessThan(40);
    }
  });
});

describe('names', () => {
  it('trims, collapses spaces, drops control and invisible characters, and caps at 32', () => {
    expect(cleanBlendName('  My   blend ')).toBe('My blend');
    expect(cleanBlendName(`Al${String.fromCharCode(0)}pha${String.fromCharCode(0x202e)}`)).toBe('Alpha');
    expect(cleanBlendName('x'.repeat(32))).toBe('x'.repeat(32));
    expect(cleanBlendName('x'.repeat(33))).toBeNull();
    expect(cleanBlendName('   ')).toBeNull();
    expect(cleanBlendName(42)).toBeNull();
  });

  it('checks a whole save', () => {
    expect(checkBlendInput({ name: 'AI', legs: [leg('BTC', 100)] })).toEqual({ ok: true, name: 'AI', legs: [leg('BTC', 100)] });
    expect(checkBlendInput({ name: '', legs: [leg('BTC', 100)] }).ok).toBe(false);
    expect(checkBlendInput({ name: 'AI', legs: [leg('BTC', 90)] }).ok).toBe(false);
    expect(checkBlendInput([]).ok).toBe(false);
  });

  it('keeps only well-formed saved blends from an answer', () => {
    const good = { id: '12', name: 'Mix', legs: [leg('BTC', 100)], createdAt: 1, updatedAt: 2 };
    expect(parseSavedBlends([good, { ...good, id: 'abc' }, { ...good, legs: [leg('BTC', 50)] }, null])).toEqual([good]);
    expect(parseSavedBlends('nope')).toEqual([]);
  });
});
