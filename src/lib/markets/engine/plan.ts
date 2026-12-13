import { roundPrice, roundSize } from '../../hyperliquid';
import type { BucketPlan } from '../../perps-app/buckets';
import { modeById, type ModeId } from '../registry';
import type { LegOrder, OrderPlan, PlanLeg, Side } from './types';

/**
 * F3 order engine · plan maths (Markets plan §6.3). PURE: no network, no signing. Turns a mode's OrderPlan into exact
 * Hyperliquid order fields: margin split across weighted legs, sizes from price and szDecimals, prices to Hyperliquid's
 * tick rules, the per-leg minimum, opposite legs, reduce-only closes, resting ladders and TP/SL triggers.
 *
 * Rounding is today's (lib/hyperliquid.ts roundPrice / roundSize, imported, not copied), so a Packs or Calls order from
 * the engine is the same order the Perps page sends today (tests/engine-plan.test.ts, Packs regression).
 */

/** What the engine needs to know about one market. `asset` is Hyperliquid's asset id (HIP-3: 100000 + dex×10000 + i). */
export type EngineMarket = {
  coin: string;
  asset: number;
  /** '' = main dex, else the HIP-3 dex ("xyz"). */
  dex: string;
  szDecimals: number;
  maxLeverage: number;
  /** Price the market-style order and its size are based on (today's page: the live mark/mid). */
  markPx: number;
  growthMode?: boolean;
};

/** Today's market-order slippage (lib/hyperliquid.ts placeOrder: 1%). */
export const DEFAULT_SLIPPAGE_BPS = 100;
export const MAX_SLIPPAGE_BPS = 1_000;
/** Most legs in one plan (Rivals pack vs pack: 2 × 7, plus room). */
export const MAX_LEGS = 16;
/** Most resting limit legs on one coin in one plan (Steps caps ladders at 6: Hyperliquid request budget). */
export const MAX_RESTING_PER_COIN = 6;
/** TP/SL market triggers fill within 10% of the trigger (today's setPositionTpsl). */
export const TRIGGER_SLIPPAGE = 0.1;

const isOpening = (leg: PlanLeg) => Boolean(leg) && !leg.reduceOnly && leg.order?.type !== 'trigger';
export const legIsOpening = isOpening;
const finitePositive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
const floorCents = (value: number) => Math.floor(value * 100 + 1e-6) / 100;
export const hip3Dex = (coin: string) => (/^[a-z0-9]+:/i.test(coin) ? coin.split(':')[0] : '');

