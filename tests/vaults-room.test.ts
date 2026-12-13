import { describe, expect, it } from 'vitest';
import { MIN_ROOM_USD, vaultErrorLine, vaultRoomUsd } from '../src/lib/markets/vaults';

describe('vault room (Hyperliquid: a user vault leader keeps at least 5%)', () => {
  it('a leader at exactly 5% leaves no room (testnet "Bank For Lizard People", 5 Dec)', () => {
    expect(vaultRoomUsd({ tvlUsd: 2_000, leaderShare: 0.05, protocol: false })).toBe(0);
    expect(vaultRoomUsd({ tvlUsd: 2_000, leaderShare: 0.05, protocol: false })).toBeLessThan(MIN_ROOM_USD);
  });
  it('a leader at 10% of $10,000 can take $10,000 more before reaching 5%', () => {
    expect(vaultRoomUsd({ tvlUsd: 10_000, leaderShare: 0.1, protocol: false })).toBe(10_000);
  });
  it('protocol vaults (HLP) have no leader rule', () => {
    expect(vaultRoomUsd({ tvlUsd: 100_000_000, leaderShare: 0, protocol: true })).toBe(Number.POSITIVE_INFINITY);
  });
  it("Hyperliquid's refusal reads as a full vault, not 'Couldn't join'", () => {
    expect(vaultErrorLine(new Error('Deposit causes leader share to drop below 5%.'), true)).toBe('This vault is full right now.');
  });
});
