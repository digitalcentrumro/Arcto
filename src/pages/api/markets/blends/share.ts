import type { APIRoute } from 'astro';
import { accountLimit, apiJson, ipLimit, logError, readObject, sessionAddress } from '../../../../server/markets-api';
import { BLEND_ID_RE, blendsStore } from '../../../../server/markets-blends';
import { BoardError, boardDeps, isShareId, myShares, shareBlend, shareView } from '../../../../server/markets-blend-board';
import { cacheGet, cacheSet } from '../../../../server/redis';

export const prerender = false;

/**
 * Shared blends (P2).
 *  GET ?id=<share>            → { share } (public; the link view)
 *  GET ?mine=1                → { shared: { [blendId]: shareId } } (signed in)
 *  POST { blendId, share }    → share: true makes a link of one of YOUR saved blends; false removes it
 *  POST { id, copied: true }  → counts one copy per account (signed in)
 */
export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  const limited = await ipLimit('blend-share-read', request, clientAddress, 60);
  if (limited) return limited;
  const deps = boardDeps();
  if (!deps) return apiJson({ error: 'Sharing is unavailable right now.' }, 503);
  const viewer = await sessionAddress(request);
  try {
    if (url.searchParams.get('mine')) {
      if (!viewer) return apiJson({ error: 'Sign in first.' }, 401);
      return apiJson({ shared: await myShares(viewer, deps) });
    }
    const share = await shareView(url.searchParams.get('id') ?? '', viewer, deps);
    return share ? apiJson({ share }, 200, { 'X-Robots-Tag': 'noindex' }) : apiJson({ error: 'Basket not found.' }, 404);
  } catch (error) { logError('markets/blends/share', error); return apiJson({ error: 'Sharing is unavailable right now.' }, 503); }
};

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('blend-share-write', request, clientAddress, 30);
  if (limited) return limited;
  const address = await sessionAddress(request);
  if (!address) return apiJson({ error: 'Sign in first.' }, 401);
  const accountLimited = await accountLimit('blend-share-write-account', address, 20);
  if (accountLimited) return accountLimited;
  const body = await readObject(request, 300);
  if (body instanceof Response) return body;
  const deps = boardDeps();
  if (!deps) return apiJson({ error: 'Sharing is unavailable right now.' }, 503);
  try {
    if (body.copied === true) {
      if (!isShareId(body.id)) return apiJson({ error: 'Basket not found.' }, 404);
      const key = `blend-copy:${body.id}:${address}`;
      if (!(await cacheGet<number>(key))) {
        const share = await deps.store.get(body.id);
        if (share && share.address !== address) { await deps.store.addCopy(body.id); await cacheSet(key, 1, 90 * 86_400); }
      }
      return apiJson({ ok: true });
    }
    const blendId = String(body.blendId ?? '');
    if (!BLEND_ID_RE.test(blendId)) return apiJson({ error: 'Basket not found.' }, 404);
    if (body.share === false) {
      await deps.store.ensureSchema();
      await deps.store.remove(deps.network, address, blendId);
      return apiJson({ shared: await myShares(address, deps) });
    }
    const store = blendsStore();
    const blend = store ? (await store.list(address)).find((b) => b.id === blendId) : null;
    if (!blend) return apiJson({ error: 'Basket not found.' }, 404);
    const share = await shareBlend(address, blend, deps);
    return apiJson({ id: share.id, shared: await myShares(address, deps) });
  } catch (error) {
    if (error instanceof BoardError) return apiJson({ error: error.message }, error.status);
    logError('markets/blends/share POST', error);
    return apiJson({ error: 'Sharing is unavailable right now.' }, 503);
  }
};
