import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const shared = vi.hoisted(() => ({
  user: null as null | { address: string; namespace: string; wallet?: string },
  key: { available: true, active: true } as { available: boolean; active: boolean },
}));

vi.mock('../src/server/session', () => ({
  sessionAccount: async () => (shared.user ? { address: shared.user.address, namespace: shared.user.namespace } : null),
  sessionWallet: async () => (shared.user ? { address: shared.user.wallet ?? shared.user.address, account: shared.user.address, namespace: shared.user.namespace } : null),
}));
vi.mock('../src/server/server-key', async (original) => ({ ...(await original<object>()), serverKeyStatus: async () => shared.key }));

delete process.env.DATABASE_URL;
const { setSocialSecretForTests } = await import('../src/server/social-secret');
const { memoryTailStore, setTailDepsForTests } = await import('../src/server/social-tail');
const { followDeps, memoryOptInStore, setFollowDepsForTests } = await import('../src/server/social-follow');
const { memoryCopyStore } = await import('../src/server/markets-mirror-copy');
const { memoryCrewStore } = await import('../src/server/markets-crews');
const { memoryCrewTelegramStore, setCrewTelegramAppDepsForTests } = await import('../src/server/social-crew-telegram');
const { setCreatorDepsForTests } = await import('../src/server/social-creator');
const { memoryIdentityStore, setIdentityStoreForTests } = await import('../src/server/public-identity');
const { IDENTITY_ACCOUNT_MAP, setAccountMapForTests } = await import('../src/server/account-map');
const tailCreate = await import('../src/pages/api/social/tail/index');
const tailOne = await import('../src/pages/api/social/tail/[id]');
const followRoute = await import('../src/pages/api/social/follow');
const settingsRoute = await import('../src/pages/api/social/settings');
const crewTgRoute = await import('../src/pages/api/social/crew-telegram');
const creatorRoute = await import('../src/pages/api/social/creator/[name]');

const A = '0x' + 'a1'.repeat(20);
const B = '0x' + 'b1'.repeat(20);
const L = '0x' + 'c1'.repeat(20);
const KEY = Buffer.alloc(32, 9);
let ip = 0;
type Route = Record<string, (ctx: unknown) => Promise<Response>>;
async function call(route: unknown, method: 'GET' | 'POST', opts: { body?: unknown; params?: Record<string, string>; query?: string; host?: string } = {}) {
  const url = new URL(`${opts.host ?? 'http://localhost:4321'}/api/social${opts.query ?? ''}`);
  const request = new Request(url, { method, headers: { 'content-type': 'application/json' }, ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }) });
  const response = await (route as Route)[method]({ request, url, params: opts.params ?? {}, clientAddress: `10.9.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}` });
  return { status: response.status, body: await response.json() };
}

const tailStore = memoryTailStore();
let n = 0;
beforeEach(() => {
  shared.user = { address: A, namespace: 'eip155' };
  shared.key = { available: true, active: true };
  setSocialSecretForTests(KEY);
  setAccountMapForTests(IDENTITY_ACCOUNT_MAP);
  setTailDepsForTests({
    store: tailStore, network: 'testnet', now: () => Date.now(), random: () => `rt${String(++n).padStart(10, '0')}`,
    positions: async (_w, coins) => new Map(coins.filter((c) => c === 'BTC').map((c) => [c, { side: 'up' as const, entry: 97_000, leverage: 5, usd: 2_000, pct: 3 }])),
    results: async () => [], profile: async (a) => (a === A ? { name: 'alice', avatar: 'aurora', path: '/p/alice' } : null),
    accountOf: async (w) => w, inviteCode: async () => 'ARCTO-AAAA',
  });
});
afterAll(() => {
  setSocialSecretForTests(undefined); setTailDepsForTests(null); setFollowDepsForTests(null); setCrewTelegramAppDepsForTests(null);
  setCreatorDepsForTests(null); setIdentityStoreForTests(null); setAccountMapForTests(null);
});

