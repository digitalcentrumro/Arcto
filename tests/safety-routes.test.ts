import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from 'jose';
import { getAddress } from 'viem';

/** /api/perps-account/safety and /safety-limits (Arcto v2 step 6). Never a real database, Privy or Hyperliquid. */

const PERPS_APP = 'cmx5ktl4y00ep0gkzwgvy5fq4';
const shared = vi.hoisted(() => ({ keys: null as unknown }));
vi.mock('../src/server/db', () => ({ database: () => null, ensureDatabaseSchema: async () => undefined, normalizeAccountAddress: (a: string) => a.toLowerCase() }));
vi.mock('../src/server/privy-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/server/privy-auth')>();
  return { ...actual, privyAppId: () => PERPS_APP, privyIdentity: (a: unknown, i?: unknown) => actual.privyIdentity(a, i, { appId: PERPS_APP, keys: shared.keys as never }) };
});

const { memoryPerpsStore, setPerpsStoreForTests, PERPS_SESSION_COOKIE_SECURE, hashToken } = await import('../src/server/perps-accounts');
const { memorySafetyStore, setSafetyStoreForTests, clearLossCacheForTests, ADDRESS_DELAY_MS } = await import('../src/server/safety');
const { setSafetyApiForTests } = await import('../src/server/safety-api');
const { PrivyUnavailable } = await import('../src/server/privy-api');
const { stepUpHeader, testWallet } = await import('./fixtures/step-up');
const sessionRoute = await import('../src/pages/api/perps-account/session');
const safetyRoute = await import('../src/pages/api/perps-account/safety');
const limitsRoute = await import('../src/pages/api/perps-account/safety-limits');

const PERPS = 'https://app.arcto.markets';
// A new account per test: the per-account rate limits are in memory and outlive a test.
let ADDR = '0x1111111111111111111111111111111111111111';
const SPACE2 = '0x3333333333333333333333333333333333333333';
const DEST = '0x4444444444444444444444444444444444444444';
const NOW = Date.UTC(2026, 11, 6, 15, 0, 0);
let DID = 'did:privy:safety0';
/** The account's embedded wallet (its address is ADDR): signs the step-up proofs. */
let WALLET: ReturnType<typeof testWallet>;
let counter = 0;
let ipCounter = 0;
let privateKey: CryptoKey;
let store: ReturnType<typeof memoryPerpsStore>;
let safety: ReturnType<typeof memorySafetyStore>;
let api: { mfa: boolean | 'down'; alerts: string[]; loss: number | 'down' };

beforeAll(async () => {
  const pair = await generateKeyPair('ES256', { extractable: true });
  privateKey = pair.privateKey as CryptoKey;
  shared.keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'ES256' }] }) as JWTVerifyGetKey;
});
beforeEach(() => {
  store = memoryPerpsStore();
  setPerpsStoreForTests(store);
  safety = memorySafetyStore();
  setSafetyStoreForTests(safety);
  clearLossCacheForTests();
  DID = `did:privy:safety${++counter}`;
  WALLET = testWallet();
  ADDR = WALLET.address;
  api = { mfa: true, alerts: [], loss: 12.5 };
  setSafetyApiForTests({
    mfaOn: async () => { if (api.mfa === 'down') throw new PrivyUnavailable(); return api.mfa; },
    ledgerWithdrawn: async () => false,
    alert: async (_account, title) => { api.alerts.push(title); },
    info: async <T,>(body: Record<string, unknown>) => {
      if (api.loss === 'down') throw new Error('hl down');
      if (body.type === 'perpDexs') return [null, { name: 'xyz' }, { name: 'io' }] as T;
      return (body.type === 'userFillsByTime' ? [{ coin: 'BTC', closedPnl: String(-api.loss), fee: '0' }] : { assetPositions: [] }) as T;
    },
    network: 'testnet',
    now: () => NOW,
  });
});
afterEach(() => { setSafetyApiForTests(null); setSafetyStoreForTests(undefined); });

const sign = (claims: Record<string, unknown>) => new SignJWT(claims).setProtectedHeader({ alg: 'ES256', kid: 'k1' })
  .setIssuer('privy.io').setAudience(PERPS_APP).setSubject(DID).setIssuedAt().setExpirationTime('1h').sign(privateKey);
type Handler = (context: never) => Response | Promise<Response>;
/**
 * The step-up proof (x-arcto-step-up) book changes carry: by default a real one, signed by the account's wallet, for
 * add and remove; `stepUp: null` sends none, a string sends that header.
 */
