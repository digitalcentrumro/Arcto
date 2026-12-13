import { describe, expect, it } from 'vitest';
import { planTriggerSweep, kindOfOrder, type SweepOrder } from '../src/lib/markets/engine/trigger-sweep';
import { computeShares, type Share } from '../src/lib/markets/engine/shares';
import { makeCloid } from '../src/lib/markets/engine/tags';
import type { HlFill } from '../src/lib/markets/engine/ownership';

/** Review 6 Dec, finding 1: leftover triggers of one share must never act on another share. Pure planner. */

const ME = '0x00000000000000000000000000000000000000aa';
const OTHER = '0x00000000000000000000000000000000000000bb';
const GA = 'aaaaaaaaaaaaaa';
const GB = 'bbbbbbbbbbbbbb';
const NOW = 1_000_000;
const OLD = NOW - 60_000;
const tag = (mode: 'calls' | 'packs' | 'autopilot' | 'steps', groupId: string, leg = 1, address = ME) => makeCloid({ mode, groupId, leg, address, nonce: '00000001' });
const share = (mode: Share['mode'], groupId: string | null, size: number, extra: Partial<Share> = {}): Share => ({ coin: 'BTC', mode, groupId, size, entryPx: 100, openedAt: 1, lastFillAt: 1, ...extra });
const trig = (oid: number, cloid: string | null, kind: 'tp' | 'sl', sz: number, extra: Partial<SweepOrder> = {}): SweepOrder => ({
  coin: 'BTC', oid, cloid, side: 'A', sz: String(sz), limitPx: kind === 'tp' ? '99' : '81', triggerPx: kind === 'tp' ? '110' : '90',
  isTrigger: true, reduceOnly: true, orderType: kind === 'tp' ? 'Take Profit Market' : 'Stop Market', tif: null, timestamp: OLD, ...extra,
});
const plan = (held: number, shares: Share[] | null, orders: SweepOrder[], extra: Partial<Parameters<typeof planTriggerSweep>[0]> = {}) => planTriggerSweep({
  address: ME, held: new Map(held ? [['BTC', held]] : []), shares: new Map(shares ? [['BTC', shares]] : []), orders, szDecimals: () => 3, now: NOW, ...extra,
});

