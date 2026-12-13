import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClipFill } from '../src/components/markets/modes/clips/model';
import type { ClipRow, ClipsDeps, ClipsStore } from '../src/server/markets-clips';

const shared = vi.hoisted(() => ({ user: null as null | { address: string; namespace: string } }));
vi.mock('../src/server/session', () => ({
  sessionAccount: async () => shared.user,
  // Phase 6a: per-wallet routes read the session's wallet (here: the account's main wallet).
  sessionWallet: async () => (shared.user ? { ...shared.user, account: (shared.user as { account?: string }).account ?? shared.user.address } : null),
}));

const clips = await import('../src/server/markets-clips');
const model = await import('../src/components/markets/modes/clips/model');
const { clipCardTree, CLIP_COLORS } = await import('../src/pages/og/clip/_card');
const listRoute = await import('../src/pages/api/markets/clips/index');
const idRoute = await import('../src/pages/api/markets/clips/[id]');
const previewRoute = await import('../src/pages/api/markets/clips/preview');
const pngRoute = await import('../src/pages/og/clip/[id].png');

const A = '0x' + 'a'.repeat(40);
const B = '0x' + 'b'.repeat(40);
const T0 = Date.UTC(2026, 11, 1, 10);
const H = 3_600_000;

let tid = 5000;
const trip = (coin: string, pnl: number): ClipFill[] => [
  { tid: tid++, oid: tid, coin, time: T0, buy: true, px: 100, sz: 1, feeUsd: 0.1, closedPnl: 0, startPosition: 0, liquidation: false, mode: null },
  { tid: tid++, oid: tid, coin, time: T0 + H, buy: false, px: 101, sz: 1, feeUsd: 0.1, closedPnl: pnl, startPosition: 1, liquidation: false, mode: null },
];
const fillsA = trip('BTC', 1);
const fillsB = trip('ETH', 3);
const callOfA = String(fillsA[1].tid);
const callOfB = String(fillsB[1].tid);

function memoryStore(): ClipsStore & { rows: Map<string, ClipRow>; writes: number } {
  const rows = new Map<string, ClipRow>();
  const fills: Record<string, ClipFill[]> = { [A]: fillsA, [B]: fillsB };
  const store = {
    rows, writes: 0,
    async ensureSchema() {},
    async fills(_n: string, address: string) { return fills[address] ?? []; },
    async funding() { return []; },
    async spans() { return []; },
    async noteLeverage() { store.writes += 1; },
    async upsert(row: Omit<ClipRow, 'createdAt' | 'updatedAt'>) {
      const existing = [...rows.values()].find((r) => r.address === row.address && r.callId === row.callId);
      const saved: ClipRow = { ...row, id: existing?.id ?? row.id, createdAt: T0, updatedAt: (existing?.updatedAt ?? T0) + 1 };
      rows.set(saved.id, saved);
      return saved;
    },
    async mine(_n: string, address: string) { return [...rows.values()].filter((r) => r.address === address); },
    async byId(id: string) { return rows.get(id) ?? null; },
    async remove(id: string, address: string) { const r = rows.get(id); if (!r || r.address !== address) return false; rows.delete(id); return true; },
    async countMine(_n: string, address: string) { return [...rows.values()].filter((r) => r.address === address).length; },
  };
  return store;
}

let ip = 0;
const ctx = (url: string, init: RequestInit = {}, params: Record<string, string> = {}) => {
  const request = new Request(url, init);
  return { request, url: new URL(url), params, clientAddress: `10.9.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}` };
};
type Handler = (context: unknown) => Promise<Response>;
const run = (route: Record<string, unknown>, method: string, context: unknown) => (route[method] as Handler)(context);

let store = memoryStore();
const testDeps = (): Partial<ClipsDeps> => ({
  store, network: 'mainnet', now: () => T0 + 10 * H, archive: null,
  cache: (_key, _seconds, load) => load(), sync: async () => false,
});

beforeEach(() => {
  store = memoryStore();
  clips.setClipsDepsForTests(testDeps());
  clips.resetLeverageThrottleForTests();
  shared.user = { address: A, namespace: 'eip155' };
});
afterAll(() => clips.setClipsDepsForTests(null));

const makeCard = async (callId: string, showUsd = true) => {
  const response = await run(listRoute, 'POST', ctx('https://app.example.test/api/markets/clips', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ callId, theme: 'night', showUsd }),
  }));
  return { status: response.status, body: await response.json() as { clip?: { id: string; url: string } } };
};

