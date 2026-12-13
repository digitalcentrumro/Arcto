import { describe, expect, it } from 'vitest';
import { checkStepUp, checkStepUpProof, consumeStepUp, issueStepUp } from '../src/server/step-up';
import { parseStepUpHeader, STEP_UP_HEADER, STEP_UP_TTL_MS, stepUpHeaderValue, stepUpMessage, type StepUpAction } from '../src/lib/step-up';
import { stepUpHeader, testWallet } from './fixtures/step-up';

/** Step-up confirmation (server/step-up.ts): one-time nonce, signed by the account's own embedded wallet. No Redis here. */

const request = (header: string | null) => new Request('https://app.arcto.markets/api/x', { method: 'POST', headers: header ? { [STEP_UP_HEADER]: header } : {} });
async function signed(wallet: ReturnType<typeof testWallet>, action: StepUpAction, account = wallet.address) {
  const challenge = await issueStepUp(account, action);
  const signature = await wallet.signer.signMessage({ message: stepUpMessage({ action, account, nonce: challenge.nonce, expiresAt: challenge.expiresAt }) });
  return { challenge, proof: { nonce: challenge.nonce, signature } };
}

describe('step-up proof', () => {
  it('a valid signature by the account wallet passes once; the same proof again is refused (single use)', async () => {
    const wallet = testWallet();
    const header = await stepUpHeader(wallet, 'safety.add');
    expect(await checkStepUp(request(header), { account: wallet.address, action: 'safety.add' })).toBe(true);
    expect(await checkStepUp(request(header), { account: wallet.address, action: 'safety.add' })).toBe(false);
  });
  it('two requests with the same proof at once: only one goes ahead', async () => {
    const wallet = testWallet();
    const header = await stepUpHeader(wallet, 'deletion.request');
    const answers = await Promise.all([1, 2, 3].map(() => checkStepUp(request(header), { account: wallet.address, action: 'deletion.request' })));
    expect(answers.filter(Boolean)).toHaveLength(1);
  });
  it('a signature by another wallet is refused, and does not use the nonce up', async () => {
    const wallet = testWallet();
    const other = testWallet();
    const { challenge, proof } = await signed(other, 'safety.remove', wallet.address);
    expect(await checkStepUpProof(proof, { account: wallet.address, action: 'safety.remove' })).toBe(false);
    // The real owner can still use the nonce: a wrong signature never burns it.
    const own = await wallet.signer.signMessage({ message: stepUpMessage({ action: 'safety.remove', account: wallet.address, nonce: challenge.nonce, expiresAt: challenge.expiresAt }) });
    expect(await checkStepUpProof({ nonce: challenge.nonce, signature: own }, { account: wallet.address, action: 'safety.remove' })).toBe(true);
  });
  it('an expired nonce is refused', async () => {
    const wallet = testWallet();
    const { proof } = await signed(wallet, 'auto.limits');
    expect(await checkStepUpProof(proof, { account: wallet.address, action: 'auto.limits' }, { now: Date.now() + STEP_UP_TTL_MS + 1 })).toBe(false);
  });
  it('a nonce made for another action or another account is refused', async () => {
    const wallet = testWallet();
    const other = testWallet();
    const { proof } = await signed(wallet, 'safety.add');
    expect(await checkStepUpProof(proof, { account: wallet.address, action: 'deletion.request' })).toBe(false);
    expect(await checkStepUpProof(proof, { account: other.address, action: 'safety.add' })).toBe(false);
    // A message signed for another action than the nonce's: the server builds the text from the nonce, so it fails.
    const challenge = await issueStepUp(wallet.address, 'safety.add');
    const wrongText = await wallet.signer.signMessage({ message: stepUpMessage({ action: 'admin.ticket', account: wallet.address, nonce: challenge.nonce, expiresAt: challenge.expiresAt }) });
    expect(await checkStepUpProof({ nonce: challenge.nonce, signature: wrongText }, { account: wallet.address, action: 'safety.add' })).toBe(false);
    // Still usable by the right one (the refusals above didn't use it up).
    expect(await checkStepUpProof(proof, { account: wallet.address, action: 'safety.add' })).toBe(true);
  });
  it('missing, malformed or unknown proofs are refused', async () => {
    const wallet = testWallet();
    expect(await checkStepUp(request(null), { account: wallet.address, action: 'safety.add' })).toBe(false);
    expect(await checkStepUp(request('nonsense'), { account: wallet.address, action: 'safety.add' })).toBe(false);
    expect(await checkStepUp(request(stepUpHeaderValue({ nonce: 'f'.repeat(64), signature: `0x${'1'.repeat(130)}` })), { account: wallet.address, action: 'safety.add' })).toBe(false);
    expect(parseStepUpHeader(`${'a'.repeat(64)}.0x${'b'.repeat(130)}`)).toEqual({ nonce: 'a'.repeat(64), signature: `0x${'b'.repeat(130)}` });
    expect(parseStepUpHeader(`${'a'.repeat(63)}.0x${'b'.repeat(130)}`)).toBeNull();
  });
  it('consume: false checks without using up (Auto confirm), consumeStepUp then uses it up', async () => {
    const wallet = testWallet();
    const header = await stepUpHeader(wallet, 'auto.on');
    const expected = { account: wallet.address, action: 'auto.on' as const };
    expect(await checkStepUp(request(header), expected, { consume: false })).toBe(true);
    expect(await checkStepUp(request(header), expected, { consume: false })).toBe(true);
    await consumeStepUp(request(header));
    expect(await checkStepUp(request(header), expected, { consume: false })).toBe(false);
  });
  it('the message names the app, action, account, nonce and expiry', () => {
    const text = stepUpMessage({ action: 'safety.add', account: '0xABCDEF0000000000000000000000000000000001', nonce: 'n'.repeat(64), expiresAt: Date.UTC(2026, 11, 7) });
    expect(text).toContain('Arcto');
    expect(text).toContain('Action: safety.add');
    expect(text).toContain('Account: 0xabcdef0000000000000000000000000000000001');
    expect(text).toContain(`Nonce: ${'n'.repeat(64)}`);
    expect(text).toContain('Expires: 2026-12-07T00:00:00.000Z');
  });
});
