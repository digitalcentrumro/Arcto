import { describe, expect, it } from 'vitest';
import { addsUp, exposureLegs, spaceFigures, sumFigures, sumPortfolios } from '../src/lib/perps-account/portfolio-money';
import type { Portfolio } from '../src/components/positions/portfolio';

/**
 * One portfolio, numbers that add up (owner, 9 Dec 2026: "multiple places where the numbers do not match"). The figures
 * the header and Positions show: Portfolio value = Available + In trades + Open P/L + In vaults + Coins, for one Space
 * and for every Space together.
 */
const trading = (overrides: Partial<{ tradingUsd: number; spotUsdcApart: number; coins: Array<{ coin: string; amount: number; usd: number | null }> }> = {}) =>
  ({ tradingUsd: 1218.96, spotUsdcApart: 0, coins: [], ...overrides });

describe('one Space', () => {
  // The owner's Trading Wallet on 9 Dec: $1,058.87 free, 11 trades losing $10.75 in total.
  const positions = [
    { coin: 'XMR', size: -2, valueUsd: 136.2, pnlUsd: -4.1 },
    { coin: 'DASH', size: -3, valueUsd: 116.7, pnlUsd: -3.9 },
    { coin: 'OP', size: 100, valueUsd: 77.8, pnlUsd: -2.75 },
  ];
  const figures = spaceFigures({ balances: trading(), account: { withdrawable: 1058.87, positions } });
  it('splits the value into what is free, what trades hold at cost, and the open P/L', () => {
    expect(figures.available).toBeCloseTo(1058.87, 2);
    expect(figures.pnl).toBeCloseTo(-10.75, 2);
    expect(figures.inTrades).toBeCloseTo(1218.96 - 1058.87 + 10.75, 2);
    expect(figures.value).toBeCloseTo(1218.96, 2);
    expect(addsUp(figures)).toBe(true);
  });
  it('position size is the trades’ size at today’s price, whatever their side', () => {
    expect(figures.positionSize).toBeCloseTo(136.2 + 116.7 + 77.8, 2);
    expect(figures.open).toBe(3);
  });
  it('vaults and other coins count in the value, as their own parts', () => {
    const more = spaceFigures({ balances: trading({ coins: [{ coin: 'HYPE', amount: 2, usd: 80 }] }), account: { withdrawable: 1058.87, positions }, vaultUsd: 250 });
    expect(more.vaults).toBe(250);
    expect(more.coins).toBe(80);
    expect(more.value).toBeCloseTo(1218.96 + 250 + 80, 2);
    expect(addsUp(more)).toBe(true);
  });
  it('USDC still on the spot side counts as available (set-up makes it tradable)', () => {
    const apart = spaceFigures({ balances: trading({ tradingUsd: 0, spotUsdcApart: 25 }), account: { withdrawable: 0, positions: [] } });
    expect(apart).toMatchObject({ value: 25, available: 25, inTrades: 0, pnl: 0 });
  });
  it('never shows a negative In trades (rounding between two reads)', () => {
    expect(spaceFigures({ balances: trading({ tradingUsd: 100 }), account: { withdrawable: 100.02, positions: [] } }).inTrades).toBe(0);
  });
});

describe('every Space', () => {
  it('adds each figure, so the total adds up too', () => {
    const a = spaceFigures({ balances: trading(), account: { withdrawable: 1058.87, positions: [{ coin: 'BTC', size: 0.01, valueUsd: 480, pnlUsd: -10.75 }] } });
    const b = spaceFigures({ balances: trading({ tradingUsd: 202.14 }), account: { withdrawable: 24.5, positions: [{ coin: 'BTC', size: 0.02, valueUsd: 760, pnlUsd: 0.46 }] } });
    const all = sumFigures([a, b]);
    expect(all.value).toBeCloseTo(1218.96 + 202.14, 2);
    expect(all.available).toBeCloseTo(1083.37, 2);
    expect(all.pnl).toBeCloseTo(-10.29, 2);
    expect(all.positionSize).toBeCloseTo(1240, 2);
    expect(addsUp(all)).toBe(true);
  });
  it('the exposure bar merges a coin held the same way in two Spaces, largest first', () => {
    expect(exposureLegs([
      { coin: 'ETH', size: 1, valueUsd: 100, pnlUsd: 0 },
      { coin: 'BTC', size: -0.01, valueUsd: 480, pnlUsd: 0 },
      { coin: 'ETH', size: 2, valueUsd: 200, pnlUsd: 0 },
    ])).toEqual([{ coin: 'BTC', side: 'down', valueUsd: 480 }, { coin: 'ETH', side: 'up', valueUsd: 300 }]);
  });
});

describe('value over time, every Space', () => {
  const series = (points: Array<[number, number]>, result: number | null) => ({ value: points.map(([t, v]) => ({ t, v })), result, resultPct: null });
  const portfolio = (points: Array<[number, number]>, result: number | null): Portfolio => ({ day: series(points, result), week: series(points, result), month: series(points, result) });
  it('adds the Spaces at every moment, each held at its last point; results add up', () => {
    const sum = sumPortfolios([portfolio([[1, 100], [3, 110]], 10), portfolio([[2, 50], [3, 40]], -10)])!;
    expect(sum.day.value).toEqual([{ t: 1, v: 100 }, { t: 2, v: 150 }, { t: 3, v: 150 }]);
    expect(sum.day.result).toBe(0);
    expect(sum.day.resultPct).toBe(0);
  });
  it('one Space is itself; none is nothing', () => {
    const one = portfolio([[1, 100]], null);
    expect(sumPortfolios([one, null])).toBe(one);
    expect(sumPortfolios([null, undefined])).toBeNull();
  });
});
