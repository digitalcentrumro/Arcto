import { describe, expect, it } from 'vitest';
import { keccak256 } from 'viem';
import { CLOID_MARKER, MODE_CODES, cloidCheck, isOurCloid, makeCloid, modeOfCloid, newGroupId, normalizeGroupId, parseCloid } from '../src/lib/markets/engine/tags';
import { MODES } from '../src/lib/markets/registry';

const fixed = (byte: number) => (length: number) => new Uint8Array(length).fill(byte);
const A = '0x00000000000000000000000000000000000000aa';
const B = '0x00000000000000000000000000000000000000bb';

describe('engine · tags (cloids)', () => {
  it('gives every registry mode its own fixed code', () => {
    const codes = MODES.map((mode) => MODE_CODES[mode.id]);
    expect(codes.every((code) => Number.isInteger(code) && code > 0 && code < 256)).toBe(true);
    expect(new Set(codes).size).toBe(MODES.length);
    // Codes are part of orders already on Hyperliquid: these never change.
    expect(MODE_CODES.calls).toBe(1);
    expect(MODE_CODES.packs).toBe(2);
    expect(MODE_CODES.rivals).toBe(3);
    expect(MODE_CODES.steps).toBe(4);
    expect(MODE_CODES.cruise).toBe(8);
  });

  it('builds a 16-byte cloid and reads it back', () => {
    for (const mode of MODES) {
      const groupId = newGroupId();
      const cloid = makeCloid({ mode: mode.id, groupId, leg: 7, address: A });
      expect(cloid).toMatch(/^0x[0-9a-f]{32}$/);
      expect(parseInt(cloid.slice(2, 4), 16)).toBe(CLOID_MARKER);
      expect(parseCloid(cloid, A)).toMatchObject({ mode: mode.id, groupId, leg: 7 });
      expect(parseCloid(cloid.toUpperCase().replace('0X', '0x'), A.toUpperCase().replace('0X', '0x'))?.mode).toBe(mode.id);
    }
  });

  it('lays out marker, mode, group, leg, nonce and the account check bytes in that order', () => {
    const cloid = makeCloid({ mode: 'packs', groupId: '0123456789abcd', leg: 2, nonce: 'aabbccdd', address: A });
    const body = 'a7020123456789abcd02aabbccdd';
    expect(cloid).toBe(`0x${body}${keccak256(`0x${A.slice(2)}${body}`).slice(2, 6)}`);
    expect(cloidCheck(A, body)).toBe(cloid.slice(30));
    expect(parseCloid(cloid, A)).toEqual({ mode: 'packs', groupId: '0123456789abcd', leg: 2, nonce: 'aabbccdd' });
  });

  it('uses a fresh random nonce per order', () => {
    const a = makeCloid({ mode: 'calls', groupId: 'abcdefabcdefab', leg: 0, address: A });
    const b = makeCloid({ mode: 'calls', groupId: 'abcdefabcdefab', leg: 0, address: A });
    expect(a).not.toBe(b);
    expect(makeCloid({ mode: 'calls', groupId: 'abcdefabcdefab', leg: 0, address: A, random: fixed(1) }).slice(0, 30)).toBe('0xa701abcdefabcdefab0001010101');
  });

  it('rejects cloids that are not ours', () => {
    expect(parseCloid(null)).toBeNull();
    expect(parseCloid('')).toBeNull();
    expect(parseCloid('0x1234')).toBeNull();
    expect(parseCloid(`0x${'00'.repeat(16)}`)).toBeNull();
    expect(parseCloid(`0x01${'02'.repeat(15)}`)).toBeNull(); // no marker
    expect(parseCloid(`0xa7ff${'00'.repeat(14)}`)).toBeNull(); // unknown mode
    expect(isOurCloid(makeCloid({ mode: 'rivals', groupId: 'x', leg: 1, address: A }), A)).toBe(true);
    expect(modeOfCloid(`0x${'ab'.repeat(16)}`)).toBeNull();
  });

  it('S1 · check bytes bind a cloid to its account: another account’s or a forged one is refused', () => {
    const cloid = makeCloid({ mode: 'calls', groupId: 'abcdefabcdefab', leg: 0, address: A });
    expect(parseCloid(cloid, B)).toBeNull();
    // Right marker and mode code, wrong check bytes (another app's cloid that happens to start with 0xa701).
    const forged = `${cloid.slice(0, 30)}${cloid.slice(30) === '0000' ? '0001' : '0000'}`;
    expect(parseCloid(forged, A)).toBeNull();
    expect(isOurCloid(forged, A)).toBe(false);
    expect(parseCloid(cloid, 'not-an-address')).toBeNull();
    // Without an address only the format is checked (display code).
    expect(parseCloid(forged)?.mode).toBe('calls');
    expect(() => makeCloid({ mode: 'calls', groupId: 'g', leg: 0, address: 'nope' })).toThrow(/address/);
  });

  it('normalises any group name to 14 hex characters, the same way every time', () => {
    expect(normalizeGroupId('0123456789ABCD')).toBe('0123456789abcd');
    expect(normalizeGroupId('0x0123456789abcd')).toBe('0123456789abcd');
    const hashed = normalizeGroupId('rivals-btc-eth-1733400000');
    expect(hashed).toMatch(/^[0-9a-f]{14}$/);
    expect(normalizeGroupId('rivals-btc-eth-1733400000')).toBe(hashed);
    expect(normalizeGroupId('rivals-btc-eth-1733400001')).not.toBe(hashed);
    expect(newGroupId(fixed(0xab))).toBe('ababababababab');
  });

  it('refuses bad legs and nonces', () => {
    expect(() => makeCloid({ mode: 'calls', groupId: 'g', leg: 256, address: A })).toThrow();
    expect(() => makeCloid({ mode: 'calls', groupId: 'g', leg: -1, address: A })).toThrow();
    expect(() => makeCloid({ mode: 'calls', groupId: 'g', leg: 0, nonce: 'xyz', address: A })).toThrow();
    expect(() => makeCloid({ mode: 'nope' as never, groupId: 'g', leg: 0, address: A })).toThrow();
  });
});
