import { describe, expect, it } from 'vitest';
import {
  cardFor, cardSummary, cardWords, closedCalls, heldText, isCallId, isClipId, leverageFor, marketName, paceText,
  type ClipFill, type ClipFunding, type LeverageSpan,
} from '../src/components/markets/modes/clips/model';

const T0 = Date.UTC(2026, 11, 1, 10);
const H = 3_600_000;
let tid = 1;
const fill = (over: Partial<ClipFill>): ClipFill => ({
  tid: tid++, oid: 100, coin: 'BTC', time: T0, buy: true, px: 100_000, sz: 0.01, feeUsd: 0.5, closedPnl: 0, startPosition: 0, liquidation: false, mode: null, ...over,
});

describe('closed calls from archived fills', () => {
  it('turns open → close into one call: net of fees and funding, newest first, losses included', () => {
    const fills = [
      fill({ oid: 1, time: T0, buy: true, px: 100_000, sz: 0.01, startPosition: 0, mode: 'rivals' }),
      fill({ oid: 2, time: T0 + 2 * H, buy: false, px: 102_000, sz: 0.01, startPosition: 0.01, closedPnl: 20 }),
      fill({ oid: 3, coin: 'ETH', time: T0 + 3 * H, buy: false, px: 4000, sz: 1, startPosition: 0 }),
      fill({ oid: 4, coin: 'ETH', time: T0 + 4 * H, buy: true, px: 4100, sz: 1, startPosition: -1, closedPnl: -100 }),
    ];
    const funding: ClipFunding[] = [
      { coin: 'BTC', time: T0 + H, usdc: -0.25 },
      { coin: 'BTC', time: T0 + 5 * H, usdc: -9 }, // after the call: not counted
      { coin: 'ETH', time: T0 + 4 * H, usdc: 0.5 },
    ];
    const calls = closedCalls(fills, funding);
    expect(calls.map((c) => c.market)).toEqual(['ETH', 'BTC']);
    const [eth, btc] = calls;
    expect(btc.side).toBe('up');
    expect(btc.mode).toBe('rivals');
    expect(btc.pnlUsd).toBeCloseTo(20 - 1 - 0.25, 6);
    expect(btc.heldMs).toBe(2 * H);
    expect(btc.movePct).toBeCloseTo(2, 6);
    expect(btc.leverage).toBeNull();
    expect(btc.returnPct).toBeNull();
    expect(eth.side).toBe('down');
    expect(eth.mode).toBeNull();
    expect(eth.pnlUsd).toBeCloseTo(-100 - 1 + 0.5, 6);
    expect(eth.movePct).toBeCloseTo(-2.5, 6);
    expect(eth.id).toBe(String(fills[3].tid));
  });

  it('uses the leverage seen while open for the return; Cruise is always 1×', () => {
    const fills = [
      fill({ oid: 10, time: T0, buy: true, px: 100, sz: 10, startPosition: 0, feeUsd: 0 }),
      fill({ oid: 11, time: T0 + H, buy: false, px: 110, sz: 10, startPosition: 10, closedPnl: 100, feeUsd: 0 }),
      fill({ oid: 12, coin: 'xyz:GOLD', time: T0, buy: true, px: 2000, sz: 1, startPosition: 0, mode: 'cruise', feeUsd: 0 }),
      fill({ oid: 13, coin: 'xyz:GOLD', time: T0 + H, buy: false, px: 2100, sz: 1, startPosition: 1, closedPnl: 100, feeUsd: 0 }),
    ];
    const spans: LeverageSpan[] = [{ coin: 'BTC', leverage: 5, firstSeen: T0 + 10_000, lastSeen: T0 + 20 * 60_000 }];
    const calls = closedCalls(fills, [], spans);
    const btc = calls.find((c) => c.coin === 'BTC')!;
    expect(btc.leverage).toBe(5);
    expect(btc.putInUsd).toBeCloseTo(200, 6);
    expect(btc.returnPct).toBeCloseTo(50, 6);
    const gold = calls.find((c) => c.coin === 'xyz:GOLD')!;
    expect(gold.market).toBe('GOLD');
    expect(gold.leverage).toBe(1);
    expect(gold.returnPct).toBeCloseTo(5, 6);
  });

  it('splits a flip into a closed call and a new one; leaves out open, spot and calls opened before the archive', () => {
    const fills = [
      // Opened before the oldest archived fill (start position not 0): unknown start → no card.
      fill({ coin: 'SOL', time: T0, buy: false, px: 200, sz: 5, startPosition: 5, closedPnl: 10 }),
      // Flip: long 1 → short 1 in one fill.
      fill({ coin: 'ETH', time: T0, buy: true, px: 4000, sz: 1, startPosition: 0 }),
      fill({ coin: 'ETH', time: T0 + H, buy: false, px: 4200, sz: 2, startPosition: 1, closedPnl: 200, feeUsd: 2 }),
      // Spot.
      fill({ coin: '@107', time: T0, buy: true, px: 1, sz: 10, startPosition: 0 }),
      fill({ coin: '@107', time: T0 + H, buy: false, px: 2, sz: 10, startPosition: 10 }),
    ];
    const calls = closedCalls(fills);
    expect(calls).toHaveLength(1);
    expect(calls[0].coin).toBe('ETH');
    expect(calls[0].side).toBe('up');
    // Half the flip's fee belongs to the closing part.
    expect(calls[0].pnlUsd).toBeCloseTo(200 - 0.5 - 1, 6);
  });

  it('marks liquidations', () => {
    const fills = [
      fill({ coin: 'DOGE', time: T0, buy: true, px: 0.4, sz: 1000, startPosition: 0 }),
      fill({ coin: 'DOGE', time: T0 + H, buy: false, px: 0.3, sz: 1000, startPosition: 1000, closedPnl: -100, liquidation: true }),
    ];
    expect(closedCalls(fills)[0].liquidated).toBe(true);
  });

  it('picks the overlapping span seen last', () => {
    const spans: LeverageSpan[] = [
      { coin: 'BTC', leverage: 2, firstSeen: 0, lastSeen: 50 },
      { coin: 'BTC', leverage: 10, firstSeen: 60, lastSeen: 90 },
      { coin: 'ETH', leverage: 3, firstSeen: 60, lastSeen: 90 },
      { coin: 'BTC', leverage: 20, firstSeen: 200, lastSeen: 300 },
    ];
    expect(leverageFor(spans, 'BTC', 40, 100)).toBe(10);
    expect(leverageFor(spans, 'BTC', 100, 150)).toBeNull();
  });
});

