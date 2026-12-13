import { afterEach, describe, expect, it } from 'vitest';
import {
  buildCalls, delayedSnapshot, escapeHtml, joinPath, overlayHtml, positionsFromStates, publicCalls, trimHistory, DEFAULT_STYLE, type OverlayView, type Snapshot,
} from '../src/components/markets/modes/onair/model';
import {
  joinTarget, memoryOnairStore, onairAction, onairSettings, publicOverlay, qrPath, setOnairDepsForTests, shareCalls, styleFromBody, tickStreamer, type OnairDeps,
} from '../src/server/markets-onair';

const A = '0x00000000000000000000000000000000000000aa';
const T0 = Date.UTC(2026, 11, 5, 12);

describe('model', () => {
  const rows = [{ coin: 'BTC', mode: 'calls' as const, openedAt: T0 }, { coin: 'xyz:TSLA', mode: 'cruise' as const, openedAt: T0 + 1 }, { coin: 'ETH', mode: 'calls' as const, openedAt: T0 + 2 }];
  const positions = positionsFromStates([
    { assetPositions: [{ position: { coin: 'BTC', szi: '0.01', entryPx: '100000', leverage: { value: 5 }, unrealizedPnl: '7' } }, { position: { coin: 'SOL', szi: '0', entryPx: '1' } }] },
    { assetPositions: [{ position: { coin: 'xyz:TSLA', szi: '-2', entryPx: '400', leverage: { value: 2 }, unrealizedPnl: '-3' } }] },
    'junk',
  ]);
  it('positions: open ones only', () => {
    expect(positions.map((p) => p.coin)).toEqual(['BTC', 'xyz:TSLA']);
  });
  it('calls: app rows ∩ held positions, live from mids, newest first', () => {
    const calls = buildCalls(rows, positions, new Map([['BTC', 101_000]]));
    expect(calls.map((c) => [c.coin, c.side])).toEqual([['xyz:TSLA', 'down'], ['BTC', 'up']]);
    expect(calls[1]).toMatchObject({ pnlUsd: 10, pct: 5 }); // $10 on $200 margin
    expect(calls[0]).toMatchObject({ pnlUsd: -3 }); // HL's own figure without a mid
  });
  it('delay applies to exits too; history is trimmed', () => {
    const history: Snapshot[] = [{ at: T0, calls: buildCalls(rows, positions, null) }, { at: T0 + 20_000, calls: [] }];
    expect(delayedSnapshot(history, T0 + 25_000, 30)).toBeNull();
    expect(delayedSnapshot(history, T0 + 35_000, 30)?.calls.length).toBe(2); // the exit isn't shown yet
    expect(delayedSnapshot(history, T0 + 55_000, 30)?.calls.length).toBe(0);
    expect(trimHistory([...history, { at: T0 + 200_000, calls: [] }], T0 + 200_000, 150_000).map((s) => s.at)).toEqual([T0 + 20_000, T0 + 200_000]);
  });
  it('dollars are stripped when hidden; HTML is escaped', () => {
    const snap = { at: T0, calls: buildCalls(rows, positions, null) };
    expect(publicCalls(snap, false).every((c) => c.pnlUsd === null)).toBe(true);
    expect(publicCalls(snap, true)[0].pnlUsd).toBe(-3);
    expect(escapeHtml('<b>"x"&\'')).toBe('&lt;b&gt;&quot;x&quot;&amp;&#39;');
    const view: OverlayView = { on: true, network: 'testnet', name: '<img onerror=x>', style: DEFAULT_STYLE, asOf: T0, waiting: false, stale: false, calls: publicCalls(snap, false), join: null };
    const html = overlayHtml(view);
    expect(html).not.toContain('<img');
    expect(html).toContain('Testnet');
    expect(html).not.toContain('$');
    expect(overlayHtml({ ...view, on: false })).toBe('');
  });
  it('join path carries market, side and invite only when valid', () => {
    expect(joinPath({ coin: 'BTC', side: 'up' }, 'ARCTO-0123456789')).toBe('/trade?market=BTC&call=up&ref=ARCTO-0123456789');
    expect(joinPath(null, null)).toBe('/trade');
    expect(joinPath({ coin: 'B T C', side: 'up' }, '<x>')).toBe('/trade');
  });
});

