import type { Market, Position } from '../hyperliquid';
import { selectDebutMarkets, type DebutInput } from './modes/debut';
import { PACES } from '../perps-app/sizing';

/**
 * Phase 2: one Trade screen (docs/phase2-trade-screen-design.md). PURE: the page's rules, no React, no network.
 * tests/trade-screen.test.ts covers it.
 *
 * Order paths (no new order code; the page only picks which existing path a ticket uses):
 *  - Now           → today's Calls path (components/perps-app/use-perps-data.ts openCall: claim + tag mode 'calls',
 *                    sized tagged target/stop). New listings too: Debut's markets are the same Hyperliquid dexes
 *                    (main + HIP3_DEXES) that the Calls list loads, and openCall already trades HIP-3 markets
 *                    (ensureDexAbstraction), so Debut's engine path (mode 'debut') is not needed.
 *  - At a price    → the same Calls path with one limit order (GTC, or ALO = maker only) at the price.
 *  - In steps      → today's Steps ladder (lib/markets/modes/steps.ts buildStepsPlan, kind 'dip', mode 'steps') through
 *                    the F3 engine (useModeEngine('steps').submit: testnet-first guard, claim + record).
 *  - Over time     → Hyperliquid's TWAP (lib/markets/twap.ts + twap-client.ts): Calls claim + leverage, then twapOrder
 *                    through the trading key; the twapId is recorded on the claim (slice fills carry no cloid).
 *  - A vs B        → Rivals as it is (engine, tag 'rivals'). Themes (ready-made and your own) live on Baskets only
 *                    (round 3, owner: one home per product); old ?what=theme links move there (`tradeMoved`).
 *  - 1×            → leverage 1 on either path (no separate Cruise product).
 */

export { TRADE_META, TRADE_PATH, isTradePath, tradeHref } from './trade-path';

/**
 * Trade v2 (docs/arcto-v2-plan.md step 3): ONE ticket. What you trade × when it goes:
 *   [Coin | A vs B] × [Now | At a price | In steps | Over time]
 * Each pair picks an EXISTING order path and tag (`ticketPath`); nothing new is sent, except Over time = Hyperliquid's
 * own TWAP (lib/markets/twap.ts), which is attributed to the Calls share through its claim.
 */
export type TicketMode = 'now' | 'price' | 'steps' | 'time';
export const TICKET_MODES: ReadonlyArray<{ id: TicketMode; label: string }> = [
  { id: 'now', label: 'Now' },
  { id: 'price', label: 'At a price' },
  { id: 'steps', label: 'In steps' },
  { id: 'time', label: 'Over time' },
];
const TICKET_MODE_IDS = new Set<string>(TICKET_MODES.map((entry) => entry.id));

export type TicketWhat = 'coin' | 'versus';
export const TICKET_WHATS: ReadonlyArray<{ id: TicketWhat; label: string }> = [
  { id: 'coin', label: 'Coin' },
  { id: 'versus', label: 'A vs B' },
];
/** A theme (on Baskets): a ready-made basket (Packs) or your own (Blend). Tail links name one. */
export type ThemeKind = 'ready' | 'build';

const paramsOf = (search: string) => new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);

/** `?when=price|steps|time` (anything else: Now). Old links: `?mode=prices` (phase 5, /steps) and `?at=prices` (phase 2)
 *  opened the Steps ladder, which is In steps now. */
export function ticketModeFrom(search: string): TicketMode {
  const params = paramsOf(search);
  const when = params.get('when');
  if (when && TICKET_MODE_IDS.has(when)) return when as TicketMode;
  return params.get('mode') === 'prices' || params.get('at') === 'prices' ? 'steps' : 'now';
}
/** `?what=versus` (anything else: Coin). */
export function ticketWhatFrom(search: string): TicketWhat {
  return paramsOf(search).get('what') === 'versus' ? 'versus' : 'coin';
}
/** `?theme=build` (anything else: Ready-made). */
export const themeKindFrom = (search: string): ThemeKind => (paramsOf(search).get('theme') === 'build' ? 'build' : 'ready');

/**
 * Round 3: themes left Trade. An old `/trade?what=theme[&theme=build]…` address → the same theme on Baskets, every other
 * param kept (a tail link's ?tail=, ?pack=, ?bucket=, ?b=, ?ref=…). Null: the address stays on Trade.
 */
export function tradeMoved(search: string): string | null {
  const params = paramsOf(search);
  if (params.get('what') !== 'theme') return null;
  const build = params.get('theme') === 'build';
  for (const name of ['what', 'theme', 'when', 'mode', 'at']) params.delete(name);
  const rest = params.toString();
  return `/baskets?tab=${build ? 'build' : 'ready'}${rest ? `&${rest}` : ''}`;
}

/** Which ways in a kind of trade has: a coin all four; a pair goes Now (its own one-tap path). Over time
 *  only where the build may trade on this network (`twapOk`, the engine's testnet-first guard). */
export function modesFor(what: TicketWhat, twapOk: boolean): Array<{ id: TicketMode; label: string; disabled: boolean }> {
  return TICKET_MODES.map((entry) => ({
    ...entry,
    disabled: what !== 'coin' ? entry.id !== 'now' : entry.id === 'time' && !twapOk,
  }));
}
/** The way in actually used: a coin keeps what was picked; a pair always Now; Over time falls back to Now when
 *  the build can't send it. */
export function effectiveMode(what: TicketWhat, mode: TicketMode, twapOk: boolean): TicketMode {
  if (what !== 'coin') return 'now';
  return mode === 'time' && !twapOk ? 'now' : mode;
}

