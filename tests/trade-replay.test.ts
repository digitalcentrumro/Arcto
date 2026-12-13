import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { lessonFor, protectionFor, replayInterval, replayStats, roundTrips, tripAt, type HistoricalOrder, type ReplayFill, type Trip } from '../src/lib/trade-replay';
import { toStoreFill } from '../src/lib/fills-store';

let tid = 0;
const f = (time: number, buy: boolean, sz: number, px: number, startPosition: number, extra: Partial<ReplayFill> = {}): ReplayFill =>
  ({ tid: ++tid, oid: tid, coin: 'BTC', time, buy, px, sz, feeUsd: 0.1, closedPnl: 0, startPosition, ...extra });
const H = 3_600_000;

describe('round trips', () => {
  it('a plain open and close', () => {
    const trips = roundTrips([f(1 * H, true, 1, 100, 0), f(3 * H, false, 1, 110, 1, { closedPnl: 10 })]);
    expect(trips).toHaveLength(1);
    expect(trips[0]).toMatchObject({ isLong: true, entryPx: 100, exitPx: 110, closedAt: 3 * H, closedPnl: 10, partial: false });
    expect(trips[0].pnl).toBeCloseTo(9.8);
  });

  it('adds, a partial close, then the close are one trip', () => {
    const trips = roundTrips([
      f(1 * H, false, 1, 100, 0), f(2 * H, false, 1, 102, -1), f(3 * H, true, 1, 98, -2, { closedPnl: 3 }), f(4 * H, true, 1, 96, -1, { closedPnl: 5 }),
    ]);
    expect(trips).toHaveLength(1);
    expect(trips[0]).toMatchObject({ isLong: false, entryPx: 101, exitPx: 97, maxSize: 2, closedPnl: 8 });
    expect(trips[0].fees).toBeCloseTo(0.4);
  });

  it('a flip ends one trip and starts the next; realised PnL stays with the trip that ends', () => {
    const trips = roundTrips([f(1 * H, true, 1, 100, 0), f(2 * H, false, 3, 105, 1, { closedPnl: 5, feeUsd: 0.3 }), f(3 * H, true, 2, 103, -2, { closedPnl: 4 })]);
    expect(trips).toHaveLength(2);
    const [short, long] = trips;
    expect(long).toMatchObject({ isLong: true, closedPnl: 5, closedAt: 2 * H });
    expect(long.fees).toBeCloseTo(0.1 + 0.1);
    expect(short).toMatchObject({ isLong: false, entryPx: 105, maxSize: 2, closedPnl: 4, openedAt: 2 * H });
    expect(short.fees).toBeCloseTo(0.2 + 0.1);
  });

  it('a trade opened before the oldest fill is partial and never replayed', () => {
    const trips = roundTrips([f(1 * H, false, 1, 100, 2), f(2 * H, false, 1, 100, 1, { closedPnl: 1 })]);
    expect(trips[0].partial).toBe(true);
    expect(tripAt(trips, null, null)).toBeNull();
  });

  it('a liquidation ends the trip and is marked', () => {
    const trips = roundTrips([f(1 * H, true, 1, 100, 0), f(2 * H, false, 1, 80, 1, { closedPnl: -20, liquidation: true })]);
    expect(trips[0].liquidated).toBe(true);
  });

  it('open trips are kept but never picked', () => {
    const trips = roundTrips([f(1 * H, true, 1, 100, 0)]);
    expect(trips[0].closedAt).toBeNull();
    expect(tripAt(trips, 'BTC', 1 * H)).toBeNull();
  });

  it('finds the trip a time falls in', () => {
    const trips = roundTrips([f(1 * H, true, 1, 100, 0), f(2 * H, false, 1, 101, 1), f(5 * H, true, 1, 100, 0), f(6 * H, false, 1, 99, 1)]);
    expect(tripAt(trips, 'BTC', 2 * H)!.closedAt).toBe(2 * H);
    expect(tripAt(trips, 'BTC', 6 * H)!.closedAt).toBe(6 * H);
    expect(tripAt(trips, null, null)!.closedAt).toBe(6 * H);
  });

  it('recorded Hyperliquid fills group into consistent trips', () => {
    for (const file of ['fills-0.json', 'fills-1.json', 'fills-2.json']) {
      const raw = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'hl', file), 'utf8'));
      const fills = raw.filter((x: { coin: string }) => !x.coin.startsWith('@')).map((x: never) => toStoreFill(x));
      const trips = roundTrips(fills);
      for (const trip of trips.filter((t) => t.closedAt != null && !t.partial)) {
        expect(trip.entryPx).toBeGreaterThan(0);
        expect(trip.exitPx).toBeGreaterThan(0);
        expect(trip.closedAt!).toBeGreaterThanOrEqual(trip.openedAt);
        expect(trip.maxSize).toBeGreaterThan(0);
      }
    }
  });
});

