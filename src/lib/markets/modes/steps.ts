import type { OrderPlan, PlanLeg } from '../engine/types';
import { roundPrice } from '../../hyperliquid';
import { sizeStepUsd } from './rivals';

/**
 * Steps (Markets plan §4.1, P1a): resting GTC limit orders in 3–6 steps. PURE: plan builder and maths only.
 *
 * - Buy the dip ("dip"): Up limit buys below today's price, the amount split across the steps (even, or weighted:
 *   bigger as it falls). Each step is its own isolated order; only filled steps trade.
 * - Bank gains ("bank"): reduce-only limit orders on the mode's OWN position, beyond today's price in the direction
 *   that makes money (sells above for an Up position, buys below for a Down one), splitting a share of its size.
 *
 * Capped at 6 steps: every resting order uses Hyperliquid request budget. Each step must clear the per-leg minimum.
 */

export const STEPS_MIN = 3;
export const STEPS_MAX = 6;
export const STEP_COUNTS = [3, 4, 5, 6] as const;
/** How far the last step sits from today's price, in %. */
export const STEP_DEPTHS = [5, 10, 20] as const;
/** Share of the position to bank, in %. */
export const BANK_SHARES = [25, 50, 75, 100] as const;

export type StepsKind = 'dip' | 'bank';
export type Spacing = 'even' | 'weighted';

/** Share of the money (or size) per step, summing to 1. Weighted: 1, 2, 3… (the farthest step is the biggest). */
export function stepWeights(count: number, spacing: Spacing): number[] {
  const n = Math.max(1, Math.floor(count));
  const raw = Array.from({ length: n }, (_, i) => (spacing === 'weighted' ? i + 1 : 1));
  const total = raw.reduce((sum, value) => sum + value, 0);
  return raw.map((value) => value / total);
}

/** Distance of each step from today's price, in % (positive): evenly out to `depthPct`. 4 steps to 12% → 3, 6, 9, 12. */
export function stepOffsets(count: number, depthPct: number): number[] {
  const n = Math.max(1, Math.floor(count));
  return Array.from({ length: n }, (_, i) => (depthPct * (i + 1)) / n);
}

/**
 * A price Hyperliquid accepts for a perp: the engine's own rounding (lib/hyperliquid.ts roundPrice: 5 significant
 * figures, at most 6 − szDecimals decimals), so the preview shows exactly the price that is sent.
 */
export function hlPrice(px: number, szDecimals: number): number {
  if (!(px > 0) || !Number.isFinite(px)) return 0;
  return Number(roundPrice(px, szDecimals));
}

const floorUnits = (value: number, szDecimals: number) => Math.floor(value * 10 ** szDecimals + 1e-6);
const fromUnits = (units: number, szDecimals: number) => Number((units / 10 ** szDecimals).toFixed(szDecimals));
const ceilCents = (value: number) => Math.ceil(value * 100 - 1e-6) / 100;

export type Step = {
  index: number;
  price: number;
  /** Signed % from today's price (−3 = 3% below). */
  offsetPct: number;
  /** Coins in this order. */
  size: number;
  /** Order value at its price (size × price). */
  notionalUsd: number;
  /** Money this step puts in (dip only: notional ÷ leverage). */
  marginUsd: number | null;
};

/** `groupId`: one per ladder, the engine's newGroupId() (engine/tags.ts). */
type Common = { coin: string; price: number; szDecimals: number; count: number; depthPct: number; spacing: Spacing; minOrderUsd: number; groupId: string };
export type DipInput = Common & { kind: 'dip'; amountUsd: number; leverage: number };
/** `position.size` is signed: positive = Up, negative = Down. */
export type BankInput = Common & {
  kind: 'bank';
  position: { size: number; entryPx: number; marginUsd?: number | null };
  sharePct: number;
  /** Coins already on resting reduce-only Steps orders for this position: not banked twice. The share applies to the rest. */
  restingSize?: number;
};
export type StepsInput = DipInput | BankInput;

export type StepsProblem =
  | { kind: 'count' }
  | { kind: 'depth' }
  | { kind: 'price' }
  | { kind: 'amount' }
  | { kind: 'no-position' }
  | { kind: 'nothing-left' }
  | { kind: 'below-minimum'; minUsd: number };

export type StepsSummary =
  | { kind: 'dip'; totalUsd: number; avgPx: number; avgOffsetPct: number; backToTodayUsd: number; maxLossUsd: number }
  | { kind: 'bank'; totalSize: number; bankedUsd: number; lastPx: number; maxLossUsd: number | null };

export type StepsBuild = { ok: true; plan: OrderPlan; steps: Step[]; summary: StepsSummary } | { ok: false; problem: StepsProblem };

/**
 * Smallest amount for a dip ladder: the smallest step (its weight) must clear the minimum after its size is rounded
 * down, so one size step of the coin (price × 10^-szDecimals, rivals.ts sizeStepUsd; $1 when unknown) is added as room,
 * at this leverage.
 */
export function minDipAmount(count: number, spacing: Spacing, leverage: number, minOrderUsd: number, market?: { price: number; szDecimals: number } | null): number {
  const smallest = Math.min(...stepWeights(count, spacing));
  return ceilCents((minOrderUsd + sizeStepUsd(market)) / Math.max(1, leverage) / smallest);
}

