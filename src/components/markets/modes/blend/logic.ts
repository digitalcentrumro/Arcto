import { BRAND } from '../../../../lib/brand';
import { DEFAULT_SLIPPAGE_BPS, prepareLeg, splitMargin, type EngineMarket } from '../../../../lib/markets/engine/plan';
import { normalizeGroupId } from '../../../../lib/markets/engine/tags';
import type { ModePosition, OrderPlan, PlanResult } from '../../../../lib/markets/engine/types';
import { resultSummary, tickerOf, type Candle } from '../../../../lib/markets/modes/rivals';
import { legsAgainst, type AccountPositionLike, type OrderLike } from '../../../../lib/markets/modes/shares';
import { legMinStake } from '../../../../lib/perps-app/buckets';
import { outMove, paceLeverage, type PaceId } from '../../../../lib/perps-app/sizing';
import type { BlendLeg, BlendSide } from './rules';

/**
 * Blend (Markets plan §4, P1b): the page's maths. Pure: no React, no network.
 *
 *  - buildBlendPlan: the OrderPlan for one blend (mode 'blend', one group, one isolated market leg per market, margin =
 *    amount × weight, leverage = the pace capped by each market), and what each leg will do BEFORE the button: goes,
 *    under the $10 minimum, or against its coin's trade (both named and never sent). Sizes and the minimum come from the engine's
 *    own prepareLeg, so the preview is the order the engine sends.
 *  - blendHistory: the blend's past performance from real candles, losses included: the weighted, direction-adjusted
 *    move of every market from one common start, the worst dip on the way, and what the amount at the chosen pace would
 *    have made (a market whose move reached its isolated end point counts as its whole margin lost).
 *  - blendGroups / blendAgainst / blendSummary: open blends, legs against a coin's trade, the one result line.
 */

export const BLEND_SLIPPAGE_BPS = DEFAULT_SLIPPAGE_BPS;

/** What the page knows of a market (lib/hyperliquid Market has every field). */
export type BlendMarket = { name: string; index: number; dex: string; szDecimals: number; maxLeverage: number; markPx: number };

export const engineMarket = (market: BlendMarket): EngineMarket => ({
  coin: market.name, asset: market.index, dex: market.dex, szDecimals: market.szDecimals, maxLeverage: market.maxLeverage, markPx: market.markPx,
});

/** A leg against its coin's trade or waiting orders, with the engine's line ("You're Up on BTC. Pick Up, or close it
 *  first."). Shares (phase 1): a coin another product or blend holds in the same direction is fine. */
export type CoinBusy = { coin: string; message: string };

/**
 * The blend's legs that go against their coin's trade (or its waiting opening orders): only these are held back. Another
 * mode, a trade made elsewhere or an open blend on the coin in the SAME direction is fine: the new blend adds its own
 * share (its own group).
 */
export function blendAgainst(legs: ReadonlyArray<{ coin: string; side: BlendSide }>, positions: readonly AccountPositionLike[], orders?: readonly OrderLike[] | null): CoinBusy[] {
  return legsAgainst(legs, positions, orders);
}

export type LegStatus = 'go' | 'below-minimum' | 'wrong-side' | 'not-listed';
export type LegPreview = BlendLeg & {
  status: LegStatus;
  marginUsd: number;
  leverage: number;
  /** Position size in USD after the engine's rounding (0 when the leg doesn't go). */
  notionalUsd: number;
  /** 'wrong-side': the engine's line for it. */
  message?: string;
  /** Held down to its coin's leverage (Baskets `caps`): below what the pace asks for. */
  joinsAt?: number;
};

export type BlendProblem =
  | { kind: 'empty' }
  | { kind: 'weights'; total: number }
  | { kind: 'amount' }
  /** No leg clears the $10 minimum: from `minUsd` every free leg does. */
  | { kind: 'below-minimum'; minUsd: number }
  /** Every listed leg goes against its coin's trade. */
  | { kind: 'none-free' };

