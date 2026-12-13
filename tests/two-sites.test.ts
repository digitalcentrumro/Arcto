import { afterEach, describe, expect, it, vi } from 'vitest';

// The sitemap reads the docs collection: a stand-in for Astro's virtual module.
vi.mock('astro:content', () => ({
  getCollection: async () => [
    { id: 'trading/fees', data: { section: 'Trading' } },
    { id: 'markets/calls', data: { section: 'Markets' } },
  ],
}));

import {
  arctoOrigins, arctoSiteForPath, arctoSiteForRequest, arctoSiteFromHost, configuredOrigins, parseArctoSite,
  publicUrl, resolveRoute, sessionCookieDomain, SITE_COOKIE, siteCookieHeader, siteRedirect, siteUrlFor, type ArctoSite,
} from '../src/lib/site';
import { privyAppIdForSite, privyCreatesEvmWallet, privyLoginMethodsForSite } from '../src/lib/privy-config';
import { GET as manifestGet } from '../src/pages/manifest.webmanifest';
import { GET as sitemapGet, sitemapPaths } from '../src/pages/sitemap.xml';
import { GET as robotsGet } from '../src/pages/robots.txt';
import { LIVE_MODES } from '../src/lib/markets/registry';

/** Two sites (owner, 5 Dec 2026, plan §17): arcto.markets = main, app.arcto.markets = app. */

describe('host → site (lib/site.ts)', () => {
  it('maps the two hosts, www. and unknown hosts (the app)', () => {
    const matrix: Array<[string, ArctoSite]> = [
      ['arcto.markets', 'main'],
      ['www.arcto.markets', 'main'],
      ['ARCTO.MARKETS.', 'main'],
      ['arcto.markets:443', 'main'],
      ['app.arcto.markets', 'app'],
      ['app.arcto.markets:443', 'app'],
      ['example-production.up.railway.app', 'app'],
      ['evil-arcto.markets', 'app'],
      ['arcto.markets.example.com', 'app'],
      // The removed sites' hosts are no longer special.
      ['swaps.arcto.markets', 'app'],
      ['perps.arcto.markets', 'app'],
    ];
    for (const [host, site] of matrix) expect(arctoSiteFromHost(host), host).toBe(site);
  });

  it('public hosts ignore ?site= and the cookie', () => {
    expect(arctoSiteForRequest(new URL('https://app.arcto.markets/?site=main'), `${SITE_COOKIE}=main`)).toEqual({ site: 'app', forced: false });
    expect(arctoSiteForRequest(new URL('https://arcto.markets/?site=app'), `${SITE_COOKIE}=app`)).toEqual({ site: 'main', forced: false });
  });

  it('local hosts: ?site= first (set in a cookie), then the cookie, else the app; ?site=auto clears', () => {
    expect(arctoSiteForRequest(new URL('http://localhost:4321/'))).toEqual({ site: 'app', forced: false });
    expect(arctoSiteForRequest(new URL('http://localhost:4321/?site=main'))).toEqual({ site: 'main', forced: true, cookie: 'main' });
    expect(arctoSiteForRequest(new URL('http://127.0.0.1:4321/?site=APP'))).toEqual({ site: 'app', forced: true, cookie: 'app' });
    expect(arctoSiteForRequest(new URL('http://localhost:4321/calls'), `a=1; ${SITE_COOKIE}=main`)).toEqual({ site: 'main', forced: true });
    expect(arctoSiteForRequest(new URL('http://localhost:4321/?site=app'), `${SITE_COOKIE}=main`)).toEqual({ site: 'app', forced: true, cookie: 'app' });
    expect(arctoSiteForRequest(new URL('http://localhost:4321/?site=auto'), `${SITE_COOKIE}=main`)).toEqual({ site: 'app', forced: false, cookie: 'auto' });
    expect(arctoSiteForRequest(new URL('http://localhost:4321/?site=nope'), `${SITE_COOKIE}=nope`)).toEqual({ site: 'app', forced: false });
    expect(siteCookieHeader('main')).toBe(`${SITE_COOKIE}=main; Path=/; Max-Age=604800; SameSite=Lax`);
    expect(siteCookieHeader('auto')).toBe(`${SITE_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`);
  });

  it('only "main" and "app" are site names now (the old swaps / perps / swap / terminal are not)', () => {
    expect(parseArctoSite(' Main ')).toBe('main');
    expect(parseArctoSite('app')).toBe('app');
    for (const old of ['swaps', 'perps', 'swap', 'terminal', '', null, 1]) expect(parseArctoSite(old), String(old)).toBeNull();
    // An old local cookie from the three-site days falls back to the app.
    expect(arctoSiteForRequest(new URL('http://localhost:4321/'), `${SITE_COOKIE}=perps`)).toEqual({ site: 'app', forced: false });
  });

  it('origins: the defaults, local = the dev server for both sites', () => {
    expect(configuredOrigins()).toEqual({ main: 'https://arcto.markets', app: 'https://app.arcto.markets' });
    expect(arctoOrigins(new URL('http://localhost:4321/x'))).toEqual({ main: 'http://localhost:4321', app: 'http://localhost:4321' });
    expect(arctoOrigins(new URL('http://127.0.0.1:4400/x'))).toEqual({ main: 'http://127.0.0.1:4400', app: 'http://127.0.0.1:4400' });
  });

  describe('origins from env', () => {
    afterEach(() => vi.unstubAllEnvs());
    it('reads PUBLIC_MAIN_ORIGIN and PUBLIC_APP_ORIGIN; the default hosts still map', () => {
      vi.stubEnv('PUBLIC_APP_ORIGIN', 'https://trade.example.com/');
      expect(configuredOrigins().app).toBe('https://trade.example.com');
      expect(arctoSiteFromHost('trade.example.com')).toBe('app');
      vi.stubEnv('PUBLIC_MAIN_ORIGIN', 'https://www.example.org');
      expect(configuredOrigins().main).toBe('https://www.example.org');
      expect(arctoSiteFromHost('www.example.org')).toBe('main');
      expect(arctoSiteFromHost('arcto.markets')).toBe('main');
    });
    it('ignores values that are not http(s) URLs', () => {
      vi.stubEnv('PUBLIC_APP_ORIGIN', 'javascript:alert(1)');
      vi.stubEnv('PUBLIC_MAIN_ORIGIN', 'not a url');
      expect(configuredOrigins()).toEqual({ main: 'https://arcto.markets', app: 'https://app.arcto.markets' });
    });
  });
});

