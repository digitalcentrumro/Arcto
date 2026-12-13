import type { APIRoute } from 'astro';
import { checkBlendInput } from '../../../../components/markets/modes/blend/rules';
import { BLENDS_BODY_MAX, blendRefusal, blendsAccess } from '../../../../server/markets-blends';
import { perpsJson, readSmallJson } from '../../../../server/perps-accounts';

export const prerender = false;

/**
 * Saved blends of the SIGNED-IN perps account (Markets plan §4 Blend, P1b private). The address comes from the perps
 * session only; nothing here is public. 404 off the app site, 401 signed out, 429 over a limit, 503 without a database.
 *
 * GET                    → { blends: SavedBlend[] } (newest change first, at most 20)
 * POST { name, legs }    → 201 { blend } · 400 rule (up to 8 markets, 5% steps adding to 100, name ≤ 32) · 409 limit/name
 * Change or delete one: ./[id].ts.
 */

export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  const access = await blendsAccess(request, url, clientAddress, 'read');
  if ('response' in access) return access.response;
  try {
    return perpsJson({ blends: await access.store.list(access.address) });
  } catch (error) {
    console.error('[markets-blends] list failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return perpsJson({ error: 'Baskets are unavailable right now.' }, 502);
  }
};

export const POST: APIRoute = async ({ request, url, clientAddress }) => {
  const access = await blendsAccess(request, url, clientAddress, 'write');
  if ('response' in access) return access.response;
  const body = await readSmallJson(request, BLENDS_BODY_MAX);
  if (!body) return perpsJson({ error: 'Invalid request.' }, 400);
  const input = checkBlendInput(body);
  if (!input.ok) return perpsJson({ error: input.error }, 400);
  try {
    const result = await access.store.create(access.address, input.name, input.legs);
    return result.ok ? perpsJson({ blend: result.blend }, 201) : blendRefusal(result.reason);
  } catch (error) {
    console.error('[markets-blends] save failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return perpsJson({ error: 'Couldn’t save the basket. Try again.' }, 502);
  }
};
