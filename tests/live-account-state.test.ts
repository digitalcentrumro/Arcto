import { describe, expect, it } from 'vitest';
import {
  FRESH_ROW_MS, MAX_FILLS, buildAccount, heldSizes, initialLiveState, liveShares, mergeFills, mergeModePositions, modeAccountOf, normalizeFunding, reduceLive,
  sharePosition, sharesFromRows, shareTriggers,
  sameValue, selectAccount, selectOpenOrders, type ClearinghouseState, type LiveOpenOrder, type LiveState,
} from '../src/lib/markets/live-account-state';
import { makeCloid } from '../src/lib/markets/engine/tags';
import type { ModePosition } from '../src/lib/markets/engine/types';
import { chs, fill } from './live-account-fixtures';

const ME = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';

const order = (coin: string, extra: Partial<LiveOpenOrder> = {}): LiveOpenOrder => ({
  coin, side: 'B', limitPx: '9', sz: '1', oid: 7, timestamp: 5_000, origSz: '1', triggerCondition: 'N/A', isTrigger: false, triggerPx: '0', children: [],
  isPositionTpsl: false, reduceOnly: false, orderType: 'Limit', tif: 'Gtc', cloid: null, ...extra,
} as LiveOpenOrder);

const withPerps = (state: LiveState, states: Array<[string, ClearinghouseState]>, at = 1) => reduceLive(state, { type: 'perps', states, at, replace: true });

describe('reduceLive', () => {
  it('positions from the socket replace every dex; a REST answer older than what is there is dropped', () => {
    let s = withPerps(initialLiveState(), [['', chs([['BTC', 1]], 2_000)], ['xyz', chs([['xyz:TSLA', 2]], 2_000)]]);
    expect(Object.keys(s.perps!)).toEqual(['', 'xyz']);
    const older = reduceLive(s, { type: 'perps', states: [['', chs([], 1_500)]], at: 3 });
    expect(older).toBe(s);
    s = reduceLive(s, { type: 'perps', states: [['', chs([['ETH', 1]], 2_500)]], at: 4 });
    expect(s.perps![''].state.assetPositions[0].position.coin).toBe('ETH');
    expect(s.perps!.xyz.state.assetPositions[0].position.coin).toBe('xyz:TSLA');
    s = withPerps(s, [['', chs([], 3_000)]]);
    expect(s.perps!.xyz).toBeUndefined();
  });
  it('a positions answer without the main dex, or unreadable, changes nothing', () => {
    const s = initialLiveState();
    expect(reduceLive(s, { type: 'perps', states: [['xyz', chs([], 1)]], at: 1, replace: true })).toBe(s);
    expect(reduceLive(s, { type: 'perps', states: [['', { nope: true } as never]], at: 1 })).toBe(s);
  });
  it('spot and orders: a read started before the last update is dropped', () => {
    let s = reduceLive(initialLiveState(), { type: 'spot', balances: [{ coin: 'USDC', token: 0, total: '5', hold: '0', entryNtl: '0' }], at: 10 });
    expect(reduceLive(s, { type: 'spot', balances: [], at: 9 })).toBe(s);
    s = reduceLive(s, { type: 'orders', dex: '', orders: [order('BTC')], at: 10 });
    s = reduceLive(s, { type: 'orders', dex: 'xyz', orders: [order('xyz:TSLA')], at: 10 });
    expect(reduceLive(s, { type: 'orders', dex: '', orders: [], at: 5 })).toBe(s);
    expect(selectOpenOrders(s)!.map((o) => o.coin)).toEqual(['BTC', 'xyz:TSLA']);
  });
  it('fills merge by trade id (a reconnect resends the snapshot), newest first, capped', () => {
    let s = reduceLive(initialLiveState(), { type: 'fills', fills: [fill('BTC', 1, 1), fill('ETH', 3, 3)], at: 1 });
    s = reduceLive(s, { type: 'fills', fills: [fill('BTC', 1, 1), fill('SOL', 2, 2)], at: 2 });
    expect(s.fills.map((f) => f.tid)).toEqual([3, 2, 1]);
    expect(reduceLive(s, { type: 'fills', fills: [fill('BTC', 1, 1)], at: 3 })).toBe(s);
    const many = Array.from({ length: MAX_FILLS + 20 }, (_, i) => fill('BTC', i, i));
    expect(mergeFills([], many)).toHaveLength(MAX_FILLS);
    expect(mergeFills([], many)[0].tid).toBe(MAX_FILLS + 19);
  });
  it('funding: socket and REST rows become one shape; ledger keeps the newest time; status changes once', () => {
    expect(normalizeFunding([{ time: 5, coin: 'BTC', usdc: '-0.5', szi: '1', fundingRate: '0.0001', nSamples: null }])).toEqual([{ time: 5, coin: 'BTC', usdc: -0.5, szi: 1, rate: 0.0001 }]);
    expect(normalizeFunding([{ time: 6, hash: '0x', delta: { type: 'funding', coin: 'ETH', usdc: '1', szi: '-2', fundingRate: '0.001', nSamples: null } }])[0]).toMatchObject({ coin: 'ETH', usdc: 1, szi: -2 });
    expect(normalizeFunding([{ time: 'x' }, null])).toEqual([]);
    let s = reduceLive(initialLiveState(), { type: 'ledger', time: 50, at: 1 });
    expect(reduceLive(s, { type: 'ledger', time: 40, at: 2 })).toBe(s);
    s = reduceLive(s, { type: 'status', status: 'live', at: 3 });
    expect(reduceLive(s, { type: 'status', status: 'live', at: 4 })).toBe(s);
  });
});

