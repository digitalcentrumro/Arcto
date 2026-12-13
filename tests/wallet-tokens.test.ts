import { describe, expect, it } from 'vitest';
import { dedupeWalletTokens, walletTokenAddress } from '../src/lib/zerion-chains';

describe('wallet token helpers', () => {
  it('keeps one entry per token, the most valuable', () => {
    const rows = [
      { chainId: 8453, address: '0xABC0000000000000000000000000000000000001', valueUsd: 5 },
      { chainId: 8453, address: '0xabc0000000000000000000000000000000000001', valueUsd: 7 },
      { chainId: 1, address: '0xabc0000000000000000000000000000000000001', valueUsd: 3 },
    ];
    const out = dedupeWalletTokens(rows);
    expect(out).toHaveLength(2);
    expect(out.find((row) => row.chainId === 8453)?.valueUsd).toBe(7);
  });

  it('maps native coins to the zero address', () => {
    expect(walletTokenAddress(8453, null)).toBe('0x0000000000000000000000000000000000000000');
    expect(walletTokenAddress(8453, '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee')).toBe('0x0000000000000000000000000000000000000000');
    expect(walletTokenAddress(8453, '0xAbC0000000000000000000000000000000000001')).toBe('0xAbC0000000000000000000000000000000000001');
  });
});
