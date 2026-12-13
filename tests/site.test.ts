import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as site from '../src/lib/site';
import {
  arctoPageSite, isAppSiteRequest, isInstalledAppRequest, isOneSiteRequest, isPhoneUserAgent, publicUrl, sharedCookieDomain, siteRedirect,
} from '../src/lib/site';
import { sessionCookieHeaders } from '../src/server/session';
import { arctoPrivyAppId } from '../src/lib/privy-config';
import { perpsPrivyAppId } from '../src/components/perps-account/privy-perps-config';

const read = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');

describe('removed APIs stay removed (plan §17: perps only, two sites)', () => {
  it('no old two-value API, no swaps site, no picoswap.xyz redirect', () => {
    for (const name of ['siteFromHost', 'siteForRequest', 'siteOrigins', 'siteForPath', 'crossSiteRedirect', 'pageSiteForRequest', 'currentSite', 'siteHref',
      'toLegacySite', 'fromLegacySite', 'parseSite', 'legacyDomainRedirect', 'legacyRedirectEnabled', 'isLegacyHost', 'LEGACY_BASE_DOMAIN']) {
      expect(name in site, name).toBe(false);
    }
    expect(site.ARCTO_SITES).toEqual(['main', 'app']);
    expect(read('src/middleware.ts')).not.toMatch(/legacyDomainRedirect|LEGACY_DOMAIN_REDIRECT|LEGACY_BASE_DOMAIN/);
    expect(read('astro.config.mjs')).not.toMatch(/picoswap\.xyz|swaps\.arcto|perps\.arcto/);
  });

  it('picoswap.xyz hosts get no special treatment: they are not Arcto hosts (served as the app, no redirect, no shared cookie)', () => {
    expect(site.arctoSiteFromHost('picoswap.xyz')).toBe('app');
    expect(siteRedirect(new URL('https://picoswap.xyz/'), 'app', 'GET')).toBeNull();
    expect(sharedCookieDomain('picoswap.xyz')).toBeUndefined();
    expect(sharedCookieDomain('app.picoswap.xyz')).toBeUndefined();
  });
});

describe('cookies (lib/site.ts, server/session.ts)', () => {
  it('shares settings cookies on .arcto.markets in production only', () => {
    expect(sharedCookieDomain('arcto.markets')).toBe('.arcto.markets');
    expect(sharedCookieDomain('www.arcto.markets')).toBe('.arcto.markets');
    expect(sharedCookieDomain('app.arcto.markets')).toBe('.arcto.markets');
    expect(sharedCookieDomain('evil-arcto.markets')).toBeUndefined();
    expect(sharedCookieDomain('arcto.markets.evil.com')).toBeUndefined();
    expect(sharedCookieDomain('localhost')).toBeUndefined();
    expect(sharedCookieDomain('app.localhost')).toBeUndefined();
    expect(sharedCookieDomain('example-production.up.railway.app')).toBeUndefined();
  });

  it('sets a host-only session cookie after clearing the old shared copy', () => {
    const prod = sessionCookieHeaders(new URL('https://app.arcto.markets/api/perps-account/session'), 'tok', 60);
    expect(prod.at(-1)).toBe('arcto_session=tok; HttpOnly; SameSite=Strict; Path=/; Max-Age=60; Secure');
    expect(prod.slice(0, -1).every((line) => line.includes('Max-Age=0'))).toBe(true);
    expect(prod.some((line) => line.startsWith('arcto_session=;') && line.includes('Domain=.arcto.markets'))).toBe(true);
    expect(prod.some((line) => line.startsWith('picoswap_session='))).toBe(false);
    const local = sessionCookieHeaders(new URL('http://localhost:4321/api/perps-account/session'), 'tok', 60);
    expect(local.at(-1)).toBe('arcto_session=tok; HttpOnly; SameSite=Strict; Path=/; Max-Age=60');
    expect(local.some((line) => line.includes('Domain='))).toBe(false);
    const signOut = sessionCookieHeaders(new URL('https://arcto.markets/api/account/session'), '', 0);
    expect(signOut.every((line) => line.includes('Max-Age=0'))).toBe(true);
    expect(signOut.some((line) => line.startsWith('arcto_session=;') && line.includes('Path=/;') && !line.includes('Domain='))).toBe(true);
  });
});

