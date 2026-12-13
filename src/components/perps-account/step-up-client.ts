import { PERPS_ACCOUNT_API } from './account-context';
import type { StepUpAction, StepUpChallenge } from '../../lib/step-up';

/**
 * Browser side of the step-up (lib/step-up.ts): asks the server for a one-time nonce for `action`. The provider's
 * stepUp() has the account's embedded wallet sign it; callers send the proof with stepUpHeaders(proof).
 */
export async function requestStepUp(fetchImpl: typeof fetch, action: StepUpAction): Promise<StepUpChallenge> {
  const response = await fetchImpl(PERPS_ACCOUNT_API.stepUp, {
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action }),
  });
  const body = await response.json().catch(() => ({})) as Partial<StepUpChallenge> & { error?: string };
  if (!response.ok || typeof body.nonce !== 'string' || typeof body.expiresAt !== 'number') {
    throw new Error(typeof body.error === 'string' ? body.error : 'Couldn’t start the confirmation. Try again.');
  }
  return { nonce: body.nonce, expiresAt: body.expiresAt };
}
