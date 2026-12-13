import { randomBytes } from 'node:crypto';
import { recoverMessageAddress } from 'viem';
import { onceGet, onceSet } from './redis';
import {
  parseStepUpHeader, stepUpMessage, STEP_UP_HEADER, STEP_UP_TTL_MS, type StepUpAction, type StepUpChallenge, type StepUpProof,
} from '../lib/step-up';

/**
 * Step-up confirmation on the server (message and header in lib/step-up.ts). `issueStepUp` hands out a random nonce bound
 * to one account and one action, valid STEP_UP_TTL_MS; `checkStepUp` accepts a request only when the account's own
 * embedded wallet (the account address: the main wallet Privy made at sign-up) signed that nonce's message, the nonce is
 * unexpired and unused, and then uses it up. Everything fails closed: a missing, malformed or reused proof is a no.
 */

type Stored = { account: string; action: StepUpAction; expiresAt: number };
const key = (nonce: string) => `step-up:${nonce}`;

export async function issueStepUp(account: string, action: StepUpAction, now = Date.now()): Promise<StepUpChallenge> {
  const nonce = randomBytes(32).toString('hex');
  const expiresAt = now + STEP_UP_TTL_MS;
  const stored: Stored = { account: account.toLowerCase(), action, expiresAt };
  await onceSet(key(nonce), JSON.stringify(stored), STEP_UP_TTL_MS / 1000);
  return { nonce, expiresAt };
}

export type StepUpOptions = {
  now?: number;
  /**
   * false: check without using the nonce up. Only for Auto trading's confirm, which the browser repeats a few times
   * while Hyperliquid shows the approval; it is used up once the key is on.
   */
  consume?: boolean;
};

/** True when `proof` confirms `action` for `account` (see above); the nonce is used up unless `consume` is false. */
export async function checkStepUpProof(proof: StepUpProof | null, expected: { account: string; action: StepUpAction }, options: StepUpOptions = {}): Promise<boolean> {
  if (!proof) return false;
  const now = options.now ?? Date.now();
  const account = expected.account.toLowerCase();
  let stored: Stored;
  try {
    const raw = await onceGet(key(proof.nonce), false);
    if (!raw) return false;
    stored = JSON.parse(raw) as Stored;
  } catch {
    return false;
  }
  if (stored.account !== account || stored.action !== expected.action || !(now < stored.expiresAt)) return false;
  let signer: string;
  try {
    signer = await recoverMessageAddress({
      message: stepUpMessage({ action: stored.action, account, nonce: proof.nonce, expiresAt: stored.expiresAt }),
      signature: proof.signature as `0x${string}`,
    });
  } catch {
    return false;
  }
  if (signer.toLowerCase() !== account) return false;
  if (options.consume === false) return true;
  // Used up atomically: of two requests with the same proof, only the one that takes it goes ahead.
  return (await onceGet(key(proof.nonce), true).catch(() => null)) !== null;
}

/** The request's proof (header STEP_UP_HEADER) checked as above. */
export const checkStepUp = (request: Request, expected: { account: string; action: StepUpAction }, options: StepUpOptions = {}) =>
  checkStepUpProof(parseStepUpHeader(request.headers.get(STEP_UP_HEADER)), expected, options);

/** Uses a proof up after an action that was checked with `consume: false` succeeded. */
export async function consumeStepUp(request: Request) {
  const proof = parseStepUpHeader(request.headers.get(STEP_UP_HEADER));
  if (proof) await onceGet(key(proof.nonce), true).catch(() => null);
}