describe('Clips API: owner only', () => {
  it('signed out: no list, no card, no preview, no delete', async () => {
    shared.user = null;
    expect((await run(listRoute, 'GET', ctx('https://app.example.test/api/markets/clips'))).status).toBe(401);
    expect((await makeCard(callOfA)).status).toBe(401);
    expect((await run(previewRoute, 'GET', ctx(`https://app.example.test/api/markets/clips/preview?call=${callOfA}&theme=night`))).status).toBe(401);
    expect((await run(idRoute, 'DELETE', ctx('https://app.example.test/api/markets/clips/x', { method: 'DELETE' }, { id: 'AAAAAAAAAAAAAAAAAAAAAA' }))).status).toBe(401);
    expect(store.rows.size).toBe(0);
  });

  it('a call of another account can’t become a card or a preview', async () => {
    expect((await makeCard(callOfB)).status).toBe(404);
    expect(store.rows.size).toBe(0);
    expect((await run(previewRoute, 'GET', ctx(`https://app.example.test/api/markets/clips/preview?call=${callOfB}&theme=night`))).status).toBe(404);
  });

  it('only the owner deletes; then page data and image are a 404 that is never cached', async () => {
    const made = await makeCard(callOfA, false);
    expect(made.status).toBe(200);
    const id = made.body.clip!.id;
    expect(model.isClipId(id)).toBe(true);

    const image = await run(pngRoute, 'GET', ctx(`https://example.test/og/clip/${id}.png`, {}, { id }));
    expect(image.status).toBe(200);
    expect(image.headers.get('Cache-Control')).toBe('public, max-age=60, s-maxage=60');
    expect(image.headers.get('X-Robots-Tag')).toBe('noindex');

    shared.user = { address: B, namespace: 'eip155' };
    expect((await run(idRoute, 'DELETE', ctx(`https://app.example.test/api/markets/clips/${id}`, { method: 'DELETE' }, { id }))).status).toBe(404);
    expect(store.rows.has(id)).toBe(true);

    shared.user = { address: A, namespace: 'eip155' };
    expect((await run(idRoute, 'DELETE', ctx(`https://app.example.test/api/markets/clips/${id}`, { method: 'DELETE' }, { id }))).status).toBe(200);
    const gone = await run(pngRoute, 'GET', ctx(`https://example.test/og/clip/${id}.png`, {}, { id }));
    expect(gone.status).toBe(404);
    expect(gone.headers.get('Cache-Control')).toBe('no-store');
    expect(await clips.publicClip(id, clips.clipsDeps()!)).toBeNull();
  });

  it('the public card never carries the address or hidden dollars', async () => {
    const made = await makeCard(callOfA, false);
    const found = await clips.publicClip(made.body.clip!.id, clips.clipsDeps()!);
    const text = JSON.stringify(found);
    expect(text).not.toContain(A.slice(2));
    expect(found!.card.pnlUsd).toBeNull();
    expect(text).not.toContain('callId');
  });
});

describe('Clips card: honest colours and bounded input', () => {
  const base = {
    id: 'AAAAAAAAAAAAAAAAAAAAAA', market: 'BTC', side: 'up' as const, network: 'mainnet' as const, theme: 'night' as const, showUsd: false,
    pnlUsd: null, returnPct: null, movePct: 0.4, leverage: null, heldMs: H, closedAt: T0, liquidated: false,
  };
  const bigColour = (node: unknown): string | null => {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) { for (const child of node) { const found = bigColour(child); if (found) return found; } return null; }
    const props = (node as { props?: { style?: { fontSize?: number; color?: string }; children?: unknown } }).props;
    if (props?.style?.fontSize === 140) return props.style.color ?? null;
    return bigColour(props?.children);
  };

  it('a bare price move (dollars hidden, pace unknown) is not painted as a win or a loss', () => {
    expect(model.cardTone(base)).toBe('flat');
    expect(bigColour(clipCardTree(base))).toBe(CLIP_COLORS.night.text);
    expect(model.cardTone({ ...base, returnPct: -3 })).toBe('down');
    expect(bigColour(clipCardTree({ ...base, returnPct: -3 }))).toBe(CLIP_COLORS.night.down);
    expect(model.cardTone({ pnlUsd: -1, returnPct: null })).toBe('down');
  });

  it('caps odd market names and drops control characters', () => {
    const [call] = model.closedCalls(trip(`xyz:${'Ж'.repeat(80)}\u0000\n`, 1));
    const card = model.cardFor(call, { id: 'x', network: 'mainnet', theme: 'day', showUsd: true });
    expect(Array.from(card.market)).toHaveLength(model.MAX_MARKET_CHARS);
    expect(card.market).not.toMatch(/[\u0000-\u001f]/);
  });
});

describe('rememberLeverage never hurts the positions read', () => {
  const states = [{ assetPositions: [{ position: { coin: 'BTC', szi: '1', leverage: { value: 5 } } }] }];

  it('a failing database is tried once a minute, not on every read, and never rejects', async () => {
    let tries = 0;
    let now = T0;
    const failing = { ...testDeps(), store: { ...store, ensureSchema: async () => { tries += 1; throw new Error('db down'); } }, now: () => now } as ClipsDeps;
    for (let i = 0; i < 5; i += 1) await expect(clips.rememberLeverage(A, 'mainnet', states, failing)).resolves.toBeUndefined();
    expect(tries).toBe(1);
    now += 61_000;
    await clips.rememberLeverage(A, 'mainnet', states, failing);
    expect(tries).toBe(2);
  });

  it('concurrent reads write once; nothing open = no database touch; throwing deps still resolve', async () => {
    const d = testDeps() as ClipsDeps;
    await Promise.all([clips.rememberLeverage(A, 'mainnet', states, d), clips.rememberLeverage(A, 'mainnet', states, d)]);
    expect(store.writes).toBe(1);
    const untouchable = new Proxy({}, { get() { throw new Error('touched'); } }) as ClipsDeps;
    await expect(clips.rememberLeverage(A, 'mainnet', [{ assetPositions: [] }], untouchable)).resolves.toBeUndefined();
    await expect(clips.rememberLeverage(B, 'mainnet', states, untouchable)).resolves.toBeUndefined();
    await expect(clips.rememberLeverage('nope', 'mainnet', states)).resolves.toBeUndefined();
  });
});
