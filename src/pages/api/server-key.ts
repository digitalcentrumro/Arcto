import type { APIRoute } from 'astro';
import { clientIp } from '../../server/client-ip';
import { takeRateLimitToken } from '../../server/rate-limit';
import {
  cleanLimits, confirmServerKey, hasStoredServerKey, isHlAddress, prepareServerKey, serverKeyEnabled, serverKeyStatus, setServerKeyLimits, turnOffServerKey,
  ServerKeyRefusal,
} from '../../server/server-key';
import { isPerpsRequest, mfaDevTrust, mfaOnForAction, perpsSession, perpsStore, sessionWalletOf } from '../../server/perps-accounts';
import { PrivyUnavailable, privyUser } from '../../server/privy-api';
import { checkStepUp, consumeStepUp } from '../../server/step-up';
import { STEP_UP_AGAIN } from '../../lib/step-up';
import { limitsRaised } from '../../lib/server-key-message';

/**
 * Auto trading key (server/server-key.ts). Off unless ARCTO_SERVER_KEY_ENABLED=true and SERVER_KEY_SECRET is set.
 *
 * Perps app only (plan §17: Arcto is perps only; F13 docs/perps-accounts-design-2026-12-05.md §4.3, §4.5): on any other
 * host every call is 404, so no other site can act on a perps account's key. Every call needs the perps account
 * session (401 without one), and the address is the session's (403 for another one; GET reads the session address).
 * There is no signed-message fallback.
 *  GET [?address=0x…]                          → status (on/off, limits, expiry, used in 24 h, last actions)
 *  POST {action:'prepare', address, limits, days} → a fresh key to approve with the wallet (pending until confirmed)
 *  POST {action:'confirm', address, agentAddress} → active once Hyperliquid shows the approval
 *  POST {action:'limits'|'off', address, …}
 * prepare/confirm (turning the key on) also need 2FA on, checked with Privy's server API: 403 {needsMfa:true} when off,
 * 503 when Privy can't answer; without the app secret only local dev uses the stored flag, anywhere else it refuses.
 * They also need a step-up proof 'auto.on' (x-arcto-step-up, server/step-up.ts: signed by the account's embedded wallet
 * after the two-step code), and so do limits that RAISE either limit ('auto.limits'; lowering stays free):
 * else 401 {needsStepUp:true}. One proof covers prepare and the confirm calls that follow it (the browser repeats confirm
 * until Hyperliquid shows the approval); it is used up when the key turns on. Reusing it within its 5 minutes can only
 * make another pending key, which nothing can use until the wallet itself approves it on Hyperliquid.
 */
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const notFound = () => json({ error: 'Not found.' }, 404);

/**
 * The session's WALLET (phase 6a: its chosen wallet, else the main one), or the error response (401 no session or no
 * valid wallet, 403 another address). The key is per wallet: each wallet is its own Hyperliquid account.
 */
async function perpsGate(request: Request, url: URL, address: unknown): Promise<{ address: string; did: string; account: string } | Response> {
  const session = await perpsSession(request, url).catch(() => null);
  const wallet = session ? sessionWalletOf(session) : null;
  if (!session || !wallet) return json({ error: 'Sign in first.' }, 401);
  if (address !== undefined && address !== null && address !== '' && (typeof address !== 'string' || address.toLowerCase() !== wallet)) {
    return json({ error: 'This isn’t your account’s address.' }, 403);
  }
  return { address: wallet, did: session.did, account: session.address };
}

/** 2FA must be on before the Auto key is turned on. Null = allowed, else the error response. */
async function perpsMfaGate(did: string, url: URL): Promise<Response | null> {
  try {
    const account = await perpsStore().accountByDid(did);
    if (!account) return json({ error: 'Sign in first.' }, 401);
    const on = await mfaOnForAction(account, { privyUser: (id) => privyUser(id, 'perps'), devTrust: mfaDevTrust(url) });
    return on ? null : json({ error: 'Turn on 2FA first.', needsMfa: true }, 403);
  } catch (error) {
    if (error instanceof PrivyUnavailable) return json({ error: '2FA can’t be checked right now. Try again later.' }, 503);
    throw error;
  }
}

