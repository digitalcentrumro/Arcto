import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_LINK, AUTOMATE_LINK, BASKETS_LINK, EARN_GROUP, EARN_LINK, HISTORY_LINK, MARKETS_GROUP, SOCIAL_GROUP, PLACE_LINKS, POSITIONS_LINK, SOCIAL_LINK, TRADE_LINK, isNavItemActive, meNavGroup, siteNavItems,
  type SiteNavGroup, type SiteNavLink,
} from '../src/components/site-nav';
import { PLACES } from '../src/lib/markets/places';
import { LIVE_MODES, MODES, modeById } from '../src/lib/markets/registry';
import { readFileSync } from 'node:fs';

/**
 * The header nav of both sites (components/site-nav.ts, drawn by LandingNav.tsx). Phase 5 (docs/phase5-nav-design.md):
 * the app's row is Markets ▾ (Markets, Trade, Baskets, Automate) · My Positions (signed in) · Earn · Social (owner, 9 Dec
 * 2026; Docs is in the footer).
 */
describe('site nav (LandingNav)', () => {
  it('main site: the presentation page sections; no Docs (the footer has it)', () => {
    expect(siteNavItems('main').map((item) => item.label)).toEqual(['Markets', 'How it works', 'Tiers', 'Fees']);
    expect(siteNavItems('main').every((item) => item.kind !== 'group')).toBe(true);
  });

  it('app (owner, 9 Dec 2026): Markets ▾ (Markets, Trade, Baskets, Automate), My Positions when signed in, Earn, Social', () => {
    const out = siteNavItems('app');
    expect(out.map((item) => item.label)).toEqual(['Markets', 'Earn', 'Social']);
    // Earn ▾ and Social ▾: the label opens the place; the menu lists its tabs (owner, 9 Dec 2026).
    expect(out[1]).toBe(EARN_GROUP);
    expect(out[2]).toBe(SOCIAL_GROUP);
    expect(EARN_GROUP).toMatchObject({ href: '/earn', path: '/earn', compact: true });
    expect(EARN_GROUP.items.map((link) => [link.label, link.href])).toEqual([['Harvest', '/earn?tab=harvest'], ['Mirror', '/earn?tab=mirror']]);
    expect(SOCIAL_GROUP).toMatchObject({ href: '/social', path: '/social', compact: true });
    expect(SOCIAL_GROUP.items.map((link) => link.label)).toEqual(['Crews', 'Duels', 'League', 'Copy trades', 'Gifts']);
    expect(MARKETS_GROUP).toMatchObject({ href: '/', path: '/', compact: true, phoneItems: true });
    const signedIn = siteNavItems('app', undefined, { signedIn: true });
    expect(signedIn.map((item) => item.label)).toEqual(['Markets', 'My Positions', 'Earn', 'Social']);
    expect(signedIn[1]).toMatchObject({ key: 'positions', href: '/positions', path: '/positions' });
    expect(out[0]).toBe(MARKETS_GROUP);
    // "Markets" itself is the link to the hub (owner, 9 Dec 2026): not repeated inside its menu.
    expect(MARKETS_GROUP.items.map((link) => [link.label, link.href, link.glyph])).toEqual([
      ['Trade', '/trade', 'trade'], ['Baskets', '/baskets', 'baskets'], ['Automate', '/automate', 'automate'],
    ]);
    expect(signedIn.some((item) => (item as SiteNavLink).key === 'docs')).toBe(false);
  });

  it('the six places are plain links to their pages, in the places order', () => {
    expect(PLACE_LINKS).toEqual([POSITIONS_LINK, TRADE_LINK, BASKETS_LINK, AUTOMATE_LINK, EARN_LINK, SOCIAL_LINK]);
    expect(PLACE_LINKS.map((link) => [link.label, link.href, link.path])).toEqual([
      ['Positions', '/positions', '/positions'], ['Trade', '/trade', '/trade'], ['Baskets', '/baskets', '/baskets'],
      ['Automate', '/automate', '/automate'], ['Earn', '/earn', '/earn'], ['Social', '/social', '/social'],
    ]);
    expect(PLACE_LINKS.map((link) => link.path)).toEqual(PLACES.map((place) => place.path));
    for (const link of PLACE_LINKS) expect(link.kind ?? 'link').toBe('link');
  });

  it('no Me ▾ in the header (owner, 7 Dec 2026): History and Account are in the account menu', () => {
    expect(siteNavItems('app').some((item) => item.label === 'Me')).toBe(false);
    expect(meNavGroup().items.map((link) => [link.label, link.href])).toEqual([['History', '/history'], ['Account', '/account']]);
    expect(HISTORY_LINK).toMatchObject({ glyph: 'history', path: '/history' });
    expect(ACCOUNT_LINK).toMatchObject({ glyph: 'account', path: '/account' });
    expect(meNavGroup([modeById('calls')!]).items).toEqual([ACCOUNT_LINK]);
  });

  it('the row is the same however many modes go live (no mode menus any more)', () => {
    expect(siteNavItems('app', MODES).map((item) => item.label)).toEqual(siteNavItems('app', LIVE_MODES).map((item) => item.label));
    expect(siteNavItems('app', MODES, { signedIn: true })).toHaveLength(4);
  });

  it('marks the page you are on: Markets ▾ on the hub, Trade, Baskets and Automate; the others by their path', () => {
    const items = siteNavItems('app', MODES, { signedIn: true });
    const byLabel = (label: string) => items.find((item) => item.label === label)!;
    for (const path of ['/', '/trade', '/Trade/', '/baskets', '/automate']) expect(isNavItemActive(byLabel('Markets'), path), path).toBe(true);
    expect(isNavItemActive(byLabel('Markets'), '/trades')).toBe(false);
    expect(isNavItemActive(byLabel('Markets'), '/earn')).toBe(false);
    expect(isNavItemActive(byLabel('Earn'), '/earn')).toBe(true);
    expect(isNavItemActive(byLabel('Social'), '/social')).toBe(true);
    expect(isNavItemActive(byLabel('Social'), '/earn')).toBe(false);
    expect(isNavItemActive(byLabel('My Positions'), '/positions')).toBe(true);
    expect(isNavItemActive(byLabel('Earn'), '/')).toBe(false);
  });
});

describe('Me ▾ menu (NavMenu)', () => {
  it('draws each page (History, Account) with its own glass icon in its hue', () => {
    const source = readFileSync('src/components/NavMenu.tsx', 'utf8');
    expect(source).toMatch(/<GlassIcon icon=\{PLACE_ICONS\[item\.glyph\]\}/);
    const icons = readFileSync('src/components/ui/place-icons.ts', 'utf8');
    expect(icons).toMatch(/history: ClockCounterClockwise/);
    expect(icons).toMatch(/account: UserCircle/);
  });
});
