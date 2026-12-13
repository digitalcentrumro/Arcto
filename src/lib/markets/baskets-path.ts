/**
 * The Baskets page's address and page meta (phase 3, docs/phase3-baskets-design.md). Its own tiny file (as trade-path.ts)
 * so the nav, the app shell and the server page import it without the page's rules (lib/markets/baskets.ts).
 */
export const BASKETS_PATH = '/baskets';
export const BASKETS_META = { title: 'Baskets', description: 'Several coins in one trade: a ready-made theme, or your own.' } as const;
export const isBasketsPath = (path: string) => (path.toLowerCase().replace(/\/+$/, '') || '/') === BASKETS_PATH;

/** The page's two tabs: Ready-made (Packs), Build your own (Blend). A vs B lives on Trade (round 3). */
export type BasketTab = 'ready' | 'build';
/** A link to the Baskets page on a tab (Ready-made is the default: no ?tab=). */
export const basketsHref = (tab: BasketTab = 'ready') => (tab === 'ready' ? BASKETS_PATH : `${BASKETS_PATH}?tab=${tab}`);
