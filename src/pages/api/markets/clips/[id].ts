import type { APIRoute } from 'astro';
import { clientIp } from '../../../../server/client-ip';
import { sharedRateLimit } from '../../../../server/redis';
import { sessionWallet } from '../../../../server/session';
import { clipsDeps, deleteClip } from '../../../../server/markets-clips';
import { isAddress } from '../../../../server/markets-archive';
import { isClipId } from '../../../../components/markets/modes/clips/model';

export const prerender = false;

/** DELETE /api/markets/clips/<id>: the signed-in owner deletes their card (its page and image then answer 404). */
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export const DELETE: APIRoute = async ({ params, request, clientAddress }) => {
  const wait = await sharedRateLimit('markets-clips-write', clientIp(request, clientAddress), 30, 60).catch(() => 0);
  if (wait) return json({ error: 'Please wait a moment.' }, 429);
  // Phase 6a: per WALLET (calls are a wallet's trades).
  const account = await sessionWallet(request).catch(() => null);
  const address = account && account.namespace === 'eip155' && isAddress(account.address) ? account.address.toLowerCase() : null;
  if (!address) return json({ error: 'Sign in first.' }, 401);
  const id = String(params.id ?? '');
  if (!isClipId(id)) return json({ error: 'Not found.' }, 404);
  const deps = clipsDeps();
  if (!deps) return json({ error: 'Sharing is unavailable right now.' }, 503);
  try {
    return (await deleteClip(address, id, deps)) ? json({ ok: true }) : json({ error: 'Not found.' }, 404);
  } catch (error) {
    console.error('[markets/clips] DELETE', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return json({ error: 'Couldn’t delete it. Try again.' }, 503);
  }
};
