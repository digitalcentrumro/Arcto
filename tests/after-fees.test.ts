import { describe, expect, it } from 'vitest';
import { HL_MAKER_FEE, HL_TAKER_FEE, afterFees, openFeeOf, roundTripFees, ticketRoundTrip } from '../src/lib/perps-app/sizing';
import { HL_RATES, PERPS_TIERS, builderTenths } from '../src/lib/fee-rules';

describe('round-trip fees (owner, 4 Dec 2026)', () => {
  it('$82.50 at 40x on BTC: about $1.48 to open and $1.48 to close', () => {
    const trip = roundTripFees(3300, 0.00015, 10_000);
    expect(trip.open.total).toBeCloseTo(1.485, 3);
    expect(trip.close.total).toBeCloseTo(1.485, 3);
    expect(trip.total).toBeCloseTo(2.97, 2);
  });
  it('the free allowance the open uses up is charged on the close', () => {
    const trip = roundTripFees(3300, 0.00015, 4000);
    expect(trip.open.arcto).toBe(0);
    expect(trip.close.arcto).toBeCloseTo((3300 - 700) * 0.00015, 6);
  });
});

describe('the trade ticket’s fees by way in (At a price: maker fee; Maker only: post-only rate)', () => {
  // Arcto's rate as the ticket reads it (use-perps-data builderRate): Standard tier, main-dex perps.
  const rate = (postOnly: boolean) => builderTenths({ tier: 'standard', kind: 'perp', postOnly }) / 100_000;
  it('Now stays a market order: Hyperliquid’s taker fee and the normal Arcto rate, both ways', () => {
    const trip = ticketRoundTrip(1000, 'now', rate, 0, true);
    expect(trip).toEqual(roundTripFees(1000, rate(false), 0));
    expect(trip.open.exchange).toBeCloseTo(1000 * HL_TAKER_FEE, 9);
    expect(trip.open.arcto).toBeCloseTo(1000 * 0.00015, 9);
  });
  it('Maker only opens at Hyperliquid’s maker fee and the post-only rate (0.012% Standard); the close stays taker + normal', () => {
    const trip = ticketRoundTrip(1000, 'price', rate, 0, true);
    expect(HL_MAKER_FEE).toBe(HL_RATES.perpMaker);
    expect(trip.open.exchange).toBeCloseTo(1000 * HL_MAKER_FEE, 9);
    expect(trip.open.arcto).toBeCloseTo(1000 * 0.00012, 9);
    expect(trip.close.exchange).toBeCloseTo(1000 * HL_TAKER_FEE, 9);
    expect(trip.close.arcto).toBeCloseTo(1000 * 0.00015, 9);
    expect(trip.total).toBeLessThan(ticketRoundTrip(1000, 'now', rate).total);
  });
  it('a resting limit without Maker only pays the maker fee and the normal rate', () => {
    const trip = ticketRoundTrip(1000, 'price', rate, 0, false);
    expect(trip.open.exchange).toBeCloseTo(1000 * HL_MAKER_FEE, 9);
    expect(trip.open.arcto).toBeCloseTo(1000 * 0.00015, 9);
  });
  it('every tier’s post-only rate is what the ticket shows (fee-rules PERPS_TIERS)', () => {
    for (const tier of PERPS_TIERS) {
      const tierRate = (postOnly: boolean) => builderTenths({ tier: tier.id, kind: 'perp', postOnly }) / 100_000;
      expect(ticketRoundTrip(10_000, 'price', tierRate, 0, true).open.arcto, tier.id).toBeCloseTo(10_000 * tier.aloTenths / 100_000, 9);
    }
  });
  it('the free start still applies to a Maker only open; Over time has no Arcto fee', () => {
    expect(ticketRoundTrip(1000, 'price', rate, 5000, true).open.arcto).toBe(0);
    const twap = ticketRoundTrip(1000, 'time', rate, 0, true);
    expect(twap.open.arcto).toBe(0);
    expect(twap.open.exchange).toBeCloseTo(1000 * HL_TAKER_FEE, 9);
  });
});

describe('after fees and break-even on an open trade', () => {
  const r = HL_TAKER_FEE;
  it('a long breaks even a little above entry, and is exactly 0 after fees there', () => {
    const size = 0.066; const entry = 50_000; const openFee = size * entry * r;
    const { breakEvenPx } = afterFees({ size, entryPx: entry, markPx: entry, pnlUsd: 0, openFeeUsd: openFee, closeRate: r });
    expect(breakEvenPx!).toBeGreaterThan(entry);
    const at = afterFees({ size, entryPx: entry, markPx: breakEvenPx!, pnlUsd: size * (breakEvenPx! - entry), openFeeUsd: openFee, closeRate: r });
    expect(at.netUsd).toBeCloseTo(0, 9);
  });
  it('a short breaks even a little below entry', () => {
    const size = -0.066; const entry = 50_000; const openFee = 0.066 * entry * r;
    const { breakEvenPx } = afterFees({ size, entryPx: entry, markPx: entry, pnlUsd: 0, openFeeUsd: openFee, closeRate: r });
    expect(breakEvenPx!).toBeLessThan(entry);
    const at = afterFees({ size, entryPx: entry, markPx: breakEvenPx!, pnlUsd: 0.066 * (entry - breakEvenPx!), openFeeUsd: openFee, closeRate: r });
    expect(at.netUsd).toBeCloseTo(0, 9);
  });
  it('+$2.56 on the screen is less once both fees are paid', () => {
    const net = afterFees({ size: -0.0011, entryPx: 50_000, markPx: 47_700, pnlUsd: 2.56, openFeeUsd: 0.0248, closeRate: r });
    expect(net.netUsd).toBeCloseTo(2.56 - 0.0248 - 0.0011 * 47_700 * r, 6);
  });
});

describe('openFeeOf', () => {
  it('uses the trade\'s own fees, minus a Bank half close fee, scaled to what is still held', () => {
    // Opened 2 at 100 (fee 0.09), then closed 1 at 100 (fee 0.045): 0.135 paid, 0.09 of it to open, half still held.
    expect(openFeeOf(1, 100, { fees: 0.135, entryPx: 100, exitPx: 100, maxSize: 2, partial: false }, HL_TAKER_FEE)).toBeCloseTo(0.045, 9);
  });
  it('falls back to the rate when the fills are not read yet', () => {
    expect(openFeeOf(-2, 100, null, 0.0006)).toBeCloseTo(0.12, 9);
  });
});