describe('selectAccount (same numbers as loadAccount)', () => {
  it('default account: perps money, HIP-3 positions of the shown dexes join the list', () => {
    let s = withPerps(initialLiveState(), [['', chs([['BTC', 1]], 1, { value: '100', free: '90' })], ['xyz', chs([['xyz:TSLA', 2]], 1, { value: '20' })], ['abc', chs([['abc:X', 1]], 1)]]);
    expect(selectAccount(s, ['xyz'])).toBeNull(); // mode not read yet
    s = reduceLive(s, { type: 'mode', mode: 'default', at: 2 });
    const account = selectAccount(s, ['xyz'])!;
    expect(account.accountValue).toBe(120);
    expect(account.withdrawable).toBe(90);
    expect(account.positions.map((p) => p.coin)).toEqual(['BTC', 'xyz:TSLA']);
    expect(account).toEqual(buildAccount(chs([['BTC', 1]], 1, { value: '100', free: '90' }), [chs([['xyz:TSLA', 2]], 1, { value: '20' })], 'default', undefined));
  });
  it('unified account: waits for spot; trading money = spot USDC total − hold (+ open profit in the value)', () => {
    let s = withPerps(initialLiveState(), [['', chs([['BTC', 1]], 1)]]);
    s = reduceLive(s, { type: 'mode', mode: 'unifiedAccount', at: 2 });
    expect(selectAccount(s, [])).toBeNull();
    s = reduceLive(s, { type: 'spot', balances: [{ coin: 'USDC', token: 0, total: '500', hold: '120', entryNtl: '0' }], at: 3 });
    const account = selectAccount(s, [])!;
    expect(account.unified).toBe(true);
    expect(account.withdrawable).toBe(380);
    expect(account.accountValue).toBe(502);
  });
  it('mode account view keeps resting orders with their cloids', () => {
    const s = withPerps(reduceLive(initialLiveState(), { type: 'mode', mode: 'default', at: 1 }), [['', chs([['BTC', 1]], 1)]]);
    const view = modeAccountOf(selectAccount(s, []), [order('ETH', { cloid: '0xaa', side: 'A' })])!;
    expect(view.orders).toEqual([{ coin: 'ETH', oid: 7, price: 9, size: 1, side: 'down', reduceOnly: false, cloid: '0xaa', timestamp: 5_000 }]);
    expect(modeAccountOf(null, null)).toBeNull();
  });
});

