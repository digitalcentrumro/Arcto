import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from 'jose';

/** /api/perps-account/support (Phase 1). Never a real database, Privy, Resend or push. */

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
const sessionRoute = await import('../src/pages/api/perps-account/session');
const route = await import('../src/pages/api/perps-account/support');

const APP = 'https://app.arcto.markets';
const URL_ = `${APP}/api/perps-account/support`;
let ADDR = '';
let DID = '';
let counter = 0;
let ipCounter = 0;
let privateKey: CryptoKey;
let support: ReturnType<typeof memorySupportStore>;
let sent: string[];

beforeAll(async () => {
  const pair = await generateKeyPair('ES256', { extractable: true });
  privateKey = pair.privateKey as CryptoKey;
  shared.keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'ES256' }] }) as JWTVerifyGetKey;
});
beforeEach(() => {
  setPerpsStoreForTests(memoryPerpsStore());
  support = memorySupportStore();
  setSupportStoreForTests(support);
  sent = [];
  setSupportApiForTests({
    contactEmail: async () => 'me@example.com',
    notify: { team: async (t, _m, kind) => { sent.push(`team:${kind}:${t.ref}`); }, user: async () => undefined, received: async (t) => { sent.push(`received:${t.ref}`); } },
  });
  DID = `did:privy:support${++counter}`;
  ADDR = `0x${counter.toString(16).padStart(40, '7')}`;
});
afterEach(() => { setSupportApiForTests(null); setSupportStoreForTests(undefined); });

const sign = (claims: Record<string, unknown>, sub = DID) => new SignJWT(claims).setProtectedHeader({ alg: 'ES256', kid: 'k1' })
  .setIssuer('privy.io').setAudience(PERPS_APP).setSubject(sub).setIssuedAt().setExpirationTime('1h').sign(privateKey);