describe('/api/social/tail', () => {
  it('create: signed in only; view: anyone; tailed: once per account', async () => {
    shared.user = null;
    expect((await call(tailCreate, 'POST', { body: { kind: 'trade', coin: 'BTC' } })).status).toBe(401);
    shared.user = { address: A, namespace: 'eip155' };
    const made = await call(tailCreate, 'POST', { body: { kind: 'trade', coin: 'BTC', showUsd: true } });
    expect(made.status).toBe(200);
    expect(made.body.link).toMatch(/^\/trade\?market=BTC&call=up&tail=.+&ref=ARCTO-AAAA$/);
    expect((await call(tailCreate, 'POST', { body: { kind: 'trade', coin: 'ETH' } })).status).toBe(400);

    shared.user = null;
    const view = await call(tailOne, 'GET', { params: { id: made.body.token } });
    expect(view.status).toBe(200);
    expect(view.body.tail).toMatchObject({ kind: 'trade', sharer: { name: 'alice' }, usd: 2_000, legs: [{ coin: 'BTC', side: 'up', entry: 97_000, leverage: 5 }] });
    expect(view.body.plan).toMatchObject({ order: 'market', legs: [{ coin: 'BTC', side: 'up', leverage: 5, weight: 1 }] });
    expect(JSON.stringify(view.body)).not.toContain(A.slice(2));
    expect(view.body.tail.sharedAt % 86_400_000).toBe(0);
    expect(Buffer.from(made.body.token.split('.')[0], 'base64url').toString()).not.toMatch(/alice|2000/);
    expect((await call(tailOne, 'GET', { params: { id: `${made.body.token.slice(0, -2)}xx` } })).status).toBe(404);
    expect((await call(tailOne, 'GET', { params: { id: 'junk' } })).status).toBe(404);
    expect((await call(tailOne, 'POST', { params: { id: made.body.token }, body: { action: 'tailed' } })).status).toBe(401);

    shared.user = { address: B, namespace: 'eip155' };
    expect((await call(tailOne, 'POST', { params: { id: made.body.token }, body: { action: 'tailed' } })).body).toEqual({ counted: true });
    expect((await call(tailOne, 'POST', { params: { id: made.body.token }, body: { action: 'tailed' } })).body).toEqual({ counted: false });
    expect((await call(tailOne, 'POST', { params: { id: made.body.token }, body: { action: 'x' } })).status).toBe(400);
    const row = [...tailStore.rows.values()].find((r) => made.body.token.length && r.sharer === A)!;
    expect(row.tails).toBe(1);
    expect(row.views).toBeGreaterThanOrEqual(1);
  });

  it('no signing secret → 503 on create, 404 on view (fail closed); main site → 404', async () => {
    const made = await call(tailCreate, 'POST', { body: { kind: 'trade', coin: 'BTC' } });
    setSocialSecretForTests(null);
    expect((await call(tailCreate, 'POST', { body: { kind: 'trade', coin: 'BTC' } })).status).toBe(503);
    expect((await call(tailOne, 'GET', { params: { id: made.body.token } })).status).toBe(404);
    setSocialSecretForTests(KEY);
    expect((await call(tailOne, 'GET', { params: { id: made.body.token }, host: 'https://arcto.markets' })).status).toBe(404);
  });
});

