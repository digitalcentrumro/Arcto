import { describe, expect, it } from 'vitest';
import { NO_SHARE, ROW_GRACE_MS, UNKNOWN_FILLS_MS, coinOwners, coinsAgainst, coinsInUse, fillsWindowStart, legDecision, openingFills, reconcile, type HlFill } from '../src/lib/markets/engine/ownership';
import { computeShares } from '../src/lib/markets/engine/shares';
import { makeCloid } from '../src/lib/markets/engine/tags';
import type { ModePosition, PlanLeg } from '../src/lib/markets/engine/types';

const NOW = 1_765_000_000_000;
const A = '0x00000000000000000000000000000000000000aa';
const row = (coin: string, mode: ModePosition['mode'], openedAt = NOW - 3_600_000, groupId = '11111111111111'): ModePosition => ({ address: A, coin, mode, openedAt, groupId });
const tag = (mode: Parameters<typeof makeCloid>[0]['mode'], groupId = '22222222222222') => makeCloid({ mode, groupId, leg: 0, address: A });
const fill = (coin: string, start: number, side: 'B' | 'A', sz: number, time: number, cloid?: string): HlFill => ({ coin, startPosition: String(start), side, sz: String(sz), time, cloid });
const open = (coin: string, side: PlanLeg['side']): PlanLeg => ({ coin, side, marginUsd: 10, leverage: 2, order: { type: 'market' } });
const close = (coin: string, side: PlanLeg['side']): PlanLeg => ({ coin, side, reduceOnly: true, order: { type: 'market' } });

