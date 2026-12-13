import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from 'jose';

/**
 * Phase 6a: several wallets per account (docs/phase6-wallets-design.md). The wallets API (ownership checks, fail closed),
 * sessionWallet() and the per-wallet routes, retention / archive / withdraw alerts keeping every wallet, Ping and On air.
 * Never a real database: the in-memory perps store and a fake pool.
 */
const PERPS_APP = 'cmx5ktl4y00ep0gkzwgvy5fq4';
const shared = vi.hoisted(() => ({
  keys: null as unknown,
  queries: [] as Array<{ sql: string; params: unknown[] }>,
  dbOn: false,
  sanctioned: new Set<string>(),
  prepared: [] as string[],
  freeStart: [] as Array<string | null>,
  tiers: [] as string[],
}));

vi.mock('../src/server/db', () => ({
  database: () => (shared.dbOn ? { query: async (sql: string, params: unknown[] = []) => { shared.queries.push({ sql, params }); return { rows: [], rowCount: 0 }; } } : null),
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
vi.mock('../src/server/sanctions', () => ({ isSanctioned: async (address: string) => shared.sanctioned.has(address) }));
vi.mock('../src/server/server-key', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/server/server-key')>();
  return { ...actual, serverKeyEnabled: () => true, serverKeyStatus: async (user: string) => { shared.prepared.push(user); return { available: true, active: false, user }; } };
});
vi.mock('../src/server/free-start', () => ({ freeStart: async (address: string | null, opts?: { scope?: string }) => { shared.freeStart.push(address); return { on: true, address, scope: opts?.scope ?? 'account' }; } }));
vi.mock('../src/server/fee-tier', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/server/fee-tier')>();
  return { ...actual, feeTierFor: async (address: string, opts: { withInvites: boolean; scope?: string }) => { shared.tiers.push(address); return { address, signedIn: opts.withInvites, scope: opts.scope ?? 'account' }; } };
});

const accounts = await import('../src/server/perps-accounts');
const { memoryPerpsStore, setPerpsStoreForTests, PERPS_SESSION_COOKIE_SECURE, MAX_ACCOUNT_WALLETS, sessionWalletOf } = accounts;
const { cleanWalletName } = await import('../src/server/account-wallets');
const { sessionAccount, sessionWallet } = await import('../src/server/session');
const { sessionWalletAddress } = await import('../src/server/markets-api');
const sessionRoute = await import('../src/pages/api/perps-account/session');
const walletsRoute = await import('../src/pages/api/perps-account/wallets');
const geoRoute = await import('../src/pages/api/geo');
const serverKeyRoute = await import('../src/pages/api/server-key');
const freeStartRoute = await import('../src/pages/api/free-start');
const tierRoute = await import('../src/pages/api/fees/tier');
const logbookRoute = await import('../src/pages/api/markets/logbook/index');
const { setAccountMapForTests, IDENTITY_ACCOUNT_MAP } = await import('../src/server/account-map');

let DID = 'did:privy:w0';
let counter = 0;
// A new main wallet per test: the per-account rate limits are in memory and outlive a test.
let MAIN = '0x1111111111111111111111111111111111111111';
const W2 = '0x3333333333333333333333333333333333333333';
const W3 = '0x4444444444444444444444444444444444444444';
const STRANGER = '0x5555555555555555555555555555555555555555';
const PERPS = 'https://app.arcto.markets';
let privateKey: CryptoKey;
let store: ReturnType<typeof memoryPerpsStore>;
let ip = 0;

beforeAll(async () => {
  const pair = await generateKeyPair('ES256', { extractable: true });
  privateKey = pair.privateKey as CryptoKey;
  shared.keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'ES256' }] }) as JWTVerifyGetKey;
});
beforeEach(() => {
  store = memoryPerpsStore();
  setPerpsStoreForTests(store);
  DID = `did:privy:w${++counter}`;
  MAIN = `0x${counter.toString(16).padStart(4, '0')}${'1'.repeat(36)}`;
  shared.queries.length = 0;
  shared.dbOn = false;
  shared.sanctioned.clear();
  shared.prepared.length = 0;
  shared.freeStart.length = 0;
  shared.tiers.length = 0;
});

type Linked = { address: string; client?: string; index?: number | null; imported?: boolean; chain?: string; connector?: string };
const sign = (claims: Record<string, unknown>, sub: string = DID) => new SignJWT(claims).setProtectedHeader({ alg: 'ES256', kid: 'k1' })
  .setIssuer('privy.io').setAudience(PERPS_APP).setSubject(sub).setIssuedAt().setExpirationTime('1h').sign(privateKey);
