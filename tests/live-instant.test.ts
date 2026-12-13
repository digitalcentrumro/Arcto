import { describe, expect, it, vi } from 'vitest';
import { publishAccount, subscribeAccount, liveListenerCount, isLiveKind } from '../src/server/live-events';
import { CONNECT_TIMEOUT_MS, HlStream, SILENT_MS, type WebSocketLike } from '../src/server/worker/hl-stream';
import { WeightBudget, workerTick, type Heartbeat, type WorkerDeps, type WorkerEngine } from '../src/server/worker/core';
import { liveKindOfPurpose } from '../src/server/server-key';
import { LIVE_KEYS } from '../src/lib/live-events';

/** Instant builds (7 Dec 2026): the live channel, the worker's live line to Hyperliquid, fast/slow loops, fill wake-ups. */

const A = '0x' + 'a'.repeat(40);
const B = '0x' + 'b'.repeat(40);

describe('live channel (no Redis: inside the process)', () => {
  it('an account hears its own events only; unsubscribing stops them', () => {
    const heard: string[] = [];
    const off = subscribeAccount(A, (kind) => heard.push(kind));
    publishAccount(A.toUpperCase().replace('0X', '0x'), 'lifeline');
    publishAccount(B, 'moments');
    publishAccount('not-an-address', 'ping');
    expect(heard).toEqual(['lifeline']);
    expect(liveListenerCount()).toBe(1);
    off();
    publishAccount(A, 'ping');
    expect(heard).toEqual(['lifeline']);
    expect(liveListenerCount()).toBe(0);
  });

  it('every kind the server sends has a view to refresh on the page', () => {
    for (const kind of ['positions', 'lifeline', 'moments', 'autopilot', 'mirror-copy', 'trader-copy', 'ping', 'auto', 'history', 'trigger-sweep', 'loss-guard']) {
      expect(isLiveKind(kind)).toBe(true);
      expect(LIVE_KEYS[kind]).toBeDefined();
    }
    expect(isLiveKind('anything-else')).toBe(false);
  });

  it('an Auto action tells the pages of its product', () => {
    expect(liveKindOfPurpose('lifeline')).toBe('lifeline');
    expect(liveKindOfPurpose('loss-limit')).toBe('loss-guard');
    expect(liveKindOfPurpose('follow-copy')).toBe('trader-copy');
    expect(liveKindOfPurpose('mirror-copy')).toBe('mirror-copy');
    expect(liveKindOfPurpose('turn-off')).toBe('positions');
    expect(liveKindOfPurpose(null)).toBe('positions');
  });
});

class FakeSocket implements WebSocketLike {
  static last: FakeSocket | null = null;
  readyState = 0;
  sent: string[] = [];
  private listeners: Record<string, Array<(event: { data?: unknown }) => void>> = {};
  constructor(readonly url: string) { FakeSocket.last = this; }
  send(data: string) { this.sent.push(data); }
  close() { this.readyState = 3; this.emit('close', {}); }
  addEventListener(type: string, listener: (event: { data?: unknown }) => void) { (this.listeners[type] ??= []).push(listener); }
  emit(type: string, event: { data?: unknown }) { for (const listener of this.listeners[type] ?? []) listener(event); }
  openNow() { this.readyState = 1; this.emit('open', {}); }
}

