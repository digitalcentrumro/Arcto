import type { ModePosition, OrderPlan, PlanLeg, PlanResult } from '../engine/types';
import { normalizeGroupId } from '../engine/tags';
import { DEFAULT_SLIPPAGE_BPS } from '../engine/plan';

/**
 * Rivals (Markets plan §4.1, P1a): back one side of a matchup. PURE: plan builder and maths only, no React, no network.
 *
 * One call = two isolated legs on opposite sides, half the amount each: Up on the side you back, Down on the other.
 * The legs share a groupId and open together (linkedClose); closes are plain reduce-only legs. There is no per-leg
 * TP/SL (it would act on each leg alone): the pair's goal/floor rides on the plan and is watched by the open page in P1a ("closes at your goal while
 * this page is open"), by the worker from P3. Most you can lose is the amount put in (both legs isolated).
 */

export type Candle = { t: number; o: number; h: number; l: number; c: number };

export type MatchupSide = { kind: 'coin'; coin: string } | { kind: 'pack'; pack: string };
export type Matchup = {
  id: string;
  a: MatchupSide;
  b: MatchupSide;
  /** Not tradable yet (pack vs pack comes later); kept here so the list has one shape. */
  later?: boolean;
};
export type Back = 'a' | 'b';

const coin = (name: string): MatchupSide => ({ kind: 'coin', coin: name });
const pack = (name: string): MatchupSide => ({ kind: 'pack', pack: name });

/** Ready-made matchups, in list order. Pack vs pack is listed as `later` and never offered on the ticket. */
export const RIVALS_PRESETS: readonly Matchup[] = [
  { id: 'btc-eth', a: coin('BTC'), b: coin('ETH') },
  { id: 'sol-eth', a: coin('SOL'), b: coin('ETH') },
  { id: 'gold-btc', a: coin('xyz:GOLD'), b: coin('BTC') },
  { id: 'hype-sol', a: coin('HYPE'), b: coin('SOL') },
  { id: 'ai-memes', a: pack('ai'), b: pack('memes'), later: true },
];

/** Plain names for the preset coins; anything else shows its ticker. */
const NAMES: Record<string, string> = { BTC: 'Bitcoin', ETH: 'Ethereum', SOL: 'Solana', HYPE: 'Hype', GOLD: 'Gold' };
export const tickerOf = (name: string) => name.replace(/^[a-z0-9]+:/i, '');
export const coinName = (name: string) => NAMES[tickerOf(name)] ?? tickerOf(name);
export const sideCoin = (side: MatchupSide): string | null => (side.kind === 'coin' ? side.coin : null);
export const sideName = (side: MatchupSide) => (side.kind === 'coin' ? coinName(side.coin) : side.pack.toUpperCase());

/** Matchups the ticket can trade now: no packs yet, and both coins listed (`listed` = known markets). */
export function tradableMatchups(listed: ReadonlySet<string>, presets: readonly Matchup[] = RIVALS_PRESETS): Matchup[] {
  return presets.filter((m) => !m.later && m.a.kind === 'coin' && m.b.kind === 'coin' && listed.has(m.a.coin) && listed.has(m.b.coin));
}

/** The backed and the other side's coin (null when a side is a pack). */
export function pairCoins(matchup: Matchup, back: Back): { up: string; down: string } | null {
  const up = sideCoin(back === 'a' ? matchup.a : matchup.b);
  const down = sideCoin(back === 'a' ? matchup.b : matchup.a);
  return up && down ? { up, down } : null;
}

const ceilCents = (value: number) => Math.ceil(value * 100 - 1e-6) / 100;
const floorCents = (value: number) => Math.floor(value * 100 + 1e-6) / 100;

/** A coin's price and size step, when known (the engine rounds sizes DOWN to 10^-szDecimals). */
export type LegMarket = { price: number; szDecimals: number };

/** Dollars one size step is worth (price × 10^-szDecimals); $1 when the market is unknown. */
export const sizeStepUsd = (market?: LegMarket | null) =>
  market && market.price > 0 && Number.isFinite(market.szDecimals) ? market.price * 10 ** -market.szDecimals : 1;