/** Problems with a plan (empty = fine). The engine refuses a plan with any problem before touching Hyperliquid. */
export function validatePlan(plan: OrderPlan): string[] {
  // Garbage in (null, a string, an array) is a refusal, never a TypeError.
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return ['plan missing'];
  const problems: string[] = [];
  const mode = modeById(String(plan?.mode ?? ''));
  if (!mode) problems.push(`unknown mode: ${String(plan?.mode)}`);
  else if (!mode.trades || mode.minOrderUsd == null) problems.push(`mode places no orders: ${mode.id}`);
  if (plan.groupId != null && (typeof plan.groupId !== 'string' || !plan.groupId.trim() || plan.groupId.length > 64)) problems.push('groupId must be 1–64 characters');
  if (!Array.isArray(plan.legs) || plan.legs.length === 0) return [...problems, 'plan has no legs'];
  if (plan.legs.length > MAX_LEGS) problems.push(`at most ${MAX_LEGS} legs`);
  for (const key of ['goalUsd', 'floorUsd'] as const) {
    const value = plan[key];
    if (value != null && !(Number.isFinite(value) && value >= 0)) problems.push(`${key} must be a positive number`);
  }
  plan.legs.forEach((leg, i) => {
    const at = `leg ${i} (${String(leg?.coin)})`;
    if (!leg || typeof leg !== 'object') { problems.push(`leg ${i}: missing`); return; }
    if (typeof leg?.coin !== 'string' || !leg.coin.trim() || leg.coin.length > 40) { problems.push(`${at}: coin missing`); return; }
    if (leg.side !== 'up' && leg.side !== 'down') problems.push(`${at}: side must be up or down`);
    const order = leg.order as LegOrder | undefined;
    if (!order || !['market', 'limit', 'trigger'].includes(order.type)) { problems.push(`${at}: order type`); return; }
    if (order.type === 'market' && order.slippageBps != null && !(order.slippageBps > 0 && order.slippageBps <= MAX_SLIPPAGE_BPS)) problems.push(`${at}: slippage 1–${MAX_SLIPPAGE_BPS} bps`);
    if (order.type === 'limit' && !finitePositive(order.price)) problems.push(`${at}: limit price`);
    if (order.type === 'trigger') {
      if (!finitePositive(order.triggerPrice)) problems.push(`${at}: trigger price`);
      if (order.kind !== 'tp' && order.kind !== 'sl') problems.push(`${at}: trigger kind`);
      if (order.pnlUsd != null && !finitePositive(order.pnlUsd)) problems.push(`${at}: trigger pnlUsd`);
      if (order.move != null && !(finitePositive(order.move) && order.move < 10)) problems.push(`${at}: trigger move`);
      if (leg.size != null && !finitePositive(leg.size)) problems.push(`${at}: size`);
      if (leg.marginUsd != null) problems.push(`${at}: a trigger closes a position; no margin`);
      return;
    }
    if (leg.reduceOnly) {
      if (leg.marginUsd != null) problems.push(`${at}: reduce-only legs take a size, not margin`);
      if (leg.size != null && !finitePositive(leg.size)) problems.push(`${at}: size`);
      if (order.type === 'limit' && leg.size == null) problems.push(`${at}: a reduce-only limit needs a size`);
      return;
    }
    const byMargin = leg.marginUsd != null;
    const bySize = leg.size != null;
    if (byMargin === bySize) problems.push(`${at}: give marginUsd or size (one of them)`);
    if (byMargin && !finitePositive(leg.marginUsd)) problems.push(`${at}: marginUsd`);
    if (bySize && !finitePositive(leg.size)) problems.push(`${at}: size`);
    if (!(finitePositive(leg.leverage) && leg.leverage >= 1)) problems.push(`${at}: opening legs need a leverage of 1 or more`);
  });
  // Same coin: opening legs share side and leverage, and are not mixed with plain reduce-only legs (triggers may follow).
  const byCoin = new Map<string, PlanLeg[]>();
  for (const leg of plan.legs) if (leg && typeof leg === 'object' && typeof leg.coin === 'string' && leg.order && typeof leg.order === 'object') byCoin.set(leg.coin, [...(byCoin.get(leg.coin) ?? []), leg]);
  for (const [coin, legs] of byCoin) {
    const opening = legs.filter(isOpening);
    if (new Set(opening.map((leg) => leg.side)).size > 1) problems.push(`${coin}: opening legs on one coin must share a side`);
    if (new Set(opening.map((leg) => Math.round(Number(leg.leverage)))).size > 1) problems.push(`${coin}: opening legs on one coin must share a leverage`);
    if (opening.length && legs.some((leg) => leg.reduceOnly && leg.order?.type !== 'trigger')) problems.push(`${coin}: don't open and reduce the same coin in one plan`);
    const resting = legs.filter((leg) => leg.order?.type === 'limit').length;
    if (resting > MAX_RESTING_PER_COIN) problems.push(`${coin}: at most ${MAX_RESTING_PER_COIN} resting orders`);
    const triggers = legs.filter((leg) => leg.order?.type === 'trigger');
    for (const kind of ['tp', 'sl'] as const) if (triggers.filter((leg) => (leg.order as { kind?: string }).kind === kind).length > 1) problems.push(`${coin}: one ${kind} per coin`);
    if (opening.length && triggers.some((leg) => leg.side === opening[0].side)) problems.push(`${coin}: a trigger closes: its side is the opposite of the opening side`);
    // A linked plan checks and undoes each coin's one opening leg against the account: two on one coin can't be told apart.
    if (plan.linkedClose && opening.length > 1) problems.push(`${coin}: a linked plan opens each coin once`);
  }
  if (plan.linkedClose && byCoin.size < 2 && plan.legs.some(isOpening)) problems.push('linkedClose needs legs on at least two coins');
  // A linked pair opens at once or not at all: market-style legs only (a resting leg could fill alone, hours later).
  if (plan.linkedClose && plan.legs.some((leg) => leg && isOpening(leg) && leg.order?.type !== 'market')) problems.push('linkedClose opening legs must be market orders');
  return problems;
}

