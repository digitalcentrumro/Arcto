/**
 * The Automate page's address and page meta (phase 4, docs/phase4-protect-automate-design.md). Its own tiny file (as
 * baskets-path.ts) so the nav, the app shell and the server page import it without the page itself.
 */
export const AUTOMATE_PATH = '/automate';
export const AUTOMATE_META = { title: 'Automate', description: 'Rules, timed trades, protection, alerts and Lifeline in one place.' } as const;
export const isAutomatePath = (path: string) => (path.toLowerCase().replace(/\/+$/, '') || '/') === AUTOMATE_PATH;

/** The page's five tabs: Autopilot, Moments, Protect (id `shield`: old links keep working), Alerts (Ping), Lifeline. */
export type AutomateTab = 'autopilot' | 'moments' | 'shield' | 'alerts' | 'lifeline';
export const AUTOMATE_TAB_IDS: readonly AutomateTab[] = ['autopilot', 'moments', 'shield', 'alerts', 'lifeline'];

/** Other ?tab= words that open a tab (v2 names): ?tab=protect opens Protect (id `shield`). */
export const AUTOMATE_TAB_ALIASES: Readonly<Record<string, AutomateTab>> = { protect: 'shield' };

/** `?tab=…` (anything else: Autopilot, the first tab). */
export function automateTabFrom(search: string): AutomateTab {
  const value = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search).get('tab') ?? '';
  if ((AUTOMATE_TAB_IDS as readonly string[]).includes(value)) return value as AutomateTab;
  return AUTOMATE_TAB_ALIASES[value] ?? 'autopilot';
}

/** A link to the Automate page on a tab (Autopilot is the default: no ?tab=). */
export const automateHref = (tab: AutomateTab = 'autopilot') => (tab === 'autopilot' ? AUTOMATE_PATH : `${AUTOMATE_PATH}?tab=${tab}`);

/** Each tab and the product it reuses (its stage + ticket, as on its own page). v2: Shield's tab reads "Protect". */
export const AUTOMATE_TABS: ReadonlyArray<{ id: AutomateTab; label: string; mode: 'autopilot' | 'moments' | 'shield' | 'ping' | 'lifeline' }> = [
  { id: 'autopilot', label: 'Autopilot', mode: 'autopilot' },
  { id: 'moments', label: 'Moments', mode: 'moments' },
  { id: 'shield', label: 'Protect', mode: 'shield' },
  { id: 'alerts', label: 'Alerts', mode: 'ping' },
  { id: 'lifeline', label: 'Lifeline', mode: 'lifeline' },
];
