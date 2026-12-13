/**
 * Arcto: the maths behind "make a call" (docs/arcto-perps-concept-2026-12-04.md).
 * Pure functions only: no React, no network. Prices in USD, sizes in coins (negative = Down / short).
 */
import { isolatedLiquidationPrice, roomFraction } from '../position-health';

/** Pace = leverage in words. Each is capped by the market's own maximum. */
export const PACES = [
  { id: 'easy', name: 'Easy', leverage: 2 },
  { id: 'steady', name: 'Steady', leverage: 5 },
  { id: 'bold', name: 'Bold', leverage: 10 },
] as const;
export type PaceId = (typeof PACES)[number]['id'];

/** Hyperliquid's smallest order value (USD of position size). */
export const MIN_TRADE_USD = 10;
/** Hyperliquid's base taker fee (market orders). */
export const HL_TAKER_FEE = 0.00045;
/** Hyperliquid's base maker fee (a limit order that rests on the book, then fills): fee-rules.ts HL_RATES.perpMaker. */
export const HL_MAKER_FEE = 0.00015;
/** Quick stake picks under the amount box. */
export const QUICK_STAKES = [10, 25, 50, 100] as const;
/** The "What if" strip moves the price by this much each way. */
export const WHAT_IF_MOVE = 0.05;

const cents = (value: number) => Math.round(value * 100) / 100;
const floorCents = (value: number) => Math.floor(value * 100 + 1e-6) / 100;

/** The leverage a pace gives on a market (never above the market's maximum, never below 1). */
export function paceLeverage(pace: PaceId, maxLeverage: number) {
  const preset = PACES.find((item) => item.id === pace)?.leverage ?? 2;
  return Math.max(1, Math.min(preset, Math.floor(maxLeverage) || 1));
}

/** The pace name for a leverage (an open trade made elsewhere gets the nearest name at or below it). */
export function paceFor(leverage: number): (typeof PACES)[number] {
  let best: (typeof PACES)[number] = PACES[0];
  for (const pace of PACES) if (leverage >= pace.leverage) best = pace;
  return best;
}

/** Smallest stake that clears the exchange minimum at this leverage (plus $1 headroom for rounding). */
export function minStake(leverage: number) {
  return Math.ceil(((MIN_TRADE_USD + 1) / Math.max(1, leverage)) * 100 - 1e-6) / 100;
}

/** Size in coins for a USD position at a price (signed: negative for Down). */
export function sizeFor(notional: number, price: number, isLong: boolean) {
  if (!(price > 0)) return 0;
  return (notional / price) * (isLong ? 1 : -1);
}

/** Profit (+) or loss (−) of a position of `size` coins opened at `entry`, at `price`. */
export function pnlAt(entry: number, size: number, price: number) {
  return size * (price - entry);
}

/** The price at which a position reaches `pnl` dollars (positive = profit, negative = loss). */
export function priceForPnl(entry: number, size: number, pnl: number) {
  if (!size) return entry;
  return entry + pnl / size;
}

/** How far the price can move against a fresh trade before it ends (fraction of the entry price). */
export function outMove(entry: number, leverage: number, maxLeverage: number, isLong: boolean) {
  if (!(entry > 0)) return 0;
  return Math.abs(isolatedLiquidationPrice(entry, leverage, maxLeverage, isLong) / entry - 1);
}

/**
 * The biggest floor (stop loss, in dollars) that still triggers before the trade ends on its own: the loss at the
 * end point less 5% of the stake as a safety gap.
 */
export function maxFloorUsd(stake: number, notional: number, move: number) {
  return Math.max(0, floorCents(notional * move - stake * 0.05));
}

export type Fees = { exchange: number; arcto: number; total: number };
/** Fees to open (and about the same to close): the exchange's taker fee plus Arcto's builder fee on what isn't free. */
export function feesFor(notional: number, builderRate: number, freeLeftUsd = 0, takerRate = HL_TAKER_FEE): Fees {
  const exchange = Math.max(0, notional) * takerRate;
  const charged = Math.max(0, notional - Math.min(notional, Math.max(0, freeLeftUsd)));
  const arcto = charged * Math.max(0, builderRate);
  return { exchange, arcto, total: exchange + arcto };
}

/**
 * Open + close (owner, 4 Dec 2026: show the round trip). The close is priced at the same size; the free allowance the
 * open uses up is no longer free for the close. `opening` overrides the open's rates only: an "At a price" order that
 * rests pays Hyperliquid's maker fee (`hlRate`), and a Maker only (post-only) one Arcto's lower post-only rate
 * (`builderRate`). The close is a market order either way (taker + the normal rate).
 */
export function roundTripFees(notional: number, builderRate: number, freeLeftUsd = 0, takerRate = HL_TAKER_FEE,
  opening: { builderRate?: number; hlRate?: number } = {}) {
  const open = feesFor(notional, opening.builderRate ?? builderRate, freeLeftUsd, opening.hlRate ?? takerRate);
  const close = feesFor(notional, builderRate, Math.max(0, freeLeftUsd - Math.max(0, notional)), takerRate);
  return { open, close, total: open.total + close.total };
}

