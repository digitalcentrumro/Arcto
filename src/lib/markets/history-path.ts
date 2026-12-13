/**
 * History (v2 step 2, docs/arcto-v2-plan.md): Logbook and Tax pack merged into one page, /history?tab=… on the app site.
 * Its own tiny file (as earn-path.ts) so the nav, the app shell, the server page and the routing tests import it without
 * the page itself. The old addresses 301 here, every param kept (lib/site.ts resolveRoute; the registry `home`):
 *   /logbook  → /history            /tax-pack → /history?tab=tax
 */
export const HISTORY_PATH = '/history';
export const HISTORY_META = { title: 'History', description: 'Every closed trade by day, what it says about you, and your tax statement.' } as const;
export const isHistoryPath = (path: string) => (path.toLowerCase().replace(/\/+$/, '') || '/') === HISTORY_PATH;

/** The page's tabs: Trades, Calendar and Insights read the Logbook; Tax is the Tax pack statement. */
export type HistoryTab = 'trades' | 'calendar' | 'insights' | 'tax';
export const HISTORY_TAB_IDS: readonly HistoryTab[] = ['trades', 'calendar', 'insights', 'tax'];

/** `?tab=…` (anything else: Trades, the first tab). */
export function historyTabFrom(search: string): HistoryTab {
  const value = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search).get('tab');
  return (HISTORY_TAB_IDS as readonly string[]).includes(value ?? '') ? value as HistoryTab : 'trades';
}

/** The product a tab shows (analytics, OG cards): Tax → Tax pack, the others → Logbook. */
export const historyTabMode = (tab: HistoryTab): 'logbook' | 'taxpack' => (tab === 'tax' ? 'taxpack' : 'logbook');

/** A link to History on a tab ("/history" for Trades). */
export const historyHref = (tab: HistoryTab = 'trades') => (tab === 'trades' ? HISTORY_PATH : `${HISTORY_PATH}?tab=${tab}`);

export const HISTORY_TABS: ReadonlyArray<{ id: HistoryTab; label: string }> = [
  { id: 'trades', label: 'Trades' },
  { id: 'calendar', label: 'Calendar' },
  { id: 'insights', label: 'Insights' },
  { id: 'tax', label: 'Tax' },
];
