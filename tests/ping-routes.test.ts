import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const shared = vi.hoisted(() => ({ user: null as null | { address: string; namespace: string }, push: true }));

vi.mock('../src/server/session', () => ({
  sessionAccount: async () => shared.user,
  // Phase 6a: per-wallet routes read the session's wallet (here: the account's main wallet).
  sessionWallet: async () => (shared.user ? { ...shared.user, account: (shared.user as { account?: string }).account ?? shared.user.address } : null),
}));
vi.mock('../src/server/push', () => ({ pushEnabled: () => shared.push }));

const { memoryPingStore, setPingStoreForTests } = await import('../src/server/markets-ping');
const rulesRoute = await import('../src/pages/api/markets/ping/index');
const deviceRoute = await import('../src/pages/api/markets/ping/device');
const { PING_DEVICE_API, PING_PUSH_KEY, detachPingDevice } = await import('../src/components/markets/modes/ping/api');

const A = '0x' + 'A'.repeat(40);
let ip = 0;
const call = async (route: { GET?: unknown; POST?: unknown }, method: 'GET' | 'POST', body?: unknown) => {
  const request = new Request('https://app.example.test/api/markets/ping', {
    method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  // A fresh client address per call keeps the per-IP limits out of the way.
  const handler = (route as Record<string, (ctx: unknown) => Promise<Response>>)[method];
  const response = await handler({ request, clientAddress: `10.0.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}` });
  return { status: response.status, body: await response.json() };
};

let store = memoryPingStore();
beforeEach(() => {
  store = memoryPingStore();
  setPingStoreForTests(store);
  shared.user = { address: A, namespace: 'eip155' };
  shared.push = true;
});
afterAll(() => setPingStoreForTests(null));

describe('/api/markets/ping', () => {
  it('signed out: 401, nothing read or saved', async () => {
    shared.user = null;
    expect((await call(rulesRoute, 'GET')).status).toBe(401);
    expect((await call(rulesRoute, 'POST', { action: 'add', rule: { kind: 'move', coin: 'BTC', pct: 5, window: '1h' } })).status).toBe(401);
    expect(store._rules).toEqual([]);
  });

  it('adds, lists and removes rules for the session address only (lower-cased)', async () => {
    const added = await call(rulesRoute, 'POST', { action: 'add', rule: { kind: 'price', coin: 'BTC', dir: 'above', level: 100000, cooldown: 900 } });
    expect(added.status).toBe(200);
    expect(added.body.rule).toMatchObject({ kind: 'price', coin: 'BTC', level: 100000, cooldown: 900 });
    expect(store._rules[0].address).toBe(A.toLowerCase());
    const listed = await call(rulesRoute, 'GET');
    expect(listed.body).toMatchObject({ max: 20, rules: [{ id: added.body.rule.id }], alerts: [] });
    expect(['mainnet', 'testnet']).toContain(listed.body.network);

    // Someone else can't remove it.
    shared.user = { address: '0x' + 'b'.repeat(40), namespace: 'eip155' };
    expect((await call(rulesRoute, 'POST', { action: 'delete', id: added.body.rule.id })).body).toEqual({ ok: false });
    shared.user = { address: A, namespace: 'eip155' };
    expect((await call(rulesRoute, 'POST', { action: 'delete', id: added.body.rule.id })).body).toEqual({ ok: true });
    expect(store._rules).toEqual([]);
  });

  it('refuses bad rules and the 21st', async () => {
    expect((await call(rulesRoute, 'POST', { action: 'add', rule: { kind: 'price', coin: 'evil:BTC', dir: 'above', level: 1 } })).status).toBe(400);
    expect((await call(rulesRoute, 'POST', { action: 'add', rule: { kind: 'buy', coin: 'BTC' } })).status).toBe(400);
    expect((await call(rulesRoute, 'POST', { action: 'delete', id: 'x; drop' })).status).toBe(400);
    for (let i = 0; i < 20; i += 1) await store.addRule(A.toLowerCase(), (await call(rulesRoute, 'GET')).body.network, { kind: 'price', coin: 'BTC', dir: 'above', level: 10 + i, cooldown: 3600 }, 20);
    const full = await call(rulesRoute, 'POST', { action: 'add', rule: { kind: 'liq', coin: '*', pct: 10 } });
    expect(full.status).toBe(409);
  });
});

describe('/api/markets/ping/device', () => {
  const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'p', auth: 'a' } };

  it('ties a browser push subscription to the account; only push services', async () => {
    expect((await call(deviceRoute, 'POST', { action: 'subscribe', subscription })).body).toEqual({ ok: true });
    expect(await store.devices(A.toLowerCase())).toEqual([{ endpoint: subscription.endpoint, p256dh: 'p', auth: 'a' }]);
    const evil = await call(deviceRoute, 'POST', { action: 'subscribe', subscription: { ...subscription, endpoint: 'https://example.com/hook' } });
    expect(evil.status).toBe(400);
    for (const endpoint of ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.com/x', 'https://fcm.googleapis.com:8443/x', 'https://u:p@fcm.googleapis.com/x', 'https://127.0.0.1/x']) {
      expect((await call(deviceRoute, 'POST', { action: 'subscribe', subscription: { ...subscription, endpoint } })).status).toBe(400);
    }
    for (const keys of [{}, { p256dh: 'p' }, { p256dh: 'p a', auth: 'a' }, { p256dh: 'p', auth: 1 }]) {
      expect((await call(deviceRoute, 'POST', { action: 'subscribe', subscription: { ...subscription, keys } })).status).toBe(400);
    }
    expect((await call(deviceRoute, 'POST', { action: 'unsubscribe', endpoint: subscription.endpoint })).body).toEqual({ ok: true });
    expect(await store.devices(A.toLowerCase())).toEqual([]);
  });

  it('push off on the server, or signed out: refused', async () => {
    shared.push = false;
    expect((await call(deviceRoute, 'POST', { action: 'subscribe', subscription })).status).toBe(404);
    shared.push = true;
    shared.user = null;
    expect((await call(deviceRoute, 'POST', { action: 'subscribe', subscription })).status).toBe(401);
  });

  it('unsubscribe (sent on sign-out) works even while push is off on the server; only the own device; signed out: 401', async () => {
    await store.saveDevice(A.toLowerCase(), { endpoint: subscription.endpoint, p256dh: 'p', auth: 'a' });
    await store.saveDevice('0x' + 'b'.repeat(40), { endpoint: 'https://fcm.googleapis.com/fcm/send/other', p256dh: 'p', auth: 'a' });
    shared.push = false;
    expect((await call(deviceRoute, 'POST', { action: 'test' })).status).toBe(404);
    // Someone else's endpoint: nothing removed.
    expect((await call(deviceRoute, 'POST', { action: 'unsubscribe', endpoint: 'https://fcm.googleapis.com/fcm/send/other' })).body).toEqual({ ok: true });
    expect(await store.devices('0x' + 'b'.repeat(40))).toHaveLength(1);
    expect((await call(deviceRoute, 'POST', { action: 'unsubscribe', endpoint: subscription.endpoint })).body).toEqual({ ok: true });
    expect(await store.devices(A.toLowerCase())).toEqual([]);
    shared.user = null;
    expect((await call(deviceRoute, 'POST', { action: 'unsubscribe', endpoint: subscription.endpoint })).status).toBe(401);
  });
});

