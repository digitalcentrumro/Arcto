import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from 'jose';

/** /api/perps-account/deletion and /api/admin/deletions (Phase 4). Never a real database, Privy or Hyperliquid. */

const PERPS_APP = 'cmx5ktl4y00ep0gkzwgvy5fq4';
const shared = vi.hoisted(() => ({ keys: null as unknown }));
vi.mock('../src/server/db', () => ({ database: () => null, ensureDatabaseSchema: async () => undefined, normalizeAccountAddress: (a: string) => a.toLowerCase() }));
vi.mock('../src/server/privy-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/server/privy-auth')>();
  return { ...actual, privyAppId: () => PERPS_APP, privyIdentity: (a: unknown, i?: unknown) => actual.privyIdentity(a, i, { appId: PERPS_APP, keys: shared.keys as never }) };
});

const { memoryPerpsStore, setPerpsStoreForTests, PERPS_SESSION_COOKIE_SECURE } = await import('../src/server/perps-accounts');
const { memoryDeletionStore } = await import('../src/server/account-deletion');
const { setDeletionDepsForTests } = await import('../src/server/account-deletion-api');
const admin = await import('../src/server/admin');
const { setAdminApiForTests } = await import('../src/server/admin-api');
const { memorySupportStore } = await import('../src/server/support');
const sessionRoute = await import('../src/pages/api/perps-account/session');
const route = await import('../src/pages/api/perps-account/deletion');
const adminRoute = await import('../src/pages/api/admin/deletions');
const stepUpRoute = await import('../src/pages/api/perps-account/step-up');
const { stepUpHeader, testWallet } = await import('./fixtures/step-up');
const { stepUpMessage, stepUpHeaderValue } = await import('../src/lib/step-up');

const APP = 'https://app.arcto.markets';
const URL_ = `${APP}/api/perps-account/deletion`;
let privateKey: CryptoKey;
let counter = 0;
let ip = 0;
let perps: ReturnType<typeof memoryPerpsStore>;
let store: ReturnType<typeof memoryDeletionStore>;
let removed: string[];
let money: number;

beforeAll(async () => {
  const pair = await generateKeyPair('ES256', { extractable: true });
  privateKey = pair.privateKey as CryptoKey;
  shared.keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'ES256' }] }) as JWTVerifyGetKey;
});
beforeEach(() => {
  perps = memoryPerpsStore();
  setPerpsStoreForTests(perps);
  store = memoryDeletionStore();
  removed = [];
  money = 0;
  setDeletionDepsForTests({
    store,
    spaces: async (account) => [{ wallet: account, name: 'Main', main: true }],
    snapshot: async (space) => ({ ...space, perpsUsd: money, spotUsdc: 0, positions: 0, openOrders: 0, otherCoins: [] }),
    openGifts: async () => 0,
    ticket: { open: async () => 3, tell: async () => undefined, userNote: async () => undefined },
    remove: {
      emailOf: async () => null, signOut: async (a) => { removed.push(`signOut:${a}`); }, autoOff: async () => undefined,
      privyUser: async (did) => { removed.push(`privy:${did}`); }, account: async (a) => { removed.push(`account:${a}`); }, farewell: async () => undefined,
    },
    audit: async () => undefined,
  });
  admin.setAdminStoreForTests(admin.memoryAdminStore([], memorySupportStore()));
  process.env.ADMIN_EMAIL = 'owner@arcto.markets';
});
afterEach(() => {
  setDeletionDepsForTests(null); admin.setAdminStoreForTests(undefined); admin.setAdminLookupForTests(null); setAdminApiForTests(null);
  delete process.env.ADMIN_EMAIL; delete process.env.ADMIN_PRIVY_DID;
});

const sign = (claims: Record<string, unknown>, sub: string) => new SignJWT(claims).setProtectedHeader({ alg: 'ES256', kid: 'k1' })
  .setIssuer('privy.io').setAudience(PERPS_APP).setSubject(sub).setIssuedAt().setExpirationTime('1h').sign(privateKey);
