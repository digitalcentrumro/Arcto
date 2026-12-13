import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from 'jose';

const PERPS_APP = 'cmx5ktl4y00ep0gkzwgvy5fq4';
const shared = vi.hoisted(() => ({
  keys: null as unknown,
  // Never a real database: a fake pool that records queries and answers from `rows`.
  queries: [] as Array<{ sql: string; params: unknown[] }>,
  rows: [] as Array<Record<string, unknown>>,
  dbOn: false,
  prepared: [] as string[],
  // Auto trading: the live key's limits (null = no key) and every step-up check the route made.
  limits: null as null | { maxTradeUsd: number; maxDayUsd: number },
  stepUps: [] as string[],
}));

vi.mock('../src/server/db', () => ({
  database: () => (shared.dbOn ? { query: async (sql: string, params: unknown[] = []) => { shared.queries.push({ sql, params }); return { rows: shared.rows, rowCount: shared.rows.length }; } } : null),
  ensureDatabaseSchema: async () => undefined,
  normalizeAccountAddress: (a: string) => a.toLowerCase(),
}));
vi.mock('../src/server/privy-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/server/privy-auth')>();
  return {
    ...actual,
    privyAppId: () => PERPS_APP,
    privyIdentity: (a: unknown, i?: unknown) => actual.privyIdentity(a, i, { appId: PERPS_APP, keys: shared.keys as never }),
  };
});
vi.mock('../src/server/server-key', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/server/server-key')>();
  return {
    ...actual,
    serverKeyEnabled: () => true,
    prepareServerKey: async (user: string) => { shared.prepared.push(user); return { agentAddress: '0x9999999999999999999999999999999999999999' }; },
    serverKeyStatus: async (user: string) => (shared.limits ? { available: true, active: true, user, limits: shared.limits } : { available: true, active: false, user }),
    setServerKeyLimits: async () => true,
    turnOffServerKey: async () => ({ ok: true }),
  };
});
// The step-up itself is tested in step-up.test.ts (and for real in safety/deletion routes); here only who asks for it.
vi.mock('../src/server/step-up', () => ({
  checkStepUp: async (request: Request, expected: { account: string; action: string }, options: { consume?: boolean } = {}) => {
    shared.stepUps.push(`${expected.action}:${expected.account}:${options.consume === false ? 'peek' : 'use'}`);
    return request.headers.get('x-arcto-step-up') === 'ok';
  },
  consumeStepUp: async () => undefined,
}));

const accounts = await import('../src/server/perps-accounts');
const { memoryPerpsStore, setPerpsStoreForTests, PERPS_SESSION_COOKIE, PERPS_SESSION_COOKIE_SECURE } = accounts;
const { setPrivyFetchForTests } = await import('../src/server/privy-api');
const { sessionAccount } = await import('../src/server/session');
const sessionRoute = await import('../src/pages/api/perps-account/session');
const meRoute = await import('../src/pages/api/perps-account/me');
const usernameRoute = await import('../src/pages/api/perps-account/username');
const mfaRoute = await import('../src/pages/api/perps-account/mfa');
const securityRoute = await import('../src/pages/api/perps-account/security');
const eventsRoute = await import('../src/pages/api/perps-account/events');
const geoRoute = await import('../src/pages/api/geo');
const serverKeyRoute = await import('../src/pages/api/server-key');
const { ATTEST_VERSION } = await import('../src/lib/perps-attest');

// A new Privy user per test: the per-account rate limits are in memory and outlive a test.
let DID = 'did:privy:routes0';
let didCounter = 0;
const ADDR = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';
const PERPS = 'https://app.arcto.markets';
let privateKey: CryptoKey;
let store: ReturnType<typeof memoryPerpsStore>;
let ipCounter = 0;