describe('trigger sweep · planner', () => {
  it('A’s target fired: A’s stop (its share gone) is cancelled; B’s triggers stay', () => {
    const actions = plan(1, [share('calls', GB, 1)], [trig(1, tag('packs', GA, 2), 'sl', 0.5), trig(2, tag('calls', GB, 1), 'tp', 1), trig(3, tag('calls', GB, 2), 'sl', 1)]);
    expect(actions).toEqual([{ type: 'cancel', coin: 'BTC', oid: 1, kind: 'sl', reason: 'share-gone', mode: 'packs', groupId: GA, leg: 2 }]);
  });

  it('a pro-rata shrink (manual close on Hyperliquid, partial liquidation): every trigger is re-placed at its share size', () => {
    // Shares were 0.6 + 0.4; a 50% liquidation left 0.3 + 0.2.
    const actions = plan(0.5, [share('calls', GA, 0.3), share('packs', GB, 0.2)], [
      trig(1, tag('calls', GA, 1), 'tp', 0.6), trig(2, tag('calls', GA, 2), 'sl', 0.6), trig(3, tag('packs', GB, 64), 'sl', 0.4),
    ]);
    expect(actions.map((a) => [a.type, a.oid, a.type === 'resize' ? a.size : null])).toEqual([['resize', 1, 0.3], ['resize', 2, 0.3], ['resize', 3, 0.2]]);
    expect(actions[0]).toMatchObject({ mode: 'calls', groupId: GA, leg: 1, isBuy: false, limitPx: '99', trigger: { triggerPx: '110', isMarket: true, tpsl: 'tp' }, from: 0.6 });
  });

  it('within one size step is fine (rounding); never grows an order', () => {
    expect(plan(1, [share('calls', GA, 1)], [trig(1, tag('calls', GA), 'tp', 1.001), trig(2, tag('calls', GA, 2), 'sl', 0.4)])).toEqual([]);
  });

  it('duplicates of one kind (two stops for one share) are shared out pro rata, rounded down', () => {
    const actions = plan(1, [share('calls', GA, 1)], [trig(1, tag('calls', GA), 'sl', 1), trig(2, tag('calls', GA, 2), 'sl', 1)]);
    expect(actions.map((a) => (a.type === 'resize' ? [a.oid, a.size] : [a.oid, a.type]))).toEqual([[1, 0.5], [2, 0.5]]);
  });

  it('a part under one step is cancelled; a dust share counts as gone', () => {
    expect(plan(1, [share('calls', GA, 0.0004), share('packs', GB, 0.9996)], [trig(1, tag('calls', GA), 'sl', 0.5)])[0]).toMatchObject({ type: 'cancel', reason: 'share-gone' });
  });

  it('a flat coin: our leftovers go, unless their group still has an opening order resting (a ladder)', () => {
    const entry: SweepOrder = { coin: 'BTC', oid: 9, cloid: tag('steps', GB, 0), side: 'B', sz: '0.1', limitPx: '95', reduceOnly: false, isTrigger: false, orderType: 'Limit', timestamp: OLD };
    const actions = plan(0, null, [trig(1, tag('calls', GA), 'sl', 1), trig(2, tag('steps', GB, 3), 'sl', 0.1), entry]);
    expect(actions.map((a) => [a.type, a.oid])).toEqual([['cancel', 1]]);
  });

  it('never touches untagged, foreign-account or legacy whole-position orders', () => {
    const orders = [trig(1, null, 'sl', 5), trig(2, tag('calls', GA, 1, OTHER), 'sl', 5), trig(3, null, 'tp', 0, { isPositionTpsl: true })];
    expect(plan(1, [share('calls', GA, 1)], orders)).toEqual([]);
    expect(plan(0, null, orders)).toEqual([]);
  });

  it('waits while anything on the coin is fresh, and skips coins whose shares aren’t known', () => {
    const orders = [trig(1, tag('calls', GA), 'sl', 2)];
    expect(plan(1, [share('calls', GA, 1)], [{ ...orders[0], timestamp: NOW - 5_000 }])).toEqual([]);
    expect(plan(1, [share('calls', GA, 1)], orders, { lastFillAt: new Map([['BTC', NOW - 1_000]]) })).toEqual([]);
    expect(plan(1, [share('other', null, 1, { unattributed: true })], orders)).toEqual([]);
    expect(plan(1, null, orders)).toEqual([]);
    expect(plan(1, [share('calls', GA, 1)], orders, { szDecimals: () => undefined })).toEqual([]);
    expect(plan(1, [share('calls', GA, 1)], orders)).toHaveLength(1);
  });

  it('an order closing the wrong way for its share (left from an earlier trade) is cancelled', () => {
    expect(plan(-1, [share('calls', GA, -1)], [trig(1, tag('calls', GA), 'sl', 1)])[0]).toMatchObject({ type: 'cancel', reason: 'wrong-side' });
  });

  it('a resting reduce-only limit close is resized as a limit (its tif kept)', () => {
    const close: SweepOrder = { coin: 'BTC', oid: 5, cloid: tag('steps', GA, 7), side: 'A', sz: '0.8', limitPx: '120', reduceOnly: true, isTrigger: false, orderType: 'Limit', tif: 'Alo', timestamp: OLD };
    expect(plan(0.4, [share('steps', GA, 0.4)], [close])[0]).toMatchObject({ type: 'resize', size: 0.4, trigger: null, tif: 'Alo', kind: 'close', leg: 7 });
    expect(kindOfOrder({ isTrigger: true, orderType: 'Stop Limit' })).toBe('sl');
    expect(kindOfOrder({ isTrigger: true, orderType: 'Twap Slice' })).toBeNull();
  });

  it('end to end with computeShares: A’s TP filled → its stop goes, B’s stay at B’s size', () => {
    const fills: HlFill[] = [
      { coin: 'BTC', cloid: tag('packs', GA, 0), startPosition: '0', side: 'B', sz: '0.5', time: 1, px: '100', tid: 1 },
      { coin: 'BTC', cloid: tag('calls', GB, 0), startPosition: '0.5', side: 'B', sz: '1', time: 2, px: '100', tid: 2 },
      // A's target fired (tagged with A's group).
      { coin: 'BTC', cloid: tag('packs', GA, 64), startPosition: '1.5', side: 'A', sz: '0.5', time: 3, px: '110', tid: 3 },
    ];
    const shares = computeShares({ address: ME, positions: [{ coin: 'BTC', size: 1 }], fills });
    const actions = planTriggerSweep({
      address: ME, held: new Map([['BTC', 1]]), shares, szDecimals: () => 3, now: NOW,
      orders: [trig(1, tag('packs', GA, 128), 'sl', 0.5), trig(2, tag('calls', GB, 1), 'tp', 1), trig(3, tag('calls', GB, 2), 'sl', 1)],
    });
    expect(actions.map((a) => [a.type, a.oid])).toEqual([['cancel', 1]]);
  });
});
