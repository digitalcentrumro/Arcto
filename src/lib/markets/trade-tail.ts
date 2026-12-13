import { TAIL_DEFAULT_LEVERAGE, TAIL_MAX_LEVERAGE, type TailKind, type TailPlan, type TailSide } from '../social/tail';
import { bucketById } from '../perps-app/buckets';
import { PACES, type PaceId } from '../perps-app/sizing';
import { RIVALS_PRESETS, pairCoins, type Back } from './modes/rivals';
import type { ThemeKind, TicketWhat } from './trade-screen';
import type { BasketTab } from './baskets-path';

/**
 * Trade v2: tail links on the Trade ticket (and /baskets). PURE. tests/trade-tail.test.ts covers it.
 *
 * /trade?tail=<token> (or /baskets?…&tail=) → GET /api/social/tail/<token> → `tailPrefill` turns the viewer's plan into
 * the ticket's starting state: the same coins and sides, leverage ≤ the plan's (TAIL_MAX_LEVERAGE) and ≤ each coin's
 * max. Amounts are never copied: the viewer's own amount sizes it. After a successful open the page POSTs
 * { action: 'tailed' } to the same URL once.
 *
 *  - trade / result (one coin)          → Coin, Now: the coin, its side, its leverage.
 *  - basket with a ready pack            → Baskets · Ready-made: that pack, the legs' side.
 *  - basket of two coins, opposite sides that is an A vs B matchup → Trade · A vs B: that matchup, backing the Up coin.
 *  - any other basket                    → Baskets · Build your own (Blend): its coins, sides, weights in 5% steps.
 * Round 3: themes live on Baskets and A vs B on Trade; a link opened on the other page moves there (`prefillPlace`).
 */

export type TailSharer = { name: string; avatar?: string | null; path?: string | null };
/** GET /api/social/tail/:token (src/server/social-tail.ts TailView, the fields the page reads). */
export type TailViewLike = {
  tail: { kind: TailKind; legs: Array<{ coin: string; side: TailSide; entry?: number | null; leverage?: number | null; weight: number }>; pct?: number | null; pack?: string | null; sharer?: TailSharer | null };
  plan: Pick<TailPlan, 'kind' | 'legs' | 'tailed'>;
};

export type TailPrefill =
  | { what: 'coin'; coin: string; isLong: boolean; leverage: number }
  | { what: 'theme'; theme: 'ready'; pack: string; isLong: boolean; leverage: number }
  | { what: 'theme'; theme: 'build'; legs: Array<{ coin: string; side: TailSide; weight: number }>; leverage: number }
  | { what: 'versus'; matchupId: string; back: Back; leverage: number };

/** Where the prefill opens: Trade (a coin, or A vs B) or a Baskets tab (a theme: ready-made or your own). */
export type PrefillPlace = { page: 'trade'; what: TicketWhat } | { page: 'baskets'; tab: BasketTab; theme: ThemeKind };
export function prefillPlace(prefill: TailPrefill): PrefillPlace {
  return prefill.what === 'theme' ? { page: 'baskets', tab: prefill.theme, theme: prefill.theme } : { page: 'trade', what: prefill.what };
}

/** The same tail link on the page that owns its product: `path` with the current params, `tab` / `what` set for it. */
export function prefillHref(place: PrefillPlace, search: string): string {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  for (const name of ['what', 'theme', 'tab', 'when', 'mode', 'at']) params.delete(name);
  const rest = params.toString();
  if (place.page === 'baskets') return `/baskets?tab=${place.tab}${rest ? `&${rest}` : ''}`;
  return `/trade${place.what === 'versus' ? `?what=versus${rest ? `&${rest}` : ''}` : rest ? `?${rest}` : ''}`;
}

/** The plan's leverage for a coin: whole, 1× … TAIL_MAX_LEVERAGE, never above the coin's own max when known. */
export function tailLeverage(planLeverage: number | null | undefined, coinMax?: number | null): number {
  const wanted = Math.max(1, Math.min(TAIL_MAX_LEVERAGE, Math.round(Number(planLeverage) || TAIL_DEFAULT_LEVERAGE)));
  const cap = coinMax != null && Number.isFinite(coinMax) && coinMax >= 1 ? Math.floor(coinMax) : null;
  return cap ? Math.min(wanted, cap) : wanted;
}

/** The highest preset pace at or under a leverage (Easy when even that is above it). */
export function paceAtOrBelow(leverage: number): PaceId {
  let pick: PaceId = PACES[0].id;
  for (const pace of PACES) if (pace.leverage <= leverage) pick = pace.id;
  return pick;
}