describe('worker live line to Hyperliquid (hl-stream)', () => {
  it('subscribes once open, keeps prices per dex, and reports both sides of every trade', () => {
    const trades: Array<{ coin: string; users: [string, string] }> = [];
    const stream = new HlStream({ url: 'wss://x/ws', socket: FakeSocket, onTrade: (t) => trades.push(t) });
    stream.setDexes(['', 'xyz']);
    stream.start();
    const ws = FakeSocket.last!;
    expect(ws.sent).toEqual([]);
    ws.openNow();
    expect(ws.sent.map((m) => JSON.parse(m).subscription)).toEqual([{ type: 'allMids' }, { type: 'allMids', dex: 'xyz' }]);
    expect(stream.freshDex('')).toBe(false);
    ws.emit('message', { data: JSON.stringify({ channel: 'allMids', data: { mids: { BTC: '48000', '@107': '9', 'PURR/USDC': '1' } } }) });
    expect(stream.freshDex('')).toBe(true);
    expect(stream.freshDex('xyz')).toBe(false);
    expect([...stream.mids]).toEqual([['BTC', 48000]]);
    stream.setTradeCoins(['BTC', 'BTC']);
    expect(ws.sent.filter((m) => m.includes('"trades"'))).toHaveLength(1);
    ws.emit('message', { data: JSON.stringify({ channel: 'trades', data: [{ coin: 'BTC', px: '48010', users: [A.toUpperCase().replace('0X', '0x'), B], time: 1 }] }) });
    expect(trades).toEqual([{ coin: 'BTC', users: [A, B], time: 1 }]);
    // The trade's price is the newest there is.
    expect(stream.mids.get('BTC')).toBe(48010);
    stream.stop();
  });

  it('a dropped connection is not "current" until it is back with fresh prices', () => {
    vi.useFakeTimers();
    try {
      const stream = new HlStream({ url: 'wss://x/ws', socket: FakeSocket });
      stream.setDexes(['']);
      stream.start();
      const first = FakeSocket.last!;
      first.openNow();
      first.emit('message', { data: JSON.stringify({ channel: 'allMids', data: { mids: { ETH: '1450' } } }) });
      expect(stream.freshDex('')).toBe(true);
      first.close();
      expect(stream.freshDex('')).toBe(false);
      vi.advanceTimersByTime(1_000);
      const second = FakeSocket.last!;
      expect(second).not.toBe(first);
      second.openNow();
      expect(second.sent).toHaveLength(1);
      expect(stream.freshDex('')).toBe(false);
      stream.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('hl-stream watchdog (owner, 12 Dec 2026: the worker line was found stuck, neither open nor closed)', () => {
  it('an attempt that never opens is dropped after CONNECT_TIMEOUT_MS and a new line opens', () => {
    vi.useFakeTimers();
    let now = 0;
    const logs: string[] = [];
    try {
      const stream = new HlStream({ url: 'wss://x/ws', socket: FakeSocket, now: () => now, log: (line) => logs.push(line) });
      stream.setDexes(['']);
      stream.start();
      const stuck = FakeSocket.last!;
      now = CONNECT_TIMEOUT_MS + 1; vi.advanceTimersByTime(5_000);
      expect(logs.some((line) => line.includes('dropped: not open'))).toBe(true);
      vi.advanceTimersByTime(1_000);
      const fresh = FakeSocket.last!;
      expect(fresh).not.toBe(stuck);
      // The stuck line opening late is ignored; the new one carries the subscriptions.
      stuck.openNow();
      expect(stuck.sent).toEqual([]);
      fresh.openNow();
      expect(fresh.sent).toHaveLength(1);
      expect(stream.open).toBe(true);
      expect(stream.reconnects).toBe(1);
      stream.stop();
    } finally { vi.useRealTimers(); }
  });

  it('an open line that goes silent for SILENT_MS is dropped and opened again', () => {
    vi.useFakeTimers();
    let now = 0;
    try {
      const stream = new HlStream({ url: 'wss://x/ws', socket: FakeSocket, now: () => now });
      stream.start();
      const first = FakeSocket.last!;
      first.openNow();
      now = 40_000; first.emit('message', { data: JSON.stringify({ channel: 'pong' }) });
      now = 40_000 + SILENT_MS - 1_000; vi.advanceTimersByTime(5_000);
      expect(FakeSocket.last).toBe(first);
      now = 40_000 + SILENT_MS + 1_000; vi.advanceTimersByTime(5_000);
      vi.advanceTimersByTime(1_000);
      expect(FakeSocket.last).not.toBe(first);
      expect(first.readyState).toBe(3);
      stream.stop();
    } finally { vi.useRealTimers(); }
  });

  it('no line and no retry pending: the watchdog starts one; stop() ends everything', () => {
    vi.useFakeTimers();
    try {
      const stream = new HlStream({ url: 'wss://x/ws', socket: FakeSocket });
      stream.start();
      const first = FakeSocket.last!;
      first.close();
      vi.advanceTimersByTime(1_000);
      const second = FakeSocket.last!;
      expect(second).not.toBe(first);
      stream.stop();
      vi.advanceTimersByTime(120_000);
      expect(FakeSocket.last).toBe(second);
    } finally { vi.useRealTimers(); }
  });
});

describe('worker loop: live prices, no REST while the stream is current', () => {
  const setup = (fresh: boolean) => {
    const calls: string[] = [];
    const seen: Array<ReadonlyMap<string, number>> = [];
    const engine: WorkerEngine = { id: 'e', fast: true, async dexes() { return ['']; }, async tick(ctx) { seen.push(ctx.mids); return { acted: 0, checked: 1 }; } };
    const deps: WorkerDeps = {
      network: 'testnet', now: () => 1_000_000, lease: async () => true, canTrade: () => true, beat: async () => undefined, backoff: async () => false,
      info: (async (body: Record<string, unknown>) => { calls.push(String(body.type)); return { BTC: '47000' }; }) as WorkerDeps['info'],
    };
    const state = { ticks: 0, last: new Map<string, number>(), budget: new WeightBudget(600), beat: { at: 0, ticks: 0, weight: 0, engines: {}, feedOk: true } as Heartbeat };
    const stream = { freshDex: () => fresh, mids: new Map([['BTC', 48000], ['xyz:GOLD', 3000]]) };
    return { calls, seen, engine, deps, state, stream };
  };

  it('stream current: prices from it, no Hyperliquid read', async () => {
    const { calls, seen, engine, deps, state, stream } = setup(true);
    await workerTick([engine], deps, state, { everyMs: 1_000, stream, restMids: new Map() });
    expect(calls).toEqual([]);
    expect([...seen[0]]).toEqual([['BTC', 48000]]);
  });

  it('stream down: one REST read, then reused for the next ticks (the fast loop never polls every second)', async () => {
    const { calls, engine, deps, state, stream } = setup(false);
    const restMids = new Map();
    await workerTick([engine], deps, state, { everyMs: 1_000, stream, restMids });
    state.last.set('e', 0);
    await workerTick([engine], deps, state, { everyMs: 1_000, stream, restMids });
    expect(calls).toEqual(['allMids']);
  });
});

describe('fills wake the engines that care (worker fill detector)', () => {
  it('trigger sweep: an account with a fresh fill is swept on the next tick, ahead of its turn, without moving the turn', async () => {
    const { triggerSweepEngine } = await import('../src/server/markets-trigger-sweep');
    const all = Array.from({ length: 10 }, (_, i) => `0x${String(i).padStart(40, '0')}`);
    const swept: string[] = [];
    const engine = triggerSweepEngine({
      network: 'testnet',
      accounts: async (after, limit) => all.filter((a) => after === null || a > after).slice(0, limit),
      rows: async (address) => { swept.push(address); return []; },
      place: async () => undefined, cancel: async () => undefined,
    });
    const ctx = (now: number) => ({ network: 'testnet' as const, now, mids: new Map(), budget: new WeightBudget(600, () => now), canTrade: true, info: (async () => []) as never });
    await engine.tick(ctx(1_000_000));
    expect(swept).toEqual(all.slice(0, 4));
    expect(engine.onFill!(all[8])).toBe(true);
    await engine.tick(ctx(1_005_000));
    expect(swept.slice(4)).toEqual([all[8]]);
    // The next timed tick goes on from where the turn was (all[4]).
    await engine.tick(ctx(1_070_000));
    expect(swept.slice(5, 9)).toEqual(all.slice(4, 8));
  });

  it('Lifeline: a fill drops the cached account (read again now); copy: only its leaders and followers wake it', async () => {
    const { lifelineEngine } = await import('../src/server/markets-lifeline');
    const lifeline = lifelineEngine({ store: { enabled: async () => [] } as never } as never);
    lifeline.cache.set(A, { at: 1, account: { held: [], freeUsd: 0 }, coins: [] });
    expect(lifeline.onFill!(A.toUpperCase().replace('0X', '0x'))).toBe(true);
    expect(lifeline.cache.has(A)).toBe(false);
    expect(lifeline.fast).toBe(true);

    const { copyEngine } = await import('../src/server/markets-mirror-copy');
    const copy = copyEngine({ network: 'testnet', store: { running: async () => [{ id: '1', vault: B, address: A, status: 'active' }], addEvent: async () => undefined, update: async () => undefined } as never } as never);
    expect(copy.onFill!(B)).toBe(false);
    const budget = new WeightBudget(600);
    budget.take(600);
    await copy.tick({ network: 'testnet', now: 1, mids: new Map(), budget, canTrade: true, info: (async () => null) as never });
    expect(copy.onFill!(B)).toBe(true);
    expect(copy.onFill!('0x' + 'c'.repeat(40))).toBe(false);
  });
});