describe('engine · ownership: owners are shares', () => {
  const one = (owners: Map<string, unknown[]>, coin: string) => owners.get(coin)?.[0];

  it('a position with a row (no fills read) belongs to the row’s share', () => {
    const owners = coinOwners({ address: A, positions: [{ coin: 'BTC', size: 0.1 }], rows: [row('BTC', 'packs')], now: NOW });
    expect(owners.get('BTC')).toMatchObject([{ mode: 'packs', source: 'table', groupId: '11111111111111' }]);
  });

  it('M1 · a position without a row is "other", unless its fills carry our tag (orders never attribute a position)', () => {
    expect(one(coinOwners({ address: A, positions: [{ coin: 'BTC', size: 1 }], now: NOW }), 'BTC')).toMatchObject({ mode: 'other', source: 'none' });
    expect(coinOwners({ address: A, positions: [{ coin: 'BTC', size: 1 }], openOrders: [{ coin: 'BTC', cloid: tag('calls'), reduceOnly: true, isTrigger: true }, { coin: 'BTC', cloid: tag('steps') }], now: NOW }).get('BTC'))
      .toMatchObject([{ mode: 'other', source: 'none' }]);
    expect(coinOwners({ address: A, positions: [{ coin: 'BTC', size: 1 }], fills: [fill('BTC', 0, 'B', 1, NOW - 10, tag('rivals'))], now: NOW }).get('BTC'))
      .toMatchObject([{ mode: 'rivals', source: 'fill', groupId: '22222222222222', size: 1 }]);
    expect(one(coinOwners({ address: A, positions: [{ coin: 'BTC', size: 1 }], fills: [fill('BTC', 0, 'B', 1, NOW - 10, `0x${'12'.repeat(16)}`)], now: NOW }), 'BTC')).toMatchObject({ mode: 'other' });
    // A fill tagged for ANOTHER account (copied cloid) is not ours.
    const theirs = makeCloid({ mode: 'rivals', groupId: '22222222222222', leg: 0, address: '0x00000000000000000000000000000000000000bb' });
    expect(one(coinOwners({ address: A, positions: [{ coin: 'BTC', size: 1 }], fills: [fill('BTC', 0, 'B', 1, NOW - 10, theirs)], now: NOW }), 'BTC')).toMatchObject({ mode: 'other' });
  });

  it('shares · a tagged add on an "other" trade is its own share next to "other"; rows back the shares they name', () => {
    const fills = [fill('ETH', 0, 'B', 1, NOW - 50_000), fill('ETH', 1, 'B', 1, NOW - 10_000, tag('calls'))];
    expect(coinOwners({ address: A, positions: [{ coin: 'ETH', size: 2 }], fills, now: NOW }).get('ETH')).toMatchObject([
      { mode: 'other', size: 1, source: 'none' }, { mode: 'calls', groupId: '22222222222222', size: 1, source: 'fill' },
    ]);
    const owners = coinOwners({ address: A, positions: [{ coin: 'ETH', size: 2 }], rows: [row('ETH', 'calls', NOW - 20_000, '22222222222222')], fills, now: NOW });
    expect(owners.get('ETH')).toMatchObject([{ mode: 'other' }, { mode: 'calls', source: 'table', openedAt: NOW - 20_000 }]);
  });

  it('M3 · fills are read from 1 s before the OLDEST row of each held coin (30 days back only for a held coin with no row)', () => {
    expect(fillsWindowStart({ coins: ['BTC'], positions: [], rows: [], now: NOW })).toBeNull();
    expect(fillsWindowStart({ coins: ['BTC', 'ETH'], positions: [{ coin: 'BTC', size: 1 }, { coin: 'ETH', size: 1 }], rows: [row('BTC', 'calls', NOW - 5_000), row('ETH', 'calls', NOW - 9_000)], now: NOW })).toBe(NOW - 10_000);
    expect(fillsWindowStart({ coins: ['BTC'], positions: [{ coin: 'BTC', size: 1 }], rows: [row('BTC', 'packs', NOW - 5_000), row('BTC', 'calls', NOW - 50_000)], now: NOW })).toBe(NOW - 51_000);
    expect(fillsWindowStart({ coins: ['SOL'], positions: [{ coin: 'SOL', size: 1 }], rows: [], now: NOW })).toBe(NOW - UNKNOWN_FILLS_MS);
  });

  it('a row loses to a newer untagged opening fill (closed and reopened outside the app)', () => {
    const owners = coinOwners({ address: A, positions: [{ coin: 'ETH', size: -2 }], rows: [row('ETH', 'calls', NOW - 600_000)], fills: [fill('ETH', 0, 'A', 2, NOW - 60_000)], now: NOW });
    expect(owners.get('ETH')).toMatchObject([{ mode: 'other' }]);
    const kept = coinOwners({ address: A, positions: [{ coin: 'ETH', size: -2 }], rows: [row('ETH', 'calls', NOW - 600_000)], fills: [fill('ETH', 0, 'A', 2, NOW - 600_000, tag('calls', '11111111111111'))], now: NOW });
    expect(kept.get('ETH')).toMatchObject([{ mode: 'calls', source: 'table', size: -2 }]);
  });

  it('finds the opening fill, flips included', () => {
    const fills = [
      fill('SOL', 0, 'B', 5, 1), fill('SOL', 5, 'B', 1, 2), // open, then add
      fill('ETH', 0, 'B', 1, 1), fill('ETH', 1, 'A', 3, 5), // long flipped to short at t=5
      fill('BTC', 2, 'A', 1, 9), // only a partial close seen
    ];
    const opened = openingFills(fills);
    expect(opened.get('SOL')?.time).toBe(1);
    expect(opened.get('ETH')?.time).toBe(5);
    expect(opened.has('BTC')).toBe(false);
  });

  it('resting orders: one owner per tagged mode + group on a coin with no position; untagged opening ones as "other"', () => {
    const owners = coinOwners({
      address: A,
      positions: [],
      openOrders: [
        { coin: 'ETH', cloid: tag('steps') },
        { coin: 'ETH', cloid: tag('steps') },
        { coin: 'ETH', cloid: tag('steps', '33333333333333') },
        { coin: 'SOL', cloid: null },
        { coin: 'DOGE', cloid: null, reduceOnly: true, isTrigger: true },
      ],
      now: NOW,
    });
    expect(owners.get('ETH')).toMatchObject([{ mode: 'steps', groupId: '22222222222222', resting: true }, { mode: 'steps', groupId: '33333333333333', resting: true }]);
    expect(owners.get('SOL')).toMatchObject([{ mode: 'other', resting: true }]);
    expect(owners.has('DOGE')).toBe(false);
  });

  it('S1 · a claim row on a held coin is only kept by its share in the fills (or while fresh)', () => {
    const claim: ModePosition = { ...row('BTC', 'calls', NOW - 120_000, '22222222222222'), source: 'claim' };
    expect(coinOwners({ address: A, positions: [{ coin: 'BTC', size: 0.1 }], rows: [claim], fills: [], now: NOW }).get('BTC')).toMatchObject([{ mode: 'other' }]);
    const own = coinOwners({ address: A, positions: [{ coin: 'BTC', size: 0.1 }], rows: [claim], fills: [fill('BTC', 0, 'B', 0.1, NOW - 100_000, tag('calls'))], now: NOW });
    expect(own.get('BTC')).toMatchObject([{ mode: 'calls', source: 'table' }]);
    // A confirmed row stands when the trade start isn't in the read.
    expect(coinOwners({ address: A, positions: [{ coin: 'BTC', size: 0.1 }], rows: [{ ...claim, source: 'fill' }], fills: [], now: NOW }).get('BTC')).toMatchObject([{ mode: 'calls' }]);
    const result = reconcile({ address: A, rows: [claim], positions: [{ coin: 'BTC', size: 0.1 }], fills: [], now: NOW });
    expect(result.stale).toEqual([claim]);
    expect(result.adopt).toMatchObject([{ coin: 'BTC', mode: 'other' }]);
    // A fresh claim of another mode on a held coin (its fill not visible yet) stays next to the trade's shares.
    const fresh: ModePosition = { ...row('BTC', 'packs', NOW - 5_000, '33333333333333'), source: 'claim' };
    const both = coinOwners({ address: A, positions: [{ coin: 'BTC', size: 0.1 }], rows: [fresh], fills: [fill('BTC', 0, 'B', 0.1, NOW - 100_000, tag('calls'))], now: NOW });
    expect(both.get('BTC')).toMatchObject([{ mode: 'calls', source: 'fill' }, { mode: 'packs', resting: true, source: 'table' }]);
  });

  it('a fresh row holds its coin until the fill shows up; an old one doesn’t', () => {
    expect(coinOwners({ address: A, positions: [], rows: [row('BTC', 'calls', NOW - 5_000)], now: NOW }).get('BTC')).toMatchObject([{ mode: 'calls', resting: true }]);
    expect(coinOwners({ address: A, positions: [], rows: [row('BTC', 'calls', NOW - ROW_GRACE_MS - 1)], now: NOW }).has('BTC')).toBe(false);
  });
});

