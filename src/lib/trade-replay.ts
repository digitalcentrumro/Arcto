import { safeLeverage } from './perps-weather';

/**
 * Trade Replay (perps newcomer plan, step 2): turns fills into round trips (flat → position → flat) and picks one
 * lesson per finished trip, using only what was known when the trade was opened (no "hold longer", no better exit
 * price). Pure; TradeReplay.tsx loads the data and draws it.
 */
export type ReplayFill = { tid: number; oid: number; coin: string; time: number; buy: boolean; px: number; sz: number; feeUsd: number; closedPnl: number; startPosition: number; liquidation?: boolean };

export type Trip = {
  id: string;
  coin: string;
  isLong: boolean;
  openedAt: number;
  closedAt: number | null;
  /** Average opening and closing prices. */
  entryPx: number;
  exitPx: number | null;
  /** Largest size held (coins). */
  maxSize: number;
  fees: number;
  closedPnl: number;
  /** closedPnl − fees (funding not included). */
  pnl: number;
  liquidated: boolean;
  /** Started before the oldest fill read: no replay. */
  partial: boolean;
  /** Order id of the first opening fill (for the leverage note). */
  openOid: number | null;
  /** tid of the fill that ended it. */
  closeTid: number | null;
};

const tolerance = (size: number) => Math.max(1e-12, Math.abs(size) * 1e-6);
const sign = (value: number, tol: number) => (Math.abs(value) <= tol ? 0 : value > 0 ? 1 : -1);

type Building = Trip & { openNotional: number; openSize: number; closeNotional: number; closeSize: number };

function begin(coin: string, isLong: boolean, time: number, partial: boolean): Building {
  return { id: '', coin, isLong, openedAt: time, closedAt: null, entryPx: 0, exitPx: null, maxSize: 0, fees: 0, closedPnl: 0, pnl: 0, liquidated: false, partial, openOid: null, closeTid: null, openNotional: 0, openSize: 0, closeNotional: 0, closeSize: 0 };
}

function finish(trip: Building): Trip {
  const { openNotional, openSize, closeNotional, closeSize, ...rest } = trip;
  return {
    ...rest,
    id: `${trip.coin}:${trip.openedAt}`,
    entryPx: openSize > 0 ? openNotional / openSize : 0,
    exitPx: closeSize > 0 ? closeNotional / closeSize : null,
    pnl: trip.closedPnl - trip.fees,
  };
}

/**
 * Round trips from fills (any order), newest first. A trip starts at a fill whose start position is 0 and ends at the
 * fill that brings it back to 0; a fill that crosses 0 ends one trip and starts the next (size and fee split by size,
 * all realised PnL to the trip that ends). Trips still open are returned with `closedAt: null`.
 */
export function roundTrips(fills: ReplayFill[]): Trip[] {
  const byCoin = new Map<string, ReplayFill[]>();
  for (const fill of fills) byCoin.set(fill.coin, [...(byCoin.get(fill.coin) ?? []), fill]);
  const trips: Trip[] = [];
  for (const [coin, list] of byCoin) {
    list.sort((a, b) => a.time - b.time || a.tid - b.tid);
    let current: Building | null = null;
    for (const fill of list) {
      const signed = fill.buy ? fill.sz : -fill.sz;
      const tol = tolerance(fill.sz);
      const start = fill.startPosition;
      const end = start + signed;
      const startSign = sign(start, tol);
      const endSign = sign(end, tol);
      if (startSign === 0) {
        // Flat before this fill: a new trip (an unfinished one before it can't be trusted any more).
        current = begin(coin, signed > 0, fill.time, false);
      } else if (!current) {
        // Position opened before the oldest fill read.
        current = begin(coin, startSign > 0, fill.time, true);
      }
      const trip = current;
      const crosses = startSign !== 0 && endSign !== 0 && startSign !== endSign;
      const closingSize = startSign === 0 ? 0 : Math.min(fill.sz, Math.abs(start));
      const share = fill.sz > 0 ? closingSize / fill.sz : 0;
      if (startSign === 0 || (Math.sign(signed) === startSign)) {
        // Opening or adding.
        trip.openNotional += fill.px * fill.sz;
        trip.openSize += fill.sz;
        trip.fees += fill.feeUsd;
        trip.openOid ??= fill.oid;
        trip.maxSize = Math.max(trip.maxSize, Math.abs(end));
        continue;
      }
      // Reducing, closing or flipping.
      trip.closeNotional += fill.px * closingSize;
      trip.closeSize += closingSize;
      trip.fees += fill.feeUsd * (crosses ? share : 1);
      trip.closedPnl += fill.closedPnl;
      trip.liquidated = trip.liquidated || Boolean(fill.liquidation);
      if (crosses || endSign === 0) {
        trip.closedAt = fill.time;
        trip.closeTid = fill.tid;
        trips.push(finish(trip));
        current = null;
      }
      if (crosses) {
        const next = begin(coin, endSign > 0, fill.time, false);
        const openSize = Math.abs(end);
        next.openNotional = fill.px * openSize;
        next.openSize = openSize;
        next.fees = fill.feeUsd * (1 - share);
        next.openOid = fill.oid;
        next.maxSize = openSize;
        current = next;
      }
    }
    if (current) trips.push(finish(current));
  }
  return trips.sort((a, b) => (b.closedAt ?? Number.MAX_SAFE_INTEGER) - (a.closedAt ?? Number.MAX_SAFE_INTEGER) || b.openedAt - a.openedAt);
}

