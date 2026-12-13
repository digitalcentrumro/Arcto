import { describe, expect, it } from 'vitest';
import { computeShares, fillOpens, orderFills, ownShare, shareOf, sharesOf, sharesSide, type Share } from '../src/lib/markets/engine/shares';
import { makeCloid } from '../src/lib/markets/engine/tags';
import type { HlFill } from '../src/lib/markets/engine/ownership';
import type { ModePosition } from '../src/lib/markets/engine/types';

/** Phase 1 · shares from fills (docs/phase1-shares-design.md decision 3). Pure. */

const A = '0x00000000000000000000000000000000000000aa';
const B = '0x00000000000000000000000000000000000000bb';
const G1 = '11111111111111';
const G2 = '22222222222222';
const tag = (mode: Parameters<typeof makeCloid>[0]['mode'], groupId: string, address = A) => makeCloid({ mode, groupId, leg: 0, address });
let tid = 0;
const fill = (start: number, side: 'B' | 'A', sz: number, time: number, cloid: string | null = null, px?: number, coin = 'BTC'): HlFill => ({ coin, startPosition: String(start), side, sz: String(sz), time, cloid, tid: ++tid, ...(px != null ? { px: String(px) } : {}) });
const sharesFor = (size: number, fills: HlFill[], entryPx?: number, rows?: ModePosition[]) => computeShares({ address: A, positions: [{ coin: 'BTC', size, ...(entryPx ? { entryPx } : {}) }], fills, ...(rows ? { rows } : {}) }).get('BTC') ?? [];
const brief = (shares: readonly Share[]) => shares.map((s) => [s.mode, s.groupId, Number(s.size.toFixed(10))]);
const sum = (shares: readonly Share[]) => shares.reduce((total, s) => total + s.size, 0);

