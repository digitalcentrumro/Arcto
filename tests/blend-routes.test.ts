import { beforeEach, describe, expect, it, vi } from 'vitest';

// Never a real database: every store here is in memory.
vi.mock('../src/server/db', () => ({
  database: () => null,
  ensureDatabaseSchema: async () => undefined,
  normalizeAccountAddress: (a: string) => a.toLowerCase(),
}));

const accounts = await import('../src/server/perps-accounts');
const blends = await import('../src/server/markets-blends');
const listRoute = await import('../src/pages/api/markets/blends/index');
const oneRoute = await import('../src/pages/api/markets/blends/[id]');

const APP = 'https://app.arcto.markets';
let ipCounter = 0;
let userCounter = 0;
let perps: ReturnType<typeof accounts.memoryPerpsStore>;
let store: ReturnType<typeof blends.memoryBlendsStore>;

beforeEach(() => {
  perps = accounts.memoryPerpsStore();
  accounts.setPerpsStoreForTests(perps);
  store = blends.memoryBlendsStore();
  blends.setBlendsStoreForTests(store);
});

/** A signed-in perps account (a new one per call: the per-account limits are in memory). */
async function signIn() {
  userCounter += 1;
  const address = `0x${userCounter.toString(16).padStart(40, 'a')}`;
  const did = `did:privy:blend${userCounter}`;
  await perps.createAccount(address, did);
  const token = accounts.newSessionToken();
  await perps.createSession({ tokenHash: accounts.hashToken(token), address, did, sid: null, device: null, expiresAt: new Date(Date.now() + 86_400_000) });
  return { address, cookie: `${accounts.PERPS_SESSION_COOKIE_SECURE}=${token}` };
}

