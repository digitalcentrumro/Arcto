/**
 * The Social page's address and page meta (phase 5, docs/phase5-nav-design.md; Social v2, docs/arcto-v2-plan.md steps
 * 4–5). Its own tiny file (as automate-path.ts) so the nav, the app shell and the server page import it without the page.
 *
 * v2 tabs: Crews · Duels · League · Following · Gifts. The ids stay the old product ids (showdown, climb, treat) so every
 * link already out there keeps working (gift links /social?tab=treat&gift=…#key, duel invites ?tab=showdown&id=…); the
 * new words work too (?tab=duels|league|gifts). Merged away: On air (now "Go live" on your creator page: ?tab=onair opens
 * it over Crews) and Clips (now the Share sheet on every trade and result: ?tab=clips lands on Crews).
 */
export const SOCIAL_PATH = '/social';
export const SOCIAL_META = { title: 'Social', description: 'Crews, duels, a weekly league, copy trades and gifts.' } as const;
export const isSocialPath = (path: string) => (path.toLowerCase().replace(/\/+$/, '') || '/') === SOCIAL_PATH;

export type SocialTab = 'crews' | 'showdown' | 'climb' | 'following' | 'treat';
export const SOCIAL_TAB_IDS: readonly SocialTab[] = ['crews', 'showdown', 'climb', 'following', 'treat'];

/** Other ?tab= words that still open a tab (new names, and the products merged into others). */
export const SOCIAL_TAB_ALIASES: Readonly<Record<string, SocialTab>> = {
  duels: 'showdown', duel: 'showdown', league: 'climb', leagues: 'climb', gifts: 'treat', gift: 'treat', follow: 'following', copy: 'following',
  feed: 'crews', onair: 'crews', clips: 'crews',
};

const tabParam = (search: string) => (new URLSearchParams(search.startsWith('?') ? search.slice(1) : search).get('tab') ?? '').toLowerCase();

/** `?tab=…` → the tab to show (anything unknown: Crews, the first tab). */
export function socialTabFrom(search: string): SocialTab {
  const value = tabParam(search);
  if ((SOCIAL_TAB_IDS as readonly string[]).includes(value)) return value as SocialTab;
  return SOCIAL_TAB_ALIASES[value] ?? 'crews';
}

/** `?tab=onair` (old On air links): open "Go live" over the page. */
export const socialOpensLive = (search: string) => tabParam(search) === 'onair';

/**
 * The product an address shows, for mode_view and link previews (places.ts modeAt): the tab's product, the merged
 * products for their old words (onair, clips), null for Following (no mode of its own).
 */
export function socialModeFrom(search: string): string | null {
  const value = tabParam(search);
  if (value === 'onair' || value === 'clips') return value;
  const tab = socialTabFrom(search);
  return tab === 'following' ? null : tab;
}

/** A link to the Social page on a tab. */
export const socialHref = (tab: SocialTab = 'crews') => `${SOCIAL_PATH}?tab=${tab}`;

/** Each tab, its v2 name, and the product it reuses (its icon; `following` uses Mirror's copy mark). */
export const SOCIAL_TABS: ReadonlyArray<{ id: SocialTab; label: string; mode: 'crews' | 'showdown' | 'climb' | 'mirror' | 'treat' }> = [
  { id: 'crews', label: 'Crews', mode: 'crews' },
  { id: 'showdown', label: 'Duels', mode: 'showdown' },
  { id: 'climb', label: 'League', mode: 'climb' },
  { id: 'following', label: 'Copy trades', mode: 'mirror' },
  { id: 'treat', label: 'Gifts', mode: 'treat' },
];

/** v2 names of the social products (UI words; registry ids and routes unchanged). */
export const SOCIAL_NAMES = { crews: 'Crews', showdown: 'Duels', climb: 'League', treat: 'Gifts', following: 'Copy trades' } as const;
