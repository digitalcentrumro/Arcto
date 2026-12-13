import { describe, expect, it } from 'vitest';
import { BUILDER_MIN_USDC, builderStanding } from '../src/lib/builder-minimum';

describe('builder minimum (Hyperliquid refuses fee approvals under 100 USDC)', () => {
  it('is 100 USDC', () => { expect(BUILDER_MIN_USDC).toBe(100); });
  it('8 Dec: $100.80 is over the minimum but tight', () => {
    const s = builderStanding({ perpsValue: 100.800047, spotUsdcFree: 0.004, unified: false });
    expect(s).toMatchObject({ ok: true, tight: true, short: 0 });
  });
  it('under the minimum: short by the difference', () => {
    const s = builderStanding({ perpsValue: 94.578416, spotUsdcFree: 0, unified: false });
    expect(s.ok).toBe(false);
    expect(s.short).toBeCloseTo(5.42, 2);
  });
  it('spot USDC counts only for a unified account', () => {
    expect(builderStanding({ perpsValue: 0, spotUsdcFree: 150, unified: true }).ok).toBe(true);
    expect(builderStanding({ perpsValue: 0, spotUsdcFree: 150, unified: false }).ok).toBe(false);
  });
  it('110 or more is comfortable', () => {
    expect(builderStanding({ perpsValue: 110, spotUsdcFree: 0, unified: false })).toEqual({ value: 110, ok: true, tight: false, short: 0 });
  });
});