describe('heldSizes (a fill newer than the positions feed decides at once)', () => {
  it('positions feed first; a newer fill opens or closes the coin; spot fills are ignored', () => {
    let s = withPerps(initialLiveState(), [['', chs([['BTC', 1]], 1_000)], ['xyz', chs([], 1_000)]]);
    expect([...heldSizes(s)!]).toEqual([['BTC', 1]]);
    s = reduceLive(s, { type: 'fills', fills: [
      fill('BTC', 1_100, 1, { startPosition: '1', side: 'A', sz: '1', dir: 'Close Long' }),
      fill('xyz:TSLA', 1_200, 2, { startPosition: '0', side: 'A', sz: '3', dir: 'Open Short' }),
      fill('@151', 1_300, 3),
      fill('ETH', 900, 4), // older than the state: the state already has it (closed since)
    ], at: 2 });
    expect([...heldSizes(s)!]).toEqual([['xyz:TSLA', -3]]);
    expect(heldSizes(initialLiveState())).toBeNull();
  });
});

describe('mergeModePositions (live attribution, display only)', () => {
  const NOW = 1_000_000;
  const row = (coin: string, extra: Partial<ModePosition> = {}): ModePosition => ({ address: ME, coin, mode: 'rivals', groupId: 'g1', openedAt: NOW - 120_000, source: 'fill', ...extra });
  const tagged = (mode: 'blend' | 'steps', groupId: string, address = ME) => makeCloid({ mode, groupId, leg: 0, address, nonce: '01020304' });

  it('until the feed knows the positions, the server rows show unchanged', () => {
    const rows = [row('BTC')];
    expect(mergeModePositions({ rows, address: ME, held: null, fills: [], orders: null, now: NOW })).toEqual(rows);
    expect(mergeModePositions({ rows, address: null, held: new Map(), fills: [], orders: null, now: NOW })).toEqual(rows);
  });
  it('a closed coin disappears at once (no 20 s server cache, no timing overlay)', () => {
    const rows = [row('BTC'), row('ETH')];
    const shown = mergeModePositions({ rows, address: ME, held: new Map([['ETH', -1]]), fills: [], orders: [], now: NOW });
    expect(shown.map((r) => r.coin)).toEqual(['ETH']);
  });
  it('keeps resting rows with an opening order still open, and rows made moments ago', () => {
    const rows = [row('SOL', { mode: 'steps', resting: true, source: 'resting' }), row('DOGE', { resting: true }), row('PUMP', { openedAt: NOW - FRESH_ROW_MS + 1_000, source: 'claim' })];
    const shown = mergeModePositions({ rows, address: ME, held: new Map(), fills: [], orders: [order('SOL'), order('DOGE', { reduceOnly: true })], now: NOW });
    expect(shown.map((r) => r.coin)).toEqual(['SOL', 'PUMP']);
  });
  it('a new trade shows at once from its tagged opening fill, before the server lists it', () => {
    const fills = [fill('PUMP', NOW - 500, 9, { cloid: tagged('blend', 'abc123') })];
    const shown = mergeModePositions({ rows: [], address: ME, held: new Map([['PUMP', 1]]), fills, orders: [], now: NOW });
    expect(shown).toEqual([{ address: ME, coin: 'PUMP', mode: 'blend', groupId: expect.any(String), openedAt: NOW - 500, source: 'fill', size: 1, entryPx: 10 }]);
    expect(shown[0].groupId).toMatch(/^[0-9a-f]{14}$/);
  });
  it('never attributes from another account’s tag, an untagged fill, or a fill that did not open the position', () => {
    const held = new Map([['A', 1], ['B', 1], ['C', 2]]);
    const fills = [
      fill('A', NOW - 10, 1, { cloid: tagged('blend', 'x', OTHER) }),
      fill('B', NOW - 10, 2),
      fill('C', NOW - 10, 3, { cloid: tagged('blend', 'x'), startPosition: '1', dir: 'Open Long' }), // added to an existing position
    ];
    expect(mergeModePositions({ rows: [], address: ME, held, fills, orders: [], now: NOW })).toEqual([]);
  });
  it('shares: a row whose share the fills show closed goes; the share the fills show is added (a fresh claim stays)', () => {
    const fills = [fill('BTC', NOW - 10, 1, { cloid: tagged('blend', 'x') })];
    const shown = mergeModePositions({ rows: [row('BTC')], address: ME, held: new Map([['BTC', 1]]), fills, orders: [], now: NOW });
    expect(shown.map((r) => [r.coin, r.mode, r.size])).toEqual([['BTC', 'blend', 1]]);
    const claim = row('BTC', { mode: 'calls', groupId: '33333333333333', openedAt: NOW - 1_000, source: 'claim' });
    const withClaim = mergeModePositions({ rows: [claim], address: ME, held: new Map([['BTC', 1]]), fills, orders: [], now: NOW });
    expect(withClaim.map((r) => [r.mode, r.source])).toEqual([['blend', 'fill'], ['calls', 'claim']]);
  });

  it('shares: several products on one coin show as one row each, sized from the fills, the server row kept', () => {
    const calls = makeCloid({ mode: 'calls', groupId: '11111111111111', leg: 0, address: ME });
    const packs = makeCloid({ mode: 'packs', groupId: '22222222222222', leg: 0, address: ME });
    const fills = [
      fill('BTC', NOW - 300, 1, { cloid: calls, sz: '2', px: '100' }),
      fill('BTC', NOW - 200, 2, { cloid: packs, sz: '1', startPosition: '2', px: '130' }),
      fill('BTC', NOW - 100, 3, { cloid: packs, sz: '0.5', side: 'A', startPosition: '3', px: '120', dir: 'Close Long' }),
    ];
    const rows = [row('BTC', { mode: 'calls', groupId: '11111111111111', openedAt: NOW - 300 })];
    const shown = mergeModePositions({ rows, address: ME, held: new Map([['BTC', 2.5]]), fills, orders: [], now: NOW });
    expect(shown.map((r) => [r.mode, r.groupId, r.size, r.entryPx, r.source])).toEqual([
      ['calls', '11111111111111', 2, 100, 'fill'],
      ['packs', '22222222222222', 0.5, 130, 'fill'],
    ]);
    // A position whose opening fill is older than the feed's fills: the server's rows stand, sizes and all.
    const old = [row('ETH', { mode: 'calls', groupId: '11111111111111', size: 1, entryPx: 50 })];
    expect(mergeModePositions({ rows: old, address: ME, held: new Map([['ETH', 1]]), fills: [], orders: [], now: NOW })).toEqual(old);
  });
  it('a ladder just placed shows as resting from its tagged opening orders; TP/SL orders never claim', () => {
    const orders = [order('SOL', { cloid: tagged('steps', 'lad') }), order('ETH', { cloid: tagged('steps', 'lad'), reduceOnly: true })];
    const shown = mergeModePositions({ rows: [], address: ME, held: new Map(), fills: [], orders, now: NOW });
    expect(shown.map((r) => [r.coin, r.mode, r.resting, r.source])).toEqual([['SOL', 'steps', true, 'resting']]);
  });
});