beforeAll(async () => {
  const pair = await generateKeyPair('ES256', { extractable: true });
  privateKey = pair.privateKey as CryptoKey;
  shared.keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'ES256' }] }) as JWTVerifyGetKey;
});
beforeEach(() => {
  store = memoryPerpsStore();
  setPerpsStoreForTests(store);
  DID = `did:privy:routes${++didCounter}`;
  shared.queries.length = 0;
  shared.rows = [];
  shared.dbOn = false;
  shared.prepared.length = 0;
  shared.limits = null;
  shared.stepUps.length = 0;
});

const sign = (claims: Record<string, unknown>, sub: string = DID) => new SignJWT(claims).setProtectedHeader({ alg: 'ES256', kid: 'k1' })
  .setIssuer('privy.io').setAudience(PERPS_APP).setSubject(sub).setIssuedAt().setExpirationTime('1h').sign(privateKey);
const tokens = async (wallet = ADDR) => ({
  accessToken: await sign({ sid: 'sid-1' }),
  identityToken: await sign({ linked_accounts: JSON.stringify([{ type: 'email', address: 'x@y.z' }, { type: 'wallet', address: wallet, chain_type: 'ethereum', wallet_client_type: 'privy' }]) }),
});

type Handler = (context: never) => Response | Promise<Response>;
async function call(handler: Handler | undefined, url: string, init: { method?: string; body?: unknown; cookie?: string; stepUp?: string } = {}) {
  const headers: Record<string, string> = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36' };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.stepUp) headers['x-arcto-step-up'] = init.stepUp;
  if (init.cookie) headers.cookie = init.cookie;
  const request = new Request(url, { method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  // A fresh client IP per call, so the per-IP limits never decide a test.
  return handler!({ request, url: new URL(url), clientAddress: `198.51.100.${(ipCounter++ % 250) + 1}` } as never);
}
const cookieOf = (response: Response) => response.headers.get('set-cookie') ?? '';
async function signIn() {
  const response = await call(sessionRoute.POST as Handler, `${PERPS}/api/perps-account/session`, { method: 'POST', body: { ...(await tokens()), address: OTHER } });
  const token = /__Host-arcto_perps_session=([^;]+)/.exec(cookieOf(response))?.[1] ?? '';
  // https (the perps host) uses the "__Host-" name; http (localhost) the plain one.
  return { response, token, cookie: `${PERPS_SESSION_COOKIE_SECURE}=${token}`, localCookie: `${PERPS_SESSION_COOKIE}=${token}` };
}

describe('route guard', () => {
  const routes: Array<[string, Handler | undefined, string]> = [
    ['session', sessionRoute.GET as Handler, 'GET'], ['session', sessionRoute.POST as Handler, 'POST'], ['session', sessionRoute.DELETE as Handler, 'DELETE'],
    ['me', meRoute.GET as Handler, 'GET'], ['username', usernameRoute.GET as Handler, 'GET'], ['username', usernameRoute.POST as Handler, 'POST'],
    ['mfa', mfaRoute.POST as Handler, 'POST'], ['security', securityRoute.GET as Handler, 'GET'], ['security', securityRoute.POST as Handler, 'POST'],
    ['events', eventsRoute.POST as Handler, 'POST'],
  ];
  it('every /api/perps-account/* route is 404 on the swaps and main hosts (main site)', async () => {
    for (const host of ['https://arcto.markets', 'https://www.arcto.markets']) {
      for (const [name, handler, method] of routes) {
        const response = await call(handler, `${host}/api/perps-account/${name}?site=swaps`, { method, body: method === 'GET' ? undefined : {} });
        expect(response.status, `${method} ${host} ${name}`).toBe(404);
        expect(response.headers.get('cache-control')).toBe('no-store');
      }
    }
  });
  it('answers on localhost with ?site=app', async () => {
    const response = await call(sessionRoute.GET as Handler, 'http://localhost:4321/api/perps-account/session?site=app');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ authenticated: false });
  });
});

