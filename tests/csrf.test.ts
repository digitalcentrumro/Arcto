import { afterEach, describe, expect, it } from 'vitest';
import { crossSiteApiWrite, ourOrigins } from '../src/server/csrf';

const req = (url: string, method: string, origin?: string | null) =>
  ({ request: new Request(url, { method, headers: origin == null ? {} : { origin } }), url: new URL(url) });
const blocked = (url: string, method: string, origin?: string | null) => { const r = req(url, method, origin); return crossSiteApiWrite(r.request, r.url); };

describe('CSRF insurance: API writes from other sites are refused (middleware → 403)', () => {
  const env = { main: process.env.PUBLIC_MAIN_ORIGIN, app: process.env.PUBLIC_APP_ORIGIN };
  afterEach(() => { process.env.PUBLIC_MAIN_ORIGIN = env.main; process.env.PUBLIC_APP_ORIGIN = env.app; if (env.main === undefined) delete process.env.PUBLIC_MAIN_ORIGIN; if (env.app === undefined) delete process.env.PUBLIC_APP_ORIGIN; });

  it('our two sites (and www.) may write; other origins, null and junk may not', () => {
    const api = 'https://app.arcto.markets/api/social/follow';
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(blocked(api, method, 'https://app.arcto.markets')).toBe(false);
      expect(blocked(api, method, 'https://arcto.markets')).toBe(false);
      expect(blocked(api, method, 'https://evil.example')).toBe(true);
    }
    expect(blocked(api, 'POST', 'https://www.arcto.markets')).toBe(false);
    expect(blocked(api, 'POST', 'null')).toBe(true);
    expect(blocked(api, 'POST', 'not a url')).toBe(true);
    expect(blocked(api, 'POST', 'https://app.arcto.markets.evil.example')).toBe(true);
    expect(blocked(api, 'POST', 'http://app.arcto.markets')).toBe(true);
    expect(blocked(api, 'POST', 'https://app.arcto.markets:8443')).toBe(true);
    expect(blocked(api, 'POST', 'https://app.arcto.markets/path')).toBe(true);
  });

  it('no Origin (server to server, Telegram webhook) passes; reads and pages are never checked', () => {
    expect(blocked('https://app.arcto.markets/api/telegram/webhook', 'POST')).toBe(false);
    expect(blocked('https://app.arcto.markets/api/social/follow', 'GET', 'https://evil.example')).toBe(false);
    expect(blocked('https://app.arcto.markets/api/social/follow', 'OPTIONS', 'https://evil.example')).toBe(false);
    expect(blocked('https://app.arcto.markets/trade', 'POST', 'https://evil.example')).toBe(false);
    expect(blocked('https://app.arcto.markets/apix', 'POST', 'https://evil.example')).toBe(false);
    expect(blocked('https://app.arcto.markets/api', 'POST', 'https://evil.example')).toBe(true);
  });

  it('configured origins count; locally the dev origins on the same port', () => {
    process.env.PUBLIC_APP_ORIGIN = 'https://beta.example.org';
    expect(blocked('https://beta.example.org/api/x', 'POST', 'https://beta.example.org')).toBe(false);
    expect(ourOrigins(new URL('https://beta.example.org/api/x')).has('https://beta.example.org')).toBe(true);
    expect(blocked('http://localhost:4321/api/x', 'POST', 'http://localhost:4321')).toBe(false);
    expect(blocked('http://localhost:4321/api/x', 'POST', 'http://127.0.0.1:4321')).toBe(false);
    expect(blocked('http://localhost:4321/api/x', 'POST', 'http://app.localhost:4321')).toBe(false);
    expect(blocked('http://localhost:4321/api/x', 'POST', 'http://localhost:5555')).toBe(true);
    expect(blocked('http://localhost:4321/api/x', 'POST', 'https://evil.example')).toBe(true);
    expect(blocked('https://example-web.up.railway.app/api/x', 'POST', 'https://example-web.up.railway.app')).toBe(false);
    expect(blocked('https://example-web.up.railway.app/api/x', 'POST', 'https://other.up.railway.app')).toBe(true);
    // A public request never accepts a local origin.
    expect(blocked('https://app.arcto.markets/api/x', 'POST', 'http://localhost:4321')).toBe(true);
  });
});