export type BlendBuild =
  | { ok: true; plan: OrderPlan; legs: LegPreview[]; going: number; goingUsd: number; minAllUsd: number }
  | { ok: false; problem: BlendProblem; legs: LegPreview[]; minAllUsd: number };

export type BlendPlanInput = {
  legs: readonly BlendLeg[];
  amountUsd: number;
  pace: PaceId;
  markets: ReadonlyMap<string, BlendMarket>;
  groupId: string;
  minOrderUsd: number;
  busy?: readonly CoinBusy[];
  /** Baskets (phase 3, lib/markets/baskets.ts): held coins' leverage (one per coin on Hyperliquid). A leg on a held coin
   *  never goes above it (it joins at the coin's). Absent (the Blend page): today's plan. */
  caps?: ReadonlyMap<string, number> | null;
};

/** The pace's leverage for a market, capped at its held coin's (Baskets); `paceLeverage` when there is no cap. */
function cappedPace(pace: PaceId, market: Pick<BlendMarket, 'name' | 'maxLeverage'>, caps?: ReadonlyMap<string, number> | null) {
  const cap = caps?.get(market.name);
  return cap != null && cap >= 1 ? paceLeverage(pace, Math.min(market.maxLeverage, Math.max(1, Math.round(cap)))) : paceLeverage(pace, market.maxLeverage);
}

const ceilDollars = (value: number) => Math.ceil(value - 1e-6);

/** The smallest amount at which every listed leg clears the minimum at its weight and leverage (whole dollars). */
export function blendMinAmount(legs: readonly BlendLeg[], markets: ReadonlyMap<string, BlendMarket>, pace: PaceId, caps?: ReadonlyMap<string, number> | null): number {
  let most = 0;
  for (const leg of legs) {
    const market = markets.get(leg.coin);
    if (!market || !(market.markPx > 0) || !(leg.weight > 0)) continue;
    const stake = legMinStake({ name: market.name, markPx: market.markPx, maxLeverage: market.maxLeverage, szDecimals: market.szDecimals }, cappedPace(pace, market, caps));
    most = Math.max(most, ceilDollars((stake * 100) / leg.weight));
  }
  return most;
}

/** The blend's plan and each leg's preview (see the top of this file). The plan carries ONLY the legs that go: a leg
 *  named under the minimum or against its coin's trade before the button is never sent (a fresher price or a stale read could
 *  otherwise let the engine open it, past the "Most you can lose" and the balance check). The engine may still skip a
 *  sent leg; it never adds one, so `goingUsd` is the most the trade can put in. */
