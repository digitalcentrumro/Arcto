import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { issueStepUp } from '../../src/server/step-up';
import { stepUpHeaderValue, stepUpMessage, type StepUpAction } from '../../src/lib/step-up';

/** A test embedded wallet: its address (lower case) and a signer, as Privy's signMessage would sign. */
export function testWallet() {
  const signer = privateKeyToAccount(generatePrivateKey());
  return { address: signer.address.toLowerCase(), signer };
}

/** A real step-up proof: a nonce from the server helper, signed by `wallet` for `account` (default: its own address). */
export async function stepUpHeader(wallet: ReturnType<typeof testWallet>, action: StepUpAction, account = wallet.address) {
  const challenge = await issueStepUp(account, action);
  const signature = await wallet.signer.signMessage({ message: stepUpMessage({ action, account, nonce: challenge.nonce, expiresAt: challenge.expiresAt }) });
  return stepUpHeaderValue({ nonce: challenge.nonce, signature });
}