describe('engine · ownership: may this leg go?', () => {
  const positions = [{ coin: 'BTC', size: 0.3 }, { coin: 'ETH', size: -1 }, { coin: 'SOL', size: 3 }];
  const shares = computeShares({ address: A, positions, fills: [
    fill('BTC', 0, 'B', 0.2, 1, tag('packs', '11111111111111')),
    fill('BTC', 0.2, 'B', 0.1, 2, tag('calls', '22222222222222')),
    fill('ETH', 0, 'A', 1, 1, tag('calls', '22222222222222')),
    fill('SOL', 0, 'B', 3, 1),
  ] });

  it('opens on a free coin, and on any coin whose trade points the same way (whoever holds it)', () => {
    expect(legDecision('calls', open('DOGE', 'up'), shares, positions)).toEqual({ ok: true });
    expect(legDecision('calls', open('ETH', 'down'), shares, positions)).toEqual({ ok: true });
    expect(legDecision('calls', open('BTC', 'up'), shares, positions)).toEqual({ ok: true });
    expect(legDecision('packs', open('BTC', 'up'), shares, positions, { groupId: '99999999999999' })).toEqual({ ok: true });
    expect(legDecision('rivals', open('SOL', 'up'), shares, positions)).toEqual({ ok: true });
  });

  it('refuses an open against the coin’s trade, in one line (coin without its dex)', () => {
    expect(legDecision('calls', open('ETH', 'up'), shares, positions)).toEqual({ ok: false, reason: 'wrong-side', message: 'You’re Down on ETH. Pick Down, or close it first.' });
    expect(legDecision('packs', open('BTC', 'down'), shares, positions, { groupId: '11111111111111' })).toEqual({ ok: false, reason: 'wrong-side', message: 'You’re Up on BTC. Pick Up, or close it first.' });
    expect(legDecision('cruise', open('xyz:GOLD', 'down'), [], [{ coin: 'xyz:GOLD', size: 2 }])).toMatchObject({ message: 'You’re Up on GOLD. Pick Up, or close it first.' });
  });

  it('refuses an open against waiting opening orders (ours of any mode, or untagged); reduce-only orders don’t count', () => {
    const openOrders = [{ coin: 'LINK', cloid: tag('steps'), side: 'B' as const }, { coin: 'AVAX', cloid: null, side: 'A' as const }, { coin: 'DOGE', cloid: null, side: 'A' as const, reduceOnly: true }, { coin: 'ARB', cloid: null }];
    expect(legDecision('calls', open('LINK', 'down'), [], [], { openOrders })).toMatchObject({ ok: false, message: 'You’re Up on LINK. Pick Up, or close it first.' });
    expect(legDecision('calls', open('LINK', 'up'), [], [], { openOrders })).toEqual({ ok: true });
    expect(legDecision('calls', open('AVAX', 'up'), [], [], { openOrders })).toMatchObject({ ok: false, message: 'You’re Down on AVAX. Pick Down, or close it first.' });
    expect(legDecision('calls', open('DOGE', 'up'), [], [], { openOrders })).toEqual({ ok: true });
    // A waiting order whose direction can't be read: fail closed.
    expect(legDecision('calls', open('ARB', 'up'), [], [], { openOrders })).toMatchObject({ ok: false, reason: 'wrong-side', message: 'Cancel the open orders on ARB first.' });
    expect(coinsAgainst([{ coin: 'ETH', side: 'up' }, { coin: 'BTC', side: 'up' }, { coin: 'LINK', side: 'down' }], positions, openOrders)).toEqual([
      { coin: 'ETH', message: 'You’re Down on ETH. Pick Down, or close it first.' }, { coin: 'LINK', message: 'You’re Up on LINK. Pick Up, or close it first.' },
    ]);
    expect(coinsInUse('calls', ['BTC', 'SOL'], undefined)).toEqual([]);
  });

  it('closes and protects only its own share, in the closing direction; "other" is never closed', () => {
    expect(legDecision('packs', close('BTC', 'down'), shares, positions, { groupId: '11111111111111' })).toMatchObject({ ok: true, share: { mode: 'packs', size: 0.2 } });
    expect(legDecision('calls', close('BTC', 'down'), shares, positions)).toMatchObject({ ok: true, share: { mode: 'calls', size: 0.1 } });
    expect(legDecision('packs', close('BTC', 'up'), shares, positions, { groupId: '11111111111111' })).toEqual({ ok: false, reason: 'wrong-side', message: 'This would add to the position, not close it.' });
    expect(legDecision('packs', close('BTC', 'down'), shares, positions, { groupId: '99999999999999' })).toEqual({ ok: false, reason: 'no-position', message: NO_SHARE });
    expect(legDecision('packs', close('BTC', 'down'), shares, positions)).toMatchObject({ ok: false, reason: 'no-position' });
    expect(legDecision('rivals', close('SOL', 'down'), shares, positions)).toMatchObject({ ok: false, reason: 'no-position' });
    expect(legDecision('calls', close('DOGE', 'down'), shares, positions)).toMatchObject({ ok: false, reason: 'no-position' });
    expect(legDecision('calls', { coin: 'ETH', side: 'up', reduceOnly: true, order: { type: 'trigger', kind: 'tp', triggerPrice: 3000 } }, shares, positions)).toMatchObject({ ok: true, share: { size: -1 } });
    // Calls is not grouped: it closes its share on the coin whatever group the plan names.
    expect(legDecision('calls', close('ETH', 'up'), shares, positions, { groupId: '99999999999999' })).toMatchObject({ ok: true });
  });
});