describe('engine · shares from fills', () => {
  it('one tagged open is one share, with its entry and times', () => {
    const shares = sharesFor(0.002, [fill(0, 'B', 0.002, 100, tag('calls', G1), 100_000)]);
    expect(shares).toEqual([{ coin: 'BTC', mode: 'calls', groupId: G1, size: 0.002, entryPx: 100_000, openedAt: 100, lastFillAt: 100 }]);
  });

  it('two modes on one coin, same side: each grows its own share with its own weighted entry', () => {
    const shares = sharesFor(0.005, [
      fill(0, 'B', 0.002, 100, tag('calls', G1), 100_000),
      fill(0.002, 'B', 0.001, 200, tag('packs', G2), 101_000),
      fill(0.003, 'B', 0.002, 300, tag('calls', G1), 103_000),
    ]);
    expect(brief(shares)).toEqual([['calls', G1, 0.005 - 0.001], ['packs', G2, 0.001]]);
    expect(shares[0].entryPx).toBeCloseTo((0.002 * 100_000 + 0.002 * 103_000) / 0.004, 6);
    expect(shares[0]).toMatchObject({ openedAt: 100, lastFillAt: 300 });
    expect(shares[1]).toMatchObject({ entryPx: 101_000, openedAt: 200, lastFillAt: 200 });
  });

  it('shorts are negative; the trade side comes from the opening fill', () => {
    const shares = sharesFor(-3, [fill(0, 'A', 2, 1, tag('rivals', G1), 150), fill(-2, 'A', 1, 2, tag('steps', G2), 149)]);
    expect(brief(shares)).toEqual([['rivals', G1, -2], ['steps', G2, -1]]);
    expect(sharesSide(shares, 'BTC')).toBe('down');
  });

  it('a tagged partial close shrinks only that share; the other share and its entry stay', () => {
    const shares = sharesFor(0.003, [
      fill(0, 'B', 0.002, 1, tag('calls', G1), 100_000),
      fill(0.002, 'B', 0.002, 2, tag('packs', G2), 102_000),
      fill(0.004, 'A', 0.001, 3, tag('packs', G2), 104_000),
    ]);
    expect(brief(shares)).toEqual([['calls', G1, 0.002], ['packs', G2, 0.001]]);
    expect(shares[1].entryPx).toBe(102_000);
    expect(shares[0].lastFillAt).toBe(1);
  });

  it('a tagged close bigger than its share takes the overflow from the others, pro rata', () => {
    const shares = sharesFor(1, [
      fill(0, 'B', 2, 1, tag('calls', G1)),
      fill(2, 'B', 1, 2, tag('packs', G2)),
      fill(3, 'B', 1, 3), // "other"
      fill(4, 'A', 3, 4, tag('packs', G2)), // packs had 1: 2 more come off calls (2) and other (1) pro rata
    ]);
    expect(shares.map((share) => share.mode)).toEqual(['calls', 'other']);
    expect(shares[0].size).toBeCloseTo(2 / 3, 9);
    expect(shares[1].size).toBeCloseTo(1 / 3, 9);
    expect(sum(shares)).toBe(1);
  });

  it('a manual close on Hyperliquid (untagged) shrinks every share pro rata', () => {
    const shares = sharesFor(2, [
      fill(0, 'B', 3, 1, tag('calls', G1)),
      fill(3, 'B', 1, 2, tag('packs', G2)),
      fill(4, 'A', 2, 3, `0x${'12'.repeat(16)}`), // another app's cloid: untagged
    ]);
    expect(brief(shares)).toEqual([['calls', G1, 1.5], ['packs', G2, 0.5]]);
  });

  it('a liquidation: partial shrinks all pro rata; a full one leaves the coin with no position and no shares', () => {
    const fills = [fill(0, 'B', 3, 1, tag('calls', G1)), fill(3, 'B', 1, 2, tag('packs', G2)), fill(4, 'A', 1, 3)];
    expect(brief(sharesFor(3, fills))).toEqual([['calls', G1, 2.25], ['packs', G2, 0.75]]);
    const gone = computeShares({ address: A, positions: [{ coin: 'ETH', size: 1 }], fills: [...fills, fill(3, 'A', 3, 4)] });
    expect(gone.has('BTC')).toBe(false);
    expect(computeShares({ address: A, positions: [{ coin: 'BTC', size: 0 }], fills }).size).toBe(0);
  });

  it('an untagged add is the "other" share; another account’s cloid counts as untagged', () => {
    const shares = sharesFor(3, [fill(0, 'B', 1, 1, tag('calls', G1)), fill(1, 'B', 1, 2), fill(2, 'B', 1, 3, tag('packs', G2, B))]);
    expect(brief(shares)).toEqual([['calls', G1, 1], ['other', null, 2]]);
  });

  it('only the current trade counts: fills before a close to 0, or before a flip, are ignored', () => {
    const closed = [fill(0, 'B', 1, 1, tag('packs', G2)), fill(1, 'A', 1, 2, tag('packs', G2)), fill(0, 'B', 2, 3, tag('calls', G1), 99)];
    expect(brief(sharesFor(2, closed))).toEqual([['calls', G1, 2]]);
    // A flip: the Calls long is sold through 0 by an untagged order; only what is past 0 is the new (short) trade.
    const flipped = [fill(0, 'B', 1, 1, tag('calls', G1)), fill(1, 'A', 3, 2, null, 50)];
    const shares = sharesFor(-2, flipped);
    expect(brief(shares)).toEqual([['other', null, -2]]);
    expect(shares[0]).toMatchObject({ openedAt: 2, entryPx: 50 });
    // A tagged flip opens that mode's share with the remainder.
    expect(brief(sharesFor(-0.5, [fill(0, 'B', 1, 1), fill(1, 'A', 1.5, 2, tag('rivals', G2))]))).toEqual([['rivals', G2, -0.5]]);
    expect(fillOpens(fill(1, 'A', 1.5, 2))).toBe(true);
    expect(fillOpens(fill(1, 'A', 0.5, 2))).toBe(false);
  });

  it('a share that closed and grows again starts over (new opening time and entry)', () => {
    const shares = sharesFor(2, [
      fill(0, 'B', 1, 1, tag('calls', G1), 100),
      fill(1, 'B', 1, 2, tag('packs', G2), 100),
      fill(2, 'A', 1, 3, tag('packs', G2), 110),
      fill(1, 'B', 1, 4, tag('packs', G2), 120),
    ]);
    expect(brief(shares)).toEqual([['calls', G1, 1], ['packs', G2, 1]]);
    expect(shares[1]).toMatchObject({ openedAt: 4, entryPx: 120 });
  });

  it('missed fills: shares are scaled so their sum is the Hyperliquid position, exactly', () => {
    const fills = [fill(0, 'B', 0.001, 1, tag('calls', G1)), fill(0.001, 'B', 0.002, 2, tag('packs', G2))];
    const up = sharesFor(0.006, fills);
    expect(brief(up)).toEqual([['calls', G1, 0.002], ['packs', G2, 0.004]]);
    const down = sharesFor(0.0007, fills);
    expect(sum(down)).toBe(0.0007);
    expect(down[0].size).toBeCloseTo(0.0007 / 3, 9);
    // Thirds never add up in floating point: the largest share takes the remainder (equal up to float order).
    const thirds = sharesFor(0.1, [fill(0, 'B', 1, 1, tag('calls', G1)), fill(1, 'B', 1, 2, tag('packs', G2)), fill(2, 'B', 1, 3)]);
    expect(Math.abs(sum(thirds) - 0.1)).toBeLessThan(1e-15);
  });

  it('a walk that ends on the other side or at 0 doesn’t explain the position: the whole of it is "other"', () => {
    const shares = sharesFor(1, [fill(0, 'A', 1, 1, tag('calls', G1))]);
    expect(shares).toEqual([{ coin: 'BTC', mode: 'other', groupId: null, size: 1, entryPx: 0, openedAt: 1, lastFillAt: 1, unattributed: true }]);
  });

  it('no opening fill in the read: the whole position is "other" (unattributed), unless ONE confirmed row says whose it is', () => {
    const partial = [fill(2, 'A', 1, 5, tag('calls', G1))];
    expect(sharesFor(1, partial, 3_000)).toEqual([{ coin: 'BTC', mode: 'other', groupId: null, size: 1, entryPx: 3_000, openedAt: 0, lastFillAt: 0, unattributed: true }]);
    const row = (mode: ModePosition['mode'], groupId?: string, source?: ModePosition['source']): ModePosition => ({ address: A, coin: 'BTC', mode, openedAt: 7, ...(groupId ? { groupId } : {}), ...(source ? { source } : {}) });
    expect(sharesFor(1, [], 3_000, [row('cruise', 'some group name')])).toEqual([{ coin: 'BTC', mode: 'cruise', groupId: makeCloid({ mode: 'cruise', groupId: 'some group name', leg: 0, address: A }).slice(6, 20), size: 1, entryPx: 3_000, openedAt: 7, lastFillAt: 0 }]);
    // Two shares, or only a claim (never confirmed): nobody can be proven.
    expect(sharesFor(1, [], 3_000, [row('cruise', G1), row('packs', G2)])[0]).toMatchObject({ mode: 'other', unattributed: true });
    expect(sharesFor(1, [], 3_000, [row('cruise', G1, 'claim')])[0]).toMatchObject({ mode: 'other', unattributed: true });
    // Rows never override a trade the fills explain.
    expect(brief(sharesFor(1, [fill(0, 'B', 1, 1)], 3_000, [row('cruise', G1)]))).toEqual([['other', null, 1]]);
  });

  it('fills at the same millisecond keep Hyperliquid’s order; other coins are ignored', () => {
    const shares = sharesFor(1, [
      fill(0, 'B', 1, 10, tag('calls', G1)),
      fill(1, 'B', 1, 10, tag('packs', G2)),
      fill(2, 'A', 1, 10, tag('packs', G2)),
      fill(0, 'B', 5, 10, tag('packs', G2), 1, 'ETH'),
    ]);
    expect(brief(shares)).toEqual([['calls', G1, 1]]);
  });
});