/**
 * The Down (sell) leg is checked at its slippage-bounded price, under the mark (engine plan.ts: Hyperliquid checks the
 * minimum at the order's own price, min(mark, mark × (1 − slippage))).
 */
export const SELL_PRICE_FACTOR = 1 - DEFAULT_SLIPPAGE_BPS / 10_000;
/** Room for the price moving between the preview and the send. */
const DRIFT_BUFFER = 1.01;

/**
 * Smallest amount for a pair at this leverage: each leg's position must clear the per-leg minimum after the engine
 * rounds its size down (one size step of the coarser coin: price × 10^-szDecimals; $1 when the markets are not known),
 * at the sell leg's slippage-bounded price, plus ~1% for drift. Either coin can be the sell (sides swap), so the
 * minimum does not jump when the sides are swapped. $10 minimum at 5×, steps under $1 → $2.25 a leg → $4.50.
 */
export function minRivalsAmount(leverage: number, minOrderUsd: number, markets: ReadonlyArray<LegMarket | null | undefined> = []): number {
  const lev = Math.max(1, leverage);
  const room = markets.length ? Math.max(...markets.map(sizeStepUsd)) : 1;
  return ceilCents(((minOrderUsd + room) / SELL_PRICE_FACTOR) * DRIFT_BUFFER / lev) * 2;
}

/** Coins of one leg after the engine's rounding: floor(margin × leverage ÷ price) to the size step. */
export function legSize(marginUsd: number, leverage: number, market: LegMarket): number {
  const factor = 10 ** market.szDecimals;
  return Math.floor(((marginUsd * leverage) / market.price) * factor + 1e-6) / factor;
}

/** The highest leverage both coins allow (a pair trades at one pace). */
export const pairMaxLeverage = (maxA: number, maxB: number) => Math.max(1, Math.floor(Math.min(maxA || 1, maxB || 1)));

export type RivalsInput = {
  matchup: Matchup;
  back: Back;
  amountUsd: number;
  leverage: number;
  /** Close the pair when its profit reaches this many dollars. */
  goalUsd?: number | null;
  /** Close the pair when its loss reaches this many dollars (a positive number). */
  floorUsd?: number | null;
  minOrderUsd: number;
  /** Shared by both legs and every cloid of the pair: the engine's newGroupId() (engine/tags.ts). */
  groupId: string;
  /** Prices and size steps of the backed (up) and other (down) coin: the minimum then follows the real rounding. */
  markets?: { up?: LegMarket | null; down?: LegMarket | null };
};

export type RivalsProblem =
  | { kind: 'later' }
  | { kind: 'same-coin' }
  | { kind: 'amount' }
  | { kind: 'below-minimum'; minUsd: number }
  | { kind: 'goal' }
  | { kind: 'floor' };

export type RivalsBuild =
  | { ok: true; plan: OrderPlan; legUsd: number; notionalPerLeg: number; maxLossUsd: number; up: string; down: string }
  | { ok: false; problem: RivalsProblem };

