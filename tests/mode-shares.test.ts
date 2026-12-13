import { describe, expect, it } from 'vitest';
import { makeCloid } from '../src/lib/markets/engine/tags';
import type { HlFill } from '../src/lib/markets/engine/ownership';
import type { ModePosition } from '../src/lib/markets/engine/types';
import { againstLine, markOf, modeShares, pickShare, tradeSide } from '../src/lib/markets/modes/shares';
import { buildCalls } from '../src/components/markets/modes/onair/model';
import { positionButtons } from '../src/components/markets/modes/ping/rules';

/** Phase 1 shares on the mode pages (lib/markets/modes/shares.ts): each product shows and closes only its own share. */

const USER = '0x00000000000000000000000000000000000000aa';
const T = 1_790_000_000_000;
const tag = (mode: 'calls' | 'cruise' | 'debut' | 'steps', groupId: string, nonce: string) => makeCloid({ mode, groupId, leg: 0, address: USER, nonce });
const fill = (over: Partial<HlFill> & Pick<HlFill, 'side' | 'sz' | 'startPosition' | 'time'>): HlFill => ({ coin: 'BTC', px: '100000', cloid: null, ...over });

describe('modeShares', () => {
  // Calls opens BTC Up 0.1 at 100k; Cruise adds 0.05 at 110k (same direction). Mark 120k.
  const fills = [
    fill({ side: 'B', sz: '0.1', px: '100000', startPosition: '0', time: T, cloid: tag('calls', 'aaaaaaaaaaaaaa', '00000001') }),
    fill({ side: 'B', sz: '0.05', px: '110000', startPosition: '0.1', time: T + 1_000, cloid: tag('cruise', 'bbbbbbbbbbbbbb', '00000002') }),
  ];
  const entry = (0.1 * 100_000 + 0.05 * 110_000) / 0.15;
  const position = { coin: 'BTC', size: 0.15, entryPx: entry, pnlUsd: (120_000 - entry) * 0.15, leverage: 5, liquidationPx: 80_000, marginUsd: 3_100 };

  it('from the live fills: each product its own size, entry and result; the coin’s leverage and liquidation', () => {
    const cruise = modeShares({ positions: [position], fills, address: USER }, 'cruise');
    expect(cruise).toHaveLength(1);
    expect(cruise[0]).toMatchObject({ coin: 'BTC', mode: 'cruise', groupId: 'bbbbbbbbbbbbbb', size: 0.05, entryPx: 110_000, leverage: 5, liquidationPx: 80_000 });
    expect(cruise[0].markPx).toBeCloseTo(120_000);
    expect(cruise[0].pnlUsd).toBeCloseTo(500);
    expect(cruise[0].part).toBeCloseTo(1 / 3);
    expect(cruise[0].marginUsd).toBeCloseTo(3_100 / 3);
    const calls = modeShares({ positions: [position], fills, address: USER }, 'calls');
    expect(calls[0]).toMatchObject({ size: 0.1, entryPx: 100_000 });
    expect(calls[0].pnlUsd).toBeCloseTo(2_000);
    // Another account's check bytes: the fills prove nothing; with no rows nobody holds a share.
    expect(modeShares({ positions: [position], fills, address: '0x00000000000000000000000000000000000000bb' }, 'cruise')).toEqual([]);
  });

  it('a manual close on Hyperliquid shrinks every share pro rata', () => {
    const closed = [...fills, fill({ side: 'A', sz: '0.03', startPosition: '0.15', time: T + 2_000 })];
    const cruise = modeShares({ positions: [{ ...position, size: 0.12 }], fills: closed, address: USER }, 'cruise');
    expect(cruise[0].size).toBeCloseTo(0.04);
  });

  it('without fills: the rows’ own sizes; else one holder holds the whole trade; several unknown holders → none shown', () => {
    const sized: ModePosition[] = [
      { address: USER, coin: 'BTC', mode: 'calls', groupId: 'aaaaaaaaaaaaaa', openedAt: 1, size: 0.1, entryPx: 100_000 },
      { address: USER, coin: 'BTC', mode: 'cruise', groupId: 'bbbbbbbbbbbbbb', openedAt: 2, size: 0.05, entryPx: 110_000 },
    ];
    expect(modeShares({ rows: sized, positions: [position] }, 'cruise')[0]).toMatchObject({ size: 0.05, entryPx: 110_000, openedAt: 2 });
    const alone: ModePosition[] = [{ address: USER, coin: 'BTC', mode: 'cruise', openedAt: 3 }];
    expect(modeShares({ rows: alone, positions: [position] }, 'cruise')[0]).toMatchObject({ size: 0.15, part: 1, openedAt: 3 });
    const both = sized.map(({ size: _s, entryPx: _e, ...row }) => row);
    expect(modeShares({ rows: both, positions: [position] }, 'cruise')).toEqual([]);
    // A row size on the other side of the trade (stale) is never used.
    expect(modeShares({ rows: [{ ...sized[1], size: -0.05 }, sized[0]], positions: [position] }, 'cruise')).toEqual([]);
  });

  it('pickShare: grouped modes exactly their group; the others their group or their biggest share', () => {
    const rows: ModePosition[] = [
      { address: USER, coin: 'BTC', mode: 'steps', groupId: 'aaaaaaaaaaaaaa', openedAt: 1, size: 0.1, entryPx: 100_000 },
      { address: USER, coin: 'BTC', mode: 'steps', groupId: 'bbbbbbbbbbbbbb', openedAt: 2, size: 0.05, entryPx: 110_000 },
    ];
    const list = modeShares({ rows, positions: [position] }, 'steps');
    expect(pickShare(list, 'BTC', 'steps', 'bbbbbbbbbbbbbb')?.size).toBe(0.05);
    expect(pickShare(list, 'BTC', 'steps', 'cccccccccccccc')).toBeNull();
    expect(pickShare(list, 'BTC', 'steps')?.size).toBe(0.1);
  });

  it('marks: value ÷ size, else entry + result ÷ size', () => {
    expect(markOf({ coin: 'X', size: -2, entryPx: 10, valueUsd: 24 })).toBe(12);
    expect(markOf({ coin: 'X', size: -2, entryPx: 10, pnlUsd: -4 })).toBe(12);
    expect(markOf({ coin: 'X', size: 2, entryPx: 0 })).toBeNull();
  });
});