describe('replay data', () => {
  const now = Date.UTC(2026, 10, 30);
  it('picks an interval whose candles still exist and draw the trade in about 90 or fewer', () => {
    // A few-minute trade (owner, 30 Nov): 1-minute candles around it, never "too old".
    expect(replayInterval(now - 8 * 60_000, now - 60_000, now)).toBe('1m');
    expect(replayInterval(now - 2 * H, now - H, now)).toBe('5m');
    // 10 days ago: 1m candles are gone.
    expect(replayInterval(now - 10 * 24 * H - 8 * 60_000, now - 10 * 24 * H, now)).toBe('5m');
    expect(replayInterval(now - 3 * 24 * H, now - 24 * H, now)).toBe('1h');
    expect(replayInterval(now - 40 * 24 * H, now - 20 * 24 * H, now)).toBe('1d');
  });

  const trip: Trip = { id: 'x', coin: 'BTC', isLong: true, openedAt: 10 * H, closedAt: 20 * H, entryPx: 100, exitPx: 92, maxSize: 10, fees: 1, closedPnl: -80, pnl: -81, liquidated: false, partial: false, openOid: 1, closeTid: 2 };
  const order = (type: string, timestamp: number, status: string, statusTimestamp: number, coin = 'BTC'): HistoricalOrder =>
    ({ order: { coin, orderType: type, triggerPx: '90', timestamp }, status, statusTimestamp });

  it('knows whether a stop was live at the worst moment', () => {
    expect(protectionFor(trip, [order('Stop Market', 9 * H, 'canceled', 12 * H)], 15 * H, true).stop).toBe(false);
    expect(protectionFor(trip, [order('Stop Market', 9 * H, 'canceled', 16 * H)], 15 * H, true)).toMatchObject({ stop: true, stopPx: 90 });
    expect(protectionFor(trip, [order('Take Profit Market', 11 * H, 'open', 11 * H)], 15 * H, true).takeProfit).toBe(true);
    // Orders read don't reach back to the open and the list was cut: unknown.
    expect(protectionFor(trip, [order('Limit', 12 * H, 'filled', 12 * H)], 15 * H, false).stop).toBeNull();
  });

  const candles = [10, 12, 14, 16, 18, 20].map((h, i) => ({ t: h * H, o: 100, h: 101, l: [99, 96, 92, 94, 95, 95][i], c: 95 }));
  const base = { candles, swingAtEntry: 0.05, leverage: 10, maxLeverage: 40, maintenance: 1 / 80, stop: false, takeProfit: false, fundingUsd: 0 };

  it('loss without a stop: what a stop one normal day away would have cost', () => {
    const stats = replayStats(trip, candles);
    expect(stats.worstPct).toBeCloseTo(-8);
    const lesson = lessonFor(trip, { ...base, stats });
    expect(lesson?.kind).toBe('stop');
    expect(lesson?.text).toContain('$51.00');
  });

  it('liquidation: the safe leverage that day, and the leverage used when known', () => {
    const liq = { ...trip, liquidated: true };
    const stats = replayStats(liq, candles);
    expect(lessonFor(liq, { ...base, stats })?.text).toMatch(/^Safe that day: \d+×\. You used 10×\.$/);
    expect(lessonFor(liq, { ...base, stats, leverage: null })?.text).toMatch(/^Safe that day: \d+×\.$/);
  });

  it('a win that gave back most of its peak without a take profit', () => {
    const win: Trip = { ...trip, exitPx: 101, closedPnl: 10, pnl: 9 };
    const up = candles.map((c, i) => ({ ...c, h: i === 2 ? 110 : 101, l: 99.5 }));
    const stats = replayStats(win, up);
    expect(lessonFor(win, { ...base, candles: up, stats })?.kind).toBe('take-profit');
    expect(lessonFor(win, { ...base, candles: up, stats, takeProfit: null })?.kind).not.toBe('take-profit');
  });

  it('funding share only on wins; a protected win is clean', () => {
    const win: Trip = { ...trip, exitPx: 101, closedPnl: 11, pnl: 10 };
    const flat = candles.map((c) => ({ ...c, h: 101, l: 99.5 }));
    const stats = replayStats(win, flat);
    expect(lessonFor(win, { ...base, candles: flat, stats, fundingUsd: -4 })?.kind).toBe('funding');
    expect(lessonFor(win, { ...base, candles: flat, stats, stop: true })?.kind).toBe('clean');
  });
});

