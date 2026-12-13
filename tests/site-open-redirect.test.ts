import { describe, expect, it } from 'vitest';
import { arctoSiteForRequest, configuredOrigins, siteRedirect, siteUrlFor, type ArctoSite } from '../src/lib/site';

/** Review 5 Dec: a doubled leading slash must never turn a redirect into a protocol-relative (off-origin) URL. */
describe('redirects never leave our origins', () => {
  const origins = Object.values(configuredOrigins()).map((o) => new URL(o).origin);
  const cases = ['//docs', '//about', '/\\docs', '/\\/evil.com', '///uptime?x=1', '//perps', '//markets/calls', '//account', '//evil.com/docs', '/%2F%2Fevil.com', '//calls?market=BTC'];
  const hosts: Array<[string, ArctoSite]> = [['https://arcto.markets', 'main'], ['https://app.arcto.markets', 'app']];
  for (const [host, site] of hosts) {
    for (const path of cases) {
      it(`${host}${path}`, () => {
        const target = siteRedirect(new URL(`${host}${path}`), site, 'GET');
        if (!target) return;
        expect(origins).toContain(new URL(target.location).origin);
        expect(target.location.startsWith('https://')).toBe(true);
      });
    }
  }

  it('locally the redirect stays on the dev server', () => {
    for (const path of cases) {
      const url = new URL(`http://localhost:4400${path}`);
      const target = siteRedirect(url, arctoSiteForRequest(url).site, 'GET');
      if (!target) continue;
      expect(new URL(target.location).origin, path).toBe('http://localhost:4400');
    }
  });

  it('links between sites never leave our origins either', () => {
    for (const path of ['//evil.com', '/\\evil.com', '\\\\evil.com/x', 'evil.com']) {
      expect(new URL(siteUrlFor('main', path, configuredOrigins(), false)).origin, path).toBe('https://arcto.markets');
      expect(new URL(siteUrlFor('app', path, configuredOrigins(), false)).origin, path).toBe('https://app.arcto.markets');
    }
  });

  it('the local ?site= switch is never carried off localhost', () => {
    const target = siteRedirect(new URL('https://app.arcto.markets/docs?site=app&x=1'), 'app', 'GET');
    expect(target?.location).toBe('https://arcto.markets/docs?x=1');
  });
});