/** The order plan for one call. Both legs: isolated, market-style, half the amount each, one groupId, linked close. */
export function buildRivalsPlan(input: RivalsInput): RivalsBuild {
  const coins = pairCoins(input.matchup, input.back);
  if (input.matchup.later || !coins) return { ok: false, problem: { kind: 'later' } };
  if (coins.up === coins.down) return { ok: false, problem: { kind: 'same-coin' } };
  const amount = Number(input.amountUsd);
  if (!(amount > 0) || !Number.isFinite(amount)) return { ok: false, problem: { kind: 'amount' } };
  const leverage = Math.max(1, Math.floor(input.leverage || 1));
  const known = (m?: LegMarket | null): m is LegMarket => Boolean(m && m.price > 0);
  const legMarkets = [input.markets?.up, input.markets?.down].filter(known);
  const minUsd = minRivalsAmount(leverage, input.minOrderUsd, legMarkets);
  // Half each, floored to the cent: never more than the amount.
  const legUsd = floorCents(amount / 2);
  // Up (buy) checked at the mark, Down (sell) at its slippage-bounded price, as the engine does.
  const checks: Array<[LegMarket | null | undefined, number]> = [[input.markets?.up, 1], [input.markets?.down, SELL_PRICE_FACTOR]];
  const roundedTooSmall = checks.some(([m, factor]) => known(m) && legSize(legUsd, leverage, m) * m.price * factor < input.minOrderUsd);
  if (amount + 1e-9 < minUsd || roundedTooSmall) return { ok: false, problem: { kind: 'below-minimum', minUsd } };
  const goal = input.goalUsd ?? null;
  const floor = input.floorUsd ?? null;
  if (goal !== null && !(goal > 0)) return { ok: false, problem: { kind: 'goal' } };
  // A floor at or past the whole amount would never act before the legs end on their own.
  if (floor !== null && !(floor > 0 && floor < amount)) return { ok: false, problem: { kind: 'floor' } };

  const leg = (coinName: string, side: 'up' | 'down'): PlanLeg => ({ coin: coinName, side, marginUsd: legUsd, leverage, order: { type: 'market' } });
  const plan: OrderPlan = {
    mode: 'rivals',
    groupId: input.groupId,
    legs: [leg(coins.up, 'up'), leg(coins.down, 'down')],
    linkedClose: true,
    ...(goal !== null ? { goalUsd: goal } : {}),
    ...(floor !== null ? { floorUsd: floor } : {}),
  };
  return { ok: true, plan, legUsd, notionalPerLeg: legUsd * leverage, maxLossUsd: legUsd * 2, up: coins.up, down: coins.down };
}

/** Slippage for goal/floor closes from the page watcher: wider than a hand-placed order, so the close goes through. */
export const WATCH_CLOSE_SLIPPAGE_BPS = 300;

/**
 * Closing a pair: both legs, reduce-only, market-style, the opposite side of each leg, sized to the PAIR's own share of
 * each coin (never the whole position: another product or pair may hold the same coin; the engine caps each leg at the
 * group's share anyway). Legs with no size are left out. Null when nothing is open.
 */
export function buildRivalsClosePlan(groupId: string, legs: ReadonlyArray<{ coin: string; size: number }>, options: { slippageBps?: number } = {}): OrderPlan | null {
  const open = legs.filter((leg) => Number.isFinite(leg.size) && leg.size !== 0);
  if (!open.length) return null;
  const order: PlanLeg['order'] = options.slippageBps ? { type: 'market', slippageBps: options.slippageBps } : { type: 'market' };
  // No linkedClose: a close is reduce-only, so a leg that closes alone is never undone (the other leg is retried).
  return {
    mode: 'rivals',
    groupId,
    legs: open.map((leg) => ({ coin: leg.coin, side: leg.size > 0 ? 'down' : 'up', size: Math.abs(leg.size), reduceOnly: true, order })),
  };
}

/** One leg asked to close: coins and, when known, the coin's size decimals (one size step = 10^-szDecimals). */
export type CloseRequest = { coin: string; size: number; szDecimals?: number };

/**
 * Every leg of a close FILLED for (almost) its full size: at least the requested size less one size step. Placed,
 * resting, skipped, failed, missing or short fills, or a "not done" engine warning = not closed (the watch stays and
 * the close is tried again).
 */
export function closeSucceeded(result: PlanResult | null | undefined, requested: readonly CloseRequest[]): boolean {
  if (!result || !requested.length || result.legs.length < requested.length || closeWarned(result)) return false;
  return requested.every((want, index) => {
    const got = result.legs.find((leg) => leg.leg === index) ?? result.legs.filter((leg) => leg.coin === want.coin)[0];
    if (!got || got.status !== 'filled') return false;
    const step = want.szDecimals != null && Number.isFinite(want.szDecimals) ? 10 ** -want.szDecimals : 0;
    return Number(got.size) >= Math.abs(want.size) - step - 1e-12;
  });
}

