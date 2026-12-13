import { describe, expect, it } from 'vitest';
import { MINUS, displayMinus } from '../src/lib/minus';
import { money } from '../src/lib/perps-app/words';
import { fmtPx } from '../src/components/markets/modes/ping/rules';

describe('true minus sign for displayed negatives', () => {
  it('swaps a hyphen used as a sign', () => {
    expect(displayMinus('-$3.10')).toBe(`${MINUS}$3.10`);
    expect(displayMinus('-4.2%')).toBe(`${MINUS}4.2%`);
    expect(displayMinus('P&L (-12.5)')).toBe(`P&L (${MINUS}12.5)`);
    expect(displayMinus('≈ -0.4%')).toBe(`≈ ${MINUS}0.4%`);
  });

  it('leaves dates, ranges and words alone', () => {
    expect(displayMinus('2026-12-07')).toBe('2026-12-07');
    expect(displayMinus('1-3 days')).toBe('1-3 days');
    expect(displayMinus('up-to-date')).toBe('up-to-date');
  });

  it('is what the shared formatters show', () => {
    expect(money(-3)).toBe(`${MINUS}$3.00`);
    expect(money(-12_340)).toBe(`${MINUS}$12,340`);
    expect(money(5)).toBe('$5.00');
    expect(fmtPx(-2.5)).toBe(`${MINUS}$2.5`);
  });
});
