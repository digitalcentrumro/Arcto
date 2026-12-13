import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from 'jose';

/** /api/perps-account/code-prefs: which actions ask for the two-step code. Never a real database or Privy. */

const PERPS_APP = 'cmx5ktl4y00ep0gkzwgvy5fq4';
const shared = vi.hoisted(() => ({ keys: null as unknown }));
vi.mock('../src/server/db', () => ({ database: () => null, ensureDatabaseSchema: async () => undefined, normalizeAccountAddress: (a: string) => a.toLowerCase() }));
vi.mock('../src/server/privy-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/server/privy-auth')>();
  return { ...actual, privyAppId: () => PERPS_APP, privyIdentity: (a: unknown, i?: unknown) => actual.privyIdentity(a, i, { appId: PERPS_APP, keys: shared.keys as never }) };
});

const { memoryPerpsStore, setPerpsStoreForTests, PERPS_SESSION_COOKIE_SECURE } = await import('../src/server/perps-accounts');
const { memoryCodePrefsStore, setCodePrefsStoreForTests } = await import('../src/server/code-prefs');
const { parseCodePrefs, relaxes, DEFAULT_CODE_PREFS } = await import('../src/lib/code-prefs');
const { stepUpHeader, testWallet } = await import('./fixtures/step-up');
const sessionRoute = await import('../src/pages/api/perps-account/session');
const route = await import('../src/pages/api/perps-account/code-prefs');

const PERPS = 'https://app.arcto.markets';
const URL_ = `${PERPS}/api/perps-account/code-prefs`;
let DID = 'did:privy:code0';
let WALLET: ReturnType<typeof testWallet>;
let counter = 0;
let ip = 0;
let privateKey: CryptoKey;
let store: ReturnType<typeof memoryPerpsStore>;
let prefs: ReturnType<typeof memoryCodePrefsStore>;

beforeAll(async () => {
  const pair = await generateKeyPair('ES256', { extractable: true });
  privateKey = pair.privateKey as CryptoKey;
  shared.keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'ES256' }] }) as JWTVerifyGetKey;
});
beforeEach(() => {
  store = memoryPerpsStore();
  setPerpsStoreForTests(store);
  prefs = memoryCodePrefsStore();
  setCodePrefsStoreForTests(prefs);
  DID = `did:privy:code${++counter}`;
  WALLET = testWallet();
});
afterEach(() => { setCodePrefsStoreForTests(null); });

const sign = (claims: Record<string, unknown>) => new SignJWT(claims).setProtectedHeader({ alg: 'ES256', kid: 'k1' })
  .setIssuer('privy.io').setAudience(PERPS_APP).setSubject(DID).setIssuedAt().setExpirationTime('1h').sign(privateKey);
async function call(handler: unknown, url: string, init: { method?: string; body?: unknown; cookie?: string; stepUp?: string } = {}) {
  const headers: Record<string, string> = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36' };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.stepUp) headers['x-arcto-step-up'] = init.stepUp;
  if (init.cookie) headers.cookie = init.cookie;
  const request = new Request(url, { method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  return (handler as (c: never) => Promise<Response>)({ request, url: new URL(url), clientAddress: `198.51.100.${(ip++ % 250) + 1}` } as never);
}
async function signIn() {
  const body = {
    accessToken: await sign({ sid: `sid-${counter}` }),
    identityToken: await sign({ linked_accounts: JSON.stringify([{ type: 'email', address: 'x@y.z' }, { type: 'wallet', address: WALLET.address, chain_type: 'ethereum', wallet_client_type: 'privy' }]) }),
  };
  const response = await call(sessionRoute.POST, `${PERPS}/api/perps-account/session`, { method: 'POST', body });
  const token = /__Host-arcto_perps_session=([^;]+)/.exec(response.headers.get('set-cookie') ?? '')?.[1] ?? '';
  expect(token).not.toBe('');
  return `${PERPS_SESSION_COOKIE_SECURE}=${token}`;
}

describe('code choices (lib/code-prefs.ts)', () => {
  it('everything asks by default; only a real false switches one off; unknown keys are dropped', () => {
    expect(parseCodePrefs(null)).toEqual(DEFAULT_CODE_PREFS);
    expect(parseCodePrefs({ withdraw: false, 'vault.join': 'no', 'safety.add': false })).toEqual({ ...DEFAULT_CODE_PREFS, withdraw: false });
    expect(relaxes(DEFAULT_CODE_PREFS, { ...DEFAULT_CODE_PREFS, withdraw: false })).toBe(true);
    expect(relaxes({ ...DEFAULT_CODE_PREFS, withdraw: false }, DEFAULT_CODE_PREFS)).toBe(false);
  });
});

describe('/api/perps-account/code-prefs', () => {
  it('401 without a session; 404 off the perps site', async () => {
    expect((await call(route.GET, URL_)).status).toBe(401);
    expect((await call(route.GET, 'https://arcto.markets/api/perps-account/code-prefs?site=swaps')).status).toBe(404);
  });

  it('switching a code off needs a step-up proof; switching it back on does not; changes go to the security history', async () => {
    const cookie = await signIn();
    expect(await (await call(route.GET, URL_, { cookie })).json()).toEqual({ prefs: DEFAULT_CODE_PREFS });
    const off = { ...DEFAULT_CODE_PREFS, withdraw: false };
    const refused = await call(route.POST, URL_, { method: 'POST', cookie, body: { prefs: off } });
    expect(refused.status).toBe(401);
    expect(await refused.json()).toMatchObject({ needsStepUp: true });
    // A proof for another action doesn't count.
    expect((await call(route.POST, URL_, { method: 'POST', cookie, body: { prefs: off }, stepUp: await stepUpHeader(WALLET, 'safety.add') })).status).toBe(401);
    const saved = await call(route.POST, URL_, { method: 'POST', cookie, body: { prefs: off }, stepUp: await stepUpHeader(WALLET, 'security.relax') });
    expect(saved.status).toBe(200);
    expect((await (await call(route.GET, URL_, { cookie })).json()).prefs.withdraw).toBe(false);
    // Back on: no proof needed.
    expect((await call(route.POST, URL_, { method: 'POST', cookie, body: { prefs: DEFAULT_CODE_PREFS } })).status).toBe(200);
    expect((await prefs.get(WALLET.address)).withdraw).toBe(true);
    expect((await store.events(WALLET.address, 50)).filter((e) => e.kind === 'code_prefs_changed')).toHaveLength(2);
  });

  it('no database: 503 (the browser keeps asking for everything)', async () => {
    const cookie = await signIn();
    setCodePrefsStoreForTests(null);
    expect((await call(route.GET, URL_, { cookie })).status).toBe(503);
  });
});
