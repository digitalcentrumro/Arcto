import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLiveAccountStore, EMPTY_LIVE, liveModePositions, type LiveClient, type LiveDeps, type LiveRest } from '../src/lib/markets/live-account';
import { makeCloid } from '../src/lib/markets/engine/tags';
import type { ClearinghouseState, LiveFill } from '../src/lib/markets/live-account-state';
import { chs, fill } from './live-account-fixtures';

const ME = '0x1111111111111111111111111111111111111111';

type Listener = (event: any) => void;
/** A fake SubscriptionClient: records every subscription, lets the test push events, counts unsubscribes. */
function fakeClient(options: { failPerps?: boolean } = {}) {
  const open = new Map<string, Listener>();
  const opened: string[] = [];
  let unsubscribed = 0;
  const sub = (name: string, listener: Listener, fail = false) => {
    if (fail) return Promise.reject(new Error('socket down'));
    open.set(name, listener);
    opened.push(name);
    return Promise.resolve({ unsubscribe: async () => { open.delete(name); unsubscribed += 1; } });
  };
  const client: LiveClient = {
    allDexsClearinghouseState: (_p, l) => sub('perps', l, options.failPerps),
    spotState: (_p, l) => sub('spot', l),
    openOrders: (p, l) => sub(`orders:${p.dex ?? ''}`, l),
    userFills: (_p, l) => sub('fills', l),
    userFundings: (_p, l) => sub('funding', l),
    userNonFundingLedgerUpdates: (_p, l) => sub('ledger', l),
  };
  return {
    client, open, opened,
    get unsubscribed() { return unsubscribed; },
    push: (name: string, event: unknown) => open.get(name)?.(event),
  };
}

function fakeRest() {
  const calls: string[] = [];
  const rest: LiveRest = {
    perps: async (_u, dexes) => { calls.push(`perps:${dexes.join(',')}`); return [['', chs([['BTC', 1]], Date.now())]]; },
    spot: async () => { calls.push('spot'); return [{ coin: 'USDC', token: 0, total: '50', hold: '0', entryNtl: '0' }]; },
    orders: async () => { calls.push('orders'); return [['', []]]; },
    fills: async () => { calls.push('fills'); return []; },
    funding: async () => { calls.push('funding'); return []; },
    mode: async () => { calls.push('mode'); return 'default'; },
  };
  return { rest, calls, count: (prefix: string) => calls.filter((c) => c.startsWith(prefix)).length };
}

function setup(options: { failPerps?: boolean; timing?: LiveDeps['timing'] } = {}) {
  const ws = fakeClient(options);
  const rest = fakeRest();
  let clientsMade = 0;
  const store = createLiveAccountStore({
    network: 'testnet', dexes: ['xyz', 'io'],
    client: () => { clientsMade += 1; return ws.client; },
    rest: rest.rest,
    timing: { graceMs: 1_000, ...(options.timing ?? {}) },
  });
  return { store, ws, rest, clientsMade: () => clientsMade };
}

const perpsEvent = (states: Array<[string, ClearinghouseState]>) => ({ clearinghouseStates: states });

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_000_000); });
afterEach(() => { vi.useRealTimers(); });