describe('review fixes · ordering, multi-part fills, dexes the feed does not show', () => {
  it('a socket push made BEFORE a newer REST answer never brings back the older positions (Hyperliquid time decides)', () => {
    let s = withPerps(initialLiveState(), [['', chs([['BTC', 1]], 1_000)]]);
    // REST answer after the close: no position, Hyperliquid time 2_000.
    s = reduceLive(s, { type: 'perps', states: [['', chs([], 2_000)]], at: 5 });
    expect(selectAccount({ ...s, mode: 'default' }, [])!.positions).toEqual([]);
    // A socket push made at 1_500 (before the close) arrives late: dropped for that dex.
    s = withPerps(s, [['', chs([['BTC', 1]], 1_500)]], 6);
    expect(selectAccount({ ...s, mode: 'default' }, [])!.positions).toEqual([]);
    expect(s.perps![''].time).toBe(2_000);
    // A newer push applies as usual.
    s = withPerps(s, [['', chs([['ETH', 2]], 2_500)]], 7);
    expect(selectAccount({ ...s, mode: 'default' }, [])!.positions.map((p) => p.coin)).toEqual(['ETH']);
  });

  it('an order that closes in several fills in the same millisecond: the coin is gone at once (chain end, not tid order)', () => {
    let s = withPerps(initialLiveState(), [['', chs([['BTC', 3]], 1_000)]]);
    // Two parts of one close at 1_100: 3 → 1 → 0. Their tids say nothing about the order they filled in.
    s = reduceLive(s, { type: 'fills', fills: [
      fill('BTC', 1_100, 9, { startPosition: '3', side: 'A', sz: '2', dir: 'Close Long' }),
      fill('BTC', 1_100, 5, { startPosition: '1', side: 'A', sz: '1', dir: 'Close Long' }),
    ], at: 2 });
    expect(heldSizes(s)!.has('BTC')).toBe(false);
    // Same for an open in parts: 0 → 2 → 5.
    let t = withPerps(initialLiveState(), [['', chs([], 1_000)]]);
    t = reduceLive(t, { type: 'fills', fills: [fill('ETH', 1_100, 1, { startPosition: '2', sz: '3' }), fill('ETH', 1_100, 2, { startPosition: '0', sz: '2' })], at: 2 });
    expect(heldSizes(t)!.get('ETH')).toBe(5);
  });

  it('fills on a dex the feed does not show decide nothing, and server rows on such a dex are kept', () => {
    let s = withPerps(initialLiveState(), [['', chs([], 1_000)]]);
    s = reduceLive(s, { type: 'fills', fills: [fill('io:NVDA', 1_100, 1)], at: 2 });
    expect(heldSizes(s)!.has('io:NVDA')).toBe(false);
    const rows: ModePosition[] = [{ address: ME, coin: 'xyz:TSLA', mode: 'cruise', openedAt: 1, source: 'fill' }, { address: ME, coin: 'BTC', mode: 'calls', openedAt: 1, source: 'fill' }];
    const shown = mergeModePositions({ rows, address: ME, held: new Map(), fills: [], orders: [], now: 1_000_000, dexes: [''] });
    expect(shown.map((r) => r.coin)).toEqual(['xyz:TSLA']);
    // Once the feed shows that dex, the closed row goes.
    expect(mergeModePositions({ rows, address: ME, held: new Map(), fills: [], orders: [], now: 1_000_000, dexes: ['', 'xyz'] })).toEqual([]);
  });

  it('sameValue: plain data, arrays, Maps', () => {
    expect(sameValue({ a: [1, { b: '2' }] }, { a: [1, { b: '2' }] })).toBe(true);
    expect(sameValue({ a: [1] }, { a: [1, 2] })).toBe(false);
    expect(sameValue(new Map([['BTC', 1]]), new Map([['BTC', 1]]))).toBe(true);
    expect(sameValue(new Map([['BTC', 1]]), new Map([['BTC', 2]]))).toBe(false);
    expect(sameValue(null, {})).toBe(false);
    expect(sameValue([], {})).toBe(false);
  });
});