export function buildBlendPlan(input: BlendPlanInput): BlendBuild {
  const amount = Number.isFinite(input.amountUsd) ? Math.max(0, input.amountUsd) : 0;
  const margins = splitMargin(amount, input.legs.map((leg) => leg.weight));
  const minAllUsd = blendMinAmount(input.legs, input.markets, input.pace, input.caps);
  const legs: LegPreview[] = input.legs.map((leg, i) => {
    const market = input.markets.get(leg.coin);
    const marginUsd = margins[i] ?? 0;
    if (!market || !(market.markPx > 0)) return { ...leg, status: 'not-listed', marginUsd, leverage: 1, notionalUsd: 0 };
    const leverage = cappedPace(input.pace, market, input.caps);
    const joins = leverage < paceLeverage(input.pace, market.maxLeverage) ? { joinsAt: leverage } : {};
    const busy = input.busy?.find((entry) => entry.coin === leg.coin);
    if (busy) return { ...leg, status: 'wrong-side', marginUsd, leverage, notionalUsd: 0, message: busy.message };
    if (!(marginUsd > 0)) return { ...leg, status: 'below-minimum', marginUsd, leverage, notionalUsd: 0 };
    const prepared = prepareLeg(
      { coin: leg.coin, side: leg.side, marginUsd, leverage, order: { type: 'market', slippageBps: BLEND_SLIPPAGE_BPS } },
      engineMarket(market),
      { minOrderUsd: input.minOrderUsd },
    );
    return prepared.ok
      ? { ...leg, status: 'go', marginUsd, leverage, notionalUsd: prepared.notionalUsd, ...joins }
      : { ...leg, status: 'below-minimum', marginUsd, leverage, notionalUsd: 0 };
  });

  if (!input.legs.length) return { ok: false, problem: { kind: 'empty' }, legs, minAllUsd };
  const total = input.legs.reduce((sum, leg) => sum + leg.weight, 0);
  if (total !== 100) return { ok: false, problem: { kind: 'weights', total }, legs, minAllUsd };
  if (!(amount > 0)) return { ok: false, problem: { kind: 'amount' }, legs, minAllUsd };
  const going = legs.filter((leg) => leg.status === 'go');
  if (!going.length) {
    const free = legs.some((leg) => leg.status === 'below-minimum');
    return { ok: false, problem: free ? { kind: 'below-minimum', minUsd: minAllUsd } : { kind: 'none-free' }, legs, minAllUsd };
  }
  const plan: OrderPlan = {
    mode: 'blend',
    groupId: input.groupId,
    legs: going.map((leg) => ({
      coin: leg.coin, side: leg.side, marginUsd: leg.marginUsd, leverage: leg.leverage, order: { type: 'market' as const, slippageBps: BLEND_SLIPPAGE_BPS },
    })),
  };
  const goingUsd = Math.round(going.reduce((sum, leg) => sum + leg.marginUsd, 0) * 100) / 100;
  return { ok: true, plan, legs, going: going.length, goingUsd, minAllUsd };
}

/* ---------- Past performance (real candles, losses included) ---------- */

export type BlendRangeId = '1M' | '3M' | '1Y' | 'All';
/** `from`: null = the last `days`; a date = from then (Hyperliquid answers from each market's first candle). */
export const BLEND_RANGES: ReadonlyArray<{ id: BlendRangeId; label: string; interval: '4h' | '1d'; days: number | null }> = [
  { id: '1M', label: '1M', interval: '4h', days: 30 },
  { id: '3M', label: '3M', interval: '1d', days: 90 },
  { id: '1Y', label: '1Y', interval: '1d', days: 365 },
  { id: 'All', label: 'All', interval: '1d', days: null },
];
/** "All" asks from here; daily candles since then stay well under Hyperliquid's 5,000-candle answer. */
export const BLEND_ALL_FROM = Date.UTC(2022, 0, 1);
export const rangeStart = (range: BlendRangeId, now: number) => {
  const spec = BLEND_RANGES.find((entry) => entry.id === range) ?? BLEND_RANGES[3];
  return spec.days === null ? BLEND_ALL_FROM : now - spec.days * 86_400_000;
};

export type HistoryLeg = {
  coin: string;
  side: BlendSide;
  weight: number;
  candles: readonly Candle[];
  /** For the dollar result at the pace (optional). */
  leverage?: number;
  maxLeverage?: number;
};

export type BlendHistory = {
  /** The blend's move from the start, % (1×, before fees and funding). */
  points: Array<{ t: number; v: number }>;
  start: number;
  end: number;
  returnPct: number;
  /** Deepest fall from an earlier high, % (0 or below). */
  worstDipPct: number;
  /** Each market's own move in the blend's direction, and its share of the blend's move. */
  legs: Array<{ coin: string; side: BlendSide; weight: number; movePct: number; sharePct: number; ended: boolean }>;
  /** The coin whose history starts last (it sets the common start), when it isn't every coin's. */
  latestStart: string | null;
  /** Markets without enough history: left out, the others' weights scaled up to 100. */
  missing: string[];
  /** The amount at each market's leverage over the same days: each market's result, with a market whose move reached its
   *  isolated end point counted as its whole margin lost. Null without an amount, leverages, or with a market missing. */
  atPace: { pnlUsd: number; pct: number; ended: string[] } | null;
};

