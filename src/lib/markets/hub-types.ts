/**
 * The hub's server snapshot (/api/markets/hub, plan §3; v3, Arcto v2 polish): ONE cached read (~10 s) for the hub's live
 * sections, also written into the page HTML (like the movers bar) so they are full on the first frame. Never one browser
 * feed per row (Hyperliquid per-IP limits).
 *
 *  - popular: the most traded coins today (main dex, busiest first), each with a small hourly line → "Popular now";
 *  - baskets: ready-made baskets (lib/perps-app/buckets BUCKETS) with today's move → "Ready-made baskets";
 *  - markets: the search index (every listed market).
 */

/**
 * One coin for "Popular now". `points`: up to 24 hourly closes, oldest first, ending at the live price.
 * Optional flags (absent = false / known):
 *  - `approx: true`: no real candles, `points` is only previous day → now (draw it plainer, never as detail);
 *  - `changeKnown: false`: Hyperliquid gave no previous-day price, so `change24h` is 0 but unknown: don't show it.
 */
export type HubCoin = {
  symbol: string;
  price: number;
  change24h: number;
  volume24hUsd: number;
  points: number[];
  approx?: boolean;
  changeKnown?: boolean;
};

/** A ready-made basket and today's move (the average 24 h change of its listed coins whose change is known). */
export type HubBasket = {
  /** The bucket id (opens /baskets?tab=ready&bucket=<id>). */
  id: string;
  name: string;
  change24h: number;
  coins: Array<{ symbol: string; change24h: number }>;
  /** Its own 7-day line: the basket's move (%) every 4 hours, oldest first (lib/markets/basket-line.ts); absent when
   *  Hyperliquid gave too few candles. */
  line?: number[];
};

export type HubSnapshot = {
  /** ms since epoch when the server built it. */
  at: number;
  popular: HubCoin[];
  baskets: HubBasket[];
  /** Market search index for the hub search ("BTC", "gold"): symbol, display name, category. */
  markets: Array<{ symbol: string; name: string; category: string }>;
};

/** Id of the `<script type="application/json">` tag a page embeds the snapshot in (server: marketsHubForPage). */
export const HUB_SCRIPT_ID = 'arcto-markets-hub';
