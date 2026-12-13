import { describe, expect, it } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { verifyWalletSignature } from '../src/server/wallet-signature';

const message = ['Arcto test message', 'Account: 0x0000000000000000000000000000000000000001', ''].join('\n');

describe('wallet signatures (server/wallet-signature.ts)', () => {
  it('accepts the signing EVM wallet and rejects another wallet or another message', async () => {
    const owner = privateKeyToAccount(generatePrivateKey());
    const other = privateKeyToAccount(generatePrivateKey());
    const signature = await owner.signMessage({ message });
    expect(await verifyWalletSignature('eip155', owner.address.toLowerCase(), message, signature)).toBe(true);
    expect(await verifyWalletSignature('eip155', other.address, message, signature)).toBe(false);
    expect(await verifyWalletSignature('eip155', owner.address, message.replace('0001', '0002'), signature)).toBe(false);
  });

  it('refuses other wallet types (Solana, Bitcoin) and malformed input', async () => {
    expect(await verifyWalletSignature('solana', '6J36owXFh4P2JF5ZqYQ3TQ6tYtX6Jg6QWdXmqwP6axw', message, 'bm90LWEtc2lnbmF0dXJl')).toBe(false);
    expect(await verifyWalletSignature('bip122', 'bc1q', message, 'x')).toBe(false);
    expect(await verifyWalletSignature('eip155', '0xnot', message, 'zz')).toBe(false);
  });
});
