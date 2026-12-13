import type { ArctoSite } from '../lib/site';
import { LIVE_MODES, type MarketMode, type ModeGroup, type ModeId } from '../lib/markets/registry';
import { HISTORY_PATH } from '../lib/markets/history-path';
import { PLACES, type PlaceId } from '../lib/markets/places';
import { EARN_PATH, EARN_TABS, earnHref } from '../lib/markets/earn-path';
import { SOCIAL_PATH, SOCIAL_TABS, socialHref } from '../lib/markets/social-path';

/**
 * The items of each site's header nav, as data (no JSX, so tests import it directly). Drawn by LandingNav.tsx.
 *  - main: Markets · How it works · Tiers · Fees · Docs (the sections of the presentation page; "Open app" sits on the right).
 *  - app:  Markets · Positions · Trade · Baskets · Automate · Earn · Social · Me ▾ · Docs (phase 5,
 *          docs/phase5-nav-design.md). Plain links to the six places (lib/markets/places.ts); the only menu is Me
 *          (components/NavMenu.tsx): History · Account. Every mode lives in a place's tab or in History (registry `home`).
 */
export type SiteNavLink = {
  kind?: 'link';
  key: string;
  label: string;
  href: string;
  /** A link to the other site. */
  external?: boolean;
  /** The path this item stands for (marked as the page you're on). */
  path?: string;
  /** A mode's link (inside a menu): its glyph and one line. */
  mode?: ModeId;
  /** A page's own mark when it is not a mode (the Trade screen, Baskets, Automate, History, the account). */
  glyph?: 'markets' | 'trade' | 'baskets' | 'automate' | 'history' | 'account';
  tagline?: string;
  /** With `mode`: its glyph as a glass tile in this place's hue. */
  hue?: string;
};

/** A menu in the app's nav (Me ▾): a button that opens a menu of `items`. */
export type SiteNavGroup = {
  kind: 'group';
  key: string;
  label: string;
  group: ModeGroup;
  items: SiteNavLink[];
  /** The group's own page: its label is a link there, and the menu opens on pointing (Markets ▾). */
  href?: string;
  path?: string;
  /** A small menu: icon and name only. */
  compact?: boolean;
  /** Phones: the menu's pages also sit in the scrolling row (Markets'); otherwise only the group's own link does. */
  phoneItems?: boolean;
};

export type SiteNavItem = SiteNavLink | SiteNavGroup;

/** The app's paths as the nav compares them ("/trade/" → "/trade"). */
export const cleanPath = (path: string) => path.toLowerCase().replace(/\/+$/, '') || '/';

const placeLink = (id: PlaceId): SiteNavLink => {
  const place = PLACES.find((entry) => entry.id === id)!;
  return { key: place.id, label: place.name, href: place.path, path: place.path };
};

/** The six places (phase 5), plain links in the row. */
export const POSITIONS_LINK = placeLink('positions');
export const TRADE_LINK = placeLink('trade');
export const BASKETS_LINK = placeLink('baskets');
export const AUTOMATE_LINK = placeLink('automate');
export const EARN_LINK = placeLink('earn');
export const SOCIAL_LINK = placeLink('social');
export const PLACE_LINKS: readonly SiteNavLink[] = [POSITIONS_LINK, TRADE_LINK, BASKETS_LINK, AUTOMATE_LINK, EARN_LINK, SOCIAL_LINK];

/** The account page, last in Me ▾. */
export const ACCOUNT_LINK: SiteNavLink = {
  key: 'account', label: 'Account', href: '/account', path: '/account', glyph: 'account', tagline: 'Sign-in, two-factor, Spaces and devices.',
};

/** History (v2): Logbook + Tax pack on one page, first in Me ▾. */
export const HISTORY_LINK: SiteNavLink = {
  key: 'history', label: 'History', href: HISTORY_PATH, path: HISTORY_PATH, glyph: 'history', tagline: 'Closed trades, notes and your tax year.',
};

/** History, then Account (while the account group's modes are live: Logbook, Tax pack). Used by the account menu;
 *  no longer a header group (owner, 7 Dec 2026). */
