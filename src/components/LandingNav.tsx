import { useEffect, useRef, useState } from 'react';
import { useReducedMotion } from 'motion/react';
import NavPill from './NavPill';
import { currentArctoSite, type ArctoSite } from '../lib/site';
import NavMenu, { useNavMenus } from './NavMenu';
import { cleanPath, isNavItemActive, siteNavItems } from './site-nav';
import { usePerpsAccount } from './perps-account/account-context';

/**
 * The header nav of each site (two sites, owner 5 Dec 2026, plan §17; lib/site.ts). v3: the links sit in one glass
 * pill; the page you're on gets a soft lit pill that slides between links (motion layoutId, still with reduced motion). Links to the other site go to its origin (locally: this server with ?site=).
 * Links inside the app are plain paths: AppShell opens them without a reload.
 *  - main: Markets · How it works · Fees (the sections of the presentation page; "Open app" sits on the right).
 *  - app:  Markets (home) · Positions · Trade · Baskets · Automate · Earn · Social (phase 5; Docs is in the footer). Plain links to
 *          the six places; Me opens History · Account (components/NavMenu.tsx). The items themselves:
 *          components/site-nav.ts.
 */

/** The path in the address bar, re-read when the app moves between pages without a reload. */
function useCurrentPath(events: readonly string[]) {
  const read = () => (typeof window === 'undefined' ? '/' : cleanPath(window.location.pathname));
  const [path, setPath] = useState(read);
  useEffect(() => {
    const update = () => setPath(read());
    for (const name of ['popstate', ...events]) window.addEventListener(name, update);
    return () => { for (const name of ['popstate', ...events]) window.removeEventListener(name, update); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [events.join(',')]);
  return path;
}

export default function LandingNav({ site = currentArctoSite(), current, navEvents = [] }: {
  site?: ArctoSite;
  /** The page you're on, when the address alone doesn't say (e.g. the main site's info pages). */
  current?: string;
  /** Window events after which the address may have changed (the app's in-app navigation event). */
  navEvents?: readonly string[];
}) {
  const path = useCurrentPath(navEvents);
  // My Positions only for a signed-in account (owner, 9 Dec 2026); the main site has no account here.
  const account = usePerpsAccount();
  const items = siteNavItems(site, undefined, { signedIn: site === 'app' && account.signedIn });
  const here = current ? cleanPath(current) : path;
  const menus = useNavMenus();
  const reduced = useReducedMotion();
  const { close } = menus;
  // A new page closes any open menu.
  useEffect(() => { close(); }, [here, close]);
  // Phones: the nav is a scrolling row; bring the page you're on into view (never scrolls the page itself).
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = navRef.current;
    if (!nav || nav.scrollWidth <= nav.clientWidth + 1) return;
    const current = nav.querySelector<HTMLElement>('a[aria-current="page"]');
    if (current) nav.scrollTo({ left: Math.max(0, current.offsetLeft - (nav.clientWidth - current.offsetWidth) / 2), behavior: 'smooth' });
  }, [here]);
  return (
    <nav ref={navRef} className={`lp-nav${site === 'app' ? ' app-nav' : ''}`} aria-label="Main navigation">
      {items.map((item) => {
        const active = isNavItemActive(item, here);
        if (item.kind === 'group') {
          return [
            <NavMenu key={item.key} id={item.group} label={item.label} items={item.items} active={active} here={here} menus={menus} href={item.href} compact={item.compact} />,
            // Phones: the group's own page, then its pages, as plain links in the scrolling nav row (no drop-down there).
            ...[...(item.href ? [{ key: item.key, label: item.label, href: item.href, path: item.path }] : []), ...(item.phoneItems || !item.href ? item.items : [])].map((link) => {
              const on = Boolean(link.path) && (link.path === '/' ? here === '/' : here === link.path || here.startsWith(`${link.path}/`));
              return (
                <a key={`phone-${link.key}`} className={`lp-nav-phone${on ? ' is-active' : ''}`} href={link.href} aria-current={on ? 'page' : undefined}>
                  <span className="lp-nav-label">{link.label}</span>
                </a>
              );
            }),
          ];
        }
        return (
          <a key={item.key} data-nav-key={item.key} href={item.href} aria-current={active ? 'page' : undefined} className={active ? 'is-active' : undefined}>
            {active && <NavPill reduced={Boolean(reduced)} />}
            <span className="lp-nav-label">{item.label}</span>
          </a>
        );
      })}
    </nav>
  );
}