describe('wrong side', () => {
  it('same direction is fine; the other way gets the engine’s line; flat coins with waiting opening orders too', () => {
    const positions = [{ coin: 'BTC', size: 0.1, entryPx: 100_000 }, { coin: 'xyz:GOLD', size: -1, entryPx: 4_000 }];
    expect(againstLine([{ coin: 'BTC', side: 'up' }], positions)).toBeNull();
    expect(againstLine([{ coin: 'BTC', side: 'down' }], positions)).toBe('You’re Up on BTC. Pick Up, or close it first.');
    expect(againstLine([{ coin: 'xyz:GOLD', side: 'up' }], positions)).toBe('You’re Down on GOLD. Pick Down, or close it first.');
    expect(againstLine([{ coin: 'ETH', side: 'down' }], positions, [{ coin: 'ETH', side: 'B', reduceOnly: false }])).toBe('You’re Up on ETH. Pick Up, or close it first.');
    expect(againstLine([{ coin: 'ETH', side: 'down' }], positions, [{ coin: 'ETH', side: 'up', reduceOnly: true }])).toBeNull();
    expect(tradeSide(positions, 'xyz:GOLD')).toBe('down');
    expect(tradeSide(positions, 'ETH')).toBeNull();
  });
});

describe('On air: one call per share', () => {
  it('rows with share sizes show each product’s own result; unsized rows on a shared coin show the trade once', () => {
    const held = [{ coin: 'BTC', size: 0.15, entryPx: 103_333.33, leverage: 5, unrealizedPnl: 2_500 }];
    const sized = buildCalls([
      { coin: 'BTC', mode: 'calls', openedAt: 1, size: 0.1, entryPx: 100_000 },
      { coin: 'BTC', mode: 'cruise', openedAt: 2, size: 0.05, entryPx: 110_000 },
    ], held, new Map([['BTC', 120_000]]));
    expect(sized.map((c) => [c.mode, Math.round(c.pnlUsd)])).toEqual([['cruise', 500], ['calls', 2_000]]);
    expect(sized[0].pct).toBeCloseTo((500 / ((0.05 * 110_000) / 5)) * 100);
    const unsized = buildCalls([{ coin: 'BTC', mode: 'calls', openedAt: 1 }, { coin: 'BTC', mode: 'cruise', openedAt: 2 }], held, null);
    expect(unsized).toHaveLength(1);
    expect(unsized[0]).toMatchObject({ mode: null, pnlUsd: 2_500, openedAt: 2 });
  });
});

describe('Ping: buttons when several products share a coin', () => {
  it('one product → its page; several → Positions; elsewhere → Calls', () => {
    expect(positionButtons('ETH', ['steps']).buttons).toEqual([{ label: 'Open Trade', href: '/trade?mode=prices&market=ETH' }]);
    expect(positionButtons('ETH', ['steps', 'calls', 'other'])).toEqual({ url: '/positions', buttons: [{ label: 'Open Positions', href: '/positions' }] });
    expect(positionButtons('ETH', ['steps', 'steps']).buttons[0].label).toBe('Open Trade');
    expect(positionButtons('ETH', ['other']).buttons[0].label).toBe('Open Trade');
  });
});
