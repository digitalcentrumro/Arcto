import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { overTradeLimit } from '../src/lib/server-key';
import { limitProblem } from '../src/server/server-key';

/**
 * Moments over the Auto key's "Most per trade" (live suite, 8 Dec 2026): a $25 moment at Easy 2× under a $25 limit was
 * scheduled without a word, then refused when it opened ("Over the $25 limit per trade."). The ticket now warns first,
 * counting the full size as the server does.
 */
describe('Moments: over the trade limit', () => {
  it('counts the full size, like the server (amount × leverage)', () => {
    expect(overTradeLimit(25 * 2, 25)).toBe(true);
    expect(overTradeLimit(25 * 2, 50)).toBe(false);
    expect(overTradeLimit(100 * 5, 250)).toBe(true);
    // The same line the server draws: limitProblem refuses exactly what overTradeLimit flags.
    for (const [size, limit] of [[50, 25], [50, 50], [50.004, 50], [250, 250], [251, 250]] as const) {
      expect(overTradeLimit(size, limit), `${size} vs ${limit}`).toBe(limitProblem({ maxTradeUsd: limit, maxDayUsd: 1000 }, 0, size) !== null);
    }
  });
  it('never warns without a known limit (Auto trading off)', () => {
    expect(overTradeLimit(500, null)).toBe(false);
    expect(overTradeLimit(500, undefined)).toBe(false);
  });
  it('the Moments ticket warns and marks the amounts over the limit', () => {
    const source = readFileSync('src/components/markets/modes/moments/index.tsx', 'utf8');
    expect(source).toMatch(/overTradeLimit\(usd \* leverage, tradeLimit\)/);
    expect(source).toMatch(/hint: overTradeLimit\(n \* leverage, tradeLimit\) \? 'Over your trade limit'/);
    expect(source).toMatch(/so it would be refused when it opens/);
  });
});