describe('session exchange', () => {
  it('verifies the tokens, ignores a body address and sets the host-only cookie', async () => {
    const { response } = await signIn();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ address: ADDR, username: null, mfaOn: false });
    expect(body.suggested).toMatch(/^[a-z]+_[a-z]+\d+$/);
    const cookie = cookieOf(response);
    expect(cookie).toMatch(/^__Host-arcto_perps_session=[A-Za-z0-9_-]{43};/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain('Secure');
    expect(cookie).not.toMatch(/Domain=/i);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
  it('refuses bad tokens (401) and an identity token as the access token', async () => {
    const t = await tokens();
    expect((await call(sessionRoute.POST as Handler, `${PERPS}/api/perps-account/session`, { method: 'POST', body: { accessToken: 'x.y.z', identityToken: t.identityToken } })).status).toBe(401);
    expect((await call(sessionRoute.POST as Handler, `${PERPS}/api/perps-account/session`, { method: 'POST', body: { accessToken: t.identityToken } })).status).toBe(401);
  });
  it('needs Content-Type application/json (400 otherwise)', async () => {
    const request = new Request(`${PERPS}/api/perps-account/session`, { method: 'POST', body: JSON.stringify(await tokens()), headers: { 'content-type': 'text/plain' } });
    const response = await (sessionRoute.POST as Handler)({ request, url: new URL(request.url), clientAddress: '203.0.113.9' } as never);
    expect(response.status).toBe(400);
  });
  it('503 (not 401) when Privy’s key set can’t be read', async () => {
    const saved = shared.keys;
    shared.keys = async () => { throw new TypeError('fetch failed'); };
    try {
      const response = await call(sessionRoute.POST as Handler, `${PERPS}/api/perps-account/session`, { method: 'POST', body: await tokens() });
      expect(response.status).toBe(503);
    } finally { shared.keys = saved; }
  });
  it('409 {retry} while the wallet is being made; 401 {revoked} after sign-out-everywhere', async () => {
    const noWallet = { accessToken: await sign({ sid: 'sid-1' }), identityToken: await sign({ linked_accounts: '[]' }) };
    const retry = await call(sessionRoute.POST as Handler, `${PERPS}/api/perps-account/session`, { method: 'POST', body: noWallet });
    expect(retry.status).toBe(409);
    expect(await retry.json()).toMatchObject({ retry: true });
    await signIn();
    await store.setSecurity(ADDR, { revokedSids: ['sid-1'] });
    const revoked = await call(sessionRoute.POST as Handler, `${PERPS}/api/perps-account/session`, { method: 'POST', body: await tokens() });
    expect(revoked.status).toBe(401);
    expect(await revoked.json()).toMatchObject({ revoked: true });
  });
  it('GET renews the session; DELETE signs out', async () => {
    const { cookie } = await signIn();
    const check = await call(sessionRoute.GET as Handler, `${PERPS}/api/perps-account/session`, { cookie });
    expect(await check.json()).toMatchObject({ authenticated: true, address: ADDR });
    expect(cookieOf(check)).toContain('Max-Age=604800');
    const out = await call(sessionRoute.DELETE as Handler, `${PERPS}/api/perps-account/session`, { method: 'DELETE', cookie });
    expect(out.status).toBe(204);
    expect(cookieOf(out)).toContain('Max-Age=0');
    expect(await (await call(sessionRoute.GET as Handler, `${PERPS}/api/perps-account/session`, { cookie })).json()).toEqual({ authenticated: false });
  });
});

describe('account routes', () => {
  it('need a session (401)', async () => {
    expect((await call(meRoute.GET as Handler, `${PERPS}/api/perps-account/me`)).status).toBe(401);
    expect((await call(usernameRoute.POST as Handler, `${PERPS}/api/perps-account/username`, { method: 'POST', body: { username: 'abc' } })).status).toBe(401);
  });
  it('me, username, events, mfa (dev), security', async () => {
    const { cookie, localCookie } = await signIn();
    const me = await (await call(meRoute.GET as Handler, `${PERPS}/api/perps-account/me`, { cookie })).json();
    expect(me).toMatchObject({ address: ADDR, username: null, canChangeUsernameAt: null, mfa: { on: false }, signInMethods: ['email'] });
    expect((await (await call(usernameRoute.GET as Handler, `${PERPS}/api/perps-account/username?check=admin`, { cookie })).json()).available).toBe(false);
    expect(await (await call(usernameRoute.GET as Handler, `${PERPS}/api/perps-account/username?check=Polar_Fox`, { cookie })).json()).toEqual({ available: true, username: 'polar_fox' });
    const set = await call(usernameRoute.POST as Handler, `${PERPS}/api/perps-account/username`, { method: 'POST', cookie, body: { username: 'polar_fox' } });
    expect(await set.json()).toEqual({ username: 'polar_fox', canChangeUsernameAt: null });
    expect((await call(usernameRoute.POST as Handler, `${PERPS}/api/perps-account/username`, { method: 'POST', cookie, body: { username: 'x' } })).status).toBe(400);
    expect((await call(eventsRoute.POST as Handler, `${PERPS}/api/perps-account/events`, { method: 'POST', cookie, body: { kind: 'mfa_on' } })).status).toBe(400);
    expect((await call(eventsRoute.POST as Handler, `${PERPS}/api/perps-account/events`, { method: 'POST', cookie, body: { kind: 'export_opened', detail: { step: 1 } } })).status).toBe(200);
    expect(store.eventLog.at(-1)).toMatchObject({ kind: 'export_opened', source: 'client', address: ADDR });
    // Without the app secret only local dev trusts the client: 503 on the perps host, trusted on localhost.
    expect((await call(mfaRoute.POST as Handler, `${PERPS}/api/perps-account/mfa`, { method: 'POST', cookie, body: { on: true, methods: ['totp'] } })).status).toBe(503);
    expect(await (await call(mfaRoute.POST as Handler, 'http://localhost:4321/api/perps-account/mfa?site=app', { method: 'POST', cookie: localCookie, body: { on: true, methods: ['totp'] } })).json()).toMatchObject({ on: true, methods: ['totp'] });
    const security = await (await call(securityRoute.GET as Handler, `${PERPS}/api/perps-account/security`, { cookie })).json();
    expect(security.sessions).toHaveLength(1);
    expect(security.sessions[0]).toMatchObject({ current: true, device: 'Chrome on Windows' });
    expect(security.sessions[0].id).toMatch(/^[a-f0-9]{16}$/);
    expect(security.events.map((e: { kind: string }) => e.kind)).toContain('mfa_on');
    const all = await call(securityRoute.POST as Handler, `${PERPS}/api/perps-account/security`, { method: 'POST', cookie, body: { action: 'revoke-all' } });
    expect(await all.json()).toEqual({ revoked: 1, signedOut: true });
    expect(cookieOf(all)).toContain('Max-Age=0');
  });
  it('mfa fails closed in production without the secret, even on localhost', async () => {
    const { localCookie } = await signIn();
    vi.stubEnv('NODE_ENV', 'production');
    try {
      expect((await call(mfaRoute.POST as Handler, 'http://localhost:4321/api/perps-account/mfa?site=app', { method: 'POST', cookie: localCookie, body: { on: true } })).status).toBe(503);
    } finally { vi.unstubAllEnvs(); }
  });
});

describe('sessionAccount keeps the sites apart', () => {
  it('app: only the perps cookie and perps rows; an old wallet-session cookie is ignored without touching the database', async () => {
    const { cookie } = await signIn();
    shared.dbOn = true;
    expect(await sessionAccount(new Request(`${PERPS}/api/push`, { headers: { cookie } }))).toEqual({ address: ADDR, namespace: 'eip155' });
    expect(await sessionAccount(new Request(`${PERPS}/api/push`, { headers: { cookie: `arcto_session=${'a'.repeat(43)}` } }))).toBeNull();
    expect(shared.queries).toHaveLength(0);
  });
  it('main: nobody is signed in there (no wallet sessions since plan §17), whatever the cookie or the rows say', async () => {
    const { cookie } = await signIn();
    const token = cookie.split('=')[1];
    shared.dbOn = true;
    expect(await sessionAccount(new Request('https://arcto.markets/api/push', { headers: { cookie } }))).toBeNull();
    for (const site of ['perps', 'swaps', null]) {
      shared.rows = [{ address: OTHER, namespace: 'eip155', site }];
      expect(await sessionAccount(new Request('https://arcto.markets/api/push', { headers: { cookie: `arcto_session=${token}` } }))).toBeNull();
    }
    expect(shared.queries).toHaveLength(0);
  });
});

describe('geo attest on perps', () => {
  it('is perps-only: 404 on other hosts, whatever the body says', async () => {
    shared.dbOn = true;
    const { cookie } = await signIn();
    for (const host of ['https://arcto.markets', 'https://www.arcto.markets']) {
      expect((await call(geoRoute.POST as Handler, `${host}/api/geo`, { method: 'POST', cookie, body: { address: ADDR, version: ATTEST_VERSION } })).status).toBe(404);
    }
    expect(shared.queries.filter((q) => q.sql.includes('arcto_perps_attestations'))).toHaveLength(0);
  });
  it('writes the session address, never the body address; 401 without a session', async () => {
    shared.dbOn = true;
    expect((await call(geoRoute.POST as Handler, `${PERPS}/api/geo`, { method: 'POST', body: { address: OTHER, version: ATTEST_VERSION } })).status).toBe(401);
    const { cookie } = await signIn();
    const response = await call(geoRoute.POST as Handler, `${PERPS}/api/geo`, { method: 'POST', cookie, body: { address: OTHER, version: ATTEST_VERSION } });
    expect(response.status).toBe(200);
    const insert = shared.queries.find((q) => q.sql.includes('arcto_perps_attestations'));
    expect(insert?.params[0]).toBe(ADDR);
  });
});

describe('server key: perps app only', () => {
  const prepare = (address: string, cookie?: string, host = PERPS, stepUp: string | undefined = 'ok') => call(serverKeyRoute.POST as Handler, `${host}/api/server-key`, {
    method: 'POST', cookie, stepUp, body: { action: 'prepare', address, limits: { maxTradeUsd: 50, maxDayUsd: 200 }, days: 30 },
  });
  const privyMfa = (methods: string[]) => {
    vi.stubEnv('PRIVY_APP_SECRET_PERPS', 'test-secret');
    setPrivyFetchForTests((async () => Response.json({ id: DID, linked_accounts: [], mfa_methods: methods.map((type) => ({ type })) })) as typeof fetch);
  };
  const reset = () => { vi.unstubAllEnvs(); setPrivyFetchForTests(null); };

  it('404 on every other host, even for a perps account address with its session cookie', async () => {
    const { cookie } = await signIn();
    for (const host of ['https://arcto.markets', 'https://www.arcto.markets']) {
      expect((await prepare(ADDR, cookie, host)).status).toBe(404);
      expect((await call(serverKeyRoute.GET as Handler, `${host}/api/server-key?address=${ADDR}`, { cookie })).status).toBe(404);
      expect((await call(serverKeyRoute.POST as Handler, `${host}/api/server-key`, { method: 'POST', cookie, body: { action: 'off', address: ADDR } })).status).toBe(404);
    }
    expect(shared.prepared).toEqual([]);
  });
  it('no session → 401; another address → 403; 2FA off (Privy) → 403; 2FA on (Privy) → prepare works', async () => {
    expect((await prepare(ADDR)).status).toBe(401);
    const { cookie } = await signIn();
    expect((await prepare(OTHER, cookie)).status).toBe(403);
    try {
      privyMfa([]);
      const off = await prepare(ADDR, cookie);
      expect(off.status).toBe(403);
      expect(await off.json()).toMatchObject({ needsMfa: true });
      privyMfa(['totp']);
      expect((await prepare(ADDR, cookie)).status).toBe(200);
      expect(shared.prepared).toEqual([ADDR]);
    } finally { reset(); }
  });
  it('Privy down → 503', async () => {
    const { cookie } = await signIn();
    try {
      vi.stubEnv('PRIVY_APP_SECRET_PERPS', 'test-secret');
      setPrivyFetchForTests((async () => new Response('down', { status: 502 })) as typeof fetch);
      expect((await prepare(ADDR, cookie)).status).toBe(503);
    } finally { reset(); }
  });
  it('without the secret, a stored "2FA on" counts only in local dev', async () => {
    const { cookie, localCookie } = await signIn();
    await store.setMfa(ADDR, true, ['totp'], new Date());
    expect((await prepare(ADDR, cookie)).status).toBe(403);
    expect((await prepare(ADDR, localCookie, 'https://arcto.markets')).status).toBe(404); // not the perps site
    const local = await call(serverKeyRoute.POST as Handler, 'http://localhost:4321/api/server-key?site=app', {
      method: 'POST', cookie: localCookie, stepUp: 'ok', body: { action: 'prepare', address: ADDR, limits: { maxTradeUsd: 50, maxDayUsd: 200 }, days: 30 },
    });
    expect(local.status).toBe(200);
    vi.stubEnv('NODE_ENV', 'production');
    try {
      const prod = await call(serverKeyRoute.POST as Handler, 'http://localhost:4321/api/server-key?site=app', {
        method: 'POST', cookie: localCookie, stepUp: 'ok', body: { action: 'prepare', address: ADDR, limits: { maxTradeUsd: 50, maxDayUsd: 200 }, days: 30 },
      });
      expect(prod.status).toBe(403);
    } finally { reset(); }
  });
  it('turning on needs the step-up of the account (one proof for prepare and confirm, used up once on)', async () => {
    const { cookie } = await signIn();
    try {
      privyMfa(['totp']);
      const refused = await prepare(ADDR, cookie, PERPS, '');
      expect(refused.status).toBe(401);
      expect(await refused.json()).toEqual({ error: 'Confirm with your two-step code again.', needsStepUp: true });
      expect(shared.prepared).toEqual([]);
      expect((await prepare(ADDR, cookie)).status).toBe(200);
      expect(shared.stepUps).toEqual([`auto.on:${ADDR}:peek`, `auto.on:${ADDR}:peek`]);
      const confirm = await call(serverKeyRoute.POST as Handler, `${PERPS}/api/server-key`, { method: 'POST', cookie, body: { action: 'confirm', address: ADDR, agentAddress: OTHER } });
      expect(confirm.status).toBe(401);
    } finally { reset(); }
  });
  it('raising a limit needs the step-up; lowering (or keeping) both doesn’t', async () => {
    const { cookie } = await signIn();
    shared.limits = { maxTradeUsd: 50, maxDayUsd: 250 };
    const limits = (maxTradeUsd: number, maxDayUsd: number, stepUp?: string) => call(serverKeyRoute.POST as Handler, `${PERPS}/api/server-key`, {
      method: 'POST', cookie, stepUp, body: { action: 'limits', address: ADDR, limits: { maxTradeUsd, maxDayUsd } },
    });
    expect((await limits(25, 100)).status).toBe(200);
    expect((await limits(50, 250)).status).toBe(200);
    expect(shared.stepUps).toEqual([]);
    expect((await limits(100, 250)).status).toBe(401);
    expect((await limits(25, 500)).status).toBe(401);
    expect((await limits(100, 500, 'ok')).status).toBe(200);
    expect(shared.stepUps).toEqual([`auto.limits:${ADDR}:use`, `auto.limits:${ADDR}:use`, `auto.limits:${ADDR}:use`]);
    // No live key to compare with: counts as raising.
    shared.limits = null;
    expect((await limits(25, 100)).status).toBe(401);
  });
  it('no signed-message fallback: limits/off need the session', async () => {
    const response = await call(serverKeyRoute.POST as Handler, `${PERPS}/api/server-key`, { method: 'POST', body: { action: 'off', address: ADDR, signature: '0x00', time: new Date().toISOString() } });
    expect(response.status).toBe(401);
  });
});
