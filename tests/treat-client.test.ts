import { describe, expect, it } from 'vitest';
import { createWalletClient, http, recoverTypedDataAddress, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { hyperliquidEvmTestnet } from 'viem/chains';
import { evmMoveSourceDex, prepareClaim, prepareGift, prepareMove, type Available } from '../src/lib/treat/client';
import { CLAIM_TYPES, createNonce, moveNonce, RECEIVE_TYPES } from '../src/lib/treat/typed';

/** The browser side of gas-free gifts: what each signature says (the contract checks the same in treat-escrow). */
const config: Available = {
  available: true, network: 'testnet', chain: hyperliquidEvmTestnet,
  escrow: '0x1111111111111111111111111111111111111111', usdc: '0x2B3370eE501B4a559b57D449569354196457D8Ab', cdw: '0x0B80659a4076E9E93C7DbE0f10675A16a3e5C206',
};
const owner = privateKeyToAccount('0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba');
const wallet = createWalletClient({ account: owner, chain: config.chain, transport: http('http://127.0.0.1:1') });

describe('signatures', () => {
  it('a gift: the giver signs ReceiveWithAuthorization to the escrow, bound to the new claim key; the key stays local', async () => {
    const key = `0x${'5a'.repeat(32)}` as Hex;
    const { key: kept, request } = await prepareGift(config, wallet, 20, () => key);
    expect(kept).toBe(key);
    expect(JSON.stringify(request)).not.toContain(key.slice(2));
    expect(request).toMatchObject({ action: 'create', amount: '20000000', claimKey: privateKeyToAccount(key).address, validAfter: '0' });
    const signer = await recoverTypedDataAddress({
      domain: { name: 'USDC', version: '2', chainId: 998, verifyingContract: config.usdc }, types: RECEIVE_TYPES, primaryType: 'ReceiveWithAuthorization',
      message: { from: owner.address, to: config.escrow, value: 20_000_000n, validAfter: 0n, validBefore: BigInt(request.validBefore), nonce: createNonce(config.escrow, privateKeyToAccount(key).address) },
      signature: request.signature,
    });
    expect(signer).toBe(owner.address);
    await expect(prepareGift(config, wallet, 4)).rejects.toThrow('Pick $5 to $50.');
  });
  it('a claim: the link key signs both ways for the friend only', async () => {
    const key = `0x${'5a'.repeat(32)}` as Hex;
    const friend = '0x00000000000000000000000000000000000000bb';
    const claim = await prepareClaim(config, 7n, key, friend);
    for (const [signature, toTrading] of [[claim.signature, true], [claim.fallback, false]] as const) {
      const signer = await recoverTypedDataAddress({
        domain: { name: 'Arcto Treat', version: '2', chainId: 998, verifyingContract: config.escrow }, types: CLAIM_TYPES, primaryType: 'Claim',
        message: { id: 7n, recipient: friend, toTrading }, signature,
      });
      expect(signer).toBe(privateKeyToAccount(key).address);
    }
    expect(claim.keyAddress).toBe(privateKeyToAccount(key).address.toLowerCase());
  });
  it('a move: the owner signs to the escrow with the move nonce of a fresh salt', async () => {
    const salt = `0x${'07'.repeat(32)}` as Hex;
    const move = await prepareMove(config, wallet, 3_500_000n, salt);
    const signer = await recoverTypedDataAddress({
      domain: { name: 'USDC', version: '2', chainId: 998, verifyingContract: config.usdc }, types: RECEIVE_TYPES, primaryType: 'ReceiveWithAuthorization',
      message: { from: owner.address, to: config.escrow, value: 3_500_000n, validAfter: 0n, validBefore: BigInt(move.validBefore), nonce: moveNonce(config.escrow, salt) },
      signature: move.signature,
    });
    expect(signer).toBe(owner.address);
    expect((await prepareMove(config, wallet, 1n)).salt).not.toBe((await prepareMove(config, wallet, 1n)).salt);
  });
});

describe('moving the gift to HyperEVM', () => {
  it('a unified (or portfolio margin) account sends from spot; a classic one from perps', () => {
    expect(evmMoveSourceDex('unifiedAccount')).toBe('spot');
    expect(evmMoveSourceDex('portfolioMargin')).toBe('spot');
    expect(evmMoveSourceDex('default')).toBe('');
    expect(evmMoveSourceDex('disabled')).toBe('');
    expect(evmMoveSourceDex(null)).toBe('');
  });
});