type Handler = (context: never) => Response | Promise<Response>;
async function call(handler: unknown, url: string, init: { method?: string; body?: unknown; cookie?: string; ua?: string } = {}) {
  const headers: Record<string, string> = { 'user-agent': init.ua ?? 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36' };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.cookie) headers.cookie = init.cookie;
  const request = new Request(url, { method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  return (handler as Handler)({ request, url: new URL(url), clientAddress: `198.51.100.${(ipCounter++ % 250) + 1}` } as never);
}
async function signIn(address = ADDR, did = DID) {
  const body = {
    accessToken: await sign({ sid: `sid-${did}` }, did),
    identityToken: await sign({ linked_accounts: JSON.stringify([{ type: 'email', address: 'me@example.com' }, { type: 'wallet', address, chain_type: 'ethereum', wallet_client_type: 'privy' }]) }, did),
  };
  const response = await call(sessionRoute.POST, `${APP}/api/perps-account/session`, { method: 'POST', body });
  const token = /__Host-arcto_perps_session=([^;]+)/.exec(response.headers.get('set-cookie') ?? '')?.[1] ?? '';
  expect(token).not.toBe('');
  return `${PERPS_SESSION_COOKIE_SECURE}=${token}`;
}
const create = (cookie: string, extra: Record<string, unknown> = {}) => call(route.POST, URL_, {
  method: 'POST', cookie, body: { action: 'create', category: 'deposit', subject: 'Deposit not arrived', message: 'I sent 100 USDC from Arbitrum an hour ago.', page: '/account', appVersion: 'v1.2', ...extra },
});

describe('support routes · guards', () => {
  it('404 off the app site; 401 without a session; no-store', async () => {
    for (const [handler, method] of [[route.GET, 'GET'], [route.POST, 'POST']] as const) {
      const off = await call(handler, 'https://arcto.markets/api/perps-account/support', { method, body: method === 'POST' ? { action: 'create' } : undefined });
      expect(off.status).toBe(404);
      const none = await call(handler, URL_, { method, body: method === 'POST' ? { action: 'create' } : undefined });
      expect(none.status).toBe(401);
      expect(none.headers.get('cache-control')).toBe('no-store');
    }
  });

  it('400 on bad bodies; 503 without storage (fail closed)', async () => {
    const cookie = await signIn();
    expect((await call(route.POST, URL_, { method: 'POST', cookie, body: { action: 'delete' } })).status).toBe(400);
    expect((await create(cookie, { category: 'nope' })).status).toBe(400);
    expect((await create(cookie, { message: 'short' })).status).toBe(400);
    setSupportStoreForTests(null);
    setSupportApiForTests(null);
    expect((await call(route.GET, URL_, { cookie })).status).toBe(503);
    expect((await create(cookie)).status).toBe(503);
  });
});

describe('support routes · tickets', () => {
  it('create → list → open → reply → close', async () => {
    const cookie = await signIn();
    const made = await create(cookie);
    expect(made.status).toBe(201);
    const { ticket } = await made.json();
    expect(ticket).toMatchObject({ ref: 'ARC-1001', status: 'open', statusLabel: 'Open', categoryLabel: 'Deposit', contactEmail: 'me@example.com', canReply: true });
    expect(ticket.diagnostics).toMatchObject({ page: '/account', appVersion: 'v1.2', space: ADDR });
    expect(ticket.diagnostics.browser).toMatch(/Chrome/);
    expect(support.tickets[0].account).toBe(ADDR);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent).toEqual(['team:new:ARC-1001', 'received:ARC-1001']);

    const list = await (await call(route.GET, URL_, { cookie })).json();
    expect(list.tickets.map((t: { ref: string }) => t.ref)).toEqual(['ARC-1001']);
    expect(list.unread).toBe(0);
    expect(list.categories.length).toBeGreaterThan(5);

    // Support answers (Admin later): unread until the user opens it.
    support.tickets[0].userUnread = true;
    expect((await (await call(route.GET, URL_, { cookie })).json()).unread).toBe(1);
    const opened = await (await call(route.GET, `${URL_}?ref=arc-1001`, { cookie })).json();
    expect(opened.ticket.unread).toBe(false);
    expect(opened.messages).toHaveLength(1);
    expect((await (await call(route.GET, URL_, { cookie })).json()).unread).toBe(0);

    const replied = await call(route.POST, URL_, { method: 'POST', cookie, body: { action: 'reply', ref: 'ARC-1001', message: 'Transaction hash is 0xabc…, sent at 10:42.' } });
    expect(replied.status).toBe(200);
    expect((await replied.json()).messages).toHaveLength(2);

    const closed = await (await call(route.POST, URL_, { method: 'POST', cookie, body: { action: 'close', ref: 'ARC-1001' } })).json();
    expect(closed.ticket).toMatchObject({ status: 'closed_by_user', closed: true, statusLabel: 'Closed by you' });
  });

  it('another account’s ticket is 404, read or write', async () => {
    const owner = await signIn();
    await create(owner);
    const otherCookie = await signIn(`0x${'9'.repeat(40)}`, `did:privy:other${counter}`);
    expect((await call(route.GET, `${URL_}?ref=ARC-1001`, { cookie: otherCookie })).status).toBe(404);
    expect((await call(route.POST, URL_, { method: 'POST', cookie: otherCookie, body: { action: 'reply', ref: 'ARC-1001', message: 'Not mine but hello there.' } })).status).toBe(404);
    expect((await call(route.POST, URL_, { method: 'POST', cookie: otherCookie, body: { action: 'close', ref: 'ARC-1001' } })).status).toBe(404);
    expect((await (await call(route.GET, URL_, { cookie: otherCookie })).json()).tickets).toEqual([]);
    expect((await call(route.GET, `${URL_}?ref=garbage`, { cookie: owner })).status).toBe(404);
  });

  it('429 past the open-ticket limit, with a way forward', async () => {
    const cookie = await signIn();
    for (let i = 0; i < 5; i++) expect((await create(cookie)).status).toBe(201);
    const refused = await create(cookie);
    expect(refused.status).toBe(429);
    expect((await refused.json()).error).toMatch(/open tickets/);
  });
});

describe('support routes · from Arcto Assistant', () => {
  it('a ticket opened from the chat is marked so and carries the conversation', async () => {
    const cookie = await signIn();
    const made = await create(cookie, { source: 'assistant', transcript: 'You: my deposit is missing\nArcto Assistant: let me draft a ticket' });
    expect(made.status).toBe(201);
    const { ticket } = await made.json();
    expect(ticket).toMatchObject({ source: 'assistant', messageCount: 2 });
    const thread = await (await call(route.GET, `${URL_}?ref=${ticket.ref}`, { cookie })).json();
    expect(thread.messages.map((m: { author: string }) => m.author)).toEqual(['user', 'assistant']);
    expect(thread.messages[1].body).toContain('Conversation with Arcto Assistant');
    // Without the flag, a transcript is ignored.
    const plain = await (await create(cookie, { transcript: 'ignored' })).json();
    expect(plain.ticket).toMatchObject({ source: 'manual', messageCount: 1 });
  });
});