describe('engine · ownership: server reconcile (rows = shares)', () => {
  it('closes rows whose share is gone, keeps resting claims, adopts tagged shares and names the rest "other"', () => {
    const rows = [row('BTC', 'packs'), row('ETH', 'calls'), row('LINK', 'steps', NOW - 3_600_000, '33333333333333')];
    const result = reconcile({
      address: A, rows, now: NOW,
      positions: [{ coin: 'BTC', size: 0.1 }, { coin: 'SOL', size: 2 }, { coin: 'AVAX', size: -4 }],
      openOrders: [{ coin: 'LINK', cloid: makeCloid({ mode: 'steps', groupId: '33333333333333', leg: 1, address: A }) }],
      fills: [fill('AVAX', 0, 'A', 4, NOW - 1_000, tag('rivals'))],
    });
    expect(result.stale.map((r) => r.coin)).toEqual(['ETH']);
    expect(result.adopt.map((r) => [r.coin, r.mode, r.openedAt]).sort()).toEqual([['AVAX', 'rivals', NOW - 1_000], ['SOL', 'other', NOW]]);
    const byCoin = Object.fromEntries(result.view.map((v) => [v.coin, v]));
    expect(byCoin.BTC.mode).toBe('packs');
    expect(byCoin.SOL).toMatchObject({ mode: 'other', openedAt: 0 });
    expect(byCoin.LINK).toMatchObject({ mode: 'steps', resting: true });
    expect(byCoin.AVAX).toMatchObject({ mode: 'rivals', size: -4 });
    expect(byCoin.ETH).toBeUndefined();
  });

  it('one view row per share: two modes on one coin, sizes from the fills; a row whose share closed is stale', () => {
    const fills = [
      fill('BTC', 0, 'B', 0.2, NOW - 50_000, tag('packs', '11111111111111')),
      fill('BTC', 0.2, 'B', 0.1, NOW - 40_000, tag('calls', '22222222222222')),
      fill('BTC', 0.3, 'A', 0.1, NOW - 30_000), // a manual close on Hyperliquid: both shrink by a third
    ];
    const rows = [row('BTC', 'packs', NOW - 51_000), row('BTC', 'steps', NOW - 3_600_000, '44444444444444')];
    const result = reconcile({ address: A, rows, positions: [{ coin: 'BTC', size: 0.2 }], fills, now: NOW });
    // Newest first.
    expect(result.view.map((v) => [v.mode, Number(v.size?.toFixed(10))])).toEqual([['calls', 0.0666666667], ['packs', 0.1333333333]]);
    expect(result.stale.map((r) => r.mode)).toEqual(['steps']);
    expect(result.adopt).toMatchObject([{ coin: 'BTC', mode: 'calls', groupId: '22222222222222', openedAt: NOW - 40_000 }]);
  });

  it('a row reopened outside the app becomes stale and the position shows as "other"', () => {
    const result = reconcile({ address: A, rows: [row('ETH', 'calls', NOW - 600_000)], positions: [{ coin: 'ETH', size: 1 }], fills: [fill('ETH', 0, 'B', 1, NOW - 1_000)], now: NOW });
    expect(result.stale).toHaveLength(1);
    expect(result.adopt).toEqual([{ address: A, coin: 'ETH', mode: 'other', openedAt: NOW - 1_000, size: 1 }]);
    expect(result.view).toEqual([{ address: A, coin: 'ETH', mode: 'other', openedAt: NOW - 1_000, size: 1 }]);
  });
});

