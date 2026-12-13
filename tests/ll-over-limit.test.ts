import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { rescueOverLimit } from '../src/components/markets/modes/lifeline';
import { TRADE_LIMITS } from '../src/lib/server-key';

/**
 * Catalog case ll-over-limit (Automate › Lifeline): a rescue amount above Auto trading's per-trade limit ("Most per
 * trade") would always be refused by the server, so the ticket warns. The rule is rescueOverLimit; the ticket reads the
 * limit from the Auto trading key's status.
 */
const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');

describe('Lifeline: rescue above the Auto trading per-trade limit', () => {
  it('warns only when the rescue is above the limit', () => {
    expect(rescueOverLimit(50, 25)).toBe(true);
    expect(rescueOverLimit(100, 50)).toBe(true);
    expect(rescueOverLimit(25, 25)).toBe(false);
    expect(rescueOverLimit(10, 25)).toBe(false);
  });

  it('no limit known (Auto trading off, or not read yet): no warning', () => {
    expect(rescueOverLimit(100, null)).toBe(false);
    expect(rescueOverLimit(100, Number.NaN)).toBe(false);
  });

  it('every per-trade limit Auto trading offers has a rescue above it that warns ($100 over $25 and $50)', () => {
    expect(TRADE_LIMITS.map((limit) => rescueOverLimit(100, limit))).toEqual(TRADE_LIMITS.map((limit) => 100 > limit));
  });

  it('the ticket reads the limit from the active Auto key and shows the warning (and marks the amounts over it)', () => {
    const lifeline = read('src/components/markets/modes/lifeline/index.tsx');
    expect(lifeline).toMatch(/const tradeLimit = keyStatus\.data\?\.active \? keyStatus\.data\.limits\.maxTradeUsd : null;/);
    expect(lifeline).toMatch(/const overLimit = Boolean\(address\) && rescueOverLimit\(r\.addUsd, tradeLimit\);/);
    expect(lifeline).toMatch(/\{overLimit && \(/);
    expect(lifeline).toMatch(/is more than your Auto trading limit of \$\{tradeLimit\} a trade/);
    expect(lifeline).toMatch(/hint: rescueOverLimit\(n, tradeLimit\) \? 'Over your trade limit' : undefined/);
  });
});