/**
 * The blend's past from real candles. Every market starts at the first time all of them have a price; a market with no
 * candle at some time keeps its last close. Weights are held from the start (each market is its own isolated trade, as
 * the order does: nothing is rebalanced).
 */
export function blendHistory(input: readonly HistoryLeg[], options: { amountUsd?: number } = {}): BlendHistory | null {
  const usable = input.filter((leg) => leg.weight > 0 && leg.candles.filter((c) => c.c > 0).length > 1);
  const missing = input.filter((leg) => !usable.includes(leg)).map((leg) => leg.coin);
  if (!usable.length) return null;
  const weightSum = usable.reduce((sum, leg) => sum + leg.weight, 0);
  const series = usable.map((leg) => ({ ...leg, candles: [...leg.candles].filter((c) => c.c > 0).sort((a, b) => a.t - b.t) }));
  const firsts = series.map((leg) => leg.candles[0].t);
  const start = Math.max(...firsts);
  const times = [...new Set(series.flatMap((leg) => leg.candles.map((c) => c.t)))].filter((t) => t >= start).sort((a, b) => a - b);
  if (times.length < 2) return null;
  const latestStart = new Set(firsts).size > 1 ? series[firsts.indexOf(start)].coin : null;

  const amount = options.amountUsd && options.amountUsd > 0 ? options.amountUsd : 0;
  const perLeg = series.map((leg) => {
    const dir = leg.side === 'up' ? 1 : -1;
    const base = leg.candles.filter((c) => c.t <= start).at(-1)!.c;
    const byTime = new Map(leg.candles.map((c) => [c.t, c]));
    let last = base;
    // The isolated end point at this leverage (sizing.outMove), checked on every later candle's low (Up) or high (Down).
    const out = leg.leverage && leg.maxLeverage ? outMove(base, leg.leverage, leg.maxLeverage, leg.side === 'up') : null;
    let ended = false;
    const moves = times.map((t) => {
      const candle = byTime.get(t);
      if (candle) {
        last = candle.c;
        if (out !== null && t > start && !ended) {
          const worst = leg.side === 'up' ? candle.l : candle.h;
          if (worst > 0 && dir * (worst / base - 1) <= -out) ended = true;
        }
      }
      return dir * (last / base - 1) * 100;
    });
    return { leg, moves, ended };
  });

  const points = times.map((t, i) => ({ t, v: perLeg.reduce((sum, item) => sum + (item.leg.weight / weightSum) * item.moves[i], 0) }));
  let peak = 1;
  let worst = 0;
  for (const point of points) {
    const value = 1 + point.v / 100;
    peak = Math.max(peak, value);
    worst = Math.min(worst, (value / peak - 1) * 100);
  }
  const returnPct = points[points.length - 1].v;

  let atPace: BlendHistory['atPace'] = null;
  if (amount && !missing.length && perLeg.every((item) => item.leg.leverage && item.leg.maxLeverage)) {
    let pnl = 0;
    for (const item of perLeg) {
      const margin = (amount * item.leg.weight) / weightSum;
      pnl += item.ended ? -margin : margin * (item.leg.leverage ?? 1) * (item.moves[item.moves.length - 1] / 100);
    }
    atPace = { pnlUsd: pnl, pct: (pnl / amount) * 100, ended: perLeg.filter((item) => item.ended).map((item) => item.leg.coin) };
  }

  return {
    points,
    start: times[0],
    end: times[times.length - 1],
    returnPct,
    worstDipPct: worst,
    legs: perLeg.map((item) => {
      const movePct = item.moves[item.moves.length - 1];
      return { coin: item.leg.coin, side: item.leg.side, weight: item.leg.weight, movePct, sharePct: (item.leg.weight / weightSum) * movePct, ended: item.ended };
    }),
    latestStart,
    missing,
    atPace,
  };
}

/* ---------- Open blends ---------- */

export const BLEND_SOLO = 'solo-';
export const isSoloBlend = (groupId: string) => groupId.startsWith(BLEND_SOLO);