describe('engine · ownership: legacy whole-position target/stop (review 6 Dec, finding 5)', () => {
  const positions = [{ coin: 'BTC', size: 0.3 }];
  const own = computeShares({ address: A, positions, fills: [fill('BTC', 0, 'B', 0.3, 1, tag('calls', '22222222222222'))] });
  const legacy = [{ coin: 'BTC', cloid: null, reduceOnly: true, isTrigger: true, side: 'A' as const, isPositionTpsl: true }];

  it('a second share joining a trade with a positionTpsl order is refused in one line', () => {
    expect(legDecision('packs', open('BTC', 'up'), own, positions, { groupId: '99999999999999', openOrders: legacy })).toEqual({ ok: false, reason: 'wrong-side', message: 'Remove the old target/stop on BTC first.' });
    expect(legDecision('autopilot', open('BTC', 'up'), own, positions, { openOrders: legacy })).toMatchObject({ ok: false, message: 'Remove the old target/stop on BTC first.' });
    // Unattributed (the trade's start isn't in the fills): nobody can say it is the opener's own: refused.
    const unknown = computeShares({ address: A, positions, fills: [] });
    expect(legDecision('calls', open('BTC', 'up'), unknown, positions, { openOrders: legacy })).toMatchObject({ ok: false });
  });

  it('adding to the coin’s only share (its own old target/stop) goes; a free coin or no legacy order goes', () => {
    expect(legDecision('calls', open('BTC', 'up'), own, positions, { groupId: '22222222222222', openOrders: legacy })).toEqual({ ok: true });
    expect(legDecision('packs', open('BTC', 'up'), own, positions, { groupId: '99999999999999', openOrders: [{ ...legacy[0], isPositionTpsl: false }] })).toEqual({ ok: true });
    expect(legDecision('packs', open('ETH', 'up'), own, positions, { openOrders: [{ ...legacy[0], coin: 'ETH' }] })).toEqual({ ok: true });
  });
});