/** The existing order path and tag each ticket uses (tests pin it: no new order code). */
export type TicketPath =
  | { path: 'calls'; order: 'market' | 'limit'; tag: 'calls' }
  | { path: 'twap'; tag: 'calls' }
  | { path: 'engine'; tag: 'steps' | 'rivals' };
export function ticketPath(what: TicketWhat, mode: TicketMode): TicketPath {
  if (what === 'versus') return { path: 'engine', tag: 'rivals' };
  if (mode === 'price') return { path: 'calls', order: 'limit', tag: 'calls' };
  if (mode === 'steps') return { path: 'engine', tag: 'steps' };
  if (mode === 'time') return { path: 'twap', tag: 'calls' };
  return { path: 'calls', order: 'market', tag: 'calls' };
}

/** The address params for the ticket's state (null = the default, dropped from the address). */
export function ticketQuery(what: TicketWhat, mode: TicketMode): Record<'what' | 'when' | 'theme' | 'mode' | 'at', string | null> {
  return {
    what: what === 'coin' ? null : what,
    when: what === 'coin' && mode !== 'now' ? mode : null,
    theme: null,
    // The old names go once the new one is written.
    mode: null,
    at: null,
  };
}

/** At a price: a limit is a buy below the price (Up) or a sell above it (Down); one on the other side of the price
 *  would fill at once like Now. Null when fine, else the one line. */
export function limitProblem(isLong: boolean, limitPx: number, markPx: number): string | null {
  if (!(limitPx > 0)) return 'Enter a price';
  if (!(markPx > 0)) return null;
  if (isLong && limitPx >= markPx) return 'Below the price for Up';
  if (!isLong && limitPx <= markPx) return 'Above the price for Down';
  return null;
}

/** Phase 5: old /debut links open the coin list on New listings (`?list=new`). */
export const listFromSearch = (search: string): 'new' | null =>
  new URLSearchParams(search.startsWith('?') ? search.slice(1) : search).get('list') === 'new' ? 'new' : null;

/** Phase 5: old /cruise links open the Now ticket at 1× (`?lev=1`). Null: the ticket's own default pace. */
export const startLeverageFrom = (search: string): 1 | null =>
  new URLSearchParams(search.startsWith('?') ? search.slice(1) : search).get('lev') === '1' ? 1 : null;

/** New listings (the coin picker's fourth tab) = Debut's markets: pre-IPO companies and pre-launch tokens. */
export function newListingNames(markets: readonly DebutInput[]): Set<string> {
  const { companies, tokens } = selectDebutMarkets(markets);
  return new Set([...companies, ...tokens].map((m) => m.coin));
}

/** The coin's whole trade as Hyperliquid holds it (any product), or null when flat. */
export type CoinTrade = { isLong: boolean; leverage: number; isolated: boolean };
export function coinTradeOf(positions: readonly Pick<Position, 'coin' | 'size' | 'leverage' | 'isolated'>[] | null | undefined, coin: string): CoinTrade | null {
  const position = (positions ?? []).find((p) => p.coin === coin && Number.isFinite(p.size) && p.size !== 0);
  if (!position) return null;
  return { isLong: position.size > 0, leverage: Math.max(1, Math.round(Number(position.leverage) || 1)), isolated: Boolean(position.isolated) };
}

/** Highest leverage a new share may pick: the market's max, and never above an open trade's (one leverage per coin; a
 *  lower one joins with extra isolated margin). */
export function leverageCap(maxLeverage: number, trade: Pick<CoinTrade, 'leverage'> | null): number {
  const max = Math.max(1, Math.floor(maxLeverage) || 1);
  return trade ? Math.max(1, Math.min(max, Math.round(trade.leverage) || 1)) : max;
}

/**
 * A call on a coin whose trade is isolated (one leverage per coin): the leverage its order uses and the one line under the
 * amount. Lower than the coin's: the order goes at it and margin is added after the fill, so it acts like it ("Joins your
 * 2× trade · margin added, acts like 1×"). Higher: it joins at the coin's ("Joins at 2×"). The same: no line (the ticket
 * says "adds to your trade").
 */
export function joinLeverage(wanted: number, coinLeverage: number): { leverage: number; line: string | null } {
  const coin = Math.max(1, Math.round(coinLeverage) || 1);
  const want = Math.max(1, Math.round(wanted) || 1);
  if (want < coin) return { leverage: want, line: `Joins your ${coin}× trade · margin added, acts like ${want}×` };
  if (want > coin) return { leverage: coin, line: `Joins at ${coin}×` };
  return { leverage: coin, line: null };
}

/** In steps' leverage picks: 1× and the preset paces (capped, no repeats), then the cap itself when higher. */
export function leverageChoices(cap: number): number[] {
  const top = Math.max(1, Math.floor(cap) || 1);
  const list = [1, ...PACES.map((pace) => pace.leverage)].map((value) => Math.min(value, top));
  if (top > Math.max(...list)) list.push(top);
  return [...new Set(list)];
}

/** "Adds to your trade" when the coin's trade points the chosen way; 'against' the other way; null when flat. */
export function tradeRelation(trade: Pick<CoinTrade, 'isLong'> | null, isLong: boolean): 'adds' | 'against' | null {
  if (!trade) return null;
  return trade.isLong === isLong ? 'adds' : 'against';
}

/** The fallback market when the address names none (or one that doesn't exist): BTC, else the busiest. */
export function fallbackMarket(markets: readonly Pick<Market, 'name'>[], wanted: string | null): string | null {
  if (wanted && markets.some((m) => m.name === wanted)) return wanted;
  if (markets.some((m) => m.name === 'BTC')) return 'BTC';
  return markets[0]?.name ?? null;
}