describe('sign-out: detachPingDevice', () => {
  const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/abc';
  let saved: Map<string, string>;
  const stubBrowser = (subscriptionEndpoint: string | null) => {
    saved = new Map();
    vi.stubGlobal('window', { PushManager: class {}, Notification: class {} });
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => { saved.set(key, value); },
      removeItem: (key: string) => { saved.delete(key); },
    });
    vi.stubGlobal('navigator', { serviceWorker: { getRegistration: async () => ({ pushManager: { getSubscription: async () => (subscriptionEndpoint ? { endpoint: subscriptionEndpoint } : null) } }) } });
  };
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('clears "On" at once and sends an authenticated unsubscribe for this browser endpoint (before the session goes)', async () => {
    stubBrowser(ENDPOINT);
    saved.set(PING_PUSH_KEY, ENDPOINT);
    const sent: Array<{ url: string; init: RequestInit }> = [];
    const pending = detachPingDevice((async (url: string, init: RequestInit) => { sent.push({ url, init }); return new Response('{"ok":true}'); }) as unknown as typeof fetch);
    expect(saved.has(PING_PUSH_KEY)).toBe(false); // synchronous: the page reads Off right away
    await pending;
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(PING_DEVICE_API);
    expect(sent[0].init).toMatchObject({ method: 'POST', credentials: 'same-origin', keepalive: true });
    expect(JSON.parse(String(sent[0].init.body))).toEqual({ action: 'unsubscribe', endpoint: ENDPOINT });
  });

  it('the saved and the current endpoint both go when they differ; none: no request', async () => {
    stubBrowser('https://fcm.googleapis.com/fcm/send/new');
    saved.set(PING_PUSH_KEY, ENDPOINT);
    const bodies: string[] = [];
    await detachPingDevice((async (_url: string, init: RequestInit) => { bodies.push(JSON.parse(String(init.body)).endpoint); return new Response('{}'); }) as unknown as typeof fetch);
    expect(bodies.sort()).toEqual([ENDPOINT, 'https://fcm.googleapis.com/fcm/send/new']);
    stubBrowser(null);
    const none = vi.fn();
    await detachPingDevice(none as unknown as typeof fetch);
    expect(none).not.toHaveBeenCalled();
  });

  it('never throws and never holds sign-out up past its cap', async () => {
    stubBrowser(ENDPOINT);
    saved.set(PING_PUSH_KEY, ENDPOINT);
    await expect(detachPingDevice((async () => { throw new Error('offline'); }) as unknown as typeof fetch)).resolves.toBeUndefined();
    saved.set(PING_PUSH_KEY, ENDPOINT);
    const started = Date.now();
    await detachPingDevice((() => new Promise(() => undefined)) as unknown as typeof fetch, 50);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(saved.has(PING_PUSH_KEY)).toBe(false);
  });
});