describe('server', () => {
  afterEach(() => setOnairDepsForTests(null));
  const setup = () => {
    const store = memoryOnairStore();
    const kv = new Map<string, unknown>();
    let now = T0;
    let refuse = false;
    let reads = 0;
    let n = 0;
    const deps: OnairDeps = {
      store, network: 'testnet', now: () => now,
      rows: async () => [{ coin: 'BTC', mode: 'calls', openedAt: T0 - 60_000 }],
      positions: async () => { if (refuse) return null; reads += 1; return [{ coin: 'BTC', size: 0.01, entryPx: 100_000, leverage: 5, unrealizedPnl: 4 }]; },
      mids: async () => (refuse ? null : new Map([['BTC', 102_000]])),
      kv: { get: async <T,>(k: string) => (kv.get(k) as T) ?? null, set: async (k, v) => { kv.set(k, structuredClone(v)); } },
      lock: async () => true,
      names: async () => 'frost',
      random: (bytes) => `${String(n++).padStart(bytes === 24 ? 32 : 8, 'x')}`,
    };
    setOnairDepsForTests(deps);
    return { deps, store, setNow: (t: number) => { now = t; }, setRefuse: (v: boolean) => { refuse = v; }, reads: () => reads };
  };

  it('on → overlay waits for the delay, then shows the call; unknown token is null', async () => {
    const { deps, setNow } = setup();
    await onairAction(A, 'on', {}, 'ARCTO-0123456789', deps);
    const settings = await onairSettings(A, 'https://app.example', deps);
    expect(settings.on).toBe(true);
    const token = settings.overlayUrl!.split('/').pop()!;
    expect(settings.view).toMatchObject({ waiting: true, calls: [] });
    expect(settings.live[0]).toMatchObject({ coin: 'BTC', pnlUsd: 20 }); // the owner sees it live
    setNow(T0 + 31_000);
    const view = await publicOverlay(token, 'https://app.example', deps);
    expect(view).toMatchObject({ on: true, name: 'frost', waiting: false, calls: [{ market: 'BTC', side: 'up', pnlUsd: null, featured: true }] });
    expect(view!.join!.url).toMatch(/^https:\/\/app\.example\/og\/onair\/j\//);
    expect(await publicOverlay('y'.repeat(32), 'https://app.example', deps)).toBeNull();
  });

  it('ticks at most every 5 s; positions are reused for 40 s', async () => {
    const { deps, setNow, reads } = setup();
    await onairAction(A, 'on', {}, null, deps);
    await tickStreamer(A, deps);
    await tickStreamer(A, deps);
    expect(reads()).toBe(1);
    setNow(T0 + 6_000); await tickStreamer(A, deps);
    expect(reads()).toBe(1);
    setNow(T0 + 41_000); await tickStreamer(A, deps);
    expect(reads()).toBe(2);
  });

  it('a refused read keeps the last snapshot and marks it stale later', async () => {
    const { deps, setNow, setRefuse } = setup();
    await onairAction(A, 'on', { style: { delaySeconds: 0 } }, null, deps);
    const token = (await onairSettings(A, 'https://x', deps)).overlayUrl!.split('/').pop()!;
    setRefuse(true);
    setNow(T0 + 50_000);
    const later = await publicOverlay(token, 'https://x', deps);
    expect(later?.calls.length).toBe(1);
    setNow(T0 + 120_000);
    expect((await publicOverlay(token, 'https://x', deps))?.stale).toBe(true);
  });

  it('rotate kills the old token and join link; join redirects to the delayed call with the invite', async () => {
    const { deps, setNow } = setup();
    await onairAction(A, 'on', {}, 'ARCTO-0123456789', deps);
    const first = await onairSettings(A, 'https://x', deps);
    setNow(T0 + 31_000);
    await publicOverlay(first.overlayUrl!.split('/').pop()!, 'https://x', deps);
    const joinId = first.joinUrl!.split('/').pop()!;
    expect(await joinTarget(joinId, deps)).toBe('/trade?market=BTC&call=up&ref=ARCTO-0123456789');
    await onairAction(A, 'rotate', {}, null, deps);
    expect(await publicOverlay(first.overlayUrl!.split('/').pop()!, 'https://x', deps)).toBeNull();
    expect(await joinTarget(joinId, deps)).toBe('/');
    await onairAction(A, 'off', {}, null, deps);
    const second = await onairSettings(A, 'https://x', deps);
    expect((await publicOverlay(second.overlayUrl!.split('/').pop()!, 'https://x', deps))?.on).toBe(false);
  });

  it('style validation and QR', () => {
    expect(styleFromBody(DEFAULT_STYLE, { delaySeconds: 60, corner: 'top-right' })).toMatchObject({ delaySeconds: 60, corner: 'top-right' });
    expect(() => styleFromBody(DEFAULT_STYLE, { delaySeconds: 45 })).toThrow();
    expect(() => styleFromBody(DEFAULT_STYLE, { theme: 'neon' })).toThrow();
    const qr = qrPath('https://app.arcto.markets/og/onair/j/abcdefgh');
    expect(qr.size).toBeGreaterThan(20);
    expect(qr.path).toMatch(/^(M\d+ \d+h1v1h-1z)+$/);
  });
});

describe('on air · shares (phase 1)', () => {
  const position = { coin: 'BTC', size: 0.03, entryPx: 102_000, leverage: 5, unrealizedPnl: 60 };
  const rows = [
    { coin: 'BTC', mode: 'calls' as const, openedAt: T0, groupId: 'cdcdcdcdcdcd01', coinRows: 2 },
    { coin: 'BTC', mode: 'packs' as const, openedAt: T0 + 1, groupId: 'abababababab01', coinRows: 2 },
  ];
  it('one call per share, each with its own size and entry when the share sizes are known', () => {
    const shares = [{ coin: 'BTC', mode: 'calls' as const, groupId: 'cdcdcdcdcdcd01', size: 0.01, entryPx: 100_000 }, { coin: 'BTC', mode: 'packs' as const, groupId: 'abababababab01', size: 0.02, entryPx: 103_000 }];
    const calls = shareCalls(rows, [position], new Map([['BTC', 104_000]]), shares);
    expect(calls.map((c) => [c.mode, Math.round(c.pnlUsd)])).toEqual([['packs', 20], ['calls', 40]]);
    // Without a mid: each share's result from the coin's mark (entry + unrealised ÷ size = 104,000).
    expect(shareCalls(rows, [position], null, shares).map((c) => Math.round(c.pnlUsd))).toEqual([20, 40]);
  });
  it('unknown sizes: the coin’s position is split between its shares (never counted twice)', () => {
    const calls = shareCalls(rows, [position], new Map([['BTC', 104_000]]), null);
    expect(calls.map((c) => Math.round(c.pnlUsd))).toEqual([30, 30]);
    // One row on the coin: the whole position, as before.
    expect(shareCalls([{ coin: 'BTC', mode: 'calls', openedAt: T0 }], [position], new Map([['BTC', 104_000]]), null).map((c) => Math.round(c.pnlUsd))).toEqual([60]);
  });
});
