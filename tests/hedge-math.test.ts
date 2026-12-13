import { describe, expect, it } from 'vitest';
import {
  basis, endsLine, floorSize, isolatedShortLiquidationPx, legDrift, maintenanceRate, riseToEnd, roundSpotPrice, shortFix, sizeText,
} from '../src/lib/markets/hedge/math';

/** F4 maths: 1× isolated short liquidation, "Ends if … rises ~x%", leg drift and fixes, spot price rules. */

describe('1× isolated short: where it ends', () => {
  it('maintenance is half the initial margin at max leverage', () => {
    expect(maintenanceRate(25)).toBeCloseTo(0.02);
    expect(maintenanceRate(40)).toBeCloseTo(0.0125);
  });
  it('ETH (25×): entry × 2 ÷ 1.02 → ~96%; BTC (40×) ~97%; HYPE (10×) ~90%; SOL (20×) ~95%', () => {
    const rise = (maxLev: number) => riseToEnd(100, isolatedShortLiquidationPx(100, 1, maxLev))!;
    expect(isolatedShortLiquidationPx(3000, 1, 25)).toBeCloseTo(3000 * 2 / 1.02, 6);
    expect(endsLine('ETH', rise(25))).toBe('Ends if ETH rises ~96%');
    expect(endsLine('BTC', rise(40))).toBe('Ends if BTC rises ~97%');
    expect(endsLine('HYPE', rise(10))).toBe('Ends if HYPE rises ~90%');
    expect(endsLine('SOL', rise(20))).toBe('Ends if SOL rises ~95%');
  });
  it('higher leverage ends sooner; bad input gives nothing', () => {
    expect(isolatedShortLiquidationPx(100, 2, 25)!).toBeLessThan(isolatedShortLiquidationPx(100, 1, 25)!);
    expect(isolatedShortLiquidationPx(0, 1, 25)).toBeNull();
    expect(isolatedShortLiquidationPx(100, 0.5, 25)).toBeNull();
    expect(riseToEnd(100, 90)).toBeNull();
    expect(riseToEnd(100, null)).toBeNull();
    expect(endsLine('ETH', null)).toBeNull();
  });
  it('the percent is rounded down, never up', () => {
    expect(endsLine('X', 0.9699)).toBe('Ends if X rises ~96%');
    expect(endsLine('X', 0.97)).toBe('Ends if X rises ~97%');
  });
});

describe('Legs', () => {
  it('drift is the gap over the bigger leg', () => {
    expect(legDrift(1, 1)).toBe(0);
    expect(legDrift(1, 0.9)).toBeCloseTo(0.1);
    expect(legDrift(0.9, 1)).toBeCloseTo(0.1);
    expect(legDrift(0, 0)).toBe(0);
    expect(legDrift(1, 0)).toBe(1);
  });
  it('within 5%: nothing to do', () => {
    expect(shortFix({ target: 1, short: 0.96, price: 3000, perpSzDecimals: 4, minOrderUsd: 10 })).toEqual({ kind: 'none' });
  });
  it('spot bigger: add to the short (rounded down to the lot); smaller: reduce it', () => {
    expect(shortFix({ target: 1, short: 0.9, price: 3000, perpSzDecimals: 4, minOrderUsd: 10 })).toEqual({ kind: 'add', size: 0.1 });
    expect(shortFix({ target: 0.8, short: 1, price: 3000, perpSzDecimals: 4, minOrderUsd: 10 })).toEqual({ kind: 'reduce', size: 0.2 });
  });
  it('a gap under the $10 minimum is "too-small"; closing the whole short needs no minimum', () => {
    expect(shortFix({ target: 0.003, short: 0.0025, price: 3000, perpSzDecimals: 4, minOrderUsd: 10 }).kind).toBe('too-small');
    expect(shortFix({ target: 0, short: 0.002, price: 3000, perpSzDecimals: 4, minOrderUsd: 10 })).toEqual({ kind: 'reduce', size: 0.002 });
  });
  it('basis between spot and perp', () => {
    expect(basis(101, 100)).toBeCloseTo(0.01);
    expect(basis(null, 100)).toBeNull();
    expect(basis(497.5, 1331.75)!).toBeGreaterThan(0.5);
  });
});

describe('Spot rounding', () => {
  it('5 significant figures, at most 8 − szDecimals decimals', () => {
    expect(roundSpotPrice(1331.456, 4)).toBe('1331.5');
    expect(roundSpotPrice(0.0000123456, 0)).toBe('0.00001235');
    expect(roundSpotPrice(42151.37, 5)).toBe('42151');
    expect(roundSpotPrice(56.02951, 2)).toBe('56.03');
    expect(roundSpotPrice(0.00001234567, 5)).toBe('0'); // too fine for the lot: no valid price (spot.ts refuses it)
  });
  it('sizes round DOWN to the lot, float-safe', () => {
    expect(floorSize(0.00113, 5)).toBe(0.00113);
    expect(floorSize(1.23456, 2)).toBe(1.23);
    expect(sizeText(0.5, 4)).toBe('0.5000');
    expect(floorSize(-1, 2)).toBe(0);
  });
});
