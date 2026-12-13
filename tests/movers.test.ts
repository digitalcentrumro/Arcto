import { describe, expect, it } from 'vitest';
import { perpsMovers } from '../src/lib/movers';

/** The movers bar's lists (lib/movers.ts). */
const market = (name: string, change24h: number, volume24hUsd: number) => ({ name, change24h, volume24hUsd });

describe('perpsMovers', () => {
  it('mainnet: only markets that traded $1M, 12 a side, best first / worst first', () => {
    const markets = [
      ...Array.from({ length: 20 }, (_, i) => market(`UP${i}`, i + 1, 5_000_000)),
      ...Array.from({ length: 20 }, (_, i) => market(`DN${i}`, -(i + 1), 5_000_000)),
      market('THIN', 90, 50_000),
      market('FLAT', 0, 9_000_000),
    ];
    const { best, worst } = perpsMovers(markets, 1);
    expect(best).toHaveLength(12);
    expect(worst).toHaveLength(12);
    expect(best[0]).toEqual({ name: 'UP19', change: 20 });
    expect(worst[0]).toEqual({ name: 'DN19', change: -20 });
    expect(best.some((m) => m.name === 'THIN')).toBe(false);
  });
  it('testnet (only BTC and ETH clear $1M): the busiest markets instead, never one coin a side', () => {
    const markets = [
      market('BTC', 4.1, 2_200_000), market('ETH', -1.2, 1_500_000), market('SOL', 5.7, 260_000), market('DOGE', 4.2, 96_000),
      market('ARB', 13.5, 45_000), market('XPL', -11.6, 22_000), market('OP', -2, 30_000), market('DEAD', 50, 0),
    ];
    const { best, worst } = perpsMovers(markets, 1);
    expect(best.map((m) => m.name)).toEqual(['ARB', 'SOL', 'DOGE', 'BTC']);
    expect(worst.map((m) => m.name)).toEqual(['XPL', 'OP', 'ETH']);
  });
});
