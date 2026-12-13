import { describe, expect, it } from 'vitest';
import { roundPrice } from '../src/lib/hyperliquid';

describe('roundPrice', () => {
  it('keeps whole-number prices when szDecimals is 6 (0 price decimals)', () => {
    expect(roundPrice(100, 6)).toBe('100');
    expect(roundPrice(1000, 6)).toBe('1000');
    expect(roundPrice(250.4, 6)).toBe('250');
  });
  it('trims trailing zeros only after a decimal point', () => {
    expect(roundPrice(100, 2)).toBe('100');
    expect(roundPrice(100.5, 2)).toBe('100.5');
    expect(roundPrice(0.0123456, 0)).toBe('0.012346');
  });
  it('keeps 5 significant figures', () => {
    expect(roundPrice(123456, 0)).toBe('123460');
    expect(roundPrice(97123.4, 5)).toBe('97123');
  });
});
