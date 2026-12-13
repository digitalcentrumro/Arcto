import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BASE_FUNDING, crowdedSide, holdPerDay, safeLeverage, weatherFor, weatherSwing } from '../src/lib/perps-weather';
import { isolatedLiquidationPrice, roomFraction } from '../src/lib/position-health';

const day = (t: number, range: number) => ({ t, open: 100, high: 100 + range * 100, low: 100 });
const DAY = 86_400_000;
// 2026-11-16 is a Monday (UTC).
const MONDAY = Date.UTC(2026, 10, 16);

describe('weather', () => {
  it('names the normal day', () => {
    expect(weatherFor(0.03)).toBe('calm');
    expect(weatherFor(0.07)).toBe('choppy');
    expect(weatherFor(0.12)).toBe('wild');
    expect(weatherFor(null)).toBeNull();
  });

  it('leaves weekends out for stocks only', () => {
    // 15 days from Monday: weekdays move 4%, weekends 0.5%; the last (today) is left out.
    const candles = Array.from({ length: 16 }, (_, i) => {
      const t = MONDAY + i * DAY;
      const weekend = [0, 6].includes(new Date(t).getUTCDay());
      return day(t, weekend ? 0.005 : 0.04);
    });
    expect(weatherSwing(candles, 'stocks')).toBeCloseTo(0.04);
    expect(weatherSwing(candles, 'crypto')!).toBeLessThanOrEqual(0.04);
    expect(weatherSwing(candles.slice(0, 4), 'crypto')).toBeNull();
  });

  it('the safe mark leaves three normal days of room, for both sides', () => {
    const entry = 60_000;
    const swing = 0.048;
    const mmr = 1 / (2 * 40);
    for (const isLong of [true, false]) {
      const safe = safeLeverage(entry, 20, 40, mmr, swing, isLong);
      const room = roomFraction(entry, isolatedLiquidationPrice(entry, safe, 40, isLong, mmr), isLong)!;
      const roomNext = roomFraction(entry, isolatedLiquidationPrice(entry, safe + 1, 40, isLong, mmr), isLong)!;
      expect(room).toBeGreaterThanOrEqual(3 * swing);
      expect(roomNext).toBeLessThan(3 * swing);
    }
    // A wild coin: only low leverage is safe; no swing → 15% room.
    expect(safeLeverage(1, 20, 10, 0.05, 0.15, true)).toBe(2);
    expect(safeLeverage(1, 20, 10, 0.05, 0.2, true)).toBe(1);
    expect(safeLeverage(100, 20, 50, 0.01, null, true)).toBe(6);
  });

  it('crowded sides and hold cost follow funding', () => {
    expect(crowdedSide(BASE_FUNDING)).toBeNull();
    expect(crowdedSide(BASE_FUNDING * 5)).toBe('long');
    expect(crowdedSide(-BASE_FUNDING * 5)).toBe('short');
    expect(holdPerDay(1000, BASE_FUNDING, true)).toBeNull();
    const cost = holdPerDay(1000, 0.0001, true)!;
    expect(cost).toBeCloseTo(-2.4);
    expect(holdPerDay(1000, 0.0001, false)).toBeCloseTo(2.4);
    expect(holdPerDay(1000, -0.0001, true)).toBeCloseTo(2.4);
  });

  it('the recorded top-50 spread splits roughly into quarters', () => {
    const swings = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'hl', 'swings.json'), 'utf8')) as Array<{ swing: number }>;
    const share = (w: string) => swings.filter((s) => weatherFor(s.swing) === w).length / swings.length;
    expect(share('calm')).toBeGreaterThan(0.1);
    expect(share('wild')).toBeGreaterThan(0.1);
    expect(share('choppy')).toBeGreaterThan(0.3);
  });
});