const tokens = async (wallets: Linked[] = [{ address: MAIN, index: 0 }], sub: string = DID) => ({
  accessToken: await sign({ sid: 'sid-1' }, sub),
  identityToken: await sign({
    linked_accounts: JSON.stringify([{ type: 'email', address: 'x@y.z' }, ...wallets.map((w) => ({
      type: 'wallet', address: w.address, chain_type: w.chain ?? 'ethereum', wallet_client_type: w.client ?? 'privy-v2',
      ...(w.index === null ? {} : { wallet_index: w.index ?? 0 }), ...(w.imported ? { imported: true } : {}),
      ...(w.connector ? { connector_type: w.connector } : {}),
    }))]),
  }, sub),
});

type Handler = (context: never) => Response | Promise<Response>;
async function call(handler: unknown, url: string, init: { method?: string; body?: unknown; cookie?: string } = {}) {
  const headers: Record<string, string> = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36' };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.cookie) headers.cookie = init.cookie;
  const request = new Request(url, { method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  return (handler as Handler)({ request, url: new URL(url), clientAddress: `203.0.113.${(ip++ % 250) + 1}` } as never);
}
async function signIn() {
  const response = await call(sessionRoute.POST, `${PERPS}/api/perps-account/session`, { method: 'POST', body: await tokens() });
  expect(response.status).toBe(200);
  const token = /__Host-arcto_perps_session=([^;]+)/.exec(response.headers.get('set-cookie') ?? '')?.[1] ?? '';
  return `${PERPS_SESSION_COOKIE_SECURE}=${token}`;
}
const API = `${PERPS}/api/perps-account/wallets`;
const register = async (cookie: string, address: string, wallets: Linked[], extra: Record<string, unknown> = {}) =>
  call(walletsRoute.POST, API, { method: 'POST', cookie, body: { action: 'register', address, name: 'Swing', ...(await tokens(wallets)), ...extra } });
const select = async (cookie: string, address: string, wallets: Linked[] | null) =>
  call(walletsRoute.POST, API, { method: 'POST', cookie, body: { action: 'select', address, ...(wallets ? await tokens(wallets) : {}) } });
const both = (extra: Linked) => [{ address: MAIN, index: 0 }, extra];
const requestFor = (cookie: string, path = '/api/markets/positions') => new Request(`${PERPS}${path}`, { headers: { cookie } });

describe('wallet names', () => {
  it('1–20 letters, digits, spaces and . _ \' -', () => {
    expect(cleanWalletName('  Swing   trades ')).toBe('Swing trades');
    expect(cleanWalletName('Été-2')).toBe('Été-2');
    for (const bad of ['', '   ', 'x'.repeat(21), '<b>', 'a/b', 42, null]) expect(cleanWalletName(bad)).toBeNull();
    expect(cleanWalletName('a\nb')).toBe('a b');
  });
});

describe('GET /api/perps-account/wallets', () => {
  it('404 off the perps site, 401 signed out', async () => {
    expect((await call(walletsRoute.GET, 'https://arcto.markets/api/perps-account/wallets')).status).toBe(404);
    expect((await call(walletsRoute.GET, API)).status).toBe(401);
  });
  it('lists the main wallet (made on first read) as active', async () => {
    const cookie = await signIn();
    const response = await call(walletsRoute.GET, API, { cookie });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ active: MAIN, wallets: [{ address: MAIN, index: 0, name: 'Main', active: true, main: true }] });
    expect(store.walletRows).toHaveLength(1);
  });
});