describe('live account store · one set of subscriptions per address per tab', () => {
  it('two pages on one address share one feed; the last one leaving closes everything (after the grace)', async () => {
    const { store, ws, clientsMade } = setup();
    const a = vi.fn();
    const b = vi.fn();
    const offA = store.subscribe(ME, a);
    const offB = store.subscribe(ME.toUpperCase().replace('0X', '0x'), b);
    await vi.advanceTimersByTimeAsync(0);
    expect(clientsMade()).toBe(1);
    expect(ws.opened.sort()).toEqual(['fills', 'funding', 'ledger', 'orders:', 'perps', 'spot']);
    // The positions feed lists the dexes on this network: only those get an orders channel (`io` is missing on testnet).
    ws.push('perps', perpsEvent([['', chs([], 1)], ['xyz', chs([], 1)], ['abc', chs([], 1)]]));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.channels(ME)).toEqual(['fills', 'funding', 'ledger', 'orders:', 'orders:xyz', 'perps', 'spot']);
    offA();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(ws.unsubscribed).toBe(0);
    offB();
    offB(); // twice: no double count
    await vi.advanceTimersByTimeAsync(999);
    expect(ws.unsubscribed).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(ws.unsubscribed).toBe(7);
    expect(ws.open.size).toBe(0);
    expect(store.get(ME)).toBe(EMPTY_LIVE);
  });

  it('a page coming back within the grace keeps the same feed (no reconnect)', async () => {
    const { store, ws } = setup();
    const off = store.subscribe(ME, () => undefined);
    await vi.advanceTimersByTimeAsync(0);
    off();
    await vi.advanceTimersByTimeAsync(500);
    const again = store.subscribe(ME, () => undefined);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(ws.unsubscribed).toBe(0);
    expect(ws.opened.filter((name) => name === 'perps')).toHaveLength(1);
    again();
  });

  it('a subscription that confirms after the feed closed is closed straight away', async () => {
    const ws = fakeClient();
    let release: (() => void) | null = null;
    const slow: LiveClient = { ...ws.client, spotState: (p, l) => new Promise((resolve) => { release = () => resolve(ws.client.spotState(p, l)); }) };
    const store = createLiveAccountStore({ network: 'testnet', dexes: [], client: () => slow, rest: fakeRest().rest, timing: { graceMs: 0 } });
    const off = store.subscribe(ME, () => undefined);
    await vi.advanceTimersByTimeAsync(0);
    off();
    release!();
    await vi.advanceTimersByTimeAsync(0);
    expect(ws.open.has('spot')).toBe(false);
  });

  it('builds the account from the socket and tells listeners once per batch', async () => {
    const { store, ws } = setup();
    const listener = vi.fn();
    const off = store.subscribe(ME, listener);
    await vi.advanceTimersByTimeAsync(0);
    ws.push('perps', perpsEvent([['', chs([['BTC', 1]], 5, { free: '42' })]]));
    ws.push('spot', { spotState: { balances: [{ coin: 'USDC', token: 0, total: '3', hold: '0', entryNtl: '0' }] } });
    ws.push('orders:', { dex: '', orders: [] });
    await vi.advanceTimersByTimeAsync(100);
    const live = store.get(ME);
    expect(live.status).toBe('live');
    expect(live.account?.withdrawable).toBe(42);
    expect(live.account?.positions.map((p) => p.coin)).toEqual(['BTC']);
    expect(live.spotBalances?.[0].total).toBe('3');
    expect(store.get(ME)).toBe(live); // same object until something changes
    expect(listener.mock.calls.length).toBeLessThanOrEqual(2);
    off();
  });
});

describe('live account store · speed after an action', () => {
  it('a new fill shows at once and triggers ONE quick REST read of positions + balances', async () => {
    const { store, ws, rest } = setup();
    const off = store.subscribe(ME, () => undefined);
    await vi.advanceTimersByTimeAsync(0);
    ws.push('perps', perpsEvent([['', chs([], 1_000_000)]]));
    ws.push('fills', { fills: [], isSnapshot: true });
    await vi.advanceTimersByTimeAsync(100);
    const cloid = makeCloid({ mode: 'blend', groupId: 'abc', leg: 0, address: ME, nonce: '01020304' });
    ws.push('fills', { fills: [fill('PUMP', 1_000_050, 1, { cloid }) as LiveFill] });
    ws.push('fills', { fills: [fill('DOGE', 1_000_060, 2, { cloid }) as LiveFill] });
    await vi.advanceTimersByTimeAsync(60);
    const live = store.get(ME);
    expect([...live.held!.keys()].sort()).toEqual(['DOGE', 'PUMP']);
    expect(liveModePositions(ME, [], live, 1_000_100).map((row) => [row.coin, row.mode]).sort()).toEqual([['DOGE', 'blend'], ['PUMP', 'blend']]);
    await vi.advanceTimersByTimeAsync(300);
    expect(rest.count('perps')).toBe(1);
    expect(rest.count('spot')).toBe(1);
    expect(rest.count('orders')).toBe(0);
    off();
  });

  it('resync after an action reads everything once, even when asked twice at the same time', async () => {
    const { store, rest } = setup();
    const off = store.subscribe(ME, () => undefined);
    await vi.advanceTimersByTimeAsync(0);
    await Promise.all([store.resync(ME), store.resyncAll()]);
    await vi.advanceTimersByTimeAsync(0);
    expect(rest.count('perps')).toBe(2); // one now + one queued (the second ask during the first)
    expect(rest.count('orders')).toBe(2);
    // announceTrade right after the action's own resync: not read a third time.
    await store.resyncAll();
    expect(rest.count('perps')).toBe(2);
    await vi.advanceTimersByTimeAsync(1_500);
    await store.resyncAll();
    expect(rest.count('perps')).toBe(3);
    off();
  });
});