describe('/api/social/follow + /api/social/settings', () => {
  const setupFollow = () => {
    const store = memoryCopyStore();
    const optIn = memoryOptInStore();
    setFollowDepsForTests({
      store, optIn, vaultStore: memoryCopyStore(), network: 'testnet', now: () => 5, mainnetAllowed: false,
      leaderByName: async (name) => (name === 'lea' && optIn.rows.get(L) ? { account: L, name: 'lea' } : null),
      copyable: async (a) => Boolean(optIn.rows.get(a)), accountOf: async (w) => w,
      followers: async (leader) => [...store.rows.values()].filter((f) => f.vault === leader && f.status === 'active').length,
      trackRecord: async () => Array.from({ length: 20 }, (_, i) => ({ closedDay: `2026-11-${String(i + 1).padStart(2, '0')}` })),
    });
    setIdentityStoreForTests(memoryIdentityStore([{ address: L, username: 'lea' }, { address: A, username: 'alice' }]));
    return { store, optIn };
  };

  it('leader opts in (public first), follower starts with Auto trading on, sees the name only, stops', async () => {
    const { store } = setupFollow();
    shared.user = { address: L, namespace: 'eip155' };
    expect((await call(settingsRoute, 'POST', { body: { allowCopy: true } })).status).toBe(409);
    const identity = memoryIdentityStore([{ address: L, username: 'lea' }]);
    await identity.save(L, { isPublic: true }, new Date());
    setIdentityStoreForTests(identity);
    expect((await call(settingsRoute, 'POST', { body: { allowCopy: true } })).body).toEqual({ allowCopy: true });

    shared.user = { address: A, namespace: 'eip155', wallet: B };
    shared.key = { available: true, active: false };
    expect((await call(followRoute, 'POST', { body: { action: 'start', leader: 'lea', budgetUsd: 100, lossLimitPct: 20 } })).status).toBe(409);
    shared.key = { available: true, active: true };
    const started = await call(followRoute, 'POST', { body: { action: 'start', leader: 'lea', budgetUsd: 100, lossLimitPct: 20 } });
    expect(started.status).toBe(200);
    expect(started.body.follow).toMatchObject({ leader: 'lea', budgetUsd: 100, status: 'active' });
    expect([...store.rows.values()][0].address).toBe(B); // the session's Space (wallet), not the account
    const listed = await call(followRoute, 'GET');
    expect(listed.body.follows).toHaveLength(1);
    expect(JSON.stringify(listed.body)).not.toContain(L.slice(2));
    expect(listed.body.choices).toEqual({ budgets: [100, 250, 500, 1000], lossLimits: [10, 20, 30] });

    // ?all=1: every Space of the account, each with its Space name (the current-Space shape above is unchanged).
    setFollowDepsForTests({ ...(followDeps() as object), spaces: async () => [{ address: A, name: 'Main' }, { address: B, name: 'Space 2' }] });
    const everywhere = await call(followRoute, 'GET', { query: '?all=1' });
    expect(everywhere.body).toMatchObject({ all: true, spaces: [{ address: A, name: 'Main', current: false }, { address: B, name: 'Space 2', current: true }] });
    expect(everywhere.body.follows).toEqual([expect.objectContaining({ leader: 'lea', space: { address: B, name: 'Space 2' } })]);
    expect(everywhere.body.choices).toEqual({ budgets: [100, 250, 500, 1000], lossLimits: [10, 20, 30] });
    expect(JSON.stringify(everywhere.body)).not.toContain(L.slice(2));

    shared.user = { address: L, namespace: 'eip155' };
    expect((await call(settingsRoute, 'GET')).body).toEqual({ allowCopy: true, public: true, followers: 1 });

    shared.user = { address: A, namespace: 'eip155', wallet: B };
    expect((await call(followRoute, 'POST', { body: { action: 'stop', id: started.body.follow.id } })).body).toEqual({ ok: true });
    expect((await call(followRoute, 'POST', { body: { action: 'stop', id: 'nope' } })).status).toBe(404);
    shared.user = null;
    expect((await call(followRoute, 'GET')).status).toBe(401);
    expect((await call(settingsRoute, 'GET')).status).toBe(401);
  });
});