/** The finished trip that `time` falls in (opened at or before, closed at or after), or the newest when null. */
export function tripAt(trips: Trip[], coin: string | null, time: number | null): Trip | null {
  const closed = trips.filter((trip) => trip.closedAt != null && !trip.partial && (!coin || trip.coin === coin));
  if (time == null) return closed[0] ?? null;
  return closed.find((trip) => trip.openedAt <= time && trip.closedAt! >= time) ?? null;
}

/* ---------- Candles ---------- */

export type ReplayCandle = { t: number; o: number; h: number; l: number; c: number };
export const REPLAY_INTERVALS = [
  { id: '1m', ms: 60_000 }, { id: '5m', ms: 300_000 }, { id: '15m', ms: 900_000 },
  { id: '1h', ms: 3_600_000 }, { id: '4h', ms: 14_400_000 }, { id: '1d', ms: 86_400_000 },
] as const;
export type ReplayInterval = typeof REPLAY_INTERVALS[number]['id'];
/** Hyperliquid keeps only the 5,000 newest candles of each interval. */
const CANDLES_KEPT = 5000;
/** Candles drawn: enough to read the moves, few enough to see each one (owner, 30 Nov: short trades looked wrong). */
const CANDLES_TARGET = 90;

/**
 * The stretch to draw: the trade with room on both sides (40% of the hold time, at least 10 minutes), never past now.
 * A few-minute trade gets about half an hour of 1-minute candles around it.
 */
export function replayWindow(openedAt: number, closedAt: number, now: number) {
  const hold = Math.max(60_000, closedAt - openedAt);
  const pad = Math.max(hold * 0.4, 10 * 60_000);
  return { start: openedAt - pad, end: Math.min(now, closedAt + pad) };
}

/** The smallest interval that still exists for that time and draws the window in about 90 candles or fewer. */
export function replayInterval(openedAt: number, closedAt: number, now: number): ReplayInterval | null {
  const { start, end } = replayWindow(openedAt, closedAt, now);
  for (const interval of REPLAY_INTERVALS) {
    if ((now - start) / interval.ms > CANDLES_KEPT) continue;
    if ((end - start) / interval.ms > CANDLES_TARGET) continue;
    return interval.id;
  }
  return null;
}

/* ---------- Stop loss / take profit on real trades ---------- */

export type HistoricalOrder = { order: { coin: string; orderType: string; triggerPx: string; timestamp: number; isTrigger?: boolean }; status: string; statusTimestamp: number };
const ENDED_UNFILLED = /cancel|rejected|expired/i;
const isStop = (order: HistoricalOrder) => /stop/i.test(order.order.orderType);
const isTakeProfit = (order: HistoricalOrder) => /take profit/i.test(order.order.orderType);
/** Live at `time`: placed before it and not cancelled or rejected before it. */
const liveAt = (order: HistoricalOrder, time: number) => order.order.timestamp <= time && !(ENDED_UNFILLED.test(order.status) && order.statusTimestamp < time);

/**
 * Whether the trip had a stop loss live at its worst moment and a take profit live before it closed. Null (unknown)
 * when the orders read don't go back to the trip's open (Hyperliquid returns the 2,000 newest).
 */
export function protectionFor(trip: Trip, orders: HistoricalOrder[], worstAt: number, full: boolean): { stop: boolean | null; takeProfit: boolean | null; stopPx: number | null; takeProfitPx: number | null } {
  const oldest = orders.reduce((min, order) => Math.min(min, order.order.timestamp), Number.MAX_SAFE_INTEGER);
  if (!full && oldest > trip.openedAt) return { stop: null, takeProfit: null, stopPx: null, takeProfitPx: null };
  const closedAt = trip.closedAt ?? Date.now();
  const mine = orders.filter((order) => order.order.coin === trip.coin && order.order.timestamp <= closedAt);
  const stop = mine.filter((order) => isStop(order) && liveAt(order, worstAt)).sort((a, b) => b.order.timestamp - a.order.timestamp)[0];
  const takeProfit = mine.filter((order) => isTakeProfit(order) && liveAt(order, closedAt)).sort((a, b) => b.order.timestamp - a.order.timestamp)[0];
  return {
    stop: Boolean(stop), takeProfit: Boolean(takeProfit),
    stopPx: stop ? Number(stop.order.triggerPx) || null : null, takeProfitPx: takeProfit ? Number(takeProfit.order.triggerPx) || null : null,
  };
}