/**
 * Splits money across legs by weight, each part rounded down to the cent (never more than the total). Equal weights
 * give today's Packs split: floor(total ÷ count) per coin.
 */
export function splitMargin(totalUsd: number, weights: number[] | number): number[] {
  const list = typeof weights === 'number' ? Array.from({ length: Math.max(0, Math.floor(weights)) }, () => 1) : weights;
  const clean = list.map((weight) => (Number.isFinite(weight) && weight > 0 ? weight : 0));
  const sum = clean.reduce((total, weight) => total + weight, 0);
  if (!(totalUsd > 0) || !(sum > 0)) return clean.map(() => 0);
  return clean.map((weight) => floorCents((totalUsd * weight) / sum));
}

/** Isolated leverage as Hyperliquid will get it: a whole number from 1 to the market's maximum, rounded down (never
 *  more risk than asked; today's pace and Pace → More values are whole numbers already). */
export function clampLeverage(leverage: number, maxLeverage: number) {
  return Math.max(1, Math.min(Math.floor(maxLeverage) || 1, Math.floor(Number(leverage) || 1)));
}

/** Hyperliquid order fields for one leg, without asset/cloid/builder (execute.ts adds those). */
export type OrderWire = { b: boolean; p: string; s: string; r: boolean; t: { limit: { tif: 'Ioc' | 'Gtc' | 'Alo' } } | { trigger: { isMarket: boolean; triggerPx: string; tpsl: 'tp' | 'sl' } } };

export type PreparedLeg =
  | { ok: true; wire: OrderWire; isBuy: boolean; size: number;
      /** Value of the rounded size at the reference price (the minimum is checked on this). */
      notionalUsd: number;
      /** Value asked for before rounding (margin × leverage; else the rounded value): what today's placeOrder passes to
       *  the builder fee and the free-start counter as `sizeUsd`. */
      requestedUsd: number;
      leverage: number | null; opening: boolean; postOnly: boolean }
  | { ok: false; reason: 'below-minimum' | 'no-size' | 'no-price'; message: string };

export type PrepareContext = {
  /** Smallest order value per leg (registry minOrderUsd). Reduce-only and trigger legs are exempt (they only close). */
  minOrderUsd: number;
  /** The plan's SHARE of the coin (signed coins; executePlan passes the share, after this plan's fills for triggers): a
   *  reduce-only or trigger leg without a size takes all of it. */
  positionSize?: number;
  /** Entry for trigger re-pricing (`pnlUsd` / `move`): the share's entry, weighted with this plan's fills on the coin. */
  entryPx?: number;
};

/** Trigger price from the entry (see LegOrder trigger pnlUsd / move). `size` is the share's signed size. */
export function triggerFromEntry(order: Extract<LegOrder, { type: 'trigger' }>, entryPx: number | undefined, size: number): number | null {
  if (!(entryPx && entryPx > 0) || !size || (order.pnlUsd == null && order.move == null)) return order.triggerPrice;
  const isLong = size > 0;
  let px: number;
  if (order.pnlUsd != null) px = order.kind === 'tp' ? entryPx + order.pnlUsd / size : entryPx - order.pnlUsd / size;
  else {
    const move = order.move ?? 0;
    const favour = order.kind === 'tp' ? 1 : -1;
    px = entryPx * (1 + (isLong ? 1 : -1) * favour * move);
  }
  return px > 0 ? px : null;
}