describe('/api/social/crew-telegram', () => {
  it('members read; the starter gets a code; others 403/404', async () => {
    const crews = memoryCrewStore();
    await crews.create({ id: 'crew000000000001', network: 'testnet', name: 'Owls', owner: A, invite: 'inv0000000000001', createdAt: 0 }, 'm1');
    await crews.addMember({ crewId: 'crew000000000001', address: B, memberId: 'm2', joinedAt: 1 });
    setCrewTelegramAppDepsForTests({ crews, links: memoryCrewTelegramStore(), network: 'testnet', available: () => true, botUsername: async () => 'ArctoBot' });
    expect((await call(crewTgRoute, 'GET', { query: '?crew=crew000000000001' })).body).toEqual({ available: true, owner: true, linked: null, bot: 'ArctoBot' });
    const code = await call(crewTgRoute, 'POST', { body: { action: 'code', crew: 'crew000000000001' } });
    expect(code.body.code).toMatch(/^[A-Za-z0-9_-]{48}$/);
    shared.user = { address: B, namespace: 'eip155' };
    expect((await call(crewTgRoute, 'POST', { body: { action: 'code', crew: 'crew000000000001' } })).status).toBe(403);
    shared.user = { address: L, namespace: 'eip155' };
    expect((await call(crewTgRoute, 'GET', { query: '?crew=crew000000000001' })).status).toBe(404);
    expect((await call(crewTgRoute, 'POST', { body: { action: 'nuke', crew: 'crew000000000001' } })).status).toBe(400);
  });
});

describe('/api/social/creator/:name', () => {
  it('public creators only; stats, followers, tails; no address', async () => {
    setCreatorDepsForTests({
      profileByName: async (name) => (name === 'lea' ? { address: L as `0x${string}`, name: 'lea', avatar: 'aurora', path: '/p/lea' } : null),
      page: async () => ({
        profile: { name: 'lea', avatar: 'aurora', path: '/p/lea', since: '2026-11' }, network: 'testnet',
        stats: { calls: 2, wins: 1, losses: 1, winRate: 50, avgPct: 3 }, total: 2, nextPage: null,
        calls: [{ id: '2', coin: 'BTC', side: 'long', mode: null, closedDay: '2026-12-01', heldMin: 60, pct: 9, liquidated: false }],
      }),
      followers: async () => 4, tailStats: async () => ({ shares: 3, views: 40, tails: 6 }), copyable: async () => true, trackRecord: async () => true,
    });
    const page = await call(creatorRoute, 'GET', { params: { name: 'Lea' } });
    expect(page.status).toBe(200);
    expect(page.body).toMatchObject({ followers: 4, tails: 6, views: 40, shares: 3, copyable: true, copyNote: null, totalCalls: 2, stats: { winRate: 50 } });
    expect((await call(creatorRoute, 'GET', { params: { name: 'hidden' } })).status).toBe(404);
    expect((await call(creatorRoute, 'GET', { params: { name: '../x' } })).status).toBe(404);
    // Allows copying but too short a track record: no Follow button, the reason instead.
    setCreatorDepsForTests({
      profileByName: async () => ({ address: L as `0x${string}`, name: 'lea', avatar: 'aurora', path: '/p/lea' }),
      page: async () => ({ profile: { name: 'lea', avatar: 'aurora', path: '/p/lea', since: '2026-11' }, network: 'testnet', stats: { calls: 0, wins: 0, losses: 0, winRate: null, avgPct: null }, total: 0, nextPage: null, calls: [] }),
      followers: async () => 0, tailStats: async () => ({ shares: 0, views: 0, tails: 0 }), copyable: async () => true, trackRecord: async () => false,
    });
    expect((await call(creatorRoute, 'GET', { params: { name: 'lea' } })).body).toMatchObject({ copyable: false, copyNote: 'Not enough track record yet.' });
    expect(JSON.stringify(page.body)).not.toContain(L.slice(2));
    setCreatorDepsForTests({
      profileByName: async () => ({ address: L as `0x${string}`, name: 'lea', avatar: 'aurora', path: '/p/lea' }),
      page: async () => ({ profile: { name: 'lea', avatar: 'aurora', path: '/p/lea', since: '2026-11' }, network: 'testnet', stats: { calls: 0, wins: 0, losses: 0, winRate: null, avgPct: null }, total: 0, nextPage: null, calls: [] }),
      followers: async () => { throw new Error('db'); }, tailStats: async () => { throw new Error('db'); }, copyable: async () => { throw new Error('db'); },
      trackRecord: async () => { throw new Error('db'); },
    });
    expect((await call(creatorRoute, 'GET', { params: { name: 'lea' } })).body).toMatchObject({ followers: null, tails: null, views: null, copyable: false });
  });
});
