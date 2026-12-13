import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { lz4FrameDecode } from '../src/server/lz4';
import { fillsByWallet, isSpotCoin, parseBuilderFills, type BuilderFill } from '../src/server/builder-fills';

// Fee for a notional at a rate in tenths of a bp (15 = 0.015%).
const fill = (coin: string, notional: number, tenths: number, user = '0x' + 'a'.repeat(40)): BuilderFill =>
  ({ time: Date.parse('2026-12-14T10:00:00Z'), user, coin, px: notional, sz: 1, feeUsd: notional * tenths / 100_000 });

describe('builder fills (fee tiers, invite perk, stats)', () => {
  it('totals each wallet’s day, keeping the Spot part apart; nothing is paid back', () => {
    const a = '0x' + 'a'.repeat(40);
    const b = '0x' + 'b'.repeat(40);
    const rows = fillsByWallet([
      fill('BTC', 10_000, 15, a),       // $1.50 perps fee
      fill('xyz:TSLA', 10_000, 5, a),   // $0.50 HIP-3 growth fee
      fill('@107', 1_000, 50, a),       // $0.50 Spot sell
      fill('PURR/USDC', 1_000, 0, a),   // Spot buy: no fee
      fill('ETH', 2_000, 0, b),         // free-start order: no fee
    ]);
    const ra = rows.find((row) => row.address === a)!;
    expect(ra.fills).toBe(4);
    expect(ra.volumeUsd).toBeCloseTo(22_000, 6);
    expect(ra.fullFeeUsd).toBeCloseTo(2.5, 6);
    expect(ra.spotFills).toBe(2);
    expect(ra.spotVolumeUsd).toBeCloseTo(2_000, 6);
    expect(ra.spotFeeUsd).toBeCloseTo(0.5, 6);
    expect(rows.find((row) => row.address === b)).toMatchObject({ fills: 1, fullFeeUsd: 0 });
    expect('cashbackUsd' in ra).toBe(false);
    expect(isSpotCoin('@1')).toBe(true);
    expect(isSpotCoin('xyz:TSLA')).toBe(false);
  });

  it('decodes the LZ4 file and reads the fills (20 Nov 2026 sample)', () => {
    const csv = new TextDecoder().decode(lz4FrameDecode(readFileSync(new URL('./fixtures/hl-builder-fills-20261120.csv.lz4', import.meta.url))));
    expect(csv.startsWith('time,user,coin,side,px,sz,')).toBe(true);
    const fills = parseBuilderFills(csv);
    expect(fills.length).toBeGreaterThan(0);
    expect(fills[0].coin).toBe('BTC');
    const fees = fills.reduce((sum, f) => sum + f.feeUsd, 0);
    expect(fillsByWallet(fills).reduce((sum, row) => sum + row.fullFeeUsd, 0)).toBeCloseTo(fees, 6);
  });

  it('rejects a file that is not LZ4', () => {
    expect(() => lz4FrameDecode(new TextEncoder().encode('not lz4 at all'))).toThrow();
  });
});
