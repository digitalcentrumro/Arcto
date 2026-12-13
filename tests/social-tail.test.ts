import { describe, expect, it } from 'vitest';
import {
  cleanLegs, decodeTailBody, encodeTailBody, readTailParam, splitTailToken, tailDay, tailHref, tailPlan, TAIL_MAX_LEVERAGE, TAIL_TTL_MS, TAIL_VERSION, type TailPayload,
} from '../src/lib/social/tail';
import {
  createTail, feedTail, heldLegs, memoryTailStore, recordTailed, signTail, verifyTail, viewTail, type HeldLeg, type TailDeps,
} from '../src/server/social-tail';
import type { PublicCall } from '../src/lib/identity';

const KEY = Buffer.alloc(32, 7);
const OTHER = Buffer.alloc(32, 8);
const ALICE = '0x' + 'a1'.repeat(20);
const ALICE_W2 = '0x' + 'a2'.repeat(20);
const BOB = '0x' + 'b0'.repeat(20);
const NOW = Date.UTC(2026, 11, 6, 12, 34, 56, 789);
const DAY = Date.UTC(2026, 11, 6);
const DAYNUM = DAY / 86_400_000;
const raw = (c: Record<string, unknown>) => Buffer.from(JSON.stringify(c)).toString('base64url');

const payload = (extra: Partial<TailPayload> = {}): TailPayload => ({
  v: TAIL_VERSION, id: 'abcdefghijkl', kind: 'trade', network: 'testnet', legs: [{ coin: 'BTC', side: 'up', entry: 97_250.5, leverage: 5, weight: 1 }],
  pct: 4.2, pack: null, at: DAY, ...extra,
});

describe('tail payload (pure)', () => {
  it('round-trips compactly; coarse only: entry to 3 significant digits, the day; never an address, name or dollars', () => {
    const body = encodeTailBody(payload({ at: NOW }));
    expect(body.length).toBeLessThan(200);
    expect(decodeTailBody(body)).toEqual({ ...payload(), legs: [{ coin: 'BTC', side: 'up', entry: 97_300, leverage: 5, weight: 1 }] });
    const text = Buffer.from(body, 'base64url').toString();
    expect(text).not.toMatch(/0x|alice|1234|97250/);
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(['a', 'i', 'k', 'l', 'n', 'p', 'v']);
    expect(JSON.parse(text).a).toBe(DAYNUM);
    expect(tailDay(NOW)).toBe(DAY);
    expect(cleanLegs([{ coin: 'PUMP', side: 'up', entry: 0.0012345 }])![0].entry).toBe(0.00123);
  });
  it('refuses junk, old versions and bodies carrying anything else (a name, dollars)', () => {
    expect(decodeTailBody('not-json')).toBeNull();
    expect(decodeTailBody(raw({ v: TAIL_VERSION, i: 'abcdefghijkl', k: 't', n: 't', l: [['BTC', 'u', 1, 1, 1], ['ETH', 'd', 1, 1, 1]], a: DAYNUM }))).toBeNull();
    expect(decodeTailBody(raw({ v: TAIL_VERSION, i: 'abcdefghijkl', k: 't', n: 't', l: [['B<TC', 'u', 1, 1, 1]], a: DAYNUM }))).toBeNull();
    expect(decodeTailBody(raw({ v: TAIL_VERSION, i: 'abcdefghijkl', k: 't', n: 't', l: [['BTC', 'u', 1, 1, 1]], a: DAYNUM }))).not.toBeNull();
    expect(decodeTailBody(raw({ v: TAIL_VERSION, i: 'abcdefghijkl', k: 't', n: 't', l: [['BTC', 'u', 1, 1, 1]], a: DAYNUM, m: 'alice' }))).toBeNull();
    expect(decodeTailBody(raw({ v: TAIL_VERSION, i: 'abcdefghijkl', k: 't', n: 't', l: [['BTC', 'u', 1, 1, 1]], a: DAYNUM, u: 5 }))).toBeNull();
    expect(decodeTailBody(raw({ v: TAIL_VERSION, i: 'abcdefghijkl', k: 't', n: 't', l: [['BTC', 'u', 1, 1, 1]], a: 1_800_000_000 }))).toBeNull();
    expect(decodeTailBody(raw({ v: 1, i: 'abcdefghijkl', k: 't', n: 't', l: [['BTC', 'u', 1, 1, 1]], a: DAYNUM }))).toBeNull();
  });
  it('legs: weights sum to 1, duplicates and bad sides refused, at most 8', () => {
    expect(cleanLegs([{ coin: 'BTC', side: 'up', weight: 300 }, { coin: 'ETH', side: 'down', weight: 100 }])!.map((l) => l.weight)).toEqual([0.75, 0.25]);
    expect(cleanLegs([{ coin: 'BTC', side: 'up' }, { coin: 'BTC', side: 'up' }])).toBeNull();
    expect(cleanLegs([{ coin: 'BTC', side: 'long' }])).toBeNull();
    expect(cleanLegs(Array.from({ length: 9 }, (_, i) => ({ coin: `C${i}`, side: 'up' })))).toBeNull();
  });
  it('links and the viewer plan: leverage capped, ref kept, ?tail= read back', () => {
    const p = payload({ legs: [{ coin: 'BTC', side: 'down', entry: 1, leverage: 40, weight: 1 }] });
    const href = tailHref(p, 'tok.sig', 'ARCTO-ABC');
    expect(href).toBe('/trade?market=BTC&call=down&tail=tok.sig&ref=ARCTO-ABC');
    expect(tailHref({ kind: 'basket', legs: p.legs, pack: 'majors' }, 'x.y')).toBe('/baskets?tab=ready&pack=majors&tail=x.y');
    const plan = tailPlan(p, 'tok.sig');
    expect(plan.legs[0]).toEqual({ coin: 'BTC', side: 'down', leverage: TAIL_MAX_LEVERAGE, weight: 1 });
    expect(plan.order).toBe('market');
    const token = signTail(p, KEY);
    expect(readTailParam(`?market=BTC&tail=${token}`)).toBe(token);
    expect(readTailParam('?tail=<script>')).toBeNull();
  });
});

