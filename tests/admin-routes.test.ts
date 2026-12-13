import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from 'jose';

/** Admin (Phase 3): the gate, /api/admin/* and isAdmin on /me. Never a real database, Privy, Hyperliquid or email. */

const PERPS_APP = 'cmx5ktl4y00ep0gkzwgvy5fq4';
const shared = vi.hoisted(() => ({ keys: null as unknown }));
vi.mock('../src/server/db', () => ({ database: () => null, ensureDatabaseSchema: async () => undefined, normalizeAccountAddress: (a: string) => a.toLowerCase() }));
vi.mock('../src/server/privy-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/server/privy-auth')>();
  return { ...actual, privyAppId: () => PERPS_APP, privyIdentity: (a: unknown, i?: unknown) => actual.privyIdentity(a, i, { appId: PERPS_APP, keys: shared.keys as never }) };
});

const { memoryPerpsStore, setPerpsStoreForTests, PERPS_SESSION_COOKIE_SECURE } = await import('../src/server/perps-accounts');
const { memorySupportStore, setSupportStoreForTests } = await import('../src/server/support');
const { setSupportApiForTests } = await import('../src/server/support-api');
const admin = await import('../src/server/admin');
const { setAdminApiForTests } = await import('../src/server/admin-api');
const sessionRoute = await import('../src/pages/api/perps-account/session');
const supportRoute = await import('../src/pages/api/perps-account/support');
const meRoute = await import('../src/pages/api/perps-account/me');
const overviewRoute = await import('../src/pages/api/admin/overview');
const ticketsRoute = await import('../src/pages/api/admin/tickets');
const usersRoute = await import('../src/pages/api/admin/users');
const logRoute = await import('../src/pages/api/admin/log');

const APP = 'https://app.arcto.markets';
const OWNER_EMAIL = 'owner@arcto.markets';
let counter = 0;
let ipCounter = 0;
let privateKey: CryptoKey;
let perps: ReturnType<typeof memoryPerpsStore>;
let support: ReturnType<typeof memorySupportStore>;
let adminStore: ReturnType<typeof admin.memoryAdminStore>;
let privyUsers: Map<string, { emails: string[]; mfa: boolean }>;
let userNotices: string[];
/** What the step-up check answers (server/step-up.ts is tested on its own; here only the routes' use of it). */
let fresh: boolean;
let stepUps: string[];
let turnedOff: string[];

type Person = { did: string; address: string; cookie: string; token: string };

beforeAll(async () => {
  const pair = await generateKeyPair('ES256', { extractable: true });
  privateKey = pair.privateKey as CryptoKey;
  shared.keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'ES256' }] }) as JWTVerifyGetKey;
});
beforeEach(() => {
  perps = memoryPerpsStore();
  setPerpsStoreForTests(perps);
  support = memorySupportStore();
  setSupportStoreForTests(support);
  adminStore = admin.memoryAdminStore([], support);
  admin.setAdminStoreForTests(adminStore);
  privyUsers = new Map();
  admin.setAdminLookupForTests(async (did) => {
    const user = privyUsers.get(did);
    return user ? { embeddedWallet: null, mfaMethods: user.mfa ? ['totp'] : [], methods: ['email'], emails: user.emails } : undefined;
  });
  userNotices = [];
  fresh = true;
  stepUps = [];
  turnedOff = [];
  setSupportApiForTests({
    contactEmail: async () => 'user@example.com',
    notify: { team: async () => undefined, received: async () => undefined, user: async (ticket, kind) => { userNotices.push(`${kind}:${ticket.ref}:${ticket.status}`); } },
  });
  setAdminApiForTests({
    info: async <T,>(body: Record<string, unknown>) => (body.type === 'clearinghouseState'
      ? { marginSummary: { accountValue: body.dex ? '0' : '125.5' }, assetPositions: body.dex ? [] : [{}] }
      : body.type === 'spotClearinghouseState' ? { balances: [{ coin: 'USDC', total: '10' }] } : [{}, {}]) as T,
    network: 'testnet',
    autoTrading: async () => ({ active: false, validUntil: null }),
    turnOffAuto: async (wallet) => { turnedOff.push(wallet); return 1; },
    didByEmail: async (email) => [...privyUsers.entries()].find(([, user]) => user.emails.includes(email))?.[0] ?? null,
    stepUp: async (_request, account, action) => { stepUps.push(`${action}:${account}`); return fresh; },
    now: () => Date.now(),
  });
  process.env.ADMIN_EMAIL = OWNER_EMAIL;
});
afterEach(() => {
  setSupportApiForTests(null); setSupportStoreForTests(undefined); admin.setAdminStoreForTests(undefined); admin.setAdminLookupForTests(null); setAdminApiForTests(null);
  delete process.env.ADMIN_EMAIL; delete process.env.ADMIN_PRIVY_DID;
});

