import { describe, expect, it } from 'vitest';
import {
  coinLabel, daysOf, filterTrades, fmtHold, insightsOf, level, modeLabel, modeOptions, tradeYears, yearCells, type ClosedTrade,
} from '../src/components/markets/modes/logbook/insights';
import { historyLine, updatedLabel } from '../src/components/markets/modes/logbook/sync';

const H = 3_600_000;
const T = (day: number, hour = 12) => Date.UTC(2026, 10, day, hour);
let n = 0;
const trade = (closedAt: number, result: number, extra: Partial<ClosedTrade> = {}): ClosedTrade => ({
  id: String(++n), coin: 'BTC', side: 'long', mode: null, openedAt: closedAt - 2 * H, firstFillAt: closedAt - 2 * H, closedAt, size: 1,
  pnl: result, fees: 0, funding: 0, result, liquidated: false, fills: 2, ...extra,
});
const utcKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const utcHour = (ms: number) => new Date(ms).getUTCHours();
const utcYear = (ms: number) => new Date(ms).getUTCFullYear();

describe('insights', () => {
  const trades = [
    trade(T(2, 10), 30, { openedAt: T(2, 9) }),
    trade(T(2, 16), -12, { openedAt: T(2, 14), coin: 'ETH' }),
    trade(T(3, 11), 50, { openedAt: T(3, 9) }),
    trade(T(4, 20), -84.1, { openedAt: T(4, 14), coin: 'xyz:NVDA' }),
    trade(T(5, 9), 4, { openedAt: null }),
  ];

  it('real numbers: net, win rate, average hold of known starts, best opening hour, biggest loss', () => {
    const i = insightsOf(trades, utcHour);
    expect(i.trades).toBe(5);
    expect(i.net).toBeCloseTo(-12.1, 10);
    expect(i.wins).toBe(3);
    expect(i.winRate).toBeCloseTo(0.6, 10);
    expect(i.holdCount).toBe(4);
    expect(i.avgHoldMs).toBe((1 + 2 + 2 + 6) * H / 4);
    expect(i.bestHour).toEqual({ hour: 9, result: 80, trades: 2 });
    expect(i.biggestLoss?.result).toBe(-84.1);
    expect(coinLabel(i.biggestLoss!.coin)).toBe('NVDA');
  });

  it('no best hour from fewer than 3 known starts; no win rate without trades', () => {
    expect(insightsOf(trades.slice(0, 2), utcHour).bestHour).toBeNull();
    expect(insightsOf([], utcHour)).toMatchObject({ trades: 0, winRate: null, avgHoldMs: null, bestHour: null, biggestLoss: null });
  });

  it('calendar days sum results (losses included) and count trades', () => {
    const days = daysOf(trades, utcKey);
    expect(days.get('2026-11-02')).toEqual({ key: '2026-11-02', result: 18, trades: 2 });
    expect(days.get('2026-11-04')?.result).toBe(-84.1);
    expect(level(-84.1, 84.1)).toBe(4);
    expect(level(18, 84.1)).toBe(1);
    expect(level(0, 84.1)).toBe(0);
    expect(level(5, 0)).toBe(0);
  });
});

describe('filters', () => {
  const trades = [
    trade(T(2), 1, { mode: 'rivals' }), trade(T(3), 1, { mode: 'calls' }), trade(T(4), 1), trade(Date.UTC(2025, 5, 1), 1, { mode: 'steps' }),
    trade(T(5), 1, { mode: 'not-a-mode' }),
  ];
  it('by year and mode; untagged and unknown tags are "Other"', () => {
    expect(filterTrades(trades, 2026, 'all', utcYear)).toHaveLength(4);
    expect(filterTrades(trades, 2026, 'rivals', utcYear)).toHaveLength(1);
    expect(filterTrades(trades, 2026, 'other', utcYear)).toHaveLength(2);
    expect(filterTrades(trades, 2025, 'all', utcYear)).toHaveLength(1);
    expect(modeOptions(filterTrades(trades, 2026, 'all', utcYear))).toEqual(['all', 'rivals', 'calls', 'other']);
    expect(modeLabel('rivals')).toBe('A vs B');
    expect(modeLabel('other')).toBe('Other');
    expect(tradeYears(trades, 2026, utcYear)).toEqual([2026, 2025]);
    expect(tradeYears([], 2026, utcYear)).toEqual([2026]);
  });
});

describe('calendar grid', () => {
  it('every day of the year, Monday first, months placed on their first week', () => {
    const grid = yearCells(2026);
    expect(grid.cells).toHaveLength(365);
    // 1 Jan 2026 is a Thursday.
    expect(grid.cells[0]).toMatchObject({ key: '2026-01-01', week: 0, weekday: 3 });
    expect(grid.cells[4]).toMatchObject({ key: '2026-01-05', week: 1, weekday: 0 });
    expect(grid.months).toHaveLength(12);
    expect(grid.weeks).toBe(53);
    expect(yearCells(2028).cells).toHaveLength(366);
  });
});

describe('words', () => {
  it('hold times', () => {
    expect(fmtHold(40_000)).toBe('40s');
    expect(fmtHold(12 * 60_000)).toBe('12m');
    expect(fmtHold(3 * H + 20 * 60_000)).toBe('3h 20m');
    expect(fmtHold(2 * H)).toBe('2h');
    expect(fmtHold(52 * H)).toBe('2d 4h');
    expect(fmtHold(-1)).toBe('–');
  });

  it('archive lines', () => {
    expect(historyLine(null)).toBe('History is still loading.');
    expect(historyLine({ fills: { backfilled: true, fromAccountStart: true, from: 1, through: 2 }, period: { from: null, through: 2 } })).toBeNull();
    const d = new Date(2026, 5, 3, 12).getTime();
    expect(historyLine({ fills: { backfilled: true, fromAccountStart: false, from: d, through: d + 1 }, period: { from: d, through: d + 1 } }))
      .toBe('From 3 Jun 2026: Hyperliquid keeps only your newest 10,000 fills.');
    const now = new Date(2026, 11, 5, 15, 30).getTime();
    expect(updatedLabel(new Date(2026, 11, 5, 14, 5).getTime(), now)).toBe('14:05');
    expect(updatedLabel(new Date(2026, 11, 3, 9, 0).getTime(), now)).toBe('3 Dec, 09:00');
  });
});