/** Exact Hyperliquid fields for one leg on one market, or why it can't be sent. */
export function prepareLeg(leg: PlanLeg, market: EngineMarket, context: PrepareContext): PreparedLeg {
  const isBuy = leg.side === 'up';
  const order = leg.order;
  const opening = isOpening(leg);
  const position = context.positionSize ?? 0;

  if (order.type === 'trigger') {
    const coins = leg.size ?? Math.abs(position);
    const size = Number(roundSize(coins, market.szDecimals));
    if (!(size > 0)) return { ok: false, reason: 'no-size', message: 'No open position to protect.' };
    const trigger = triggerFromEntry(order, context.entryPx, position || (isBuy ? -size : size));
    if (!(trigger && trigger > 0)) return { ok: false, reason: 'no-price', message: 'Target price out of range.' };
    const isMarket = order.market ?? true;
    const limitPx = isMarket ? trigger * (isBuy ? 1 + TRIGGER_SLIPPAGE : 1 - TRIGGER_SLIPPAGE) : trigger;
    return {
      ok: true, isBuy, size, notionalUsd: size * trigger, requestedUsd: size * trigger, leverage: null, opening: false, postOnly: false,
      wire: { b: isBuy, p: roundPrice(limitPx, market.szDecimals), s: roundSize(coins, market.szDecimals), r: true, t: { trigger: { isMarket, triggerPx: roundPrice(trigger, market.szDecimals), tpsl: order.kind } } },
    };
  }

  const leverage = opening ? clampLeverage(Number(leg.leverage ?? 1), market.maxLeverage) : null;
  // Price: market-style = IOC limit at the reference price ± slippage; limit = the given price.
  const refPx = order.type === 'market' ? market.markPx : order.price;
  if (!(refPx > 0)) return { ok: false, reason: 'no-price', message: 'No price for this market.' };
  const slip = order.type === 'market' ? (order.slippageBps ?? DEFAULT_SLIPPAGE_BPS) / 10_000 : 0;
  const px = order.type === 'market' ? refPx * (isBuy ? 1 + slip : 1 - slip) : refPx;
  // Size: margin × leverage ÷ price (today's placeOrder: sizeUsd ÷ mark for market, ÷ limit price for limit), or given.
  let coins: number;
  if (leg.marginUsd != null) coins = (leg.marginUsd * (leverage ?? 1)) / refPx;
  else if (leg.size != null) coins = leg.size;
  else coins = Math.abs(position);
  const sizeText = roundSize(coins, market.szDecimals);
  const size = Number(sizeText);
  if (!(size > 0)) return { ok: false, reason: 'no-size', message: leg.reduceOnly ? 'No open position to close.' : 'Order size is too small for this market.' };
  const notionalUsd = size * refPx;
  // Hyperliquid checks the minimum on the order's own price too: a sell's slippage-bounded price is under the mark.
  if (opening && size * Math.min(refPx, Number(roundPrice(px, market.szDecimals))) < context.minOrderUsd) return { ok: false, reason: 'below-minimum', message: `Under the $${context.minOrderUsd} minimum.` };
  const postOnly = order.type === 'limit' && Boolean(order.postOnly);
  return {
    ok: true, isBuy, size, notionalUsd, requestedUsd: leg.marginUsd != null ? leg.marginUsd * (leverage ?? 1) : notionalUsd, leverage, opening, postOnly,
    wire: { b: isBuy, p: roundPrice(px, market.szDecimals), s: sizeText, r: Boolean(leg.reduceOnly), t: { limit: { tif: order.type === 'market' ? 'Ioc' : postOnly ? 'Alo' : 'Gtc' } } },
  };
}

/* ---------- Plan builders for today's modes ---------- */

/**
 * Packs (today's Buckets) as an OrderPlan, from the BucketPlan the ticket already shows (lib/perps-app/buckets.ts
 * planBucket): one isolated market leg per coin with the equal split and that coin's leverage, then each coin's target
 * and stop as triggers sized to the pack's share and re-priced from its fill (same maths as today's legTargets).
 */