describe('card words', () => {
  const call = closedCalls([
    fill({ coin: 'BTC', time: T0, buy: true, px: 100, sz: 10, startPosition: 0, feeUsd: 0 }),
    fill({ coin: 'BTC', time: T0 + 3 * H + 12 * 60_000, buy: false, px: 105, sz: 10, startPosition: 10, closedPnl: 50, feeUsd: 0 }),
  ], [], [{ coin: 'BTC', leverage: 5, firstSeen: T0, lastSeen: T0 + H }])[0];

  it('shows dollars only when the owner allows', () => {
    const shown = cardFor(call, { id: 'x', network: 'mainnet', theme: 'night', showUsd: true });
    const hidden = cardFor(call, { id: 'x', network: 'mainnet', theme: 'day', showUsd: false });
    expect(shown.pnlUsd).toBe(50);
    expect(hidden.pnlUsd).toBeNull();
    expect(cardWords(shown)).toEqual({ big: '+$50.00', second: '+25.0%', pctLabel: 'return' });
    expect(cardWords(hidden)).toEqual({ big: '+25.0%', second: null, pctLabel: 'return' });
    expect(cardSummary(hidden)).toBe('BTC Up · +25.0% return');
    expect(cardSummary(hidden)).not.toMatch(/\$/);
    expect(cardSummary(shown)).toBe('BTC Up · +$50.00 · +25.0% return');
  });

  it('formats held time, pace, names and ids', () => {
    expect(heldText(45_000)).toBe('45s');
    expect(heldText(12 * 60_000)).toBe('12m');
    expect(heldText(3 * H + 12 * 60_000)).toBe('3h 12m');
    expect(heldText(2 * 24 * H + 4 * H)).toBe('2d 4h');
    expect(paceText(5)).toBe('5×');
    expect(paceText(2.5)).toBe('2.5×');
    expect(marketName('xyz:TSLA')).toBe('TSLA');
    expect(isClipId('AbCdEfGhIjKlMnOpQrSt_-')).toBe(true);
    expect(isClipId('short')).toBe(false);
    expect(isClipId('AbCdEfGhIjKlMnOpQrSt/=')).toBe(false);
    expect(isCallId('123456789')).toBe(true);
    expect(isCallId('12a')).toBe(false);
  });
});