describe('engine · share lookups', () => {
  const all = computeShares({ address: A, positions: [{ coin: 'BTC', size: 3 }, { coin: 'ETH', size: -1 }], fills: [
    fill(0, 'B', 1, 1, tag('calls', G1)), fill(1, 'B', 2, 2, tag('calls', G2)), fill(0, 'A', 1, 3, tag('packs', G1), undefined, 'ETH'),
  ] });

  it('shareOf: exact (mode, group), or the mode’s largest share without a group', () => {
    expect(shareOf(all, 'BTC', 'calls', G1)?.size).toBe(1);
    expect(shareOf(all, 'BTC', 'calls', `0x${G1}`)?.size).toBe(1);
    expect(shareOf(all, 'BTC', 'calls')?.groupId).toBe(G2);
    expect(shareOf(all, 'BTC', 'packs', G1)).toBeNull();
    expect(shareOf([...all.values()].flat(), 'ETH', 'packs', G1)?.size).toBe(-1);
    expect(sharesOf(all, 'SOL')).toEqual([]);
  });

  it('ownShare: grouped modes exactly; the others their exact share, else their largest on the coin', () => {
    expect(ownShare(all, 'ETH', 'packs', G2)).toBeNull();
    expect(ownShare(all, 'ETH', 'packs', G1)?.size).toBe(-1);
    expect(ownShare(all, 'BTC', 'calls', 'aaaaaaaaaaaaaa')?.groupId).toBe(G2);
    expect(ownShare(all, 'BTC', 'calls', G1)?.groupId).toBe(G1);
  });

  it('sharesSide: the trade’s direction, or null with no shares', () => {
    expect([sharesSide(all, 'BTC'), sharesSide(all, 'ETH'), sharesSide(all, 'SOL')]).toEqual(['up', 'down', null]);
  });
});