async function call(handler: unknown, url: string, init: { method?: string; body?: unknown; cookie?: string; stepUp?: string | null } = {}) {
  const headers: Record<string, string> = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36' };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  const action = (init.body as { action?: unknown } | undefined)?.action;
  const stepUp = init.stepUp !== undefined ? init.stepUp
    : url === SAFETY && (action === 'add' || action === 'remove') ? await stepUpHeader(WALLET, action === 'add' ? 'safety.add' : 'safety.remove') : null;
  if (stepUp) headers['x-arcto-step-up'] = stepUp;
  if (init.cookie) headers.cookie = init.cookie;
  const request = new Request(url, { method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  return (handler as Handler)({ request, url: new URL(url), clientAddress: `198.51.100.${(ipCounter++ % 250) + 1}` } as never);
}
async function signIn() {
  const body = {
    accessToken: await sign({ sid: `sid-${counter}` }),
    identityToken: await sign({ linked_accounts: JSON.stringify([{ type: 'email', address: 'x@y.z' }, { type: 'wallet', address: ADDR, chain_type: 'ethereum', wallet_client_type: 'privy' }]) }),
  };
  const response = await call(sessionRoute.POST, `${PERPS}/api/perps-account/session`, { method: 'POST', body });
  const token = /__Host-arcto_perps_session=([^;]+)/.exec(response.headers.get('set-cookie') ?? '')?.[1] ?? '';
  expect(token).not.toBe('');
  return { cookie: `${PERPS_SESSION_COOKIE_SECURE}=${token}`, token };
}
const SAFETY = `${PERPS}/api/perps-account/safety`;
const LIMITS = `${PERPS}/api/perps-account/safety-limits`;

describe('shared rate limits', () => {
  it('junk sign-ins and junk book changes from many addresses can’t use up the shared limit: a real user still gets in', async () => {
    // More than the sign-in and safety-write shared capacities (30 and 20), each from its own address.
    for (let i = 0; i < 40; i++) {
      expect((await call(sessionRoute.POST, `${PERPS}/api/perps-account/session`, { method: 'POST', body: { accessToken: 'junk', identityToken: 'junk' } })).status).toBe(401);
      expect((await call(safetyRoute.POST, SAFETY, { method: 'POST', body: { action: 'remove', address: DEST }, stepUp: null })).status).toBe(401);
    }
    const { cookie } = await signIn();
    store.accounts[0].createdAt = new Date(NOW - 7 * 86_400_000);
    expect((await call(safetyRoute.POST, SAFETY, { method: 'POST', cookie, body: { action: 'add', address: DEST } })).status).toBe(200);
  });
});

describe('safety routes · guards', () => {
  it('404 off the perps site; 401 without a session; Cache-Control no-store', async () => {
    for (const [handler, method] of [[safetyRoute.GET, 'GET'], [safetyRoute.POST, 'POST'], [limitsRoute.GET, 'GET'], [limitsRoute.POST, 'POST']] as const) {
      const off = await call(handler, 'https://arcto.markets/api/perps-account/safety?site=swaps', { method, body: method === 'POST' ? { action: 'add' } : undefined });
      expect(off.status).toBe(404);
      const none = await call(handler, method === 'GET' ? SAFETY : LIMITS, { method, body: method === 'POST' ? { action: 'add', wallet: ADDR, limitUsd: 50 } : undefined });
      expect(none.status).toBe(401);
      expect(none.headers.get('cache-control')).toBe('no-store');
    }
  });
  it('400 on bad bodies; 503 without storage (fail closed)', async () => {
    const { cookie } = await signIn();
    expect((await call(safetyRoute.POST, SAFETY, { method: 'POST', cookie, body: { action: 'nope' } })).status).toBe(400);
    expect((await call(limitsRoute.GET, `${LIMITS}?wallet=zz`, { cookie })).status).toBe(400);
    setSafetyStoreForTests(null);
    expect((await call(safetyRoute.GET, SAFETY, { cookie })).status).toBe(503);
    expect((await call(safetyRoute.POST, SAFETY, { method: 'POST', cookie, body: { action: 'add', address: DEST } })).status).toBe(503);
    expect((await call(limitsRoute.POST, LIMITS, { method: 'POST', cookie, body: { wallet: ADDR, limitUsd: 50 } })).status).toBe(503);
  });
});

describe('safety routes · address book', () => {
  it('add needs 2FA (403 needsMfa; 503 when Privy is down), then is ready in 24 h; remove is instant', async () => {
    const { cookie } = await signIn();
    store.accounts[0].createdAt = new Date(NOW - 7 * 86_400_000);
    api.mfa = false;
    const refused = await call(safetyRoute.POST, SAFETY, { method: 'POST', cookie, body: { action: 'add', address: DEST } });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: 'Turn on 2FA first.', needsMfa: true });
    api.mfa = 'down';
    expect((await call(safetyRoute.POST, SAFETY, { method: 'POST', cookie, body: { action: 'add', address: DEST } })).status).toBe(503);
    api.mfa = true;
    const added = await call(safetyRoute.POST, SAFETY, { method: 'POST', cookie, body: { action: 'add', address: DEST, label: 'Ledger' } });
    expect(added.status).toBe(200);
    const body = await added.json();
    expect(body).toMatchObject({ instant: false, address: { label: 'Ledger', ready: false, readyAt: new Date(NOW + ADDRESS_DELAY_MS).toISOString() } });
    expect(api.alerts).toEqual(['New withdrawal address']);
    expect(store.eventLog.at(-1)).toMatchObject({ kind: 'withdraw_address_added', address: ADDR, device: expect.any(String) });
    const read = await (await call(safetyRoute.GET, SAFETY, { cookie })).json();
    expect(read.addresses).toHaveLength(1);
    expect(read.spaces).toEqual([{ wallet: getAddress(ADDR), name: 'Main', main: true, limitUsd: null, nextLimitUsd: null, nextFrom: null }]);
    const removed = await call(safetyRoute.POST, SAFETY, { method: 'POST', cookie, body: { action: 'remove', address: DEST } });
    expect(await removed.json()).toEqual({ addresses: [] });
    expect((await call(safetyRoute.POST, SAFETY, { method: 'POST', cookie, body: { action: 'remove', address: DEST } })).status).toBe(404);
  });
  it('add and remove need a step-up signed by this account’s wallet (a session cookie alone is not enough); renaming doesn’t', async () => {
    const { cookie } = await signIn();
    store.accounts[0].createdAt = new Date(NOW - 7 * 86_400_000);
    const again = { error: 'Confirm with your two-step code again.', needsStepUp: true };
    // (6 writes: the per-account write limit.)
    const body = { action: 'add', address: DEST };
    const none = await call(safetyRoute.POST, SAFETY, { method: 'POST', cookie, body, stepUp: null });
    expect(none.status).toBe(401);
    expect(await none.json()).toEqual(again);
    // Signed by another wallet, or made for removing: refused.
    expect((await call(safetyRoute.POST, SAFETY, { method: 'POST', cookie, body, stepUp: await stepUpHeader(testWallet(), 'safety.add', ADDR) })).status).toBe(401);
    expect((await call(safetyRoute.POST, SAFETY, { method: 'POST', cookie, body, stepUp: await stepUpHeader(WALLET, 'safety.remove') })).status).toBe(401);
    expect((await call(safetyRoute.POST, SAFETY, { method: 'POST', cookie, body: { action: 'remove', address: DEST }, stepUp: null })).status).toBe(401);
    expect(safety.book).toHaveLength(0);
    const proof = await stepUpHeader(WALLET, 'safety.add');
    expect((await call(safetyRoute.POST, SAFETY, { method: 'POST', cookie, body, stepUp: proof })).status).toBe(200);
    // Used once: the same proof can't add another address.
    expect((await call(safetyRoute.POST, SAFETY, { method: 'POST', cookie, body: { action: 'add', address: SPACE2 }, stepUp: proof })).status).toBe(401);
    expect(safety.book).toHaveLength(1);
  });
  it('renaming needs no step-up', async () => {
    const { cookie } = await signIn();
    store.accounts[0].createdAt = new Date(NOW - 7 * 86_400_000);
    expect((await call(safetyRoute.POST, SAFETY, { method: 'POST', cookie, body: { action: 'add', address: DEST } })).status).toBe(200);
    const renamed = await call(safetyRoute.POST, SAFETY, { method: 'POST', cookie, body: { action: 'label', address: DEST, label: 'Cold' }, stepUp: null });
    expect(renamed.status).toBe(200);
    expect((await renamed.json()).addresses[0]).toMatchObject({ label: 'Cold' });
  });
  it('first-hour rule is re-checked under the store lock: two adds at once, only one is instant', async () => {
    const { cookie } = await signIn();
    store.accounts[0].createdAt = new Date(NOW - 10 * 60_000);
    const other = '0x5555555555555555555555555555555555555555';
    const answers = await Promise.all([DEST, other].map(async (address) => (await call(safetyRoute.POST, SAFETY, { method: 'POST', cookie, body: { action: 'add', address } })).json()));
    expect(answers.map((a) => a.instant).sort()).toEqual([false, true]);
    expect(safety.book.filter((row) => row.readyAt.getTime() <= NOW)).toHaveLength(1);
    // Store level: an account that ever had an address (removed too) never gets the instant row.
    const fresh = memorySafetyStore();
    await fresh.addAddress({ account: 'a', address: DEST, label: '', createdAt: new Date(NOW), readyAt: new Date(NOW) });
    await fresh.removeAddress('a', DEST);
    expect(await fresh.addAddress({ account: 'a', address: other, label: '', createdAt: new Date(NOW), readyAt: new Date(NOW) }, { firstOnly: true })).toBe('delayed');
    expect(fresh.book.find((row) => row.address === other)?.readyAt.getTime()).toBe(NOW + ADDRESS_DELAY_MS);
  });
  it('first address within an hour of sign-up: ready now', async () => {
    const { cookie } = await signIn();
    store.accounts[0].createdAt = new Date(NOW - 10 * 60_000);
    const added = await (await call(safetyRoute.POST, SAFETY, { method: 'POST', cookie, body: { action: 'add', address: DEST } })).json();
    expect(added).toMatchObject({ instant: true, address: { ready: true } });
  });
  it('refuses the account’s own Space as a destination', async () => {
    const { cookie } = await signIn();
    const answer = await call(safetyRoute.POST, SAFETY, { method: 'POST', cookie, body: { action: 'add', address: ADDR } });
    expect(answer.status).toBe(400);
  });
});

