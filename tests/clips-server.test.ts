import { beforeEach, describe, expect, it } from 'vitest';
import {
  ClipError, MAX_CLIPS, clipUrls, clipsOverview, createClip, deleteClip, leverageFromStates, newClipId, previewCard, publicClip, rememberLeverage,
  resetLeverageThrottleForTests, type ClipRow, type ClipsDeps, type ClipsStore,
} from '../src/server/markets-clips';
import type { ClipFill, ClipFunding, LeverageSpan } from '../src/components/markets/modes/clips/model';

const A = '0x' + 'a'.repeat(40);
const B = '0x' + 'b'.repeat(40);
const T0 = Date.UTC(2026, 11, 1, 10);
const H = 3_600_000;
const ORIGIN = 'https://example.test';

function memoryStore(seed: { fills?: Record<string, ClipFill[]>; funding?: Record<string, ClipFunding[]> } = {}) {
  const clips = new Map<string, ClipRow>();
  const spans: Array<LeverageSpan & { network: string; address: string }> = [];
  const store: ClipsStore & { clips: typeof clips; spanRows: typeof spans } = {
    clips, spanRows: spans,
    async ensureSchema() {},
    async fills(_network, address, limit) { return (seed.fills?.[address] ?? []).slice(-limit); },
    async funding(_network, address, from) { return (seed.funding?.[address] ?? []).filter((row) => row.time >= from); },
    async spans(network, address) { return spans.filter((row) => row.network === network && row.address === address); },
    async noteLeverage(network, address, coin, leverage, at) {
      const open = spans.find((row) => row.network === network && row.address === address && row.coin === coin && row.leverage === leverage && row.lastSeen >= at - 15 * 60_000);
      if (open) open.lastSeen = Math.max(open.lastSeen, at);
      else spans.push({ network, address, coin, leverage, firstSeen: at, lastSeen: at });
    },
    async upsert(row) {
      const existing = [...clips.values()].find((clip) => clip.network === row.network && clip.address === row.address && clip.callId === row.callId);
      const saved: ClipRow = { ...row, id: existing?.id ?? row.id, createdAt: existing?.createdAt ?? T0, updatedAt: (existing?.updatedAt ?? T0) + 1 };
      clips.set(saved.id, saved);
      return { ...saved, pnlUsd: saved.showUsd ? saved.fullPnlUsd : null };
    },
    async mine(network, address) { return [...clips.values()].filter((clip) => clip.network === network && clip.address === address); },
    async byId(id) { const row = clips.get(id); return row ? { ...row, pnlUsd: row.showUsd ? row.fullPnlUsd : null } : null; },
    async remove(id, address) { const row = clips.get(id); if (!row || row.address !== address) return false; clips.delete(id); return true; },
    async countMine(network, address) { return [...clips.values()].filter((clip) => clip.network === network && clip.address === address).length; },
  };
  return store;
}

let seq = 0;
const bytes = () => { seq += 1; return Uint8Array.from({ length: 16 }, (_, i) => (i + seq * 7) % 256); };

function deps(store: ClipsStore, over: Partial<ClipsDeps> = {}): ClipsDeps {
  return {
    store, network: 'mainnet', now: () => T0 + 10 * H, archive: null,
    cache: (_key, _seconds, load) => load(), sync: async () => false, random: bytes, ...over,
  };
}

let tid = 1000;
const call = (coin: string, open: { px: number; time: number }, close: { px: number; time: number; pnl: number }): ClipFill[] => [
  { tid: tid++, oid: tid, coin, time: open.time, buy: true, px: open.px, sz: 1, feeUsd: 0.1, closedPnl: 0, startPosition: 0, liquidation: false, mode: null },
  { tid: tid++, oid: tid, coin, time: close.time, buy: false, px: close.px, sz: 1, feeUsd: 0.1, closedPnl: close.pnl, startPosition: 1, liquidation: false, mode: null },
];

const fillsA = [...call('BTC', { px: 100, time: T0 }, { px: 110, time: T0 + H, pnl: 10 }), ...call('ETH', { px: 50, time: T0 + 2 * H }, { px: 45, time: T0 + 3 * H, pnl: -5 })];
const fillsB = call('SOL', { px: 10, time: T0 }, { px: 12, time: T0 + H, pnl: 2 });
const btcCallId = String(fillsA[1].tid);
const solCallIdOfB = String(fillsB[1].tid);