const sign = (claims: Record<string, unknown>, sub: string) => new SignJWT(claims).setProtectedHeader({ alg: 'ES256', kid: 'k1' })
  .setIssuer('privy.io').setAudience(PERPS_APP).setSubject(sub).setIssuedAt().setExpirationTime('1h').sign(privateKey);
type Handler = (context: never) => Response | Promise<Response>;
async function call(handler: unknown, url: string, init: { method?: string; body?: unknown; cookie?: string } = {}) {
  const headers: Record<string, string> = { 'user-agent': 'Mozilla/5.0 Chrome/131.0' };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.cookie) headers.cookie = init.cookie;
  const request = new Request(url, { method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  return (handler as Handler)({ request, url: new URL(url), clientAddress: `203.0.113.${(ipCounter++ % 250) + 1}` } as never);
}
/** A signed-in person with a Privy email (and 2FA on unless told otherwise). */
async function person(email: string, options: { mfa?: boolean } = {}): Promise<Person> {
  const n = ++counter;
  const did = `did:privy:adm${n}`;
  const address = `0x${n.toString(16).padStart(40, 'a')}`;
  const body = {
    accessToken: await sign({ sid: `sid-${did}` }, did),
    identityToken: await sign({ linked_accounts: JSON.stringify([{ type: 'email', address: email }, { type: 'wallet', address, chain_type: 'ethereum', wallet_client_type: 'privy' }]) }, did),
  };
  const response = await call(sessionRoute.POST, `${APP}/api/perps-account/session`, { method: 'POST', body });
  const token = /__Host-arcto_perps_session=([^;]+)/.exec(response.headers.get('set-cookie') ?? '')?.[1] ?? '';
  expect(token).not.toBe('');
  const mfa = options.mfa ?? true;
  if (mfa) await perps.setMfa(address, true, ['totp'], new Date());
  privyUsers.set(did, { emails: [email], mfa });
  adminStore.accounts.push({ address, did, username: `user${n}`, createdAt: new Date(), mfaOn: mfa, profilePublic: true });
  return { did, address, cookie: `${PERPS_SESSION_COOKIE_SECURE}=${token}`, token };
}
async function owner(options: { mfa?: boolean } = {}) {
  const who = await person(OWNER_EMAIL, options);
  process.env.ADMIN_PRIVY_DID = who.did;
  return who;
}
const ADMIN_ROUTES: Array<[unknown, string, string]> = [
  [overviewRoute.GET, 'GET', '/api/admin/overview'], [ticketsRoute.GET, 'GET', '/api/admin/tickets'], [ticketsRoute.POST, 'POST', '/api/admin/tickets'],
  [usersRoute.GET, 'GET', '/api/admin/users'], [usersRoute.POST, 'POST', '/api/admin/users'], [logRoute.GET, 'GET', '/api/admin/log'],
];
async function everyRoute(cookie?: string) {
  const statuses: number[] = [];
  for (const [handler, method, path] of ADMIN_ROUTES) {
    const response = await call(handler, `${APP}${path}`, { method, cookie, body: method === 'POST' ? { action: 'reply', ref: 'ARC-1001', message: 'hello there friend' } : undefined });
    statuses.push(response.status);
    if (response.status === 404) expect(await response.json()).toEqual({ error: 'Not found.' });
  }
  return statuses;
}

describe('admin gate', () => {
  it('signed out, another user, or no config: every admin route is a plain 404', async () => {
    expect(await everyRoute()).toEqual(Array(6).fill(404));
    const someone = await person('someone@example.com');
    await owner();
    expect(await everyRoute(someone.cookie)).toEqual(Array(6).fill(404));
  });

  it('the pinned id alone is not enough: the verified email must match too', async () => {
    const who = await owner();
    privyUsers.set(who.did, { emails: ['changed@example.com'], mfa: true });
    admin.setAdminLookupForTests(async () => ({ embeddedWallet: null, mfaMethods: ['totp'], methods: ['email'], emails: ['changed@example.com'] }));
    expect(await everyRoute(who.cookie)).toEqual(Array(6).fill(404));
  });

  it('the email alone is not enough: another account with the admin email is not admin', async () => {
    await owner();
    const lookalike = await person(OWNER_EMAIL);
    expect(await everyRoute(lookalike.cookie)).toEqual(Array(6).fill(404));
  });

  it('two-factor must be on, here and at Privy; Privy down means no admin', async () => {
    const noMfa = await owner({ mfa: false });
    expect(await everyRoute(noMfa.cookie)).toEqual(Array(6).fill(404));
    const who = await owner();
    privyUsers.set(who.did, { emails: [OWNER_EMAIL], mfa: false });
    expect(await everyRoute(who.cookie)).toEqual(Array(6).fill(404));
    admin.setAdminLookupForTests(async () => { const { PrivyUnavailable } = await import('../src/server/privy-api'); throw new PrivyUnavailable(); });
    expect(await everyRoute(who.cookie)).toEqual(Array(6).fill(404));
  });

  it('a malformed or missing ADMIN_EMAIL / ADMIN_PRIVY_DID turns the area off', async () => {
    const who = await owner();
    process.env.ADMIN_EMAIL = 'not an email';
    expect(await everyRoute(who.cookie)).toEqual(Array(6).fill(404));
    process.env.ADMIN_EMAIL = OWNER_EMAIL;
    process.env.ADMIN_PRIVY_DID = 'nope';
    expect(admin.adminConfig()).toBeNull();
  });

  it('off the app site: 404', async () => {
    const who = await owner();
    expect((await call(overviewRoute.GET, 'https://arcto.markets/api/admin/overview', { cookie: who.cookie })).status).toBe(404);
  });

  it('/me says isAdmin only to the admin', async () => {
    const someone = await person('someone@example.com');
    const who = await owner();
    expect((await (await call(meRoute.GET, `${APP}/api/perps-account/me`, { cookie: someone.cookie })).json()).isAdmin).toBeUndefined();
    expect((await (await call(meRoute.GET, `${APP}/api/perps-account/me`, { cookie: who.cookie })).json()).isAdmin).toBe(true);
  });
});

describe('admin tickets', () => {
  it('queue → open → reply (user told) → internal note (never shown) → close', async () => {
    const user = await person('user@example.com');
    const who = await owner();
    const made = await call(supportRoute.POST, `${APP}/api/perps-account/support`, { method: 'POST', cookie: user.cookie, body: { action: 'create', category: 'withdrawal', subject: 'Withdrawal stuck', message: 'Pending for an hour, 250 USDC.' } });
    expect(made.status).toBe(201);

    const overview = await (await call(overviewRoute.GET, `${APP}/api/admin/overview`, { cookie: who.cookie })).json();
    expect(overview.tickets.needsReply).toBe(1);
    const queue = await (await call(ticketsRoute.GET, `${APP}/api/admin/tickets?filter=needs_reply`, { cookie: who.cookie })).json();
    expect(queue.tickets.map((t: { ref: string; username: string }) => [t.ref, t.username])).toEqual([['ARC-1001', `user${counter - 1}`]]);

    const opened = await (await call(ticketsRoute.GET, `${APP}/api/admin/tickets?ref=ARC-1001`, { cookie: who.cookie })).json();
    expect(opened.account.address).toBe(user.address);
    expect(support.tickets[0].supportUnread).toBe(false);

    const replied = await call(ticketsRoute.POST, `${APP}/api/admin/tickets`, { method: 'POST', cookie: who.cookie, body: { action: 'reply', ref: 'ARC-1001', message: 'Can you send the time?' } });
    expect(replied.status).toBe(200);
    await call(ticketsRoute.POST, `${APP}/api/admin/tickets`, { method: 'POST', cookie: who.cookie, body: { action: 'note', ref: 'ARC-1001', message: 'Checked HL ledger: fine.' } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(userNotices).toEqual(['reply:ARC-1001:waiting_on_you']);

    // The user sees the reply, never the note.
    const thread = await (await call(supportRoute.GET, `${APP}/api/perps-account/support?ref=ARC-1001`, { cookie: user.cookie })).json();
    expect(thread.messages.map((m: { author: string }) => m.author)).toEqual(['user', 'support']);
    // Admin sees all three.
    const full = await (await call(ticketsRoute.GET, `${APP}/api/admin/tickets?ref=ARC-1001`, { cookie: who.cookie })).json();
    expect(full.messages.map((m: { author: string }) => m.author)).toEqual(['user', 'support', 'note']);

    const closed = await (await call(ticketsRoute.POST, `${APP}/api/admin/tickets`, { method: 'POST', cookie: who.cookie, body: { action: 'status', ref: 'ARC-1001', status: 'resolved' } })).json();
    expect(closed.ticket.status).toBe('resolved');
    const log = await (await call(logRoute.GET, `${APP}/api/admin/log`, { cookie: who.cookie })).json();
    expect(log.log.map((row: { action: string }) => row.action)).toEqual(['ticket.status', 'ticket.note', 'ticket.reply']);
  });

  it('every ticket change needs the admin’s step-up (reply, note, status)', async () => {
    const user = await person('user@example.com');
    const who = await owner();
    await call(supportRoute.POST, `${APP}/api/perps-account/support`, { method: 'POST', cookie: user.cookie, body: { action: 'create', category: 'withdrawal', subject: 'Stuck', message: 'Pending for an hour.' } });
    fresh = false;
    for (const body of [{ action: 'reply', ref: 'ARC-1001', message: 'Hi' }, { action: 'note', ref: 'ARC-1001', message: 'n' }, { action: 'status', ref: 'ARC-1001', status: 'resolved' }]) {
      const refused = await call(ticketsRoute.POST, `${APP}/api/admin/tickets`, { method: 'POST', cookie: who.cookie, body });
      expect(refused.status).toBe(401);
      expect((await refused.json()).needsStepUp).toBe(true);
    }
    expect(stepUps).toEqual([1, 2, 3].map(() => `admin.ticket:${who.address}`));
    expect(support.thread.filter((m) => m.author !== 'user')).toEqual([]);
    expect(support.tickets[0].status).toBe('open');
    expect(adminStore.log).toEqual([]);
  });

  it('bad bodies are 400; unknown tickets 404', async () => {
    const who = await owner();
    expect((await call(ticketsRoute.POST, `${APP}/api/admin/tickets`, { method: 'POST', cookie: who.cookie, body: { action: 'delete', ref: 'ARC-1001' } })).status).toBe(400);
    expect((await call(ticketsRoute.POST, `${APP}/api/admin/tickets`, { method: 'POST', cookie: who.cookie, body: { action: 'status', ref: 'ARC-1001', status: 'gone' } })).status).toBe(400);
    expect((await call(ticketsRoute.POST, `${APP}/api/admin/tickets`, { method: 'POST', cookie: who.cookie, body: { action: 'reply', ref: 'ARC-1999', message: 'hello' } })).status).toBe(404);
  });
});

describe('admin users', () => {
  it('search by username, address, email and ticket; a profile with live balances', async () => {
    const user = await person('user@example.com');
    const who = await owner();
    const find = async (q: string) => (await (await call(usersRoute.GET, `${APP}/api/admin/users?q=${encodeURIComponent(q)}`, { cookie: who.cookie })).json()).accounts.map((a: { address: string }) => a.address);
    expect(await find(`user${counter - 1}`)).toEqual([user.address]);
    expect(await find(user.address.toUpperCase().replace('0X', '0x'))).toEqual([user.address]);
    expect(await find('user@example.com')).toEqual([user.address]);
    expect(await find('nobody@example.com')).toEqual([]);

    const profile = await (await call(usersRoute.GET, `${APP}/api/admin/users?address=${user.address}`, { cookie: who.cookie })).json();
    expect(profile.account.address).toBe(user.address);
    expect(profile.spaces).toEqual([expect.objectContaining({ wallet: user.address, main: true, perpsUsd: 125.5, spotUsdc: 10, positions: 1, openOrders: 2 })]);
  });

  it('actions need a fresh two-factor confirmation and are logged', async () => {
    const user = await person('user@example.com');
    const who = await owner();
    fresh = false;
    const stale = await call(usersRoute.POST, `${APP}/api/admin/users`, { method: 'POST', cookie: who.cookie, body: { action: 'sign-out-everywhere', address: user.address } });
    expect(stale.status).toBe(401);
    expect(await stale.json()).toEqual({ error: 'Confirm with your two-step code again.', needsStepUp: true });
    // Checked for the admin's own account (its wallet signs), for this action.
    expect(stepUps).toEqual([`admin.user:${who.address}`]);
    fresh = true;
    const out = await (await call(usersRoute.POST, `${APP}/api/admin/users`, { method: 'POST', cookie: who.cookie, body: { action: 'sign-out-everywhere', address: user.address } })).json();
    expect(out).toMatchObject({ ok: true, sessions: 1 });
    // The user's session is gone.
    expect((await call(supportRoute.GET, `${APP}/api/perps-account/support`, { cookie: user.cookie })).status).toBe(401);
    await call(usersRoute.POST, `${APP}/api/admin/users`, { method: 'POST', cookie: who.cookie, body: { action: 'revoke-auto', address: user.address } });
    expect(turnedOff).toEqual([user.address]);
    await call(usersRoute.POST, `${APP}/api/admin/users`, { method: 'POST', cookie: who.cookie, body: { action: 'clear-username', address: user.address } });
    await call(usersRoute.POST, `${APP}/api/admin/users`, { method: 'POST', cookie: who.cookie, body: { action: 'hide-profile', address: user.address } });
    expect(adminStore.accounts.find((a) => a.address === user.address)).toMatchObject({ username: null, profilePublic: false });
    expect(adminStore.log.map((row) => row.action)).toEqual(['user.hide-profile', 'user.clear-username', 'user.revoke-auto', 'user.sign-out-everywhere']);
    expect((await call(usersRoute.POST, `${APP}/api/admin/users`, { method: 'POST', cookie: who.cookie, body: { action: 'withdraw', address: user.address } })).status).toBe(400);
  });
});

describe('admin retention', () => {
  it('the admin log is kept 24 months', async () => {
    const { retentionSteps } = await import('../src/server/retention');
    expect(retentionSteps().find(([label]) => label === 'admin actions log')?.[1]).toContain(`DELETE FROM arcto_admin_actions WHERE at < now() - interval '24 months'`);
  });
});

describe('admin assistant', () => {
  it('usage and docs gaps for the admin; 404 for anyone else', async () => {
    const { memoryFeedbackStore, setFeedbackStoreForTests } = await import('../src/server/assistant');
    const assistantRoute = await import('../src/pages/api/admin/assistant');
    const store = memoryFeedbackStore();
    setFeedbackStoreForTests(store);
    await store.add({ kind: 'gap', question: 'Can I export to Koinly?', page: '/history' });
    const someone = await person('someone@example.com');
    const who = await owner();
    expect((await call(assistantRoute.GET, `${APP}/api/admin/assistant`, { cookie: someone.cookie })).status).toBe(404);
    const body = await (await call(assistantRoute.GET, `${APP}/api/admin/assistant`, { cookie: who.cookie })).json();
    expect(body.gaps.map((row: { question: string }) => row.question)).toEqual(['Can I export to Koinly?']);
    expect(body.usage).toMatchObject({ calls: expect.any(Number) });
    setFeedbackStoreForTests(undefined);
  });
});