export function meNavGroup(modes: readonly MarketMode[] = LIVE_MODES): SiteNavGroup {
  return {
    kind: 'group',
    key: 'group-account',
    label: 'Me',
    group: 'account',
    items: [...(modes.some((mode) => mode.group === 'account') ? [HISTORY_LINK] : []), ACCOUNT_LINK],
  };
}

/**
 * Markets ▾ (owner, 9 Dec 2026): "Markets" itself is the link to the hub; pointing at it opens a small menu of the three
 * places that trade. On phones its links sit in the scrolling row (LandingNav).
 */
export const MARKETS_GROUP: SiteNavGroup = {
  kind: 'group',
  key: 'group-markets',
  label: 'Markets',
  group: 'trade',
  href: '/',
  path: '/',
  compact: true,
  phoneItems: true,
  items: [{ ...TRADE_LINK, glyph: 'trade' }, { ...BASKETS_LINK, glyph: 'baskets' }, { ...AUTOMATE_LINK, glyph: 'automate' }],
};

/** Earn ▾ and Social ▾ (owner, 9 Dec 2026): the label opens the place; pointing at it lists its tabs. */
export const EARN_GROUP: SiteNavGroup = {
  kind: 'group', key: 'group-earn', label: 'Earn', group: 'invest', href: EARN_PATH, path: EARN_PATH, compact: true,
  items: EARN_TABS.map((tab) => ({ key: `earn-${tab.id}`, label: tab.label, href: earnHref(tab.id), mode: tab.mode, hue: 'earn' })),
};
export const SOCIAL_GROUP: SiteNavGroup = {
  kind: 'group', key: 'group-social', label: 'Social', group: 'social', href: SOCIAL_PATH, path: SOCIAL_PATH, compact: true,
  items: SOCIAL_TABS.map((tab) => ({ key: `social-${tab.id}`, label: tab.label, href: socialHref(tab.id), mode: tab.mode, hue: 'social' })),
};

/** Positions, as the menu says it (owner, 9 Dec 2026): only for a signed-in account. */
export const MY_POSITIONS_LINK: SiteNavLink = { ...POSITIONS_LINK, label: 'My Positions' };

export function siteNavItems(site: ArctoSite, modes: readonly MarketMode[] = LIVE_MODES, options: { signedIn?: boolean } = {}): SiteNavItem[] {
  if (site === 'main') {
    // The presentation page's sections (components/site/MainSite.tsx ids). Docs is in the footer only, on both sites
    // (owner, 7 Dec 2026).
    return [
      { key: 'markets', label: 'Markets', href: '/#markets' },
      { key: 'how', label: 'How it works', href: '/#how' },
      { key: 'tiers', label: 'Tiers', href: '/#tiers' },
      { key: 'fees', label: 'Fees', href: '/#fees' },
    ];
  }
  // The app (owner, 9 Dec 2026): Markets ▾ (the hub, Trade, Baskets, Automate), My Positions when signed in, Earn,
  // Social. History and Account live in the account menu, under its Spaces (owner, 7 Dec 2026); Docs is in the footer
  // only. `modes` stays for callers.
  void modes;
  return [
    MARKETS_GROUP,
    ...(options.signedIn ? [MY_POSITIONS_LINK] : []),
    EARN_GROUP,
    SOCIAL_GROUP,
  ];
}

const linkActive = (link: SiteNavLink, here: string) =>
  Boolean(link.path) && (link.path === '/' ? here === '/' : here === link.path || here.startsWith(`${link.path}/`));

/** Whether a nav item stands for the page you're on: a link by its path, a group when one of its modes is open. */
export function isNavItemActive(item: SiteNavItem, here: string): boolean {
  const path = cleanPath(here);
  return item.kind === 'group'
    ? item.items.some((link) => linkActive(link, path)) || (item.path != null && linkActive({ key: item.key, label: item.label, href: item.href ?? item.path, path: item.path }, path))
    : linkActive(item, path);
}