describe('tail signing (fail closed)', () => {
  it('verifies only our signature, our network, and not from the future', () => {
    const token = signTail(payload(), KEY);
    expect(verifyTail(token, { key: KEY, network: 'testnet', now: NOW })).toMatchObject({ id: 'abcdefghijkl' });
    expect(verifyTail(token, { key: OTHER, network: 'testnet', now: NOW })).toBeNull();
    expect(verifyTail(token, { key: null, network: 'testnet', now: NOW })).toBeNull();
    expect(verifyTail(token, { key: KEY, network: 'mainnet', now: NOW })).toBeNull();
    expect(verifyTail(token, { key: KEY, network: 'testnet', now: DAY - 3_600_000 })).toBeNull();
    const { body, sig } = splitTailToken(token)!;
    const forged = encodeTailBody(payload({ pct: 999 }));
    expect(verifyTail(`${forged}.${sig}`, { key: KEY, network: 'testnet', now: NOW })).toBeNull();
    expect(body).not.toBe(forged);
    expect(() => signTail(payload(), null)).toThrow(/unavailable/);
  });
});

describe('heldLegs (pure)', () => {
  it('reads side, entry, leverage, value and % on margin; unreadable throws', () => {
    const state = { assetPositions: [{ position: { coin: 'BTC', szi: '-0.1', entryPx: '100000', positionValue: '9800', unrealizedPnl: '200', marginUsed: '1960', leverage: { value: 5 } } }] };
    expect(heldLegs([state], ['BTC']).get('BTC')).toEqual({ side: 'down', entry: 100000, usd: 9800, leverage: 5, pct: 10.2 });
    expect(heldLegs([state], ['ETH']).size).toBe(0);
    expect(() => heldLegs([{}], ['BTC'])).toThrow();
  });
});

function setup(extra: Partial<TailDeps> = {}) {
  const store = memoryTailStore();
  let n = 0;
  const publicOnes = new Set([ALICE]);
  const held = new Map<string, Map<string, HeldLeg>>([
    [ALICE_W2, new Map([
      ['BTC', { side: 'up', entry: 97_000, leverage: 5, usd: 3_000, pct: 4.24 }],
      ['ETH', { side: 'down', entry: 3_000, leverage: 3, usd: 1_000, pct: -1 }],
    ])],
    [BOB, new Map([['SOL', { side: 'up', entry: 200, leverage: 2, usd: 500, pct: 1 }]])],
  ]);
  const calls: PublicCall[] = [
    { id: '1', coin: 'ETH', side: 'short', mode: null, closedDay: '2026-12-01', heldMin: 60, pct: -3.1, liquidated: false },
    { id: '2', coin: 'ETH', side: 'long', mode: null, closedDay: '2026-12-02', heldMin: 60, pct: 12.5, liquidated: false },
  ];
  const deps: TailDeps = {
    store, network: 'testnet', now: () => NOW, key: () => KEY, random: () => `tail${String(++n).padStart(8, '0')}`,
    positions: async (wallet, coins) => { const m = held.get(wallet) ?? new Map(); return new Map([...m].filter(([c]) => coins.includes(c))); },
    results: async () => calls,
    profile: async (address) => (publicOnes.has(address) ? { name: 'alice', avatar: 'aurora', path: '/p/alice' } : null),
    accountOf: async (wallet) => (wallet === ALICE_W2 ? ALICE : wallet),
    inviteCode: async (account) => (account === ALICE ? 'ARCTO-ALICE' : null),
    ...extra,
  };
  return { deps, store, publicOnes, held };
}