/** Weights (any positive numbers) → whole percents in 5% steps adding up to 100, each at least 5 (largest remainder). */
export function blendWeights(weights: readonly number[], step = 5): number[] {
  const n = weights.length;
  if (!n) return [];
  const units = Math.round(100 / step);
  if (n > units) return weights.map(() => 0);
  const clean = weights.map((w) => (Number.isFinite(w) && w > 0 ? w : 0));
  const sum = clean.reduce((s, w) => s + w, 0);
  const shares = clean.map((w) => (sum > 0 ? w / sum : 1 / n) * units);
  // Every leg keeps at least one step; the rest by largest remainder.
  const base = shares.map((s) => Math.max(1, Math.floor(s)));
  let left = units - base.reduce((s, u) => s + u, 0);
  const order = shares.map((s, i) => ({ i, r: s - Math.floor(s) })).sort((a, b) => b.r - a.r || a.i - b.i);
  for (let k = 0; left > 0; k = (k + 1) % n, left--) base[order[k].i] += 1;
  // Over by the minimums: take from the largest legs that can give.
  while (left < 0) {
    const big = base.reduce((best, u, i) => (u > base[best] ? i : best), 0);
    if (base[big] <= 1) break;
    base[big] -= 1;
    left += 1;
  }
  return base.map((u) => u * step);
}

/** The A vs B matchup for two coins (Up, Down), or null. */
export function matchupFor(up: string, down: string): { matchupId: string; back: Back } | null {
  for (const matchup of RIVALS_PRESETS) {
    if (matchup.later) continue;
    for (const back of ['a', 'b'] as const) {
      const coins = pairCoins(matchup, back);
      if (coins && coins.up === up && coins.down === down) return { matchupId: matchup.id, back };
    }
  }
  return null;
}

/**
 * The ticket's starting state for a tail link. `maxLeverageOf(coin)`: the coin's max when the market list is in (else
 * null: TAIL_MAX_LEVERAGE alone). Null when the plan has no usable leg.
 */
export function tailPrefill(view: TailViewLike, maxLeverageOf: (coin: string) => number | null | undefined = () => null): TailPrefill | null {
  const legs = Array.isArray(view?.plan?.legs) ? view.plan.legs.filter((leg) => leg && typeof leg.coin === 'string' && (leg.side === 'up' || leg.side === 'down')) : [];
  if (!legs.length) return null;
  const kind = view.plan.kind ?? view.tail?.kind;
  if (kind !== 'basket' || legs.length === 1) {
    const leg = legs[0];
    return { what: 'coin', coin: leg.coin, isLong: leg.side === 'up', leverage: tailLeverage(leg.leverage, maxLeverageOf(leg.coin)) };
  }
  // A basket: one leverage for all of it, held to its most limited coin.
  const leverage = Math.min(...legs.map((leg) => tailLeverage(leg.leverage, maxLeverageOf(leg.coin))));
  const pack = view.tail?.pack ? bucketById(view.tail.pack) : undefined;
  if (pack) {
    const ups = legs.filter((leg) => leg.side === 'up').length;
    return { what: 'theme', theme: 'ready', pack: pack.id, isLong: ups * 2 >= legs.length, leverage };
  }
  if (legs.length === 2 && legs[0].side !== legs[1].side) {
    const up = legs.find((leg) => leg.side === 'up')!.coin;
    const down = legs.find((leg) => leg.side === 'down')!.coin;
    const pair = matchupFor(up, down);
    if (pair) return { what: 'versus', ...pair, leverage };
  }
  const weights = blendWeights(legs.map((leg) => leg.weight));
  return { what: 'theme', theme: 'build', legs: legs.map((leg, i) => ({ coin: leg.coin, side: leg.side, weight: weights[i] })).filter((leg) => leg.weight > 0), leverage };
}

/** The one line over the ticket: "Tailing @name", or "Tailing a shared trade" when the sharer isn't public. */
export function tailLine(view: Pick<TailViewLike, 'tail'> | null): string {
  const name = view?.tail?.sharer?.name;
  return typeof name === 'string' && name.trim() ? `Tailing @${name.trim().replace(/^@+/, '')}` : 'Tailing a shared trade';
}

export const TAIL_EXPIRED = 'This link expired';
export const TAIL_INVALID = 'This link isn’t valid';

/** The tail fetch's state from its HTTP answer: 410 → expired, 404 → invalid, other failures → unavailable. */
export function tailStateOf(status: number): 'ready' | 'expired' | 'invalid' | 'error' {
  if (status >= 200 && status < 300) return 'ready';
  if (status === 410) return 'expired';
  if (status === 404 || status === 400) return 'invalid';
  return 'error';
}

/** True when an open matches the tailed plan (the same coin, or any coin of the basket), so it counts as tailed. */
export function opensTail(prefill: TailPrefill | null, coins: readonly string[]): boolean {
  if (!prefill || !coins.length) return false;
  if (prefill.what === 'coin') return coins.includes(prefill.coin);
  if (prefill.what === 'theme' && prefill.theme === 'ready') return Boolean(bucketById(prefill.pack)?.coins.some((coin) => coins.includes(coin)));
  if (prefill.what === 'theme') return prefill.legs.some((leg) => coins.includes(leg.coin));
  const matchup = RIVALS_PRESETS.find((m) => m.id === prefill.matchupId);
  const pair = matchup ? pairCoins(matchup, prefill.back) : null;
  return Boolean(pair && (coins.includes(pair.up) || coins.includes(pair.down)));
}