describe('shares from the live feed (phase 1)', () => {
  const callsTag = makeCloid({ mode: 'calls', groupId: '11111111111111', leg: 0, address: ME });
  const packsTag = makeCloid({ mode: 'packs', groupId: '22222222222222', leg: 0, address: ME });

  it('each product’s share from the feed’s fills, the moment they land (held sizes include fills newer than the positions)', () => {
    const fills = [
      fill('BTC', 300, 3, { cloid: packsTag, sz: '1', startPosition: '2', px: '130' }),
      fill('BTC', 100, 1, { cloid: callsTag, sz: '2', px: '100' }),
    ];
    const shares = liveShares({ address: ME, held: new Map([['BTC', 3]]), fills })!;
    expect(shares.get('BTC')!.map((s) => [s.mode, s.groupId, s.size, s.entryPx])).toEqual([['calls', '11111111111111', 2, 100], ['packs', '22222222222222', 1, 130]]);
    expect(liveShares({ address: ME, held: null, fills })).toBeNull();
    expect(liveShares({ address: null, held: new Map(), fills })).toBeNull();
  });

  it('a trade older than the feed’s fills: the server rows decide (one row holds it all; rows with sizes keep their sizes), else unattributed', () => {
    const held = new Map([['ETH', 3]]);
    const one = liveShares({ address: ME, held, fills: [], rows: [{ address: ME, coin: 'ETH', mode: 'calls', groupId: '11111111111111', openedAt: 5 }] })!;
    expect(one.get('ETH')!.map((s) => [s.mode, s.size, s.unattributed])).toEqual([['calls', 3, undefined]]);
    const rows = [
      { address: ME, coin: 'ETH', mode: 'calls' as const, groupId: '11111111111111', openedAt: 5, size: 1, entryPx: 50 },
      { address: ME, coin: 'ETH', mode: 'packs' as const, groupId: '22222222222222', openedAt: 6, size: 1 },
    ];
    // The server's sizes add up to the position: they are the shares.
    const sized = liveShares({ address: ME, held: new Map([['ETH', 2]]), fills: [], rows, positions: [{ coin: 'ETH', entryPx: 60 }] })!.get('ETH')!;
    expect(sized.map((s) => [s.mode, s.size, s.entryPx])).toEqual([['calls', 1, 50], ['packs', 1, 60]]);
    // The server read 2 in all; the position is 3 now (a fill the rows don't know): never scaled, unattributed.
    const stale = liveShares({ address: ME, held, fills: [], rows, positions: [{ coin: 'ETH', entryPx: 60 }] })!.get('ETH')!;
    expect(stale.map((s) => [s.mode, s.size, s.unattributed])).toEqual([['other', 3, true]]);
    // Within one size step (rounding) they stand; the largest takes the remainder.
    const close = liveShares({ address: ME, held: new Map([['ETH', 2.004]]), fills: [], rows, step: () => 0.01 })!.get('ETH')!;
    expect(close.map((s) => [s.mode, s.size])).toEqual([['calls', 1.004], ['packs', 1]]);
    expect(sharesFromRows('ETH', 2.02, rows, 60, 0.01)).toBeNull();
    // A row without a size: nothing proves who holds it.
    const unknown = liveShares({ address: ME, held, fills: [], rows: [rows[0], { ...rows[1], size: undefined }] })!.get('ETH')!;
    expect(unknown.map((s) => [s.mode, s.unattributed])).toEqual([['other', true]]);
  });

  it('sharePosition: a product’s part of a trade at the trade’s mark, margin pro rata, liquidation the coin’s', () => {
    const position = { coin: 'BTC', size: 3, entryPx: 110, valueUsd: 360, pnlUsd: 30, roe: 10, leverage: 5, liquidationPx: 90, marginUsd: 66, isolated: true };
    const part = sharePosition(position, { coin: 'BTC', mode: 'calls', groupId: '11111111111111', size: 1, entryPx: 100, openedAt: 1, lastFillAt: 1 });
    expect(part).toMatchObject({ size: 1, entryPx: 100, valueUsd: 120, pnlUsd: 20, marginUsd: 22, liquidationPx: 90, leverage: 5 });
    expect(part.roe).toBeCloseTo((20 / 22) * 100);
  });

  it('shareTriggers: by tag (this account only); untagged ones belong to the coin’s only share or its "other" share', () => {
    const trig = (oid: number, cloid: string | null, type = 'Stop Market') => order('BTC', { oid, cloid, isTrigger: true, reduceOnly: true, orderType: type, triggerPx: '90' } as Partial<LiveOpenOrder>);
    const foreign = makeCloid({ mode: 'calls', groupId: '11111111111111', leg: 0, address: OTHER });
    const orders = [trig(1, callsTag), trig(2, packsTag, 'Take Profit Market'), trig(3, null), trig(4, foreign)];
    const calls = { coin: 'BTC', mode: 'calls' as const, groupId: '11111111111111' };
    const packs = { coin: 'BTC', mode: 'packs' as const, groupId: '22222222222222' };
    expect(shareTriggers(orders, ME, calls, [calls, packs])).toEqual({ tp: [], sl: [{ oid: 1, px: 90 }] });
    expect(shareTriggers(orders, ME, packs, [calls, packs]).tp.map((t) => t.oid)).toEqual([2]);
    // Alone on the coin, the untagged (old whole-position) triggers are its own too.
    expect(shareTriggers(orders, ME, calls, [calls]).sl.map((t) => t.oid)).toEqual([1, 3, 4]);
    const other = { coin: 'BTC', mode: 'other' as const, groupId: null };
    expect(shareTriggers(orders, ME, other, [calls, other]).sl.map((t) => t.oid)).toEqual([3, 4]);
  });
});