describe('page ownership (lib/site.ts resolveRoute)', () => {
  it('main owns docs, status and about (no legal or contact pages: open source)', () => {
    for (const path of ['/docs', '/docs/trading/fees', '/uptime', '/about']) {
      expect(arctoSiteForPath(path), path).toBe('main');
    }
  });
  it('the app owns the account, Markets and every mode path', () => {
    for (const path of ['/account', '/markets', '/markets/calls', '/calls', '/packs', '/on-air', '/earn', '/social']) expect(arctoSiteForPath(path), path).toBe('app');
  });
  it('"/", APIs, files and unknown paths belong to both sites (a 404 where they are)', () => {
    for (const path of ['/', '/api/stats/daily', '/_astro/a.js', '/robots.txt', '/sitemap.xml', '/manifest.webmanifest', '/sw.js', '/favicon.svg', '/og/default.png', '/.well-known/security.txt', '/access', '/dev-markets', '/nope']) {
      expect(arctoSiteForPath(path), path).toBeNull();
    }
  });
  it('the removed swap pages have no owner any more', () => {
    for (const path of ['/swap', '/watchlist', '/tracker', '/portfolio', '/picosafety', '/activity', '/wrapped', '/smart-money', '/perps', '/perps/BTC', '/aster', '/spot', '/hyperliquid-spot', '/leaderboard', '/shadows', '/buckets']) expect(arctoSiteForPath(path), path).toBeNull();
  });
  it('final paths: old Markets paths', () => {
    expect(resolveRoute('/account/', '')).toEqual({ site: 'app', path: '/account/', search: '' });
    expect(resolveRoute('/account/x', '?a=1')).toEqual({ site: 'app', path: '/account', search: '?a=1' });
    expect(resolveRoute('/markets', '?x=1')).toEqual({ site: 'app', path: '/', search: '?x=1' });
    expect(resolveRoute('/markets/packs', '')).toEqual({ site: 'app', path: '/baskets', search: '?tab=ready' });
    expect(resolveRoute('/markets/rivals', '')).toEqual({ site: 'app', path: '/trade', search: '?what=versus' });
    expect(resolveRoute('/rivals', '')).toEqual({ site: 'app', path: '/trade', search: '?what=versus' });
    expect(resolveRoute('/markets/logbook', '')).toEqual({ site: 'app', path: '/history', search: '' });
    expect(resolveRoute('/history', '?tab=tax')).toEqual({ site: 'app', path: '/history', search: '?tab=tax' });
    // A removed mode (Jars, 5 Dec 2026): its old addresses land on the hub.
    expect(resolveRoute('/markets/jars', '')).toEqual({ site: 'app', path: '/', search: '' });
    expect(resolveRoute('/jars', '?ref=ARCTO-AB12')).toEqual({ site: 'app', path: '/', search: '?ref=ARCTO-AB12' });
  });
});