describe('safety routes · loss limits', () => {
  it('set per Space (own only), read with today’s loss, looser waits until 00:00 UTC', async () => {
    const { cookie, token } = await signIn();
    await store.addAccountWallet({ account: ADDR, address: SPACE2, index: 1, name: 'Degen' });
    expect((await call(limitsRoute.POST, LIMITS, { method: 'POST', cookie, body: { wallet: DEST, limitUsd: 50 } })).status).toBe(403);
    expect((await call(limitsRoute.POST, LIMITS, { method: 'POST', cookie, body: { wallet: SPACE2, limitUsd: 3 } })).status).toBe(400);
    const set = await (await call(limitsRoute.POST, LIMITS, { method: 'POST', cookie, body: { wallet: SPACE2, limitUsd: 100 } })).json();
    expect(set).toMatchObject({ applies: 'now', limit: { limitUsd: 100 } });
    const looser = await (await call(limitsRoute.POST, LIMITS, { method: 'POST', cookie, body: { wallet: SPACE2, limitUsd: null } })).json();
    expect(looser).toMatchObject({ applies: 'tomorrow', limit: { limitUsd: 100, nextLimitUsd: null, nextFrom: '2026-12-07T00:00:00.000Z' } });
    expect(store.eventLog.filter((e) => e.kind === ('loss_limit_set' as never))).toHaveLength(2);
    // The session's Space by default (main), another of the account's by ?wallet=.
    expect(await (await call(limitsRoute.GET, LIMITS, { cookie })).json()).toMatchObject({ limitUsd: null, lossUsd: 12.5, reached: false });
    api.loss = 150;
    expect(await (await call(limitsRoute.GET, `${LIMITS}?wallet=${SPACE2}`, { cookie })).json()).toMatchObject({ limitUsd: 100, lossUsd: 150, reached: true });
    expect((await call(limitsRoute.GET, `${LIMITS}?wallet=${DEST}`, { cookie })).status).toBe(403);
    // The session working in Space 2.
    await store.setSessionWallet(hashToken(decodeURIComponent(token)), ADDR, SPACE2);
    clearLossCacheForTests();
    api.loss = 'down';
    expect(await (await call(limitsRoute.GET, LIMITS, { cookie })).json()).toMatchObject({ wallet: '0x3333333333333333333333333333333333333333', limitUsd: 100, lossUsd: null, reached: false });
    const all = await (await call(safetyRoute.GET, SAFETY, { cookie })).json();
    expect(all.spaces.map((s: { name: string; limitUsd: number | null }) => [s.name, s.limitUsd])).toEqual([['Main', null], ['Degen', 100]]);
  });
});
