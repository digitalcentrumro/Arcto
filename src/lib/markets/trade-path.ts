/**
 * The Trade screen's address and page meta (phase 2, docs/phase2-trade-screen-design.md). Its own tiny file so the nav,
 * the app shell and the server page import it without the screen's rules (lib/markets/trade-screen.ts).
 */
export const TRADE_PATH = '/trade';
export const TRADE_META = { title: 'Trade', description: 'One coin, one trade: now, at a price, in steps or over time.' } as const;
export const isTradePath = (path: string) => (path.toLowerCase().replace(/\/+$/, '') || '/') === TRADE_PATH;
/** A link to the Trade screen on a coin. */
export const tradeHref = (coin: string) => `${TRADE_PATH}?market=${encodeURIComponent(coin)}`;