describe('POST register: only a wallet Privy made for THIS account', () => {
  it('registers an embedded wallet with index > 0 listed by the verified identity token; logs wallet_created', async () => {
    const cookie = await signIn();
    const response = await register(cookie, W2.toUpperCase().replace('0X', '0x'), both({ address: W2, index: 1 }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.wallets.map((w: { address: string }) => w.address)).toEqual([MAIN, W2]);
    expect(body.wallets[1]).toMatchObject({ index: 1, name: 'Swing', active: false, main: false });
    expect(store.eventLog.find((e) => e.kind === 'wallet_created')).toMatchObject({ address: MAIN, detail: { wallet: W2, index: 1 } });
    // Again: idempotent, no second row.
    expect((await register(cookie, W2, both({ address: W2, index: 1 }))).status).toBe(200);
    expect(store.walletRows.filter((w) => w.address === W2)).toHaveLength(1);
  });
  it('403 without tokens, for a wallet the token doesn’t list, index 0 / none, external or imported wallets', async () => {
    const cookie = await signIn();
    expect((await call(walletsRoute.POST, API, { method: 'POST', cookie, body: { action: 'register', address: W2 } })).status).toBe(403);
    expect((await register(cookie, W2, both({ address: W3, index: 1 }))).status).toBe(403);
    expect((await register(cookie, W2, both({ address: W2, index: 0 }))).status).toBe(403);
    expect((await register(cookie, W2, both({ address: W2, index: null }))).status).toBe(403);
    expect((await register(cookie, W2, both({ address: W2, index: 1, client: 'metamask' }))).status).toBe(403);
    expect((await register(cookie, W2, both({ address: W2, index: 1, imported: true }))).status).toBe(403);
    expect(store.walletRows.some((w) => w.address === W2)).toBe(false);
  });
  it('tokens of another Privy user never count (401 when they don’t match each other, 403 when they are someone else’s)', async () => {
    const cookie = await signIn();
    const other = await tokens(both({ address: W2, index: 1 }), 'did:privy:someone-else');
    expect((await call(walletsRoute.POST, API, { method: 'POST', cookie, body: { action: 'register', address: W2, ...other } })).status).toBe(403);
    const mine = await tokens(both({ address: W2, index: 1 }));
    const mixed = { accessToken: mine.accessToken, identityToken: other.identityToken };
    expect((await call(walletsRoute.POST, API, { method: 'POST', cookie, body: { action: 'register', address: W2, ...mixed } })).status).toBe(401);
    expect((await call(walletsRoute.POST, API, { method: 'POST', cookie, body: { action: 'register', address: W2, accessToken: 'x.y.z', identityToken: mine.identityToken } })).status).toBe(401);
  });
  it('a wallet that is someone’s account, a sanctioned wallet, or a sixth wallet is refused', async () => {
    const cookie = await signIn();
    await store.createAccount(STRANGER, 'did:privy:stranger');
    expect((await register(cookie, STRANGER, both({ address: STRANGER, index: 1 }))).status).toBe(403);
    shared.sanctioned.add(W2);
    expect((await register(cookie, W2, both({ address: W2, index: 1 }))).status).toBe(403);
    shared.sanctioned.clear();
    const extra = ['0x6666666666666666666666666666666666666666', '0x7777777777777777777777777777777777777777', '0x8888888888888888888888888888888888888888', W2];
    for (const [i, address] of extra.entries()) expect((await register(cookie, address, both({ address, index: i + 1 }))).status).toBe(200);
    expect(store.walletRows).toHaveLength(MAX_ACCOUNT_WALLETS);
    const sixth = await register(cookie, W3, both({ address: W3, index: 5 }));
    expect(sixth.status).toBe(409);
  });
  it('a wallet registered to another account stays theirs', async () => {
    store.walletRows.push({ account: STRANGER, address: W2, index: 1, name: 'x', createdAt: new Date() });
    const cookie = await signIn();
    expect((await register(cookie, W2, both({ address: W2, index: 1 }))).status).toBe(403);
  });
  it('a stale identity token: Privy’s server API is asked, for this user only (register and select)', async () => {
    const cookie = await signIn();
    const { setPrivyFetchForTests } = await import('../src/server/privy-api');
    const asked: string[] = [];
    const privyWallets = [{ address: MAIN, index: 0 }, { address: W2, index: 1 }, { address: W3, index: 2, imported: true }];
    setPrivyFetchForTests((async (url: string) => {
      asked.push(String(url));
      return new Response(JSON.stringify({ id: DID, linked_accounts: privyWallets.map((w) => ({
        type: 'wallet', address: w.address, chain_type: 'ethereum', wallet_client_type: 'privy-v2', wallet_index: w.index, ...(w.imported ? { imported: true } : {}),
      })) }), { status: 200 });
    }) as never);
    process.env.PRIVY_APP_SECRET_PERPS = 'test-secret';
    try {
      // The token lists only the main wallet (or W2 without its index): Privy itself says W2 is theirs, index 1.
      expect((await register(cookie, W2, [{ address: MAIN, index: 0 }])).status).toBe(200);
      expect(asked.at(-1)).toContain(encodeURIComponent(DID));
      expect(store.walletRows.find((w) => w.address === W2)).toMatchObject({ index: 1 });
      expect((await select(cookie, W2, [{ address: MAIN, index: 0 }])).status).toBe(200);
      // Imported keys and wallets Privy doesn't list stay refused; so do another user's tokens.
      expect((await register(cookie, W3, [{ address: MAIN, index: 0 }])).status).toBe(403);
      expect((await register(cookie, STRANGER, [{ address: MAIN, index: 0 }])).status).toBe(403);
      const other = await tokens([{ address: MAIN, index: 0 }], 'did:privy:someone-else');
      expect((await call(walletsRoute.POST, API, { method: 'POST', cookie, body: { action: 'register', address: W2, ...other } })).status).toBe(403);
      // Privy down: refuse (503), never trust the client.
      setPrivyFetchForTests((async () => new Response('', { status: 500 })) as never);
      expect((await register(cookie, '0x6666666666666666666666666666666666666666', [{ address: MAIN, index: 0 }])).status).toBe(503);
    } finally {
      delete process.env.PRIVY_APP_SECRET_PERPS;
      setPrivyFetchForTests(null);
    }
  });
  it('bad bodies: 400', async () => {
    const cookie = await signIn();
    expect((await call(walletsRoute.POST, API, { method: 'POST', cookie, body: { action: 'nope', address: W2 } })).status).toBe(400);
    expect((await register(cookie, 'not-an-address', both({ address: W2, index: 1 }))).status).toBe(400);
    expect((await register(cookie, W2, both({ address: W2, index: 1 }), { name: '<script>' })).status).toBe(400);
  });
});

describe('POST select and sessionWallet()', () => {
  it('switches this session to a registered wallet listed in the token; the account stays the main wallet', async () => {
    const cookie = await signIn();
    await register(cookie, W2, both({ address: W2, index: 1 }));
    expect(await sessionWallet(requestFor(cookie))).toEqual({ address: MAIN, account: MAIN, namespace: 'eip155' });
    const response = await select(cookie, W2, both({ address: W2, index: 1 }));
    expect(response.status).toBe(200);
    expect((await response.json()).active).toBe(W2);
    expect(await sessionWallet(requestFor(cookie))).toEqual({ address: W2, account: MAIN, namespace: 'eip155' });
    expect(await sessionWalletAddress(requestFor(cookie))).toBe(W2);
    expect(await sessionAccount(requestFor(cookie))).toEqual({ address: MAIN, namespace: 'eip155' });
    expect(store.eventLog.filter((e) => e.kind === 'wallet_selected')).toHaveLength(1);
    // Back to the main wallet: no token needed.
    expect((await select(cookie, MAIN, null)).status).toBe(200);
    expect((await sessionWallet(requestFor(cookie)))?.address).toBe(MAIN);
  });
  it('403 for a wallet not registered to this account, or one the token no longer lists', async () => {
    const cookie = await signIn();
    expect((await select(cookie, W2, both({ address: W2, index: 1 }))).status).toBe(403);
    await register(cookie, W2, both({ address: W2, index: 1 }));
    expect((await select(cookie, W2, null)).status).toBe(403);
    expect((await select(cookie, W2, [{ address: MAIN, index: 0 }])).status).toBe(403);
    expect((await sessionWallet(requestFor(cookie)))?.address).toBe(MAIN);
  });
  it('an imported key (connector_type embedded_imported) is refused at register, select and sign-in (phase 6 review #6)', async () => {
    const cookie = await signIn();
    const imported = { address: W2, index: 1, connector: 'embedded_imported' };
    expect((await register(cookie, W2, both(imported))).status).toBe(403);
    expect(store.walletRows.some((w) => w.address === W2)).toBe(false);
    // Registered while it was a created wallet, then listed as imported: no longer selectable.
    expect((await register(cookie, W2, both({ address: W2, index: 1, connector: 'embedded' }))).status).toBe(200);
    expect((await select(cookie, W2, both(imported))).status).toBe(403);
    expect((await select(cookie, W2, both({ address: W2, index: 1, imported: true }))).status).toBe(403);
    expect((await sessionWallet(requestFor(cookie)))?.address).toBe(MAIN);
    // Sign-in: a new user whose only EVM wallet is an imported key gets no account on it.
    const fresh = await call(sessionRoute.POST, `${PERPS}/api/perps-account/session`, {
      method: 'POST', body: await tokens([{ address: W3, index: 0, connector: 'embedded_imported' }], 'did:privy:imported-only'),
    });
    expect(fresh.status).toBe(409);
    expect(store.accounts.some((a) => a.address === W3)).toBe(false);
  });
  it('one session’s choice never moves another session', async () => {
    const first = await signIn();
    await register(first, W2, both({ address: W2, index: 1 }));
    const second = await signIn();
    await select(first, W2, both({ address: W2, index: 1 }));
    expect((await sessionWallet(requestFor(second)))?.address).toBe(MAIN);
  });
  it('fails closed: a chosen wallet that is no longer registered gives no wallet at all (never the main one)', async () => {
    const cookie = await signIn();
    await register(cookie, W2, both({ address: W2, index: 1 }));
    await select(cookie, W2, both({ address: W2, index: 1 }));
    store.walletRows.splice(store.walletRows.findIndex((w) => w.address === W2), 1);
    expect(await sessionWallet(requestFor(cookie))).toBeNull();
    expect(await sessionWalletAddress(requestFor(cookie))).toBeNull();
    expect((await call(logbookRoute.GET, `${PERPS}/api/markets/logbook`, { cookie })).status).toBe(401);
    expect((await call(serverKeyRoute.GET, `${PERPS}/api/server-key`, { cookie })).status).toBe(401);
    expect(sessionWalletOf({ address: MAIN, activeWallet: W2, activeWalletOk: false })).toBeNull();
    expect(sessionWalletOf({ address: MAIN, activeWallet: 'junk', activeWalletOk: true })).toBeNull();
    expect(sessionWalletOf({ address: MAIN, activeWallet: null })).toBe(MAIN);
  });
  it('no session, another site, or a broken store: null', async () => {
    expect(await sessionWallet(new Request(`${PERPS}/x`))).toBeNull();
    const cookie = await signIn();
    expect(await sessionWallet(new Request('https://arcto.markets/x', { headers: { cookie } }))).toBeNull();
    store.sessionByHash = async () => { throw new Error('db down'); };
    expect(await sessionWallet(requestFor(cookie))).toBeNull();
  });
});

describe('PATCH name', () => {
  it('renames the account’s own wallets only', async () => {
    const cookie = await signIn();
    await register(cookie, W2, both({ address: W2, index: 1 }));
    const ok = await call(walletsRoute.PATCH, API, { method: 'PATCH', cookie, body: { address: W2, name: 'Long term' } });
    expect(ok.status).toBe(200);
    expect((await ok.json()).wallets[1].name).toBe('Long term');
    expect((await call(walletsRoute.PATCH, API, { method: 'PATCH', cookie, body: { address: MAIN, name: 'Daily' } })).status).toBe(200);
    expect((await call(walletsRoute.PATCH, API, { method: 'PATCH', cookie, body: { address: W3, name: 'Mine' } })).status).toBe(404);
    expect((await call(walletsRoute.PATCH, API, { method: 'PATCH', cookie, body: { address: W2, name: '' } })).status).toBe(400);
    expect((await call(walletsRoute.PATCH, API, { method: 'PATCH', body: { address: W2, name: 'x' } })).status).toBe(401);
  });
});

describe('per-wallet routes follow the chosen wallet', () => {
  async function onWallet2() {
    const cookie = await signIn();
    await register(cookie, W2, both({ address: W2, index: 1 }));
    await select(cookie, W2, both({ address: W2, index: 1 }));
    return cookie;
  }
  it('server key: the wallet’s key; the main wallet’s address is now "another address"', async () => {
    const cookie = await onWallet2();
    expect((await call(serverKeyRoute.GET, `${PERPS}/api/server-key`, { cookie })).status).toBe(200);
    expect(shared.prepared).toEqual([W2]);
    expect((await call(serverKeyRoute.GET, `${PERPS}/api/server-key?address=${MAIN}`, { cookie })).status).toBe(403);
  });
  it('geo attest writes the wallet; free start and fee tier read the wallet', async () => {
    const cookie = await onWallet2();
    shared.dbOn = true;
    expect((await call(geoRoute.POST, `${PERPS}/api/geo`, { method: 'POST', cookie, body: { address: MAIN, version: 'v' } })).status).toBe(200);
    expect(shared.queries.find((q) => q.sql.includes('INSERT INTO arcto_perps_attestations'))?.params[0]).toBe(W2);
    await call(geoRoute.GET, `${PERPS}/api/geo?version=v`, { cookie });
    expect(shared.queries.filter((q) => q.sql.includes('SELECT 1 FROM arcto_perps_attestations')).at(-1)?.params[0]).toBe(W2);
    shared.dbOn = false;
    await call(freeStartRoute.GET, `${PERPS}/api/free-start`, { cookie });
    expect(shared.freeStart).toEqual([W2]);
    const tier = await call(tierRoute.GET, `${PERPS}/api/fees/tier`, { cookie });
    expect(await tier.json()).toMatchObject({ address: W2, signedIn: true });
  });
  it('every per-wallet route reads the wallet, and account routes stay on the account (source check)', () => {
    const read = (path: string) => readFileSync(new URL(`../src/pages/api/${path}`, import.meta.url), 'utf8');
    const perWallet = [
      'markets/positions.ts', 'markets/archive.ts', 'markets/logbook/index.ts', 'markets/logbook/note.ts', 'markets/taxpack/index.ts',
      'markets/taxpack/csv.ts', 'markets/clips/index.ts', 'markets/clips/[id].ts', 'markets/clips/preview.ts', 'server-key.ts',
      'markets/lifeline/index.ts', 'markets/moments/index.ts', 'markets/autopilot/index.ts', 'markets/mirror/copy.ts', 'markets/ping/tap.ts',
      'fees/tier.ts', 'free-start.ts', 'geo.ts', 'markets/ping/index.ts', 'markets/onair/index.ts',
    ];
    for (const path of perWallet) {
      const source = read(path);
      expect(source, path).toMatch(/sessionWallet|requirePerpsWallet|sessionWalletOf/);
      expect(source, path).not.toMatch(/\bsessionAccount\(|requirePerpsAccount\(|sessionAddress\(request\)(?!.*Wallet)/);
    }
    for (const path of ['markets/climb/index.ts', 'markets/showdown/index.ts', 'markets/crews/index.ts', 'markets/telegram.ts', 'markets/ping/device.ts', 'push.ts', 'referrals.ts']) {
      expect(read(path), path).not.toMatch(/sessionWallet/);
    }
  });
});

describe('jobs keep and watch every wallet', () => {
  it('retention: rows of a registered wallet are kept; wallets of deleted accounts go first', async () => {
    const { retentionSteps, gone } = await import('../src/server/retention');
    const steps = retentionSteps();
    expect(steps[0][0]).toBe('wallets of deleted accounts');
    expect(steps[0][1]).toMatch(/DELETE FROM arcto_account_wallets w WHERE NOT EXISTS \(SELECT 1 FROM arcto_accounts a WHERE a.address = w.account_address\)/);
    for (const [label, sql] of steps.slice(1)) {
      const accountChecks = sql.match(/NOT EXISTS \(SELECT 1 FROM arcto_accounts a WHERE a\.address = (\w+\.\w+)\)/g) ?? [];
      const walletChecks = sql.match(/NOT EXISTS \(SELECT 1 FROM arcto_account_wallets w WHERE w\.wallet_address = \w+\.\w+\)/g) ?? [];
      expect(walletChecks.length, label).toBe(accountChecks.length);
    }
    expect(steps.some(([, sql]) => sql.includes(gone('x.address')))).toBe(true);
    expect(steps.flatMap(([, sql]) => sql.match(/arcto_(lifeline_rules|moments|autopilot_rules|mirror_follows) x WHERE/g) ?? [])).toHaveLength(4);
  });
  it('retention (v2): safety, social and crew Telegram tables go with the account; registered wallets keep their rows', async () => {
    const { retentionSteps, gone } = await import('../src/server/retention');
    const all = retentionSteps().map(([, sql]) => sql).join(' ');
    for (const [table, column] of [
      ['arcto_withdraw_addresses', 'account_address'], ['arcto_loss_limits', 'wallet_address'], ['arcto_social_tails', 'sharer'],
      ['arcto_social_tail_takers', 'account'], ['arcto_copy_optin', 'account'], ['arcto_trader_follows', 'address'], ['arcto_trader_copy_events', 'address'],
    ]) expect(all, table).toContain(`DELETE FROM ${table} x WHERE ${gone(`x.${column}`)}`);
    expect(all).toMatch(/DELETE FROM arcto_crew_telegram t WHERE NOT EXISTS \(SELECT 1 FROM arcto_crews c WHERE c\.id = t\.crew_id\)/);
    expect(all).toMatch(/DELETE FROM arcto_crew_telegram_nonces WHERE at </);
    expect(all).toMatch(/DELETE FROM arcto_crew_telegram_posts WHERE at </);
    // Crews (and so their Telegram groups) go before the Telegram step.
    const labels = retentionSteps().map(([label]) => label);
    expect(labels.indexOf('crews and shared blends of deleted accounts')).toBeLessThan(labels.indexOf('crew telegram data'));
  });
  it('retention (8 Dec audit): every table holding an account’s data goes with the account', async () => {
    const { retentionSteps, gone } = await import('../src/server/retention');
    const all = retentionSteps().map(([, sql]) => sql).join(' ');
    for (const [table, column] of [
      ['arcto_ping_rules', 'address'], ['arcto_ping_alerts', 'address'], ['arcto_ping_devices', 'address'], ['arcto_push_subscriptions', 'account_address'],
      ['arcto_notifications', 'account'], ['arcto_withdraw_watch', 'account_address'], ['arcto_trade_notes', 'address'], ['arcto_fill_archive', 'address'],
      ['arcto_funding_archive', 'address'], ['arcto_archive_state', 'address'], ['arcto_mode_positions', 'address'], ['arcto_blends', 'address'],
      ['arcto_lifeline_days', 'address'], ['arcto_treat_reservations', 'account'], ['arcto_server_agents', 'user_address'], ['arcto_clips', 'address'],
      ['arcto_clip_leverage', 'address'], ['arcto_onair', 'address'], ['arcto_climb_members', 'address'], ['arcto_climb_badges', 'address'],
      ['arcto_climb_entries', 'address'], ['arcto_score_bots', 'address'], ['arcto_code_prefs', 'account'], ['arcto_perps_attestations', 'address'],
      ['arcto_username_history', 'address'],
    ]) expect(all, table).toContain(`DELETE FROM ${table} x WHERE ${gone(`x.${column}`)}`);
    // The Privacy Policy's time limits.
    expect(all).toContain(`DELETE FROM arcto_notifications WHERE created_at < now() - interval '30 days'`);
    expect(all).toContain(`DELETE FROM arcto_builder_fills WHERE created_at < now() - interval '5 years'`);
  });
  it('archive: registered wallets are due addresses too', async () => {
    const { pgArchiveStore } = await import('../src/server/markets-archive');
    const seen: string[] = [];
    const pool = { query: async (text: string) => { seen.push(text); return /to_regclass/.test(text) ? { rows: [{ accounts: true, wallets: true, positions: false }], rowCount: 1 } : { rows: [], rowCount: 0 }; } };
    await pgArchiveStore(pool as never).dueAddresses('testnet', Date.now(), 10);
    expect(seen.at(-1)).toContain('SELECT lower(wallet_address) FROM arcto_account_wallets');
    seen.length = 0;
    const without = { query: async (text: string) => { seen.push(text); return /to_regclass/.test(text) ? { rows: [{ accounts: true, wallets: false, positions: false }], rowCount: 1 } : { rows: [], rowCount: 0 }; } };
    await pgArchiveStore(without as never).dueAddresses('testnet', Date.now(), 10);
    expect(seen.at(-1)).not.toContain('arcto_account_wallets');
  });
  it('withdraw alerts: every wallet of a subscribed account; moves between own wallets aren’t alerts', async () => {
    const { withdrawWatchSql, moneyOutMessages } = await import('../src/server/withdraw-alerts');
    expect(withdrawWatchSql(true)).toContain('JOIN arcto_account_wallets w ON w.account_address = s.account');
    expect(withdrawWatchSql(false)).not.toContain('arcto_account_wallets');
    const send = [{ time: 1, delta: { type: 'send', user: MAIN, destination: W2, usdc: '50', amount: '50' } }];
    expect(moneyOutMessages(send, MAIN)).toHaveLength(1);
    expect(moneyOutMessages(send, MAIN, new Set([MAIN, W2]))).toEqual([]);
    expect(moneyOutMessages([{ time: 2, delta: { type: 'send', user: MAIN, destination: STRANGER, amount: '5' } }], MAIN, new Set([MAIN, W2]))).toHaveLength(1);
  });
});

describe('Ping and On air: account rules, wallet positions', () => {
  it('liq / funding rules watch the wallet they were made on; price rules show on every wallet', async () => {
    const { memoryPingStore, watchOf } = await import('../src/server/markets-ping');
    const ping = memoryPingStore();
    await ping.addRule(MAIN, 'testnet', { kind: 'price', coin: 'BTC', dir: 'above', level: 1, cooldown: 3600 } as never, 20, W2);
    await ping.addRule(MAIN, 'testnet', { kind: 'liq', coin: '*', pct: 10, cooldown: 3600 } as never, 20, W2);
    await ping.addRule(MAIN, 'testnet', { kind: 'liq', coin: '*', pct: 5, cooldown: 3600 } as never, 20, MAIN);
    expect(ping._rules.map((r) => watchOf(r))).toEqual([MAIN, W2, MAIN]);
    expect((await ping.rules(MAIN, 'testnet', W2)).map((r) => r.kind).sort()).toEqual(['liq', 'price']);
    expect((await ping.rules(MAIN, 'testnet', MAIN)).length).toBe(2);
    expect((await ping.rules(MAIN, 'testnet')).length).toBe(3);
  });
  it('going on air streams the session wallet’s calls; the row stays the account’s', async () => {
    const { memoryOnairStore, onairAction, callsOf } = await import('../src/server/markets-onair');
    const onair = memoryOnairStore();
    const deps = { store: onair, now: () => 1_000, random: (n: number) => 'a'.repeat(n) } as never;
    await onairAction(MAIN, 'on', {}, null, deps, W2);
    const row = onair.rows.get(MAIN)!;
    expect(callsOf(row)).toBe(W2);
    await onairAction(MAIN, 'on', {}, null, deps, MAIN);
    expect(callsOf(onair.rows.get(MAIN)!)).toBe(MAIN);
  });
});

describe('phase 6 privacy: account totals only for the caller’s own wallets', () => {
  async function onWallet2() {
    const cookie = await signIn();
    await register(cookie, W2, both({ address: W2, index: 1 }));
    await select(cookie, W2, both({ address: W2, index: 1 }));
    return cookie;
  }
  it('free start: own wallets (main and registered) per account; another address alone', async () => {
    const cookie = await onWallet2();
    expect(await (await call(freeStartRoute.GET, `${PERPS}/api/free-start?address=${MAIN}`, { cookie })).json()).toMatchObject({ address: MAIN, scope: 'account' });
    expect(await (await call(freeStartRoute.GET, `${PERPS}/api/free-start?address=${W2}`, { cookie })).json()).toMatchObject({ address: W2, scope: 'account' });
    expect(await (await call(freeStartRoute.GET, `${PERPS}/api/free-start?address=${STRANGER}`, { cookie })).json()).toMatchObject({ address: STRANGER, scope: 'address' });
    expect(await (await call(freeStartRoute.GET, `${PERPS}/api/free-start?perps=${STRANGER}`, { cookie })).json()).toMatchObject({ scope: 'address' });
    // W3 is not registered to this account (only listed by nobody): a stranger.
    expect(await (await call(freeStartRoute.GET, `${PERPS}/api/free-start?address=${W3}`, { cookie })).json()).toMatchObject({ scope: 'address' });
  });
  it('free start signed out: any ?address= is that address alone', async () => {
    expect(await (await call(freeStartRoute.GET, `${PERPS}/api/free-start?address=${MAIN}`)).json()).toMatchObject({ address: MAIN, scope: 'address' });
    expect(await (await call(freeStartRoute.GET, `https://arcto.markets/api/free-start?address=${MAIN}`)).json()).toMatchObject({ scope: 'address' });
  });
  it('fee tier: invites and account totals for own wallets; another address alone, signed out', async () => {
    const cookie = await onWallet2();
    expect(await (await call(tierRoute.GET, `${PERPS}/api/fees/tier?address=${MAIN}`, { cookie })).json()).toMatchObject({ address: MAIN, signedIn: true, scope: 'account' });
    expect(await (await call(tierRoute.GET, `${PERPS}/api/fees/tier?address=${W2}`, { cookie })).json()).toMatchObject({ address: W2, signedIn: true, scope: 'account' });
    expect(await (await call(tierRoute.GET, `${PERPS}/api/fees/tier?address=${STRANGER}`, { cookie })).json()).toMatchObject({ address: STRANGER, signedIn: false, scope: 'address' });
    expect(await (await call(tierRoute.GET, `${PERPS}/api/fees/tier?address=${STRANGER}`)).json()).toMatchObject({ signedIn: false, scope: 'address' });
  });
  it('another account’s wallets are strangers too', async () => {
    const first = await onWallet2();
    DID = `did:privy:other${counter}`;
    MAIN = `0x${counter.toString(16).padStart(4, '0')}${'2'.repeat(36)}`;
    const other = await signIn(); // a new account (new DID and main wallet)
    expect(await (await call(tierRoute.GET, `${PERPS}/api/fees/tier?address=${W2}`, { cookie: other })).json()).toMatchObject({ signedIn: false, scope: 'address' });
    expect(await (await call(freeStartRoute.GET, `${PERPS}/api/free-start?address=${W2}`, { cookie: other })).json()).toMatchObject({ scope: 'address' });
    expect(await (await call(tierRoute.GET, `${PERPS}/api/fees/tier?address=${W2}`, { cookie: first })).json()).toMatchObject({ signedIn: true });
  });
});

describe('phase 6b: registering a wallet refreshes the account map', () => {
  it('forgets the account and the new wallet after a successful register only', async () => {
    const forgotten: Array<readonly string[] | undefined> = [];
    setAccountMapForTests({ ...IDENTITY_ACCOUNT_MAP, forget: (addresses) => { forgotten.push(addresses); } });
    try {
      const cookie = await signIn();
      expect((await register(cookie, STRANGER, both({ address: W2, index: 1 }))).status).toBe(403);
      expect(forgotten).toEqual([]);
      expect((await register(cookie, W2, both({ address: W2, index: 1 }))).status).toBe(200);
      expect(forgotten).toEqual([[MAIN, W2]]);
    } finally {
      setAccountMapForTests(null);
    }
  });
});

describe('one wallets table definition', () => {
  it('the account schema (6a), the account map (6b) and retention make the same table', async () => {
    const { ACCOUNT_WALLETS_TABLE_SQL } = await import('../src/server/account-wallets-table');
    const { RETENTION_WALLETS_SQL } = await import('../src/server/retention');
    expect(accounts.PERPS_ACCOUNT_SCHEMA_SQL).toContain(ACCOUNT_WALLETS_TABLE_SQL);
    expect(RETENTION_WALLETS_SQL).toBe(ACCOUNT_WALLETS_TABLE_SQL);
    const read = (path: string) => readFileSync(new URL(`../src/server/${path}`, import.meta.url), 'utf8');
    for (const path of ['perps-accounts.ts', 'account-map.ts', 'retention.ts', 'account-wallets.ts']) {
      expect(read(path), path).not.toMatch(/CREATE TABLE IF NOT EXISTS arcto_account_wallets/);
    }
    const seen: string[] = [];
    const { pgAccountLoader } = await import('../src/server/account-map');
    await pgAccountLoader({ query: async (sql: string) => { seen.push(sql); return { rows: [] }; } } as never)([MAIN]);
    expect(seen[0]).toBe(ACCOUNT_WALLETS_TABLE_SQL);
  });
});