export const GET: APIRoute = async ({ request, clientAddress, url }) => {
  if (!isPerpsRequest(url, request)) return notFound();
  const { retryAfterSeconds } = takeRateLimitToken('server-key-status', clientIp(request, clientAddress), { globalCapacity: 120, globalPerSecond: 4, clientCapacity: 30, clientPerSecond: 0.5 });
  if (retryAfterSeconds) return json({ error: 'Please wait a moment.' }, 429);
  if (!serverKeyEnabled()) {
    // Switched off: nothing can trade, but a key still stored can be destroyed ("off" works), so say whether one is.
    const signedIn = await perpsGate(request, url, url.searchParams.get('address')).catch(() => null);
    const stored = signedIn && !(signedIn instanceof Response) ? await hasStoredServerKey(signedIn.address).catch(() => false) : false;
    return json({ available: false, active: false, ...(stored ? { stored: true } : {}) });
  }
  const gate = await perpsGate(request, url, url.searchParams.get('address'));
  if (gate instanceof Response) return gate;
  try { return json(await serverKeyStatus(gate.address)); } catch { return json({ error: 'Couldn’t load Auto trading. Try again.' }, 500); }
};

export const POST: APIRoute = async ({ request, clientAddress, url }) => {
  if (!isPerpsRequest(url, request)) return notFound();
  const { retryAfterSeconds } = takeRateLimitToken('server-key', clientIp(request, clientAddress), { globalCapacity: 30, globalPerSecond: 0.5, clientCapacity: 8, clientPerSecond: 0.1 });
  if (retryAfterSeconds) return json({ error: 'Please wait before trying again.' }, 429);
  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return json({ error: 'Invalid request.' }, 400); }
  // "off" always works (it destroys the stored key); everything else needs the switch on.
  if (!serverKeyEnabled() && body?.action !== 'off') return json({ error: 'Auto trading is not available.' }, 404);
  if (!isHlAddress(body.address)) return json({ error: 'Invalid address.' }, 400);
  try {
    const gate = await perpsGate(request, url, body.address);
    if (gate instanceof Response) return gate;
    const address = gate.address;
    const stepUpAgain = () => json({ error: STEP_UP_AGAIN, needsStepUp: true }, 401);
    if (body.action === 'prepare' || body.action === 'confirm') {
      const refused = await perpsMfaGate(gate.did, url);
      if (refused) return refused;
      // The proof is signed by the account's own (main) wallet, whichever Space the key is for.
      if (!(await checkStepUp(request, { account: gate.account, action: 'auto.on' }, { consume: false }))) return stepUpAgain();
    }
    switch (body.action) {
      case 'prepare': {
        const limits = cleanLimits(body.limits);
        if (!limits) return json({ error: 'Pick limits between $10 and $5,000 a trade, and up to $25,000 a day.' }, 400);
        return json(await prepareServerKey(address, limits, Number(body.days)));
      }
      case 'confirm': {
        if (!isHlAddress(body.agentAddress)) return json({ error: 'Invalid key.' }, 400);
        const confirmed = await confirmServerKey(address, body.agentAddress);
        if (confirmed.active) await consumeStepUp(request);
        return json(confirmed);
      }
      case 'limits': {
        const limits = cleanLimits(body.limits);
        if (!limits) return json({ error: 'Pick limits between $10 and $5,000 a trade, and up to $25,000 a day.' }, 400);
        // Lowering only ever lowers risk; raising either limit (or no live key to compare with) needs the step-up.
        const current = await serverKeyStatus(address);
        if (limitsRaised(current.active ? current.limits : null, limits) && !(await checkStepUp(request, { account: gate.account, action: 'auto.limits' }))) return stepUpAgain();
        return json({ ok: await setServerKeyLimits(address, limits) });
      }
      case 'off': return json(await turnOffServerKey(address));
      default: return json({ error: 'Unknown action.' }, 400);
    }
  } catch (error) {
    if (error instanceof ServerKeyRefusal) return json({ error: error.message }, 409);
    console.error('[server-key]', body.action, error instanceof Error ? error.message.slice(0, 200) : 'unknown');
    return json({ error: 'Something went wrong. Try again.' }, 500);
  }
};