export function packsPlanFromBucket(plan: BucketPlan, options: { groupId?: string; mode?: ModeId; slippageBps?: number } = {}): OrderPlan {
  const side: Side = plan.isLong ? 'up' : 'down';
  const close: Side = plan.isLong ? 'down' : 'up';
  const legs: PlanLeg[] = plan.legs.map((leg) => ({
    coin: leg.coin, side, marginUsd: plan.perLeg, leverage: leg.leverage,
    order: { type: 'market', slippageBps: options.slippageBps ?? DEFAULT_SLIPPAGE_BPS },
  }));
  for (const leg of plan.legs) {
    const lev = Math.max(1, leg.leverage);
    if (leg.goalPx != null && plan.targetPct > 0) legs.push({ coin: leg.coin, side: close, reduceOnly: true, order: { type: 'trigger', kind: 'tp', triggerPrice: leg.goalPx, move: plan.targetPct / 100 / lev } });
    if (leg.floorPx != null && leg.stopPct > 0) legs.push({ coin: leg.coin, side: close, reduceOnly: true, order: { type: 'trigger', kind: 'sl', triggerPrice: leg.floorPx, move: leg.stopPct / 100 / lev } });
  }
  return { mode: options.mode ?? 'packs', ...(options.groupId ? { groupId: options.groupId } : {}), legs };
}

/**
 * Calls (and Cruise / Debut at their own leverage): one isolated market leg, plus optional goal/floor in dollars as
 * triggers sized to the Calls share after the fill and re-priced from the share's entry (fill + goal ÷ share size).
 * `goalPx`/`floorPx` are the preview prices at the mark.
 */
export function callPlan(input: {
  coin: string; side: Side; marginUsd: number; leverage: number; mode?: ModeId; groupId?: string; slippageBps?: number;
  goal?: { usd: number; px: number } | null; floor?: { usd: number; px: number } | null;
}): OrderPlan {
  const close: Side = input.side === 'up' ? 'down' : 'up';
  const legs: PlanLeg[] = [{ coin: input.coin, side: input.side, marginUsd: input.marginUsd, leverage: input.leverage, order: { type: 'market', slippageBps: input.slippageBps ?? DEFAULT_SLIPPAGE_BPS } }];
  if (input.goal && input.goal.usd > 0 && input.goal.px > 0) legs.push({ coin: input.coin, side: close, reduceOnly: true, order: { type: 'trigger', kind: 'tp', triggerPrice: input.goal.px, pnlUsd: input.goal.usd } });
  if (input.floor && input.floor.usd > 0 && input.floor.px > 0) legs.push({ coin: input.coin, side: close, reduceOnly: true, order: { type: 'trigger', kind: 'sl', triggerPrice: input.floor.px, pnlUsd: input.floor.usd } });
  return { mode: input.mode ?? 'calls', ...(input.groupId ? { groupId: input.groupId } : {}), legs };
}

/**
 * Closes SHARES: reduce-only market legs in the closing direction, one per share (Rivals pair, a whole pack, a Call).
 * Pass the shares' sizes (shares.ts computeShares / ModePosition.size), never the whole position: executePlan caps each leg
 * at the mode + group's share anyway (and at the position).
 */
export function closePlan(mode: ModeId, positions: ReadonlyArray<{ coin: string; size: number }>, options: { groupId?: string; slippageBps?: number } = {}): OrderPlan {
  return {
    mode,
    ...(options.groupId ? { groupId: options.groupId } : {}),
    legs: positions.filter((p) => p.size !== 0 && Number.isFinite(p.size)).map((p) => ({
      coin: p.coin, side: p.size > 0 ? 'down' as const : 'up' as const, size: Math.abs(p.size), reduceOnly: true,
      order: { type: 'market' as const, slippageBps: options.slippageBps ?? 200 },
    })),
  };
}
