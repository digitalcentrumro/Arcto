/**
 * The Earn page's address and page meta (phase 5, docs/phase5-nav-design.md). Its own tiny file (as automate-path.ts) so
 * the nav, the app shell and the server page import it without the page itself.
 */
export const EARN_PATH = '/earn';
export const EARN_META = { title: 'Earn', description: 'Collect funding, or put money in ranked vaults.' } as const;
export const isEarnPath = (path: string) => (path.toLowerCase().replace(/\/+$/, '') || '/') === EARN_PATH;

/** The page's two tabs: Harvest (funding, price-neutral) and Mirror (vaults). */
export type EarnTab = 'harvest' | 'mirror';
export const EARN_TAB_IDS: readonly EarnTab[] = ['harvest', 'mirror'];

/** `?tab=…` (anything else: Harvest, the first tab). */
export function earnTabFrom(search: string): EarnTab {
  const value = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search).get('tab');
  return (EARN_TAB_IDS as readonly string[]).includes(value ?? '') ? value as EarnTab : 'harvest';
}

/** A link to the Earn page on a tab. */
export const earnHref = (tab: EarnTab = 'harvest') => `${EARN_PATH}?tab=${tab}`;

/** Each tab and the product it reuses (its stage + ticket, as on its own page). */
export const EARN_TABS: ReadonlyArray<{ id: EarnTab; label: string; mode: 'harvest' | 'mirror' }> = [
  { id: 'harvest', label: 'Harvest', mode: 'harvest' },
  { id: 'mirror', label: 'Mirror', mode: 'mirror' },
];
