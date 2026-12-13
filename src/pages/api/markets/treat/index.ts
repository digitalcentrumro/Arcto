import type { APIRoute } from 'astro';
import { accountLimit, apiJson, ipLimit, logError, readObject } from '../../../../server/markets-api';
import { myGifts, quoteGift, recordGift, TreatError, treatDeps } from '../../../../server/markets-treat';
import { findGifts, relayClaim, relayCreate, relayMove, relayReturn, sponsorTransferGas, type Who } from '../../../../server/markets-treat-relay';
import { sessionWallet } from '../../../../server/session';
import { isAddress } from '../../../../server/markets-archive';

export const prerender = false;

/**
 * Gifts (Treat), signed in only. Users never need HYPE: they sign, Arcto's relayer sends (server/markets-treat-relay.ts).
 * The wallet is the session's (the Space in use); the daily cap and free-gas allowance count per account.
 *  GET → { gifts: MyGift[], ready } (ready: the relayer is configured).
 *  POST { action: 'quote', usd }        → reserves usd under the daily cap ($100 a UTC day per account). 429 past it.
 *  POST { action: 'gas' }               → tops up the HYPE the HyperCore → HyperEVM move costs, when short. { sent }
 *  POST { action: 'create', amount, claimKey, validAfter, validBefore, signature } → { id, expiresAt }. The claim key's
 *       ADDRESS only: the link's secret never reaches the server.
 *  POST { action: 'claim', id, signature, fallback } → pays the signed-in wallet's trading balance. { amount, toTrading }
 *  POST { action: 'return', id }        → the giver's expired gift back to their trading balance.
 *  POST { action: 'move', amount, salt, validAfter, validBefore, signature } → own HyperEVM USDC to trading.
 *  POST { action: 'find', claimKeys }   → this wallet's gifts made with these claim key ADDRESSES (lost answers).
 *  POST { id }                          → records a gift made on-chain by this wallet (the chain is checked).
 * 503 "Not available yet" without an escrow or a relayer.
 */
const unavailable = () => apiJson({ error: 'Not available yet.' }, 503);

async function who(request: Request): Promise<Who | null> {
  const session = await sessionWallet(request).catch(() => null);
  if (!session || session.namespace !== 'eip155' || !isAddress(session.address) || !isAddress(session.account)) return null;
  return { wallet: session.address.toLowerCase(), account: session.account.toLowerCase() };
}

export const GET: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('markets-treat-read', request, clientAddress, 30);
  if (limited) return limited;
  const me = await who(request);
  if (!me) return apiJson({ error: 'Sign in first.' }, 401);
  const deps = treatDeps();
  if (!deps) return unavailable();
  try { return apiJson({ gifts: await myGifts(me.wallet, deps), ready: Boolean(deps.relay) }); } catch (error) { logError('markets/treat', error); return apiJson({ error: 'Gifts are unavailable right now.' }, 503); }
};

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('markets-treat-write', request, clientAddress, 20);
  if (limited) return limited;
  const me = await who(request);
  if (!me) return apiJson({ error: 'Sign in first.' }, 401);
  const accountLimited = await accountLimit('markets-treat-write-account', me.account, 10);
  if (accountLimited) return accountLimited;
  const body = await readObject(request, 1_000);
  if (body instanceof Response) return body;
  const deps = treatDeps();
  if (!deps) return unavailable();
  try {
    switch (body.action) {
      case 'quote': return apiJson(await quoteGift(me.account, body.usd, deps));
      case 'gas': return apiJson(await sponsorTransferGas(me, deps));
      case 'create': return apiJson(await relayCreate(me, body, deps));
      case 'claim': return apiJson(await relayClaim(me, body, deps));
      case 'return': return apiJson(await relayReturn(me, body.id, deps));
      case 'move': return apiJson(await relayMove(me, body, deps));
      case 'find': return apiJson(await findGifts(me, body, deps));
      default: {
        const row = await recordGift(me.wallet, body.id, deps, me.account);
        return apiJson({ gift: { id: row.id, state: row.state, expiresAt: row.expiresAt } });
      }
    }
  } catch (error) {
    if (error instanceof TreatError) return apiJson({ error: error.message }, error.status);
    logError(`markets/treat POST ${typeof body.action === 'string' ? body.action.slice(0, 12) : 'record'}`, error);
    return apiJson({ error: 'Gifts are unavailable right now. Check your gifts before trying again.' }, 503);
  }
};
