import { describe, expect, it } from 'vitest';
import { normalizeScreenedAddress, ofacListed, parseOfacList } from '../src/server/sanctions';

describe('OFAC list parsing', () => {
  it('normalizes EVM addresses and drops junk lines', () => {
    const parsed = parseOfacList('0x8589427373D6D84E98730D7795D8f6f8731FDA16\n\nnot-an-address\n0x722122dF12D4e14e13Ac3b6895a86e84145b6967\r\n', true);
    expect(parsed).toEqual(['0x8589427373d6d84e98730d7795d8f6f8731fda16', '0x722122df12d4e14e13ac3b6895a86e84145b6967']);
  });

  it('keeps Solana, Bitcoin and Tron addresses exact', () => {
    expect(parseOfacList('42RLPACwZPx3vYYmxSueqsogfynBDqXK298EDsNoyoHi\n', false)).toEqual(['42RLPACwZPx3vYYmxSueqsogfynBDqXK298EDsNoyoHi']);
  });

  it('matches EVM addresses case-insensitively on every EVM chain, others exactly', () => {
    const lists = { evm: new Set(['0x8589427373d6d84e98730d7795d8f6f8731fda16']), other: new Set(['42RLPACwZPx3vYYmxSueqsogfynBDqXK298EDsNoyoHi']) };
    expect(ofacListed(lists, '0x8589427373D6D84E98730D7795D8F6F8731FDA16')).toBe(true);
    expect(ofacListed(lists, ' 42RLPACwZPx3vYYmxSueqsogfynBDqXK298EDsNoyoHi ')).toBe(true);
    expect(ofacListed(lists, '42rlpacwzpx3vyymxsueqsogfynbdqxk298edsnoyohi')).toBe(false);
    expect(ofacListed(lists, '0x0000000000000000000000000000000000000001')).toBe(false);
    expect(normalizeScreenedAddress('0xABCDEFabcdef0123456789012345678901234567')).toBe('0xabcdefabcdef0123456789012345678901234567');
  });
});