describe('create / view / tail', () => {
  it('trade: entry and leverage from Hyperliquid (not the request), public name + dollars for a public sharer', async () => {
    const { deps, store } = setup();
    const made = await createTail(ALICE_W2, { kind: 'trade', coin: 'BTC', entry: 1, leverage: 50, showUsd: true }, deps);
    expect(made.link).toMatch(/^\/trade\?market=BTC&call=up&tail=.+&ref=ARCTO-ALICE$/);
    expect(store.rows.get('tail00000001')).toMatchObject({ sharer: ALICE, kind: 'trade', coins: 'BTC', named: true, usd: 3_000 });
    const view = await viewTail(made.token, deps);
    expect(view.tail).toMatchObject({ kind: 'trade', legs: [{ coin: 'BTC', side: 'up', entry: 97_000, leverage: 5, weight: 1 }], pct: 4.2, usd: 3_000, sharer: { name: 'alice' }, sharedAt: DAY });
    expect(JSON.stringify(view)).not.toContain(ALICE.slice(2));
    // The token itself: no name, no dollars, no time of day.
    const body = Buffer.from(splitTailToken(made.token)!.body, 'base64url').toString();
    expect(body).not.toMatch(/alice|3000|"u":|"m":/);
    expect(made.expiresAt).toBe(DAY + TAIL_TTL_MS);
    expect(view.plan.href).toContain('tail=');
  });

  it('dollars only when the share asks for them (showUsd: true); a non-boolean is refused', async () => {
    const { deps, store } = setup();
    const made = await createTail(ALICE_W2, { kind: 'trade', coin: 'BTC' }, deps);
    expect(store.rows.get('tail00000001')).toMatchObject({ named: true, usd: null });
    expect((await viewTail(made.token, deps)).tail).toMatchObject({ sharer: { name: 'alice' }, usd: null });
    await createTail(ALICE_W2, { kind: 'basket', coins: ['BTC', 'ETH'], showUsd: true }, deps);
    expect(store.rows.get('tail00000002')).toMatchObject({ usd: 4_000 });
    await expect(createTail(ALICE_W2, { kind: 'trade', coin: 'BTC', showUsd: 'yes' }, deps)).rejects.toMatchObject({ status: 400 });
  });

  it('crew feed tail: same link for the same call, one row, counts tails for the member', async () => {
    const { deps, store } = setup();
    const call = { coin: 'BTC', side: 'up' as const, leverage: 5, openedAt: NOW - 60_000 };
    const one = await feedTail(ALICE, call, deps);
    const two = await feedTail(ALICE, call, deps);
    expect(one).toBe(two);
    expect(store.rows.size).toBe(1);
    expect([...store.rows.values()][0]).toMatchObject({ sharer: ALICE, kind: 'trade', coins: 'BTC', named: false, usd: null });
    expect((await viewTail(one!, deps)).tail).toMatchObject({ kind: 'trade', legs: [{ coin: 'BTC', side: 'up', entry: null, leverage: 5 }], sharer: null, usd: null });
    expect(await recordTailed(one!, BOB, deps)).toEqual({ counted: true });
    expect(await recordTailed(one!, ALICE_W2, deps)).toEqual({ counted: false });
    expect(await feedTail(ALICE, call, { ...deps, key: () => null })).toBeNull();
  });

  it('private sharer: no name, no dollars, % only (none stored either)', async () => {
    const { deps, store } = setup();
    const made = await createTail(BOB, { kind: 'trade', coin: 'SOL' }, deps);
    const view = await viewTail(made.token, deps);
    expect(view.tail.sharer).toBeNull();
    expect(view.tail.usd).toBeNull();
    expect(view.tail.pct).toBe(1);
    expect(store.rows.get('tail00000001')).toMatchObject({ named: false, usd: null });
  });

  it('the sharer goes private later: hidden on view; unreadable store hides too', async () => {
    const { deps, publicOnes, store } = setup();
    const made = await createTail(ALICE_W2, { kind: 'trade', coin: 'BTC' }, deps);
    publicOnes.delete(ALICE);
    expect((await viewTail(made.token, deps)).tail).toMatchObject({ sharer: null, usd: null });
    publicOnes.add(ALICE);
    store.fail = true;
    expect((await viewTail(made.token, deps)).tail).toMatchObject({ sharer: null, usd: null });
    store.fail = false;
    // Private at share time, public later: still not shown (the row says it wasn't named).
    const bob = await createTail(BOB, { kind: 'trade', coin: 'SOL' }, deps);
    publicOnes.add(BOB);
    expect((await viewTail(bob.token, deps)).tail).toMatchObject({ sharer: null, usd: null });
  });

  it('basket and result kinds; refusals', async () => {
    const { deps } = setup();
    const basket = await createTail(ALICE_W2, { kind: 'basket', coins: ['BTC', 'ETH'], pack: 'majors' }, deps);
    expect(basket.link).toMatch(/^\/baskets\?tab=ready&pack=majors&tail=/);
    expect((await viewTail(basket.token, deps)).tail.legs.map((l) => [l.coin, l.side, l.weight])).toEqual([['BTC', 'up', 0.75], ['ETH', 'down', 0.25]]);
    const result = await createTail(ALICE_W2, { kind: 'result', coin: 'ETH', side: 'down' }, deps);
    expect((await viewTail(result.token, deps)).tail).toMatchObject({ kind: 'result', pct: -3.1, usd: null, legs: [{ coin: 'ETH', side: 'down', entry: null }] });
    await expect(createTail(ALICE_W2, { kind: 'trade', coin: 'DOGE' }, deps)).rejects.toMatchObject({ status: 400, message: 'Open DOGE first.' });
    await expect(createTail(ALICE_W2, { kind: 'result', coin: 'BTC' }, deps)).rejects.toMatchObject({ status: 404 });
    await expect(createTail(ALICE_W2, { kind: 'basket', coins: ['BTC'] }, deps)).rejects.toMatchObject({ status: 400 });
    await expect(createTail(ALICE_W2, { kind: 'trade', coin: 'BT C' }, deps)).rejects.toMatchObject({ status: 400 });
    await expect(createTail(ALICE_W2, { kind: 'pot' }, deps)).rejects.toMatchObject({ status: 400 });
  });

  it('fails closed: no key, no database, unreadable positions or wallet map', async () => {
    await expect(createTail(ALICE_W2, { kind: 'trade', coin: 'BTC' }, setup({ key: () => null }).deps)).rejects.toMatchObject({ status: 503 });
    await expect(createTail(ALICE_W2, { kind: 'trade', coin: 'BTC' }, setup({ store: null }).deps)).rejects.toMatchObject({ status: 503 });
    await expect(createTail(ALICE_W2, { kind: 'trade', coin: 'BTC' }, setup({ positions: async () => { throw new Error('hl'); } }).deps)).rejects.toMatchObject({ status: 503 });
    await expect(createTail(ALICE_W2, { kind: 'trade', coin: 'BTC' }, setup({ accountOf: async () => { throw new Error('map'); } }).deps)).rejects.toMatchObject({ status: 503 });
    const { deps } = setup();
    const made = await createTail(ALICE_W2, { kind: 'trade', coin: 'BTC' }, deps);
    await expect(viewTail(made.token, { ...deps, key: () => null })).rejects.toMatchObject({ status: 404 });
  });

  it('views counted when allowed; tails once per account, never the sharer; expired links 410', async () => {
    const { deps, store } = setup();
    const made = await createTail(ALICE_W2, { kind: 'trade', coin: 'BTC' }, deps);
    let first = true;
    const once = async () => { const ok = first; first = false; return ok; };
    await viewTail(made.token, deps, once);
    await viewTail(made.token, deps, once);
    expect(store.rows.get('tail00000001')!.views).toBe(1);
    expect(await recordTailed(made.token, BOB, deps)).toEqual({ counted: true });
    expect(await recordTailed(made.token, BOB, deps)).toEqual({ counted: false });
    expect(await recordTailed(made.token, ALICE_W2, deps)).toEqual({ counted: false }); // the sharer's other wallet
    expect(await store.stats('testnet', [ALICE])).toEqual({ shares: 1, views: 1, tails: 1 });
    await expect(viewTail(made.token, { ...deps, now: () => DAY + TAIL_TTL_MS + 1 })).rejects.toMatchObject({ status: 410 });
  });
});