/** Open blends from the position table (mode 'blend'), one per group, newest first. Rows without a group stand alone
 *  and can't be closed as a group. */
export function blendGroups(positions: readonly ModePosition[] | undefined): Array<{ groupId: string; coins: string[]; openedAt: number }> {
  const groups = new Map<string, { groupId: string; coins: string[]; openedAt: number }>();
  for (const row of positions ?? []) {
    if (row.mode !== 'blend') continue;
    const id = row.groupId ? normalizeGroupId(row.groupId) : `${BLEND_SOLO}${row.coin}`;
    const group = groups.get(id) ?? { groupId: id, coins: [], openedAt: row.openedAt };
    if (!group.coins.includes(row.coin)) group.coins.push(row.coin);
    group.openedAt = Math.min(group.openedAt || row.openedAt, row.openedAt || group.openedAt);
    groups.set(id, group);
  }
  return [...groups.values()].sort((a, b) => b.openedAt - a.openedAt);
}

/* ---------- The result line ---------- */

const TESTNET = ' · testnet';

/**
 * One short line after a trade or a close: the shared rule (rivals.ts resultSummary), except that legs the engine skipped
 * under the $10 minimum are named: "4 filled · SOL, DOGE under $10: skipped".
 */
export function blendSummary(result: PlanResult): { tone: 'up' | 'down' | 'warn' | 'none'; text: string; alert: boolean } {
  const below = result.legs.filter((leg) => leg.status === 'skipped' && leg.reason === 'below-minimum').map((leg) => tickerOf(leg.coin));
  if (!below.length) return resultSummary(result);
  const test = result.network === 'testnet' ? TESTNET : '';
  const line = `${below.join(', ')} under $10: skipped`;
  const rest: PlanResult = { ...result, legs: result.legs.filter((leg) => !(leg.status === 'skipped' && leg.reason === 'below-minimum')) };
  if (!rest.legs.length && !rest.warnings?.length && !rest.unbalanced?.length) return { tone: 'down', text: `${line}${test}`, alert: true };
  const base = resultSummary(rest, '');
  const text = base.text.endsWith(TESTNET) ? base.text.slice(0, -TESTNET.length) : base.text;
  return { tone: base.tone === 'up' || base.tone === 'none' ? 'warn' : base.tone, text: `${text ? `${text} · ` : ''}${line}${test}`, alert: base.alert };
}

/* ---------- Names of traded blends (this browser) ---------- */

export type BlendTrade = { groupId: string; name: string; address: string; network: 'mainnet' | 'testnet'; at: number };
export const BLEND_TRADES_KEPT = 50;

/** Stored trade names, malformed entries dropped, for this address and network when a scope is given. */
export function parseBlendTrades(raw: unknown, scope?: { address: string | null; network: string }): BlendTrade[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const e = entry as Record<string, unknown>;
    if (typeof e.groupId !== 'string' || !e.groupId || typeof e.name !== 'string' || !e.name || e.name.length > 64) return [];
    if (typeof e.address !== 'string' || (e.network !== 'mainnet' && e.network !== 'testnet') || typeof e.at !== 'number' || !Number.isFinite(e.at)) return [];
    if (scope && (!scope.address || e.address.toLowerCase() !== scope.address.toLowerCase() || e.network !== scope.network)) return [];
    return [{ groupId: normalizeGroupId(e.groupId), name: e.name, address: e.address, network: e.network, at: e.at }];
  });
}

/** Where this browser keeps its blend trade names (localStorage), newest first. */
export const BLEND_TRADES_KEY = `${BRAND.storagePrefix}blend-trades`;

/** Every stored blend trade name in this browser (malformed entries dropped); none outside a browser. */
export function readStoredBlendTrades(scope?: { address: string | null; network: string }): BlendTrade[] {
  try { return parseBlendTrades(JSON.parse(localStorage.getItem(BLEND_TRADES_KEY) || '[]'), scope); } catch { return []; }
}