/**
 * The trade ticket's round trip for its way in (CallBuilder): Now = a market order (taker + Arcto's normal rate, as
 * before); At a price = a limit that rests at the price (the ticket only takes one below the price for Up, above it for
 * Down), so it pays Hyperliquid's maker fee, and Maker only (post-only, ALO) also Arcto's post-only rate (fee-rules.ts
 * PERPS_TIERS aloTenths, as lib/hyperliquid.ts placeOrder sends it); Over time = Hyperliquid's TWAP (no Arcto fee).
 * `rate(postOnly)`: Arcto's builder rate on the market (a fraction).
 */
export function ticketRoundTrip(notional: number, way: 'now' | 'price' | 'time', rate: (postOnly: boolean) => number, freeLeftUsd = 0, postOnly = false) {
  if (way === 'time') return roundTripFees(notional, 0, freeLeftUsd);
  if (way === 'price') return roundTripFees(notional, rate(false), freeLeftUsd, HL_TAKER_FEE, { hlRate: HL_MAKER_FEE, builderRate: rate(postOnly) });
  return roundTripFees(notional, rate(false), freeLeftUsd);
}

/**
 * An open trade after fees (owner, 4 Dec 2026: "when is break even, when is he actually in profit"): its PnL less the
 * fees already paid to open it and the fee to close it now, and the price where that is zero. `size` is signed (short <
 * 0); `closeRate` is the fee rate a close pays (taker + Arcto's, or taker alone while the free allowance lasts).
 * Funding is not included. Break-even solves |size|·(px − entry)·side = openFee + |size|·px·closeRate.
 */
export function afterFees({ size, entryPx, markPx, pnlUsd, openFeeUsd, closeRate }: {
  size: number; entryPx: number; markPx: number; pnlUsd: number; openFeeUsd: number; closeRate: number;
}) {
  const qty = Math.abs(size);
  const closeFeeUsd = qty * Math.max(0, markPx) * Math.max(0, closeRate);
  const paid = Math.max(0, openFeeUsd);
  const netUsd = pnlUsd - paid - closeFeeUsd;
  let breakEvenPx: number | null = null;
  if (qty > 0 && entryPx > 0 && closeRate < 1) {
    const perCoin = paid / qty;
    breakEvenPx = size > 0 ? (entryPx + perCoin) / (1 - closeRate) : (entryPx - perCoin) / (1 + closeRate);
    if (!(breakEvenPx > 0)) breakEvenPx = null;
  }
  return { netUsd, closeFeeUsd, feesUsd: paid + closeFeeUsd, breakEvenPx };
}

/**
 * The opening fees behind what is still open, from the trade's own fills: its fees split between opening and closing
 * fills by notional (a Bank half pays a close fee too), then scaled to the size still held. No usable fills yet (just
 * opened, or history older than what was read): the size at the entry price times `fallbackRate`.
 */
export function openFeeOf(size: number, entryPx: number, trip: { fees: number; entryPx: number; exitPx: number | null; maxSize: number; partial: boolean } | null | undefined, fallbackRate: number) {
  const qty = Math.abs(size);
  if (!trip || trip.partial || !(trip.maxSize > 0) || !(trip.entryPx > 0)) return qty * entryPx * Math.max(0, fallbackRate);
  const opened = Math.max(trip.maxSize, qty);
  const closed = Math.max(0, opened - qty);
  const openNotional = trip.entryPx * opened;
  const closeNotional = (trip.exitPx ?? trip.entryPx) * closed;
  const openFee = Math.max(0, trip.fees) * (openNotional / (openNotional + closeNotional));
  return openFee * (qty / opened);
}

export type CallInput = {
  entry: number;
  isLong: boolean;
  stake: number;
  leverage: number;
  maxLeverage: number;
  /** Goal: close at this profit (dollars, 0 = off). */
  goalUsd?: number;
  /** Floor: close at this loss (dollars, positive number, 0 = off). */
  floorUsd?: number;
};

export type CallPlan = {
  isLong: boolean;
  stake: number;
  leverage: number;
  entry: number;
  /** Position size in USD ("moves like $250 of BTC"). */
  notional: number;
  /** Coins, signed. */
  size: number;
  /** Price where the trade ends on its own (the exchange's liquidation), and how far away it is. */
  outPx: number;
  outMove: number;
  /** Dollars won or lost for each 1% the price moves. */
  perPercent: number;
  /** Goal / floor after clamping, with their prices (null = off). */
  goalUsd: number;
  floorUsd: number;
  goalPx: number | null;
  floorPx: number | null;
  /** The floor was lowered to stay before the end point. */
  floorClamped: boolean;
  maxFloor: number;
  /** Too small for the exchange. */
  tooSmall: boolean;
};

