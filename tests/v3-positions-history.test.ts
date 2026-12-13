import { describe, expect, it } from 'vitest';
import { parsePortfolio } from '../src/components/positions/portfolio';
import { cumulativeOf, filterResult, sortTrades, type ClosedTrade } from '../src/components/markets/modes/logbook/insights';
import { usdTick } from '../src/components/history/chart-format';

const H = 3_600_000;
let n = 0;
const trade = (closedAt: number, result: number, hold: number | null = 2 * H): ClosedTrade => ({
  id: String(++n), coin: 'BTC', side: 'long', mode: null, openedAt: hold === null ? null : closedAt - hold, firstFillAt: closedAt - H, closedAt, size: 1,
  pnl: result, fees: 0, funding: 0, result, liquidated: false, fills: 2,
});

describe('Positions header: Hyperliquid portfolio series', () => {
  it('reads the day, week and month windows; the result is the change of the PnL series', () => {
    const raw = [
      ['day', { accountValueHistory: [[1, '1000'], [2, '1010.5']], pnlHistory: [[1, '5'], [2, '15.5']] }],
      ['week', { accountValueHistory: [[1, '900']], pnlHistory: [[1, '0']] }],
      ['allTime', { accountValueHistory: [], pnlHistory: [] }],
    ];
    const portfolio = parsePortfolio(raw)!;
    expect(portfolio.day.value).toEqual([{ t: 1, v: 1000 }, { t: 2, v: 1010.5 }]);
    expect(portfolio.day.result).toBeCloseTo(10.5);
    expect(portfolio.day.resultPct).toBeCloseTo(0.0105);
    // One point is not a result; a missing window is empty.
    expect(portfolio.week.result).toBeNull();
    expect(portfolio.month).toEqual({ value: [], result: null, resultPct: null });
  });
  it('anything else is no portfolio', () => {
    expect(parsePortfolio(null)).toBeNull();
    expect(parsePortfolio({})).toBeNull();
    expect(parsePortfolio([])).toBeNull();
  });
});

describe('History trades table', () => {
  const a = trade(10 * H, 30, H);
  const b = trade(20 * H, -12, 5 * H);
  const c = trade(30 * H, 0, null);
  it('filters wins and losses (flat only under all)', () => {
    expect(filterResult([a, b, c], 'wins')).toEqual([a]);
    expect(filterResult([a, b, c], 'losses')).toEqual([b]);
    expect(filterResult([a, b, c], 'all')).toHaveLength(3);
  });
  it('sorts by time, result and hold (unknown holds last)', () => {
    expect(sortTrades([a, b, c], 'closed', 'desc').map((t) => t.id)).toEqual([c.id, b.id, a.id]);
    expect(sortTrades([a, b, c], 'result', 'desc').map((t) => t.id)).toEqual([a.id, c.id, b.id]);
    expect(sortTrades([a, b, c], 'held', 'desc').map((t) => t.id)).toEqual([b.id, a.id, c.id]);
    expect(sortTrades([a, b, c], 'held', 'asc').map((t) => t.id)).toEqual([a.id, b.id, c.id]);
  });
  it('the running result starts at zero and adds each trade in closing order', () => {
    expect(cumulativeOf([b, a]).map((p) => p.v)).toEqual([0, 30, 18]);
    expect(cumulativeOf([])).toEqual([]);
  });
  it('axis ticks read as dollars', () => {
    expect(usdTick(120.4)).toBe('$120');
    expect(usdTick(-40)).toBe('−$40');
    expect(usdTick(1250)).toBe('$1.3k');
    expect(usdTick(12_500)).toBe('$13k');
  });
});