describe('public links (lib/site.ts publicUrl)', () => {
  it('points every path at the site that owns it, final path included; anything else at the app', () => {
    expect(publicUrl('/calls')).toBe('https://app.arcto.markets/trade');
    expect(publicUrl('/trade?market=BTC&call=up&ref=ARCTO-1')).toBe('https://app.arcto.markets/trade?market=BTC&call=up&ref=ARCTO-1');
    expect(publicUrl('/?ref=mila')).toBe('https://app.arcto.markets/?ref=mila');
    expect(publicUrl('/account')).toBe('https://app.arcto.markets/account');
    expect(publicUrl('/docs/trading/fees')).toBe('https://arcto.markets/docs/trading/fees');
    expect(publicUrl('/uptime#now')).toBe('https://arcto.markets/uptime#now');
    expect(site.appOrigin()).toBe('https://app.arcto.markets');
  });
});

describe('phones and the installed app (lib/site.ts)', () => {
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
  it('phones are known by user agent (the page marks them for its stylesheets)', () => {
    const pixel = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36';
    const tablet = 'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
    const googlebot = 'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
    expect(isPhoneUserAgent(iphone)).toBe(true);
    expect(isPhoneUserAgent(pixel)).toBe(true);
    expect(isPhoneUserAgent(tablet)).toBe(false);
    expect(isPhoneUserAgent(googlebot)).toBe(false);
    expect(isOneSiteRequest(new Request('https://app.arcto.markets/', { headers: { 'sec-ch-ua-mobile': '?1' } }))).toBe(true);
    expect(isOneSiteRequest(new Request('https://app.arcto.markets/', { headers: { 'user-agent': tablet } }))).toBe(false);
  });
  it('the installed app is known from the start URL or the visit cookie', () => {
    expect(isInstalledAppRequest(new URL('https://app.arcto.markets/?src=pwa'))).toBe(true);
    expect(isInstalledAppRequest(new URL('https://app.arcto.markets/calls'), 'a=1; arcto_installed=1')).toBe(true);
    expect(isInstalledAppRequest(new URL('https://app.arcto.markets/calls'), 'a=1')).toBe(false);
  });
  it('phones get the site of the host, like desktops', () => {
    const phone = (url: string) => new Request(url, { headers: { 'user-agent': iphone } });
    expect(arctoPageSite(new URL('https://arcto.markets/'), phone('https://arcto.markets/'))).toBe('main');
    expect(arctoPageSite(new URL('https://app.arcto.markets/'), phone('https://app.arcto.markets/'))).toBe('app');
  });
  it('the perps-account APIs live on the app site only', () => {
    expect(isAppSiteRequest(new URL('https://app.arcto.markets/api/perps-account/me'), new Request('https://app.arcto.markets/api/perps-account/me'))).toBe(true);
    expect(isAppSiteRequest(new URL('https://arcto.markets/api/perps-account/me'), new Request('https://arcto.markets/api/perps-account/me'))).toBe(false);
    const local = new Request('http://localhost:4321/api/perps-account/me', { headers: { cookie: 'arcto_site=main' } });
    expect(isAppSiteRequest(new URL(local.url), local)).toBe(false);
  });
});

describe('one Privy app (lib/privy-config.ts)', () => {
  it('the shell and the account provider pick the same id: _PERPS first (the id the server checks), then PUBLIC_PRIVY_APP_ID', () => {
    const cases: Array<Record<string, string>> = [
      { PUBLIC_PRIVY_APP_ID_PERPS: 'perps', PUBLIC_PRIVY_APP_ID: 'old' },
      { PUBLIC_PRIVY_APP_ID: ' one ' },
      { PUBLIC_PRIVY_APP_ID_PERPS: '  ', PUBLIC_PRIVY_APP_ID: 'one' },
      {},
    ];
    for (const env of cases) expect(arctoPrivyAppId(env) ?? '', JSON.stringify(env)).toBe(perpsPrivyAppId(env));
    expect(arctoPrivyAppId({ PUBLIC_PRIVY_APP_ID_SWAPS: 'swaps-app' })).toBeNull();
  });
});

describe('settings both sites share (lib/shared-prefs.ts)', () => {
  it('names the cookies and reads them from a Cookie header', async () => {
    const { prefCookieName, readCookieValue, THEME_KEY } = await import('../src/lib/shared-prefs');
    expect(prefCookieName('arcto:theme')).toBe('arcto_theme');
    expect(prefCookieName('arcto:sound-muted')).toBe('arcto_sound_muted');
    expect(prefCookieName('arcto:consent')).toBe('arcto_consent');
    expect(prefCookieName(THEME_KEY)).toBe('arcto_theme');
    expect(readCookieValue('a=1; arcto_theme=light; b=2', 'arcto_theme')).toBe('light');
    expect(readCookieValue('arcto_consent=%7B%22analytics%22%3Afalse%7D', 'arcto_consent')).toBe('{"analytics":false}');
    expect(readCookieValue('arcto_theme_x=light', 'arcto_theme')).toBeNull();
    expect(readCookieValue(null, 'arcto_theme')).toBeNull();
  });
});