type Handler = (context: never) => Response | Promise<Response>;
async function call(handler: unknown, url: string, init: { method?: string; body?: unknown; cookie?: string; stepUp?: string } = {}) {
  const headers: Record<string, string> = { 'user-agent': 'Mozilla/5.0 Chrome/131.0' };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.cookie) headers.cookie = init.cookie;
  if (init.stepUp) headers['x-arcto-step-up'] = init.stepUp;
  const request = new Request(url, { method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  return (handler as Handler)({ request, url: new URL(url), clientAddress: `192.0.2.${(ip++ % 250) + 1}` } as never);
}
async function person(email: string, mfa = true) {
  const n = ++counter;
  const did = `did:privy:delr${n}`;
  // The account's embedded wallet: its address is the account, and it signs the step-up proofs.
  const wallet = testWallet();
  const address = wallet.address;
  const access = await sign({ sid: `sid-${did}` }, did);
  const body = { accessToken: access, identityToken: await sign({ linked_accounts: JSON.stringify([{ type: 'email', address: email }, { type: 'wallet', address, chain_type: 'ethereum', wallet_client_type: 'privy' }]) }, did) };
  const response = await call(sessionRoute.POST, `${APP}/api/perps-account/session`, { method: 'POST', body });
  const token = /__Host-arcto_perps_session=([^;]+)/.exec(response.headers.get('set-cookie') ?? '')?.[1] ?? '';
  if (mfa) await perps.setMfa(address, true, ['totp'], new Date());
  return { did, address, wallet, access, cookie: `${PERPS_SESSION_COOKIE_SECURE}=${token}` };
}
type Who = Awaited<ReturnType<typeof person>>;
const ask = (who: Who, body: Record<string, unknown>, stepUp?: string) => call(route.POST, URL_, { method: 'POST', cookie: who.cookie, body, stepUp });
const deletionProof = (who: Who) => stepUpHeader(who.wallet, 'deletion.request');

describe('user deletion route', () => {
  it('shows the live check; needs two-factor on, a step-up signed by the account’s wallet, DELETE and the backup tick', async () => {
    const noMfa = await person('a@example.com', false);
    expect((await ask(noMfa, { action: 'request', confirm: 'DELETE', backupConfirmed: true }, await deletionProof(noMfa))).status).toBe(403);
    const who = await person('b@example.com');
    money = 42;
    const view = await (await call(route.GET, URL_, { cookie: who.cookie })).json();
    expect(view).toMatchObject({ request: null, days: 14, check: { clear: false, reasons: ['Main: $42.00 on Hyperliquid'] } });
    const refused = await ask(who, { action: 'request', confirm: 'DELETE', backupConfirmed: true });
    expect(refused.status).toBe(401);
    expect(await refused.json()).toEqual({ error: 'Confirm with your two-step code again.', needsStepUp: true });
    // Another wallet's signature: refused. (6 writes: the per-account write limit.)
    expect((await ask(who, { action: 'request', confirm: 'DELETE', backupConfirmed: true }, await stepUpHeader(testWallet(), 'deletion.request', who.address))).status).toBe(401);
    expect((await ask(who, { action: 'request', confirm: 'delete', backupConfirmed: true }, await deletionProof(who))).status).toBe(400);
    // The whole browser path: a nonce from the step-up route, signed by the account's wallet.
    const challenge = await (await call(stepUpRoute.POST, `${APP}/api/perps-account/step-up`, { method: 'POST', cookie: who.cookie, body: { action: 'deletion.request' } })).json();
    const signature = await who.wallet.signer.signMessage({ message: stepUpMessage({ action: 'deletion.request', account: who.address, nonce: challenge.nonce, expiresAt: challenge.expiresAt }) });
    const proof = stepUpHeaderValue({ nonce: challenge.nonce, signature });
    const made = await ask(who, { action: 'request', confirm: 'DELETE', backupConfirmed: true }, proof);
    expect(made.status).toBe(201);
    expect((await made.json()).request).toMatchObject({ status: 'scheduled', ticketRef: 'ARC-1003' });
    expect(await (await ask(who, { action: 'cancel' })).json()).toEqual({ cancelled: true });
    // The proof was used: it can't ask again.
    expect((await ask(who, { action: 'request', confirm: 'DELETE', backupConfirmed: true }, proof)).status).toBe(401);
    expect((await (await call(route.GET, URL_, { cookie: who.cookie })).json()).request).toBeNull();
  });

  it('off the app site 404; signed out 401; admin step-ups only for the admin', async () => {
    expect((await call(route.GET, 'https://arcto.markets/api/perps-account/deletion')).status).toBe(404);
    expect((await call(route.GET, URL_)).status).toBe(401);
    const who = await person('c@example.com');
    expect((await call(stepUpRoute.POST, `${APP}/api/perps-account/step-up`, { method: 'POST', body: { action: 'deletion.request' } })).status).toBe(401);
    expect((await call(stepUpRoute.POST, `${APP}/api/perps-account/step-up`, { method: 'POST', cookie: who.cookie, body: { action: 'nope' } })).status).toBe(400);
    expect((await call(stepUpRoute.POST, `${APP}/api/perps-account/step-up`, { method: 'POST', cookie: who.cookie, body: { action: 'admin.delete-now' } })).status).toBe(404);
  });
});

describe('admin deletions route', () => {
  async function setup() {
    const user = await person('user@example.com');
    money = 10;
    expect((await ask(user, { action: 'request', confirm: 'DELETE', backupConfirmed: true }, await deletionProof(user))).status).toBe(201);
    const owner = await person('owner@arcto.markets');
    process.env.ADMIN_PRIVY_DID = owner.did;
    admin.setAdminLookupForTests(async (did) => (did === owner.did ? { embeddedWallet: null, mfaMethods: ['totp'], methods: ['email'], emails: ['owner@arcto.markets'] } : undefined));
    const post = (body: Record<string, unknown>, stepUp?: string) => call(adminRoute.POST, `${APP}/api/admin/deletions`, { method: 'POST', cookie: owner.cookie, body, stepUp });
    return { user, owner, post };
  }
  it('lists requests; delete-now needs the admin’s step-up; others get 404', async () => {
    const { user, owner, post } = await setup();
    expect((await call(adminRoute.GET, `${APP}/api/admin/deletions`, { cookie: user.cookie })).status).toBe(404);
    const list = await (await call(adminRoute.GET, `${APP}/api/admin/deletions`, { cookie: owner.cookie })).json();
    expect(list.requests).toEqual([expect.objectContaining({ id: 1, account: user.address, status: 'scheduled' })]);
    expect((await post({ action: 'delete-now', id: 1 })).status).toBe(401);
    // The user's own wallet, or the admin's proof for another action: refused.
    expect((await post({ action: 'delete-now', id: 1 }, await stepUpHeader(user.wallet, 'admin.delete-now', owner.address))).status).toBe(401);
    expect((await post({ action: 'delete-now', id: 1 }, await stepUpHeader(owner.wallet, 'admin.deletion-cancel'))).status).toBe(401);
    expect(await (await post({ action: 'delete-now', id: 1 }, await stepUpHeader(owner.wallet, 'admin.delete-now'))).json()).toEqual({ deleted: true });
    expect(removed).toEqual([`signOut:${user.address}`, `privy:${user.did}`, `account:${user.address}`]);
    expect(store.rows[0]).toMatchObject({ status: 'deleted', deletedBy: 'admin' });
  });
  it('cancel needs the admin’s step-up and only cancels an open request', async () => {
    const { owner, post } = await setup();
    expect((await post({ action: 'cancel', id: 1 })).status).toBe(401);
    expect(store.rows[0].status).toBe('scheduled');
    expect(await (await post({ action: 'cancel', id: 1 }, await stepUpHeader(owner.wallet, 'admin.deletion-cancel'))).json()).toEqual({ cancelled: true });
    expect(store.rows[0].status).toBe('cancelled');
    // A deletion already running (or done) can't be cancelled under it.
    store.rows[0].status = 'deleting';
    expect((await post({ action: 'cancel', id: 1 }, await stepUpHeader(owner.wallet, 'admin.deletion-cancel'))).status).toBe(404);
    expect(store.rows[0].status).toBe('deleting');
  });
});