describe('live account store · fallback', () => {
  it('positions feed can’t open → REST every 5 s; the socket delivering again stops the polling', async () => {
    const { store, rest, ws } = setup({ failPerps: true });
    const off = store.subscribe(ME, () => undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.get(ME).status).toBe('fallback');
    expect(rest.count('perps')).toBe(1);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(rest.count('perps')).toBe(4);
    expect(store.get(ME).account?.positions.map((p) => p.coin)).toEqual(['BTC']);
    // The channel is retried; once it delivers, the feed is live and polling stops.
    (ws.client as { allDexsClearinghouseState: LiveClient['allDexsClearinghouseState'] }).allDexsClearinghouseState = (_p, l) => {
      ws.open.set('perps', l);
      return Promise.resolve({ unsubscribe: async () => undefined });
    };
    await vi.advanceTimersByTimeAsync(30_000);
    ws.push('perps', perpsEvent([['', chs([['ETH', 1]], 2_000_000)]]));
    await vi.advanceTimersByTimeAsync(100);
    expect(store.get(ME).status).toBe('live');
    const polled = rest.count('perps');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(rest.count('perps')).toBe(polled);
    off();
  });

  it('socket silent for more than 30 s → fallback polling', async () => {
    const { store, ws, rest } = setup();
    const off = store.subscribe(ME, () => undefined);
    await vi.advanceTimersByTimeAsync(0);
    ws.push('perps', perpsEvent([['', chs([], 1)]]));
    await vi.advanceTimersByTimeAsync(100);
    expect(store.get(ME).status).toBe('live');
    await vi.advanceTimersByTimeAsync(25_000);
    expect(store.get(ME).status).toBe('live');
    expect(rest.count('perps')).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(store.get(ME).status).toBe('fallback');
    expect(rest.count('perps')).toBeGreaterThanOrEqual(1);
    off();
  });

  it('no positions within the connect timeout → fallback', async () => {
    const { store } = setup({ timing: { connectTimeoutMs: 8_000 } });
    const off = store.subscribe(ME, () => undefined);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(store.get(ME).status).toBe('connecting');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(store.get(ME).status).toBe('fallback');
    off();
  });

  it('a reconnect of the socket triggers one REST resync', async () => {
    const ws = fakeClient();
    const rest = fakeRest();
    const socket = new EventTarget();
    const store = createLiveAccountStore({ network: 'testnet', dexes: [], client: () => ws.client, rest: rest.rest, socket: () => socket });
    const off = store.subscribe(ME, () => undefined);
    await vi.advanceTimersByTimeAsync(0);
    socket.dispatchEvent(new Event('open'));
    expect(rest.count('perps')).toBe(0); // first open: nothing missed
    socket.dispatchEvent(new Event('close'));
    socket.dispatchEvent(new Event('open'));
    await vi.advanceTimersByTimeAsync(0);
    expect(rest.count('perps')).toBe(1);
    expect(rest.count('orders')).toBe(1);
    off();
  });

  it('ignores bad addresses and never opens a feed for them', () => {
    const { store, clientsMade } = setup();
    expect(store.subscribe('nope', () => undefined)).toBeTypeOf('function');
    expect(store.get(null)).toBe(EMPTY_LIVE);
    expect(clientsMade()).toBe(0);
  });
});