describe('engine · shares · fill order (same millisecond)', () => {
  // Review finding 2: the live feed keeps fills newest first with same-ms ties by tid DESC. One market open filling
  // three resting orders in one millisecond, then another product's add: the shares must not depend on the input order.
  const chrono = (): HlFill[] => [
    { coin: 'BTC', cloid: tag('calls', G1), startPosition: '0', side: 'B', sz: '0.1', time: 1000, px: '100', tid: 1 },
    { coin: 'BTC', cloid: tag('calls', G1), startPosition: '0.1', side: 'B', sz: '0.1', time: 1000, px: '100', tid: 2 },
    { coin: 'BTC', cloid: tag('calls', G1), startPosition: '0.2', side: 'B', sz: '0.1', time: 1000, px: '100', tid: 3 },
    { coin: 'BTC', cloid: tag('moments', G2), startPosition: '0.3', side: 'B', sz: '1', time: 2000, px: '100', tid: 4 },
  ];
  const expected = [['calls', G1, 0.3], ['moments', G2, 1]];

  it('oldest first and newest first (ties by tid desc) give the same shares', () => {
    expect(brief(sharesFor(1.3, chrono(), 100))).toEqual(expected);
    expect(brief(sharesFor(1.3, [...chrono()].reverse(), 100))).toEqual(expected);
  });

  it('any shuffle of one millisecond gives the same shares (startPosition chain decides)', () => {
    const f = chrono();
    for (const order of [[2, 0, 3, 1], [1, 2, 0, 3], [3, 1, 2, 0]]) expect(brief(sharesFor(1.3, order.map((i) => f[i]), 100))).toEqual(expected);
  });

  it('a same-millisecond chain whose trade ids run against it still walks by startPosition', () => {
    // A close (sell) and a reopen in one millisecond: tids say reopen first, the chain says close first.
    const fills: HlFill[] = [
      { coin: 'BTC', cloid: tag('calls', G1), startPosition: '0', side: 'B', sz: '1', time: 1, px: '100', tid: 10 },
      { coin: 'BTC', cloid: tag('calls', G1), startPosition: '1', side: 'A', sz: '1', time: 5, px: '100', tid: 30 },
      { coin: 'BTC', cloid: tag('packs', G2), startPosition: '0', side: 'B', sz: '2', time: 5, px: '100', tid: 20 },
    ];
    expect(brief(sharesFor(2, fills, 100))).toEqual([['packs', G2, 2]]);
    expect(brief(sharesFor(2, [...fills].reverse(), 100))).toEqual([['packs', G2, 2]]);
  });

  it('orderFills keeps every fill and sorts by time first', () => {
    const f = chrono();
    const sorted = orderFills([f[3], f[2], f[0], f[1]]);
    expect(sorted.map((x) => x.tid)).toEqual([1, 2, 3, 4]);
  });
});