/** Everything the ticket, the What-if strip and the confirm card show for a call. */
export function planCall(input: CallInput): CallPlan {
  const leverage = Math.max(1, input.leverage);
  const stake = Math.max(0, input.stake);
  const notional = stake * leverage;
  const size = sizeFor(notional, input.entry, input.isLong);
  const move = outMove(input.entry, leverage, input.maxLeverage, input.isLong);
  const outPx = input.entry > 0 ? isolatedLiquidationPrice(input.entry, leverage, input.maxLeverage, input.isLong) : 0;
  const maxFloor = maxFloorUsd(stake, notional, move);
  const wantedFloor = Math.max(0, input.floorUsd ?? 0);
  const floorUsd = Math.min(wantedFloor, maxFloor);
  const goalUsd = Math.max(0, input.goalUsd ?? 0);
  return {
    isLong: input.isLong,
    stake,
    leverage,
    entry: input.entry,
    notional,
    size,
    outPx,
    outMove: move,
    perPercent: notional / 100,
    goalUsd,
    floorUsd,
    goalPx: goalUsd > 0 && size ? priceForPnl(input.entry, size, goalUsd) : null,
    floorPx: floorUsd > 0 && size ? priceForPnl(input.entry, size, -floorUsd) : null,
    floorClamped: wantedFloor > floorUsd,
    maxFloor,
    tooSmall: notional < MIN_TRADE_USD,
  };
}

/** The What-if strip: dollars made when the price moves `move` your way, and lost when it moves against you. */
export function whatIf(plan: Pick<CallPlan, 'notional' | 'stake'>, move = WHAT_IF_MOVE) {
  const swing = plan.notional * move;
  return { win: cents(swing), lose: cents(Math.min(plan.stake, swing)) };
}

/** Keeps a typed stake inside what's possible. */
export function clampStake(stake: number, min: number, max: number) {
  if (!Number.isFinite(stake)) return min;
  if (max < min) return Math.max(0, cents(max));
  return cents(Math.min(max, Math.max(min, stake)));
}

/** Quick picks that fit the balance (the "All" pick is added by the screen). */
export function quickStakes(balance: number, min: number) {
  return QUICK_STAKES.filter((value) => value >= min && value <= balance);
}

/* ---------- Open trades ---------- */

export type OpenTrade = { size: number; entryPx: number; leverage: number; marginUsd?: number; liquidationPx: number | null; pnlUsd: number };

/** Money the trader put in (isolated margin; cross trades: their share). */
export function stakeOf(trade: OpenTrade) {
  return trade.marginUsd && trade.marginUsd > 0 ? trade.marginUsd : (Math.abs(trade.size) * trade.entryPx) / Math.max(1, trade.leverage);
}

/** Profit as a share of the stake (percent). */
export function returnPercent(pnl: number, stake: number) {
  return stake > 0 ? (pnl / stake) * 100 : 0;
}

/** How far the price can still move against an open trade before it ends (fraction), or null without an end point. */
export function roomLeft(mark: number, liquidationPx: number | null, isLong: boolean) {
  const room = roomFraction(mark, liquidationPx, isLong);
  return room == null ? null : Math.max(0, room);
}

/** Bank half: USD of position to sell, and whether the exchange accepts it. */
export function bankHalf(size: number, mark: number) {
  const usd = (Math.abs(size) * mark) / 2;
  return { usd, ok: usd >= MIN_TRADE_USD };
}

/** Lock in: the floor price that ends a trade about even (entry plus the fees to get in and out). */
export function lockInPrice(entry: number, isLong: boolean, feeRate: number) {
  const cover = 2 * Math.max(0, feeRate);
  return isLong ? entry * (1 + cover) : entry * (1 - cover);
}

/** Lock in only makes sense once the price is clearly past that point (else it would trigger at once). */
export function canLockIn(mark: number, entry: number, isLong: boolean, feeRate: number) {
  if (!(mark > 0) || !(entry > 0)) return false;
  const lock = lockInPrice(entry, isLong, feeRate);
  return isLong ? mark > lock * 1.003 : mark < lock * 0.997;
}

/**
 * Finish lines for an open trade from dollars: goal price and floor price. The floor is kept before the end point
 * (and on the losing side of the current price), the goal on the winning side.
 */
export function finishPrices(trade: OpenTrade, mark: number, goalUsd: number, floorUsd: number) {
  const isLong = trade.size > 0;
  const goalPx = goalUsd > 0 ? priceForPnl(trade.entryPx, trade.size, goalUsd) : null;
  let floorPx = floorUsd > 0 ? priceForPnl(trade.entryPx, trade.size, -floorUsd) : null;
  if (floorPx != null && trade.liquidationPx) {
    // Keep a 1% gap before the end point.
    const limit = isLong ? trade.liquidationPx * 1.01 : trade.liquidationPx * 0.99;
    if (isLong ? floorPx < limit : floorPx > limit) floorPx = limit;
  }
  if (floorPx != null && !(floorPx > 0)) floorPx = null;
  const goalOk = goalPx == null || (isLong ? goalPx > mark : goalPx < mark);
  const floorOk = floorPx == null || (isLong ? floorPx < mark : floorPx > mark);
  return { goalPx, floorPx, goalOk, floorOk };
}

/** Dollars at a trigger price for an open trade (for showing a finish line set elsewhere). */
export function finishUsd(trade: Pick<OpenTrade, 'entryPx' | 'size'>, price: number) {
  return cents(pnlAt(trade.entryPx, trade.size, price));
}