describe('review fixes · no re-render on an unchanged push, REST budget, account switch', () => {
  const OTHER = '0x2222222222222222222222222222222222222222';
  const usdc = (total: string) => ({ spotState: { balances: [{ coin: 'USDC', token: 0, total, hold: '0', entryNtl: '0' }] } });

  it('the ~5 s push with nothing new keeps the same snapshot and tells nobody; a real change does', async () => {
    const { store, ws } = setup();
    const listener = vi.fn();
    const off = store.subscribe(ME, listener);
    await vi.advanceTimersByTimeAsync(0);
    const push = (time: number, pnlSize = 1) => {
      ws.push('perps', perpsEvent([['', chs([['BTC', pnlSize]], time)], ['xyz', chs([], time)]]));
      ws.push('spot', usdc('3'));
      ws.push('orders:', { dex: '', orders: [] });
    };
    push(10);
    await vi.advanceTimersByTimeAsync(100);
    const first = store.get(ME);
    const { account, held, openOrders, spotBalances } = first;
    listener.mockClear();
    push(20); // same content, newer time
    await vi.advanceTimersByTimeAsync(100);
    expect(store.get(ME)).toBe(first);
    expect(listener).not.toHaveBeenCalled();
    push(30, 2); // the position changed
    await vi.advanceTimersByTimeAsync(100);
    const next = store.get(ME);
    expect(next).not.toBe(first);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(next.account).not.toBe(account);
    expect(next.held).not.toBe(held);
    // Unchanged parts keep their objects (memos keyed on them don't rebuild).
    expect(next.openOrders).toBe(openOrders);
    expect(next.spotBalances).toBe(spotBalances);
    off();
  });

  it('fallback REST budget: positions + balances every 5 s, orders + fills every 15 s (≤ ~470 weight a minute)', async () => {
    const { store, rest } = setup({ failPerps: true });
    const off = store.subscribe(ME, () => undefined);
    await vi.advanceTimersByTimeAsync(60_000);
    const perps = rest.count('perps');
    const orders = rest.count('orders');
    const fills = rest.count('fills');
    expect(perps).toBeLessThanOrEqual(13);
    expect(orders).toBeLessThanOrEqual(5);
    expect(fills).toBeLessThanOrEqual(5);
    // Weights: clearinghouseState 2 per dex (3 dexes), spot 2, frontendOpenOrders 20 per dex, fills 20, funding 20.
    const weight = perps * 3 * 2 + rest.count('spot') * 2 + orders * 3 * 20 + fills * 20 + rest.count('funding') * 20 + rest.count('mode') * 20;
    expect(weight).toBeLessThan(600);
    off();
  });

  it('a burst of fills: quick reads at most one per 2 s', async () => {
    const { store, ws, rest } = setup();
    const off = store.subscribe(ME, () => undefined);
    await vi.advanceTimersByTimeAsync(0);
    ws.push('perps', perpsEvent([['', chs([], 1_000_000)]]));
    for (let i = 0; i < 40; i += 1) {
      ws.push('fills', { fills: [fill('BTC', 1_000_100 + i, 100 + i) as LiveFill] });
      ws.push('perps', perpsEvent([['', chs([], 1_000_000 + i)]]));
      await vi.advanceTimersByTimeAsync(250);
    }
    // 10 s of fills every 250 ms → at most 6 quick reads (not 40).
    expect(rest.count('perps')).toBeLessThanOrEqual(6);
    expect(rest.count('perps')).toBeGreaterThanOrEqual(4);
    off();
  });

  it('a full read asked for during a quick one is not downgraded (orders are read)', async () => {
    const { store, ws, rest } = setup();
    const off = store.subscribe(ME, () => undefined);
    await vi.advanceTimersByTimeAsync(0);
    ws.push('perps', perpsEvent([['', chs([], 1_000_000)]]));
    ws.push('fills', { fills: [fill('BTC', 1_000_100, 1) as LiveFill] });
    await vi.advanceTimersByTimeAsync(250); // the quick read starts
    const done = store.resync(ME); // the engine's refresh after an action
    await vi.advanceTimersByTimeAsync(0);
    await done;
    expect(rest.count('orders')).toBe(1);
    off();
  });

  it('sign-out and sign-in as another account: never the first account’s data, its feed closes', async () => {
    const { store, ws } = setup();
    const offA = store.subscribe(ME, () => undefined);
    await vi.advanceTimersByTimeAsync(0);
    ws.push('perps', perpsEvent([['', chs([['BTC', 1]], 10, { free: '77' })]]));
    await vi.advanceTimersByTimeAsync(100);
    offA();
    const offB = store.subscribe(OTHER, () => undefined);
    await vi.advanceTimersByTimeAsync(0);
    const b = store.get(OTHER);
    expect(b.address).toBe(OTHER);
    expect(b.account).toBeNull();
    expect(liveModePositions(OTHER, [], store.get(ME), 1).length).toBe(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(store.get(ME)).toBe(EMPTY_LIVE);
    expect(store.channels(ME)).toEqual([]);
    offB();
  });
});