describe('cross-site redirects (lib/site.ts siteRedirect)', () => {
  const go = (href: string, site: ArctoSite) => siteRedirect(new URL(href), site, 'GET');

  it('a page on the wrong site → 301 to the owning site, same path and query', () => {
    expect(go('https://app.arcto.markets/docs/fees?x=1', 'app')).toEqual({ location: 'https://arcto.markets/docs/fees?x=1', status: 301 });
    expect(go('https://app.arcto.markets/uptime', 'app')).toEqual({ location: 'https://arcto.markets/uptime', status: 301 });
    for (const gone of ['/terms-and-conditions', '/privacy-and-gdpr-policy', '/cookies-policy', '/contact']) expect(go(`https://app.arcto.markets${gone}`, 'app'), gone).toBeNull();
    expect(go('https://arcto.markets/account', 'main')).toEqual({ location: 'https://app.arcto.markets/account', status: 301 });
    expect(go('https://arcto.markets/calls?market=BTC&ref=ARCTO-1', 'main')).toEqual({ location: 'https://app.arcto.markets/trade?market=BTC&ref=ARCTO-1', status: 301 });
  });

  it('/markets/* and old mode paths → the app, in one hop', () => {
    expect(go('https://arcto.markets/calls?market=BTC&call=up', 'main')).toEqual({ location: 'https://app.arcto.markets/trade?market=BTC&call=up', status: 301 });
    expect(go('https://arcto.markets/markets/calls', 'main')).toEqual({ location: 'https://app.arcto.markets/trade', status: 301 });
    expect(go('https://app.arcto.markets/markets', 'app')).toEqual({ location: 'https://app.arcto.markets/', status: 301 });
    expect(go('https://app.arcto.markets/calls?market=ETH', 'app')).toEqual({ location: 'https://app.arcto.markets/trade?market=ETH', status: 301 });
  });

  it('pages on their own site, "/" and other methods stay', () => {
    expect(go('https://app.arcto.markets/trade?market=BTC', 'app')).toBeNull();
    expect(go('https://app.arcto.markets/earn?tab=mirror', 'app')).toBeNull();
    expect(go('https://app.arcto.markets/history', 'app')).toBeNull();
    expect(go('https://app.arcto.markets/history?tab=tax', 'app')).toBeNull();
    expect(go('https://app.arcto.markets/logbook', 'app')).toEqual({ location: 'https://app.arcto.markets/history', status: 301 });
    expect(go('https://arcto.markets/tax-pack?ref=ARCTO-1', 'main')).toEqual({ location: 'https://app.arcto.markets/history?tab=tax&ref=ARCTO-1', status: 301 });
    expect(go('https://app.arcto.markets/account', 'app')).toBeNull();
    expect(go('https://arcto.markets/', 'main')).toBeNull();
    expect(go('https://app.arcto.markets/?market=BTC', 'app')).toBeNull();
    expect(go('https://arcto.markets/api/stats/daily', 'main')).toBeNull();
    expect(go('https://arcto.markets/watchlist', 'main')).toBeNull();
    expect(siteRedirect(new URL('https://arcto.markets/account'), 'main', 'POST')).toBeNull();
  });

  it('one hop: the target is never redirected again', () => {
    const cases: Array<[string, ArctoSite]> = [
      ['https://arcto.markets/packs?ref=R', 'main'],
      ['https://arcto.markets/climb?ref=R', 'main'],
      ['https://app.arcto.markets/docs', 'app'],
      ['https://arcto.markets/account?x=1', 'main'],
      ['https://arcto.markets/markets/on-air', 'main'],
      ['https://arcto.markets/markets/cruise', 'main'],
    ];
    for (const [href, site] of cases) {
      const first = siteRedirect(new URL(href), site, 'GET');
      expect(first, href).not.toBeNull();
      const next = new URL(first!.location);
      expect(siteRedirect(next, arctoSiteFromHost(next.host), 'GET'), `${href} → ${next}`).toBeNull();
    }
  });

  it('local: the dev server with ?site= (302, so the switch never sticks in a cache), query kept, one hop', () => {
    const first = go('http://localhost:4321/docs?x=1', 'app');
    expect(first).toEqual({ location: 'http://localhost:4321/docs?x=1&site=main', status: 302 });
    const next = new URL(first!.location);
    expect(siteRedirect(next, arctoSiteForRequest(next).site, 'GET')).toBeNull();
    expect(go('http://localhost:4321/calls?market=BTC', 'main')).toEqual({ location: 'http://localhost:4321/trade?market=BTC&site=app', status: 302 });
    // A page already on the chosen site stays, ?site= and all.
    expect(go('http://localhost:4321/docs?site=main', 'main')).toBeNull();
    // Renamed on the same site: no ?site= needed.
    expect(go('http://localhost:4321/calls?market=BTC', 'app')).toEqual({ location: 'http://localhost:4321/trade?market=BTC', status: 302 });
  });

  it('links between sites: full origins; local ones carry ?site=', () => {
    const origins = configuredOrigins();
    expect(siteUrlFor('app', '/?market=BTC', origins, false)).toBe('https://app.arcto.markets/?market=BTC');
    expect(siteUrlFor('main', '/docs#fees', arctoOrigins(new URL('http://localhost:4321')), true)).toBe('http://localhost:4321/docs?site=main#fees');
    // An old site name from a caller not moved yet lands on the app instead of throwing.
    expect(siteUrlFor('perps' as ArctoSite, '/x', origins, false)).toBe('https://app.arcto.markets/x');
  });
});

