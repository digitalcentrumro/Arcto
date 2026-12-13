import { describe, expect, it } from 'vitest';
import { bandFor, dailySwingFrom, daysText, liquidationAfter, marginForRoom, removableMargin, roomFraction } from '../src/lib/position-health';

// Same as isolatedLiquidationPrice in src/components/PerpsSimple.tsx (tests don't load .tsx).
function isolatedLiquidationPrice(entry: number, leverage: number, maxLeverage: number, isLong: boolean, maintenance = 1 / (2 * maxLeverage)) {
  const cushion = 1 / leverage - maintenance;
  return isLong ? entry * (1 - cushion / (1 - maintenance)) : entry * (1 + cushion / (1 + maintenance));
}

describe('position health', () => {
  it('measures room against the trade direction', () => {
    expect(roomFraction(100, 90, true)).toBeCloseTo(0.1);
    expect(roomFraction(100, 112, false)).toBeCloseTo(0.12);
    expect(roomFraction(100, null, true)).toBeNull();
  });

  it('bands by normal days, or by fixed room without a daily range', () => {
    expect(bandFor(0.09, 0.03)).toBe('safe');
    expect(bandFor(0.05, 0.03)).toBe('watch');
    expect(bandFor(0.02, 0.03)).toBe('tight');
    expect(bandFor(0.2, null)).toBe('safe');
    expect(bandFor(0.05, null)).toBe('tight');
  });

  it('moves liquidation the way the isolated formula does', () => {
    // 1 ETH long at $3,000, 10×: margin $300. Adding $100 is the same as opening at 7.5× leverage.
    const mmr = 1 / (2 * 50);
    const before = isolatedLiquidationPrice(3000, 10, 50, true, mmr);
    const after = liquidationAfter(before, 1, true, mmr, 100);
    expect(after).toBeCloseTo(isolatedLiquidationPrice(3000, 7.5, 50, true, mmr), 6);
    const shortBefore = isolatedLiquidationPrice(3000, 10, 50, false, mmr);
    expect(liquidationAfter(shortBefore, -1, false, mmr, 100)).toBeCloseTo(isolatedLiquidationPrice(3000, 7.5, 50, false, mmr), 6);
  });

  it('finds the money that reaches a target room, and back', () => {
    const mmr = 0.01;
    const liq = 2800;
    const add = marginForRoom(3000, liq, 2, true, mmr, 0.12);
    expect(roomFraction(3000, liquidationAfter(liq, 2, true, mmr, add), true)).toBeCloseTo(0.12, 6);
    expect(marginForRoom(3000, 2000, 2, true, mmr, 0.12)).toBe(0);
  });

  it('keeps the opening leverage when taking money out', () => {
    expect(removableMargin(400, 1, 3000, 10)).toBeCloseTo(95, 2);
    expect(removableMargin(250, 1, 3000, 10)).toBe(0);
  });

  it('reads a normal day from daily candles and words it', () => {
    const candles = Array.from({ length: 16 }, (_, i) => ({ open: 100, high: 100 + (i % 2 ? 4 : 2), low: 99 }));
    expect(dailySwingFrom(candles)).toBeCloseTo(0.04, 6);
    expect(dailySwingFrom(candles.slice(0, 3))).toBeNull();
    expect(daysText(0.4)).toBe('less than a normal day');
    expect(daysText(1)).toBe('about 1 normal day');
    expect(daysText(2.44)).toBe('about 2.4 normal days');
  });
});