/** Engine warnings that mean a close is NOT done ("BTC unprotected: not fully closed", "2 resting order(s) not
 *  cancelled", "BTC not confirmed"): the goal/floor watch stays. */
const CLOSE_NOT_DONE = /not fully closed|not cancelled|not confirmed/i;
export const closeWarned = (result: PlanResult | null | undefined) => Boolean(result?.warnings?.some((warning) => CLOSE_NOT_DONE.test(warning)));

/** Hyperliquid's own wording for a reduce-only order with nothing (left) to reduce. */
const REDUCE_ONLY = /reduce.?only/i;
export const isReduceOnlyRefusal = (message: string | null | undefined) => REDUCE_ONLY.test(message ?? '');

/** engine/ownership.ts wrongSideMessage: "You’re Up on BTC. Pick Up, or close it first." */
const WRONG_SIDE_LINE = /^You[’']re (Up|Down) on [^.]{1,40}\. Pick (Up|Down), or close it first\.?$/;

/** The line shown instead of a long or raw error. */
export const GENERIC_ERROR = 'Didn’t go through';

/**
 * One short line for an order error (Hyperliquid's raw text or the engine's), never raw text over ~8 words. Shared by
 * every mode's result line (Rivals/Steps ResultLine via resultProblem, Debut/Cruise result-line.ts).
 */
export function friendlyError(message: string | null | undefined): string {
  const text = (message ?? '').trim();
  if (!text) return GENERIC_ERROR;
  const t = text.toLowerCase();
  if (/post.?only/.test(t) && /match/.test(t)) return 'Price moved. Try again';
  if (/could not (immediately )?match|\bioc\b/.test(t)) return 'No match near this price. Nothing traded';
  if (/insufficient (margin|funds|balance)|not enough (margin|money|funds)/.test(t)) return 'Not enough money';
  if (/minimum value|min(imum)? (order )?value|under the \$\d+ minimum|below the (\$\d+ )?minimum/.test(t)) return 'Below the $10 minimum';
  if (REDUCE_ONLY.test(t)) return 'Nothing to close';
  // The engine's wrong-side line ("You're Up on BTC. Pick Up, or close it first.") stays as it is.
  if (WRONG_SIDE_LINE.test(text)) return text.replace(/\.$/, '');
  // Short engine lines ("Cancel the open orders on BTC first.") stay; anything raw-looking does not.
  if (text.split(/\s+/).length <= 8 && !/[={}[\]]|0x[0-9a-f]/i.test(text)) return text.replace(/\.$/, '');
  return GENERIC_ERROR;
}

type Leg = PlanResult['legs'][number];
/** Why a leg was skipped, in a few words ("Not available where you are"). */
export function skipReason(leg: Extract<Leg, { status: 'skipped' }>): string {
  const name = coinName(leg.coin);
  switch (leg.reason) {
    // Shares: no coin is "in use" by another product any more; the server refused the reservation (try again).
    case 'in-use': return `${name} couldn’t be reserved. Try again`;
    case 'below-minimum': return 'Below the $10 minimum';
    case 'region': return 'Not available where you are';
    case 'not-listed': return `${name} not listed`;
    default: return `${name} skipped`;
  }
}

const legOk = (leg: Leg) => leg.status === 'filled' || leg.status === 'resting' || leg.status === 'placed';

/**
 * The one line to show when a result went wrong as a whole: "Couldn't undo: close BTC" for each leg a linked plan left
 * open (`unbalanced`); when NO leg went through, a skipped leg's reason first (it says why: "Not available where you are"; the
 * other leg's "Not sent: the other side can't open" says less), else the first error, in short words. Null otherwise:
 * a partly placed result shows its parts ("3 waiting · 1 refused"). Shared by Rivals and Steps (ticket-parts ResultLine).
 */
export function resultProblem(result: PlanResult | null | undefined): string | null {
  if (!result) return null;
  if (result.unbalanced?.length) return result.unbalanced.map((entry) => `Couldn’t undo: close ${tickerOf(entry.coin)}`).join(' · ');
  if (!result.legs.length || result.legs.some(legOk)) return null;
  const skipped = result.legs.find((leg): leg is Extract<Leg, { status: 'skipped' }> => leg.status === 'skipped');
  if (skipped) return skipReason(skipped);
  const failed = result.legs.find((leg): leg is Extract<Leg, { status: 'error' }> => leg.status === 'error');
  return failed ? friendlyError(failed.message) : null;
}

/**
 * The Rivals/Steps result line (ticket-parts ResultLine) as data: one short line and its tone. Order: a pair left
 * unbalanced ("Couldn't undo: close BTC"), then the engine's first warning ("BTC unprotected: stop not set"; warn tone
 * when something went through, else down), then a whole failure's reason (resultProblem), else the parts ("3 waiting ·
 * 1 refused", "2 filled · 4 cancelled"). `alert`: a problem or warning (role="alert"). Testnet results end in " · testnet".
 */
export function resultSummary(result: PlanResult, empty = 'Nothing placed'): { tone: 'up' | 'down' | 'warn' | 'none'; text: string; alert: boolean } {
  const test = result.network === 'testnet' ? ' · testnet' : '';
  const went = result.legs.some(legOk) || Boolean(result.cancelled);
  const warning = result.unbalanced?.length ? undefined : result.warnings?.find((line) => typeof line === 'string' && line.trim());
  if (warning) return { tone: went ? 'warn' : 'down', text: `${warning.trim().replace(/\.$/, '')}${test}`, alert: true };
  const problem = resultProblem(result);
  if (problem) return { tone: 'down', text: `${problem}${test}`, alert: true };
  const done = result.legs.filter((leg) => leg.status === 'filled' || leg.status === 'placed').length;
  const resting = result.legs.filter((leg) => leg.status === 'resting').length;
  const failed = result.legs.filter((leg) => leg.status === 'error').length;
  const parts: string[] = [];
  if (done) parts.push(`${done} filled`);
  if (resting) parts.push(`${resting} waiting`);
  if (result.cancelled) parts.push(`${result.cancelled} cancelled`);
  for (const leg of result.legs) if (leg.status === 'skipped') parts.push(skipReason(leg));
  if (failed) parts.push(`${failed} refused`);
  const bad = failed > 0 || result.legs.some((leg) => leg.status === 'skipped');
  const tone = bad ? (done || resting || result.cancelled ? 'warn' : 'down') : parts.length ? 'up' : 'none';
  return { tone, text: `${parts.join(' · ') || empty}${test}`, alert: false };
}

/**
 * A user's close went through: nothing left unbalanced, and every leg filled (any size: a reduce-only order fills the
 * position's ACTUAL size, which may be under a stale read) or was refused as reduce-only (nothing left to close).
 * engine closeGroup results (fresh positions) are judged the same way; an empty result means nothing was open. A "not
 * done" engine warning (not fully closed, orders not cancelled, not confirmed) = not closed.
 */
export function userCloseSucceeded(result: PlanResult | null | undefined): boolean {
  if (!result || result.unbalanced?.length || closeWarned(result)) return false;
  return result.legs.every((leg) => leg.status === 'filled' || (leg.status === 'error' && isReduceOnlyRefusal(leg.message)));
}

/** Retry wait after a failed watcher close: 5 s, 10 s, 20 s, 40 s, then 60 s; null after `maxAttempts` (stop trying). */
export function closeRetryDelayMs(attempt: number, maxAttempts = 6): number | null {
  if (attempt >= maxAttempts) return null;
  return Math.min(60_000, 5_000 * 2 ** Math.max(0, attempt - 1));
}

// ---------- Page watcher (P1a) ----------

export type Watch = {
  groupId: string;
  coins: string[];
  goalUsd: number | null;
  floorUsd: number | null;
  at: number;
  /** Whose pair and on which network: watches of another account or network are never acted on. */
  address: string;
  network: 'mainnet' | 'testnet';
  /** A goal/floor close has started: from then on the watcher closes whatever legs are left (also one alone). */
  closing?: 'goal' | 'floor';
};

const numOrNull = (value: unknown) => (value === null || value === undefined ? null : typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined);

/** Stored watches, checked one by one (malformed entries dropped), for this address and network only. */
export function parseWatches(raw: unknown, scope?: { address: string | null; network: string }): Watch[] {
  if (!Array.isArray(raw)) return [];
  const out: Watch[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const w = entry as Record<string, unknown>;
    const goal = numOrNull(w.goalUsd);
    const floor = numOrNull(w.floorUsd);
    const coins = Array.isArray(w.coins) && w.coins.length === 2 && w.coins.every((c) => typeof c === 'string' && c) ? (w.coins as string[]) : null;
    if (typeof w.groupId !== 'string' || !w.groupId || !coins || goal === undefined || floor === undefined || (goal === null && floor === null)) continue;
    if (typeof w.at !== 'number' || !Number.isFinite(w.at) || typeof w.address !== 'string' || (w.network !== 'mainnet' && w.network !== 'testnet')) continue;
    if (scope && (!scope.address || w.address.toLowerCase() !== scope.address.toLowerCase() || w.network !== scope.network)) continue;
    const closing = w.closing === 'goal' || w.closing === 'floor' ? w.closing : undefined;
    out.push({ groupId: w.groupId, coins, goalUsd: goal, floorUsd: floor, at: w.at, address: w.address, network: w.network, ...(closing ? { closing } : {}) });
  }
  return out;
}

export const sameGroup = (a: string, b: string) => normalizeGroupId(a) === normalizeGroupId(b);

/**
 * What the watcher sees of a pair: 'both' only when every coin of the pair is open, one Up and one Down (then `pnlUsd`
 * is the pair's); 'none' when no leg is open; 'partial' otherwise (with the legs still open). Only 'both' may START a
 * close: one side is never closed alone at the first trigger. Once a close has started, 'partial' legs are closed too.
 * `positions` = the PAIR's shares (its group's size and result per coin), never the coins' whole positions.
 */
export function watchLegs(coins: readonly string[], positions: ReadonlyArray<{ coin: string; size: number; pnlUsd: number }>):
  { state: 'both'; pnlUsd: number; legs: Array<{ coin: string; size: number }> } | { state: 'partial'; legs: Array<{ coin: string; size: number }> } | { state: 'none' } {
  const open = positions.filter((p) => coins.includes(p.coin) && Number.isFinite(p.size) && p.size !== 0);
  if (!open.length) return { state: 'none' };
  const legs = open.map((p) => ({ coin: p.coin, size: p.size }));
  const both = open.length === coins.length && open.some((p) => p.size > 0) && open.some((p) => p.size < 0);
  if (!both) return { state: 'partial', legs };
  return { state: 'both', pnlUsd: open.reduce((sum, p) => sum + p.pnlUsd, 0), legs };
}

/** Grace before a watch whose legs never showed up (or were closed elsewhere) is forgotten. */
export const WATCH_GRACE_MS = 60_000;

export type WatchStep =
  | { act: 'drop' }
  | { act: 'wait' }
  | { act: 'close'; why: 'goal' | 'floor'; legs: Array<{ coin: string; size: number }> };

/**
 * One watcher pass over a watch. `retryAt`: when the next close try is allowed (Infinity = retries ran out); a watch
 * with a retry pending or a stored `closing` flag is mid-close. Mid-close: close whatever legs are left ('both' or
 * 'partial'); otherwise only 'both' at the goal or floor starts a close. The watch is dropped only when no leg is open.
 */
export function watchStep(watch: Watch, positions: ReadonlyArray<{ coin: string; size: number; pnlUsd: number }>, options: { now: number; retryAt?: number }): WatchStep {
  const seen = watchLegs(watch.coins, positions);
  const midClose = Boolean(watch.closing) || options.retryAt !== undefined;
  if (seen.state === 'none') return midClose || options.now - watch.at > WATCH_GRACE_MS ? { act: 'drop' } : { act: 'wait' };
  if (options.retryAt !== undefined && options.now < options.retryAt) return { act: 'wait' };
  if (midClose) return { act: 'close', why: watch.closing ?? 'goal', legs: seen.legs };
  if (seen.state !== 'both') return { act: 'wait' };
  const verdict = watchVerdict(seen.pnlUsd, watch.goalUsd, watch.floorUsd);
  return verdict ? { act: 'close', why: verdict, legs: seen.legs } : { act: 'wait' };
}

/** The pair's goal or floor is reached (page watcher, P1a). `floorUsd` is a positive loss. */
export function watchVerdict(pnlUsd: number, goalUsd?: number | null, floorUsd?: number | null): 'goal' | 'floor' | null {
  if (!Number.isFinite(pnlUsd)) return null;
  if (goalUsd != null && goalUsd > 0 && pnlUsd >= goalUsd) return 'goal';
  if (floorUsd != null && floorUsd > 0 && pnlUsd <= -floorUsd) return 'floor';
  return null;
}

/** Profit or loss of the pair if the backed side beats the other by `gapPct` % (negative = falls behind). */
export function pairWhatIf(amountUsd: number, leverage: number, gapPct: number): number {
  return (amountUsd / 2) * Math.max(1, leverage) * (gapPct / 100);
}

// ---------- F7 ratio candles ----------

/**
 * Ratio candles A/B from two candle series, matched on their open time. Open and close are exact; a ratio's true
 * high/low inside a candle is not knowable from two series, so high/low are the body's (no invented wicks).
 */
export function ratioCandles(a: readonly Candle[], b: readonly Candle[]): Candle[] {
  const byTime = new Map(b.map((candle) => [candle.t, candle]));
  const out: Candle[] = [];
  for (const left of a) {
    const right = byTime.get(left.t);
    if (!right || !(left.o > 0 && left.c > 0 && right.o > 0 && right.c > 0)) continue;
    const o = left.o / right.o;
    const c = left.c / right.c;
    out.push({ t: left.t, o, c, h: Math.max(o, c), l: Math.min(o, c) });
  }
  return out.sort((x, y) => x.t - y.t);
}

/**
 * How far the backed side is ahead of the other since the first candle, in %: for A, (ratio / first − 1) × 100; for
 * B, (first / ratio − 1) × 100. Starts at the first candle's open.
 */
export function gapSeries(ratio: readonly Candle[], back: Back): Array<{ t: number; v: number }> {
  if (!ratio.length) return [];
  const base = ratio[0].o;
  const lead = (value: number) => (back === 'a' ? (value / base - 1) * 100 : (base / value - 1) * 100);
  return [{ t: ratio[0].t, v: 0 }, ...ratio.map((candle) => ({ t: candle.t, v: lead(candle.c) }))];
}

/** % change over a candle series (first open → last close); null with no data. */
export function seriesChange(candles: readonly Candle[]): number | null {
  if (!candles.length || !(candles[0].o > 0)) return null;
  return (candles[candles.length - 1].c / candles[0].o - 1) * 100;
}

// ---------- Pairs (phase 1 shares: each pair is its own group, sized from the fills) ----------

/** Prefix of the pair id given to a leg without a group (rivalsPairs): such a pair has no group to close by. */
export const SOLO_PREFIX = 'solo-';
export const isSoloPair = (groupId: string | null | undefined) => !groupId || groupId.startsWith(SOLO_PREFIX);

/** Open Rivals pairs from the position table, grouped by groupId (legs without a group are their own pair). */
export function rivalsPairs(positions: readonly ModePosition[] | undefined): Array<{ groupId: string; coins: string[]; openedAt: number }> {
  const groups = new Map<string, { groupId: string; coins: string[]; openedAt: number }>();
  for (const position of positions ?? []) {
    if (position.mode !== 'rivals') continue;
    const id = position.groupId || `${SOLO_PREFIX}${position.coin}`;
    const group = groups.get(id) ?? { groupId: id, coins: [], openedAt: position.openedAt };
    group.coins.push(position.coin);
    group.openedAt = Math.min(group.openedAt, position.openedAt);
    groups.set(id, group);
  }
  return [...groups.values()].sort((x, y) => y.openedAt - x.openedAt);
}