describe('public links (lib/site.ts publicUrl)', () => {
  it('go to the owning site', () => {
    expect(publicUrl('/calls?market=BTC&call=up')).toBe('https://app.arcto.markets/trade?market=BTC&call=up');
    expect(publicUrl('/uptime')).toBe('https://arcto.markets/uptime');
    expect(publicUrl('/?install=1')).toBe('https://app.arcto.markets/?install=1');
  });
});

describe('cookies', () => {
  it('sessions are host-only on both sites', () => {
    for (const host of ['arcto.markets', 'app.arcto.markets', 'localhost']) expect(sessionCookieDomain(host)).toBeUndefined();
  });
});

describe('Privy per site (lib/privy-config.ts): one app, on the app only', () => {
  const env = { PUBLIC_PRIVY_APP_ID: 'one', PUBLIC_PRIVY_APP_ID_PERPS: 'perps-app', PUBLIC_PRIVY_APP_ID_SWAPS: 'swaps-app' };
  it('none on main; the app gets the one id (_PERPS first, PUBLIC_PRIVY_APP_ID as the fallback)', () => {
    expect(privyAppIdForSite('main', env)).toBeNull();
    expect(privyAppIdForSite('app', env)).toBe('perps-app');
    expect(privyAppIdForSite('app', { PUBLIC_PRIVY_APP_ID: ' one ' })).toBe('one');
    expect(privyAppIdForSite('app', { PUBLIC_PRIVY_APP_ID: 'one', PUBLIC_PRIVY_APP_ID_PERPS: '  ' })).toBe('one');
    expect(privyAppIdForSite('app', { PUBLIC_PRIVY_APP_ID_SWAPS: 'swaps-app' })).toBeNull();
    expect(privyAppIdForSite('app', {})).toBeNull();
  });
  it('login methods: the app email + Google, main none; every app account gets a created EVM wallet', () => {
    expect(privyLoginMethodsForSite('app')).toEqual(['email', 'google']);
    expect(privyLoginMethodsForSite('main')).toEqual([]);
    expect(privyCreatesEvmWallet('app')).toBe(true);
    expect(privyCreatesEvmWallet('main')).toBe(false);
  });
});