type Handler = (context: never) => Response | Promise<Response>;
async function call(handler: unknown, url: string, init: { method?: string; body?: unknown; cookie?: string; id?: string } = {}) {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.cookie) headers.cookie = init.cookie;
  const request = new Request(url, { method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  return (handler as Handler)({ request, url: new URL(url), params: { id: init.id }, clientAddress: `198.51.100.${(ipCounter++ % 250) + 1}` } as never);
}

const legs = [{ coin: 'BTC', side: 'up', weight: 60 }, { coin: 'xyz:GOLD', side: 'down', weight: 40 }];

describe('blends routes: who may call', () => {
  it('answer 404 off the app site and 401 signed out, never touching the store', async () => {
    for (const [handler, method] of [[listRoute.GET, 'GET'], [listRoute.POST, 'POST'], [oneRoute.PUT, 'PUT'], [oneRoute.DELETE, 'DELETE']] as const) {
      const body = method === 'POST' || method === 'PUT' ? { name: 'x', legs } : undefined;
      const off = await call(handler, `https://arcto.markets/api/markets/blends/1`, { method, body, id: '1' });
      expect(off.status, `${method} main`).toBe(404);
      expect(off.headers.get('cache-control')).toBe('no-store');
      expect((await call(handler, `${APP}/api/markets/blends/1`, { method, body, id: '1' })).status, `${method} signed out`).toBe(401);
    }
    expect(store.rows).toHaveLength(0);
  });

  it('answers 503 without a database', async () => {
    blends.setBlendsStoreForTests(null);
    const { cookie } = await signIn();
    expect((await call(listRoute.GET, `${APP}/api/markets/blends`, { cookie })).status).toBe(503);
  });
});

describe('blends routes: save, list, change, delete', () => {
  it('saves a blend for the session account only (a body address is ignored) and lists it', async () => {
    const { address, cookie } = await signIn();
    const saved = await call(listRoute.POST, `${APP}/api/markets/blends`, { method: 'POST', cookie, body: { name: '  Gold vs BTC ', legs, address: '0xbeef' } });
    expect(saved.status).toBe(201);
    const { blend } = await saved.json();
    expect(blend).toMatchObject({ name: 'Gold vs BTC', legs });
    expect(store.rows[0].address).toBe(address);
    const list = await (await call(listRoute.GET, `${APP}/api/markets/blends`, { cookie })).json();
    expect(list.blends.map((b: { id: string }) => b.id)).toEqual([blend.id]);
    // Another account sees nothing of it.
    const other = await signIn();
    expect((await (await call(listRoute.GET, `${APP}/api/markets/blends`, { cookie: other.cookie })).json()).blends).toEqual([]);
  });

  it('refuses blends that break the rules', async () => {
    const { cookie } = await signIn();
    const bodies: unknown[] = [
      { name: 'x', legs: [{ coin: 'BTC', side: 'up', weight: 95 }] },
      { name: 'x', legs: Array.from({ length: 9 }, (_, i) => ({ coin: `C${i}`, side: 'up', weight: i ? 10 : 20 })) },
      { name: 'x'.repeat(33), legs },
      { name: '', legs },
      { name: 'x', legs: [{ coin: 'BTC', side: 'up', weight: 33 }, { coin: 'ETH', side: 'up', weight: 67 }] },
    ];
    for (const body of bodies) expect((await call(listRoute.POST, `${APP}/api/markets/blends`, { method: 'POST', cookie, body })).status).toBe(400);
    expect(store.rows).toHaveLength(0);
  });

  it('keeps one name per account and at most 20 blends', async () => {
    const { address, cookie } = await signIn();
    expect((await call(listRoute.POST, `${APP}/api/markets/blends`, { method: 'POST', cookie, body: { name: 'Mix', legs } })).status).toBe(201);
    const twice = await call(listRoute.POST, `${APP}/api/markets/blends`, { method: 'POST', cookie, body: { name: 'mix', legs } });
    expect(twice.status).toBe(409);
    for (let i = 1; i < 20; i += 1) await store.create(address, `Blend ${i}`, legs as never);
    const over = await call(listRoute.POST, `${APP}/api/markets/blends`, { method: 'POST', cookie, body: { name: 'One more', legs } });
    expect(over.status).toBe(409);
    expect((await over.json()).error).toMatch(/20/);
    expect(store.rows.filter((row) => row.address === address)).toHaveLength(20);
  });

  it('changes and deletes only the account’s own blends', async () => {
    const owner = await signIn();
    const other = await signIn();
    const { blend } = await (await call(listRoute.POST, `${APP}/api/markets/blends`, { method: 'POST', cookie: owner.cookie, body: { name: 'Mine', legs } })).json();
    const next = [{ coin: 'ETH', side: 'up', weight: 100 }];

    expect((await call(oneRoute.PUT, `${APP}/api/markets/blends/${blend.id}`, { method: 'PUT', cookie: other.cookie, id: blend.id, body: { name: 'Taken', legs: next } })).status).toBe(404);
    expect((await call(oneRoute.DELETE, `${APP}/api/markets/blends/${blend.id}`, { method: 'DELETE', cookie: other.cookie, id: blend.id })).status).toBe(404);

    const changed = await call(oneRoute.PUT, `${APP}/api/markets/blends/${blend.id}`, { method: 'PUT', cookie: owner.cookie, id: blend.id, body: { name: 'Renamed', legs: next } });
    expect(changed.status).toBe(200);
    expect((await changed.json()).blend).toMatchObject({ id: blend.id, name: 'Renamed', legs: next });
    expect((await call(oneRoute.PUT, `${APP}/api/markets/blends/${blend.id}`, { method: 'PUT', cookie: owner.cookie, id: blend.id, body: { name: 'Renamed', legs: [{ coin: 'ETH', side: 'up', weight: 90 }] } })).status).toBe(400);
    expect((await call(oneRoute.PUT, `${APP}/api/markets/blends/abc`, { method: 'PUT', cookie: owner.cookie, id: 'abc', body: { name: 'x', legs } })).status).toBe(404);

    expect((await call(oneRoute.DELETE, `${APP}/api/markets/blends/${blend.id}`, { method: 'DELETE', cookie: owner.cookie, id: blend.id })).status).toBe(200);
    expect((await call(oneRoute.DELETE, `${APP}/api/markets/blends/${blend.id}`, { method: 'DELETE', cookie: owner.cookie, id: blend.id })).status).toBe(404);
    expect(store.rows).toHaveLength(0);
  });
});

describe('blends store (memory, same rules as Postgres)', () => {
  it('lists newest change first and refuses a name used by another of the account’s blends on change', async () => {
    let now = 1;
    const memory = blends.memoryBlendsStore(() => now++);
    const a = await memory.create('0xa', 'One', legs as never);
    const b = await memory.create('0xa', 'Two', legs as never);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect((await memory.list('0xa')).map((x) => x.name)).toEqual(['Two', 'One']);
    expect(await memory.update('0xa', a.blend.id, 'TWO', legs as never)).toEqual({ ok: false, reason: 'name-taken' });
    expect((await memory.update('0xa', a.blend.id, 'One', legs as never)).ok).toBe(true);
    expect((await memory.list('0xa')).map((x) => x.name)).toEqual(['One', 'Two']);
  });
});
