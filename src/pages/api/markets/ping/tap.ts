import type { APIRoute } from 'astro';
import { accountLimit, apiJson, ipLimit, logError, readObject, sessionWalletAddress } from '../../../../server/markets-api';
import { liveTapDeps, pingTap, TapError } from '../../../../server/markets-ping-tap';
import { ServerKeyRefusal, serverKeyStatus } from '../../../../server/server-key';
import type { Network } from '../../../../server/markets-positions';
import { hlNetwork } from '../../../../lib/markets/network';
import { sessionWallet } from '../../../../server/session';
import { isAddress } from '../../../../server/markets-archive';

export const prerender = false;

/** Ping one-tap (P3): GET → { active } (Auto key on?) · POST { alertId, side: 'up'|'down', usd } → { ok, coin, side, usd }. */
export const GET: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('ping-tap-read', request, clientAddress, 30);
  if (limited) return limited;
  const address = await sessionWalletAddress(request);
  if (!address) return apiJson({ active: false });
  const key = await serverKeyStatus(address).catch(() => null);
  return apiJson({ active: Boolean(key?.active) });
};

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('ping-tap', request, clientAddress, 10);
  if (limited) return limited;
  // Phase 6 review #3: the alert is looked up under the ACCOUNT, the trade goes to the session's WALLET.
  const user = await sessionWallet(request).catch(() => null);
  if (!user || user.namespace !== 'eip155' || !isAddress(user.account) || !isAddress(user.address)) return apiJson({ error: 'Sign in first.' }, 401);
  const account = user.account.toLowerCase();
  const address = user.address.toLowerCase();
  const accountLimited = await accountLimit('ping-tap-account', account, 6);
  if (accountLimited) return accountLimited;
  const body = await readObject(request, 300);
  if (body instanceof Response) return body;
  const deps = liveTapDeps(hlNetwork().name as Network);
  if (!deps) return apiJson({ error: 'One-tap is unavailable right now.' }, 503);
  try {
    const key = await serverKeyStatus(address).catch(() => null);
    if (!key?.active) return apiJson({ error: 'Turn on Auto trading first.' }, 409);
    return apiJson({ ok: true, ...(await pingTap({ account, wallet: address }, { alertId: body.alertId, side: body.side, usd: body.usd }, deps)) });
  } catch (error) {
    if (error instanceof TapError || error instanceof ServerKeyRefusal) return apiJson({ error: error.message }, error instanceof TapError ? error.status : 409);
    logError('markets/ping/tap', error);
    return apiJson({ error: 'Couldn’t confirm it. Check your positions before trying again.' }, 502);
  }
};