/** Calls an endpoint the way Astro does (only url and request are read). */
const call = async (handler: (context: never) => Response | Promise<Response>, href: string, cookie?: string) => {
  const request = new Request(href, cookie ? { headers: { cookie } } : undefined);
  return handler({ url: new URL(href), request } as never);
};

describe('manifest, sitemap and robots per site', () => {
  it('manifest: "Arcto" with id "/" on both sites (new hosts: no earlier installs to keep)', async () => {
    const main = await (await call(manifestGet as never, 'https://arcto.markets/manifest.webmanifest')).json();
    const app = await (await call(manifestGet as never, 'https://app.arcto.markets/manifest.webmanifest')).json();
    expect([main.name, main.short_name, main.id]).toEqual(['Arcto', 'Arcto', '/']);
    expect([app.name, app.short_name, app.id]).toEqual(['Arcto', 'Arcto', '/']);
    for (const manifest of [main, app]) expect(manifest.start_url).toBe('/?src=pwa');
    expect(main.shortcuts.map((s: { name: string }) => s.name)).toEqual(['Docs']);
    expect(app.shortcuts.map((s: { name: string }) => s.name)).toEqual(['Markets', 'Account']);
    // Local: the ?site= cookie picks the manifest.
    const local = await (await call(manifestGet as never, 'http://localhost:4321/manifest.webmanifest', `${SITE_COOKIE}=main`)).json();
    expect(local.shortcuts[0].name).toBe('Docs');
  });

  it('sitemap: each site lists only its pages; docs only on main (Markets docs included); every live mode’s home on the app', async () => {
    const urls = async (href: string) => [...(await (await call(sitemapGet as never, href)).text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
    const main = await urls('https://arcto.markets/sitemap.xml');
    expect(main).toContain('https://arcto.markets/');
    expect(main).toContain('https://arcto.markets/docs/trading/fees');
    expect(main).toContain('https://arcto.markets/uptime');
    expect(main).not.toContain('https://arcto.markets/terms-and-conditions');
    expect(main).toContain('https://arcto.markets/docs/markets/calls');
    const app = await urls('https://app.arcto.markets/sitemap.xml');
    // Phase 5: the hub, then each live mode's home page once (the places, History).
    const appPaths = ['/', ...new Set(LIVE_MODES.map((mode) => mode.home.split('?')[0]))];
    expect(app).toEqual(appPaths.map((path) => `https://app.arcto.markets${path}`));
    expect(sitemapPaths('app')).toEqual(appPaths);
    expect(sitemapPaths('main', ['a/b'])).toContain('/docs/a/b');
  });

  it('robots: each host names its own sitemap; the app keeps /account out', async () => {
    const app = await (await call(robotsGet as never, 'https://app.arcto.markets/robots.txt')).text();
    expect(app).toContain('Sitemap: https://app.arcto.markets/sitemap.xml');
    expect(app).toContain('Disallow: /account');
    const main = await (await call(robotsGet as never, 'https://arcto.markets/robots.txt')).text();
    expect(main).toContain('Sitemap: https://arcto.markets/sitemap.xml');
    expect(main).not.toContain('/account');
  });
});