describe('Clips server', () => {
  let store: ReturnType<typeof memoryStore>;
  beforeEach(() => { store = memoryStore({ fills: { [A]: fillsA, [B]: fillsB } }); resetLeverageThrottleForTests(); });

  it('lists every closed call of the session account, newest first, wins and losses', async () => {
    const overview = await clipsOverview(A, ORIGIN, deps(store));
    expect(overview.calls.map((c) => c.market)).toEqual(['ETH', 'BTC']);
    expect(overview.calls[0].pnlUsd).toBeLessThan(0);
    expect(overview.clips).toEqual([]);
  });

  it('re-reads the list right after a sync brought new fills', async () => {
    let fresh = 0;
    const d = deps(store, { sync: async () => true, cache: (_k, _s, load, refresh) => { if (refresh) fresh += 1; return load(); } });
    await clipsOverview(A, ORIGIN, d);
    expect(fresh).toBe(1);
  });

  it('makes a card only from the account’s own closed call, with an unguessable id', async () => {
    const clip = await createClip(A, { callId: btcCallId, theme: 'day', showUsd: true }, ORIGIN, deps(store));
    expect(clip.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(clip.url).toBe(`${ORIGIN}/og/clip/${clip.id}`);
    expect(clip.imageUrl).toBe(`${ORIGIN}/og/clip/${clip.id}.png`);
    expect(clip.market).toBe('BTC');
    expect(clip.pnlUsd).toBeCloseTo(9.8, 6);
    // Another account's call: refused, nothing saved.
    await expect(createClip(A, { callId: solCallIdOfB, theme: 'day', showUsd: true }, ORIGIN, deps(store))).rejects.toMatchObject({ code: 'not-found' });
    await expect(createClip(A, { callId: 'abc', theme: 'day', showUsd: true }, ORIGIN, deps(store))).rejects.toBeInstanceOf(ClipError);
    expect(store.clips.size).toBe(1);
  });

  it('updates the same card (same link) when the options change, and hides dollars publicly', async () => {
    const first = await createClip(A, { callId: btcCallId, theme: 'night', showUsd: true }, ORIGIN, deps(store));
    const second = await createClip(A, { callId: btcCallId, theme: 'day', showUsd: false }, ORIGIN, deps(store));
    expect(second.id).toBe(first.id);
    expect(store.clips.size).toBe(1);
    const shared = await publicClip(first.id, deps(store));
    expect(shared?.card.pnlUsd).toBeNull();
    expect(shared?.card.theme).toBe('day');
    // The public card never carries the address.
    expect(JSON.stringify(shared)).not.toContain(A.slice(2, 12));
    expect(Object.keys(shared!.card)).not.toContain('address');
  });

  it('lets only the owner delete a card; then it is gone publicly', async () => {
    const clip = await createClip(A, { callId: btcCallId, theme: 'night', showUsd: true }, ORIGIN, deps(store));
    expect(await deleteClip(B, clip.id, deps(store))).toBe(false);
    expect(await publicClip(clip.id, deps(store))).not.toBeNull();
    expect(await deleteClip(A, clip.id, deps(store))).toBe(true);
    expect(await publicClip(clip.id, deps(store))).toBeNull();
    expect(await publicClip('not-an-id', deps(store))).toBeNull();
  });

  it('caps cards per account', async () => {
    for (let i = 0; i < MAX_CLIPS; i += 1) store.clips.set(`x${i}`.padEnd(22, 'x'), { address: A, network: 'mainnet', callId: `9${i}` } as ClipRow);
    await expect(createClip(A, { callId: btcCallId, theme: 'night', showUsd: true }, ORIGIN, deps(store))).rejects.toMatchObject({ code: 'too-many' });
  });

  it('previews only the account’s own calls', async () => {
    expect((await previewCard(A, btcCallId, { theme: 'night', showUsd: false }, deps(store)))?.pnlUsd).toBeNull();
    expect(await previewCard(A, solCallIdOfB, { theme: 'night', showUsd: true }, deps(store))).toBeNull();
  });

  it('notes open positions’ leverage, so a closed call gets its pace', async () => {
    const states = [{ assetPositions: [
      { position: { coin: 'BTC', szi: '1', leverage: { type: 'isolated', value: 5 } } },
      { position: { coin: 'ETH', szi: '0', leverage: { type: 'cross', value: 20 } } },
      { position: { coin: '@107', szi: '3', leverage: { value: 2 } } },
      { position: { coin: 'BAD', szi: '1', leverage: { value: 'x' } } },
    ] }, null, { assetPositions: 'nope' }];
    expect(leverageFromStates(states)).toEqual([{ coin: 'BTC', leverage: 5 }]);
    let now = T0 + 10 * 60_000;
    const d = deps(store, { now: () => now });
    await rememberLeverage(A.toUpperCase().replace('0X', '0x'), 'mainnet', states, d);
    now += 30_000; // throttled: no write
    await rememberLeverage(A, 'mainnet', states, d);
    expect(store.spanRows).toHaveLength(1);
    now += 60_000;
    await rememberLeverage(A, 'mainnet', states, d);
    expect(store.spanRows[0]).toMatchObject({ coin: 'BTC', leverage: 5, firstSeen: T0 + 10 * 60_000, lastSeen: T0 + 10 * 60_000 + 90_000 });
    const overview = await clipsOverview(A, ORIGIN, d);
    const btc = overview.calls.find((c) => c.coin === 'BTC')!;
    expect(btc.leverage).toBe(5);
    expect(btc.returnPct).toBeCloseTo((9.8 / 20) * 100, 6);
    // Never throws, even when the store does.
    await expect(rememberLeverage(A, 'mainnet', states, deps({ ...store, ensureSchema: async () => { throw new Error('db down'); } }, { now: () => now + H }))).resolves.toBeUndefined();
  });

  it('makes base64url ids from 16 random bytes', () => {
    expect(newClipId(() => new Uint8Array(16).fill(255))).toBe('_____________________w');
    expect(clipUrls('https://a.test/', 'ID')).toEqual({ url: 'https://a.test/og/clip/ID', imageUrl: 'https://a.test/og/clip/ID.png' });
  });
});
