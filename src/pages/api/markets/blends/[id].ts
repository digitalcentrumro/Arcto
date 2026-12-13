import type { APIRoute } from 'astro';
import { checkBlendInput } from '../../../../components/markets/modes/blend/rules';
import { BLEND_ID_RE, BLENDS_BODY_MAX, blendRefusal, blendsAccess } from '../../../../server/markets-blends';
import { perpsJson, readSmallJson } from '../../../../server/perps-accounts';
import { boardDeps } from '../../../../server/markets-blend-board';

export const prerender = false;

/**
 * One saved blend of the SIGNED-IN perps account (see ./index.ts). Another account's blend answers 404, as a missing one.
 *
 * PUT { name, legs } → { blend } · 400 rule · 404 · 409 name taken
 * DELETE             → { ok: true } · 404
 */

const badId = () => perpsJson({ error: 'Basket not found.' }, 404);

export const PUT: APIRoute = async ({ request, url, params, clientAddress }) => {
  const access = await blendsAccess(request, url, clientAddress, 'write');
  if ('response' in access) return access.response;
  const id = String(params.id ?? '');
  if (!BLEND_ID_RE.test(id)) return badId();
  const body = await readSmallJson(request, BLENDS_BODY_MAX);
  if (!body) return perpsJson({ error: 'Invalid request.' }, 400);
  const input = checkBlendInput(body);
  if (!input.ok) return perpsJson({ error: input.error }, 400);
  try {
    const result = await access.store.update(access.address, id, input.name, input.legs);
    return result.ok ? perpsJson({ blend: result.blend }) : blendRefusal(result.reason);
  } catch (error) {
    console.error('[markets-blends] update failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return perpsJson({ error: 'Couldn’t save the basket. Try again.' }, 502);
  }
};

export const DELETE: APIRoute = async ({ request, url, params, clientAddress }) => {
  const access = await blendsAccess(request, url, clientAddress, 'write');
  if ('response' in access) return access.response;
  const id = String(params.id ?? '');
  if (!BLEND_ID_RE.test(id)) return badId();
  try {
    if (!(await access.store.remove(access.address, id))) return badId();
    // Its board link goes with it.
    const deps = boardDeps();
    if (deps) await deps.store.remove(deps.network, access.address, id).catch(() => false);
    return perpsJson({ ok: true });
  } catch (error) {
    console.error('[markets-blends] delete failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return perpsJson({ error: 'Couldn’t delete the basket. Try again.' }, 502);
  }
};