/* ---------- Stats and lessons ---------- */

export type ReplayStats = { heldMs: number; worstPct: number; bestPct: number; worstAt: number; peakUsd: number };

/** Worst and best price move against / for the trade while it was open (from candles, or fills when none). */
export function replayStats(trip: Trip, candles: ReplayCandle[]): ReplayStats {
  const closedAt = trip.closedAt ?? Date.now();
  const inside = candles.filter((c) => c.t + 1 >= trip.openedAt && c.t <= closedAt);
  const lows = inside.length ? inside : [{ t: trip.openedAt, o: trip.entryPx, h: Math.max(trip.entryPx, trip.exitPx ?? trip.entryPx), l: Math.min(trip.entryPx, trip.exitPx ?? trip.entryPx), c: trip.exitPx ?? trip.entryPx }];
  let worst = 0;
  let worstAt = trip.openedAt;
  let best = 0;
  for (const candle of lows) {
    const against = trip.isLong ? (candle.l - trip.entryPx) / trip.entryPx : (trip.entryPx - candle.h) / trip.entryPx;
    const forUs = trip.isLong ? (candle.h - trip.entryPx) / trip.entryPx : (trip.entryPx - candle.l) / trip.entryPx;
    if (against < worst) { worst = against; worstAt = candle.t; }
    if (forUs > best) best = forUs;
  }
  return { heldMs: closedAt - trip.openedAt, worstPct: worst * 100, bestPct: best * 100, worstAt, peakUsd: best * trip.entryPx * trip.maxSize - trip.fees };
}

export type LessonContext = {
  stats: ReplayStats;
  candles: ReplayCandle[];
  /** The coin's normal daily move in the days before the trip opened. */
  swingAtEntry: number | null;
  /** Leverage the trade was opened with, when Arcto noted it. */
  leverage: number | null;
  maxLeverage: number;
  maintenance: number;
  stop: boolean | null;
  takeProfit: boolean | null;
  /** Funding over the trip: negative when paid. */
  fundingUsd: number;
};
export type Lesson = { kind: 'safe-leverage' | 'stop' | 'take-profit' | 'funding' | 'clean'; text: string };

const money = (value: number) => `$${Math.abs(value).toLocaleString('en-US', { maximumFractionDigits: Math.abs(value) >= 100 ? 0 : 2, minimumFractionDigits: Math.abs(value) >= 100 ? 0 : 2 })}`;

/** One lesson (the first that applies), or null. */
export function lessonFor(trip: Trip, ctx: LessonContext): Lesson | null {
  const pnl = trip.pnl + ctx.fundingUsd;
  if (trip.liquidated) {
    const safe = safeLeverage(trip.entryPx, ctx.maxLeverage, ctx.maxLeverage, ctx.maintenance, ctx.swingAtEntry, trip.isLong);
    return { kind: 'safe-leverage', text: `Safe that day: ${safe}×.${ctx.leverage ? ` You used ${Math.round(ctx.leverage)}×.` : ''}` };
  }
  if (pnl < 0 && ctx.stop === false && ctx.swingAtEntry) {
    const stopPx = trip.isLong ? trip.entryPx * (1 - ctx.swingAtEntry) : trip.entryPx * (1 + ctx.swingAtEntry);
    const closedAt = trip.closedAt ?? Date.now();
    const triggered = ctx.candles.some((c) => c.t + 1 >= trip.openedAt && c.t <= closedAt && (trip.isLong ? c.l <= stopPx : c.h >= stopPx));
    const withStop = -Math.abs(stopPx - trip.entryPx) * trip.maxSize - trip.fees;
    if (triggered && withStop > pnl) return { kind: 'stop', text: `A stop one normal day away: about −${money(withStop)}.` };
  }
  if (pnl > 0 && ctx.takeProfit === false && ctx.stats.peakUsd > 0 && pnl <= ctx.stats.peakUsd / 2 && ctx.stats.peakUsd - pnl >= 5) {
    return { kind: 'take-profit', text: `No take profit · gave back ${money(ctx.stats.peakUsd - pnl)}.` };
  }
  const gross = trip.pnl;
  if (gross > 0 && ctx.fundingUsd < 0 && -ctx.fundingUsd >= 0.3 * gross) {
    return { kind: 'funding', text: `Funding took ${money(-ctx.fundingUsd)} of ${money(gross)}.` };
  }
  if (pnl > 0 && ctx.stop) return { kind: 'clean', text: 'Protected and planned.' };
  return null;
}