export function buildStepsPlan(input: StepsInput): StepsBuild {
  const count = Math.floor(input.count);
  if (!(count >= STEPS_MIN && count <= STEPS_MAX)) return { ok: false, problem: { kind: 'count' } };
  if (!(input.depthPct > 0 && input.depthPct < 90)) return { ok: false, problem: { kind: 'depth' } };
  if (!(input.price > 0) || !Number.isFinite(input.price)) return { ok: false, problem: { kind: 'price' } };
  const weights = stepWeights(count, input.spacing);
  const offsets = stepOffsets(count, input.depthPct);
  return input.kind === 'dip' ? buildDip(input, weights, offsets) : buildBank(input, weights, offsets);
}

function buildDip(input: DipInput, weights: number[], offsets: number[]): StepsBuild {
  const amount = Number(input.amountUsd);
  if (!(amount > 0) || !Number.isFinite(amount)) return { ok: false, problem: { kind: 'amount' } };
  const leverage = Math.max(1, Math.floor(input.leverage || 1));
  const minUsd = minDipAmount(weights.length, input.spacing, leverage, input.minOrderUsd, { price: input.price, szDecimals: input.szDecimals });
  const steps: Step[] = weights.map((weight, i) => {
    const price = hlPrice(input.price * (1 - offsets[i] / 100), input.szDecimals);
    const size = fromUnits(floorUnits((amount * weight * leverage) / price, input.szDecimals), input.szDecimals);
    const notionalUsd = size * price;
    return { index: i + 1, price, offsetPct: (price / input.price - 1) * 100, size, notionalUsd, marginUsd: notionalUsd / leverage };
  });
  if (amount + 1e-9 < minUsd || steps.some((step) => step.notionalUsd < input.minOrderUsd)) return { ok: false, problem: { kind: 'below-minimum', minUsd } };

  // Post-only (ALO): a dip step never buys at once, it waits below today's price.
  const legs: PlanLeg[] = steps.map((step) => ({ coin: input.coin, side: 'up', size: step.size, leverage, order: { type: 'limit', price: step.price, postOnly: true } }));
  const totalSize = steps.reduce((sum, step) => sum + step.size, 0);
  const totalNotional = steps.reduce((sum, step) => sum + step.notionalUsd, 0);
  const avgPx = totalNotional / totalSize;
  return {
    ok: true,
    plan: { mode: 'steps', groupId: input.groupId, legs },
    steps,
    summary: {
      kind: 'dip',
      totalUsd: steps.reduce((sum, step) => sum + (step.marginUsd ?? 0), 0),
      avgPx,
      avgOffsetPct: (avgPx / input.price - 1) * 100,
      backToTodayUsd: totalSize * input.price - totalNotional,
      // Isolated: each filled step can lose at most its own money; unfilled steps lose nothing.
      maxLossUsd: amount,
    },
  };
}

function buildBank(input: BankInput, weights: number[], offsets: number[]): StepsBuild {
  const held = Number(input.position?.size);
  if (!held || !Number.isFinite(held)) return { ok: false, problem: { kind: 'no-position' } };
  const share = Math.min(100, Math.max(0, input.sharePct)) / 100;
  if (!(share > 0)) return { ok: false, problem: { kind: 'amount' } };
  const long = held > 0;
  const direction = long ? 1 : -1;
  const free = Math.abs(held) - Math.max(0, Number(input.restingSize) || 0);
  const totalUnits = floorUnits(Math.max(0, free) * share, input.szDecimals);
  if (floorUnits(Math.max(0, free), input.szDecimals) <= 0) return { ok: false, problem: { kind: 'nothing-left' } };
  // Split in whole size units so the steps add up exactly to the share; the last step takes the remainder.
  const units = weights.map((weight) => Math.floor(totalUnits * weight + 1e-9));
  units[units.length - 1] = totalUnits - units.slice(0, -1).reduce((sum, value) => sum + value, 0);
  // Steps start from the better of today's price and the entry, so no step banks below the entry (a loss).
  const entryPx = Number(input.position.entryPx);
  const start = entryPx > 0 ? (long ? Math.max(input.price, entryPx) : Math.min(input.price, entryPx)) : input.price;
  const steps: Step[] = weights.map((_, i) => {
    const price = hlPrice(start * (1 + (direction * offsets[i]) / 100), input.szDecimals);
    const size = fromUnits(units[i], input.szDecimals);
    return { index: i + 1, price, offsetPct: (price / input.price - 1) * 100, size, notionalUsd: size * price, marginUsd: null };
  });
  if (steps.some((step) => step.notionalUsd < input.minOrderUsd)) {
    // The smallest step needs `min` of value: the position's whole value needed for that, at today's price.
    const smallest = Math.min(...weights);
    return { ok: false, problem: { kind: 'below-minimum', minUsd: ceilCents((input.minOrderUsd + sizeStepUsd({ price: input.price, szDecimals: input.szDecimals })) / smallest) } };
  }
  const legs: PlanLeg[] = steps.map((step) => ({ coin: input.coin, side: long ? 'down' : 'up', size: step.size, reduceOnly: true, order: { type: 'limit', price: step.price } }));
  const entry = input.position.entryPx;
  return {
    ok: true,
    plan: { mode: 'steps', groupId: input.groupId, legs },
    steps,
    summary: {
      kind: 'bank',
      totalSize: fromUnits(totalUnits, input.szDecimals),
      bankedUsd: steps.reduce((sum, step) => sum + step.size * (step.price - entry) * direction, 0),
      lastPx: steps[steps.length - 1].price,
      maxLossUsd: input.position.marginUsd ?? null,
    },
  };
}
