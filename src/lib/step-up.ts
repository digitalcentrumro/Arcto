import { BRAND } from './brand';

/**
 * Step-up confirmation (security review, 7 Dec 2026), shared by the browser and the server so both build the same text.
 *
 * A fresh Privy access token proved nothing (Privy renews it silently), so a sensitive action now carries a signature:
 * the server hands out a one-time nonce bound to the account and the action, the account's own Privy embedded wallet signs
 * the message below (EIP-191 personal_sign), and the server recovers the signer and uses the nonce up. With 2FA enrolled,
 * Privy only lets the embedded wallet sign after the two-step code, so a valid signature stands for a recent code.
 */

export const STEP_UP_ACTIONS = [
  'safety.add', 'safety.remove', 'deletion.request', 'auto.on', 'auto.limits', 'security.relax',
  'admin.delete-now', 'admin.deletion-cancel', 'admin.ticket', 'admin.user',
] as const;
export type StepUpAction = (typeof STEP_UP_ACTIONS)[number];
export const isStepUpAction = (value: unknown): value is StepUpAction => typeof value === 'string' && (STEP_UP_ACTIONS as readonly string[]).includes(value);

/** How long a nonce can be used. */
export const STEP_UP_TTL_MS = 5 * 60_000;
/** The request header that carries the proof: `<nonce>.<signature>`. */
export const STEP_UP_HEADER = 'x-arcto-step-up';
/** The one line every refusal shows. */
export const STEP_UP_AGAIN = 'Confirm with your two-step code again.';

export type StepUpProof = { nonce: string; signature: string };
export type StepUpChallenge = { nonce: string; expiresAt: number };

/** The exact text the wallet signs: app, action, account, nonce and expiry, so it can't be used for anything else. */
export function stepUpMessage(input: { action: StepUpAction; account: string; nonce: string; expiresAt: number }) {
  return [
    `${BRAND.name}: confirm a sensitive action`,
    `Action: ${input.action}`,
    `Account: ${input.account.toLowerCase()}`,
    `Nonce: ${input.nonce}`,
    `Expires: ${new Date(input.expiresAt).toISOString()}`,
  ].join('\n');
}

export const stepUpHeaderValue = (proof: StepUpProof) => `${proof.nonce}.${proof.signature}`;
/** Headers to send with a request (none without a proof). */
export const stepUpHeaders = (proof: StepUpProof | null | undefined): Record<string, string> => (proof ? { [STEP_UP_HEADER]: stepUpHeaderValue(proof) } : {});

/** Reads the header back; null when it isn't `<64 hex>.<0x hex>`. */
export function parseStepUpHeader(value: string | null | undefined): StepUpProof | null {
  const match = /^([0-9a-f]{64})\.(0x[0-9a-fA-F]{130})$/.exec(String(value ?? '').trim());
  return match ? { nonce: match[1], signature: match[2] } : null;
}
