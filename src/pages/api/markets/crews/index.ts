import type { APIRoute } from 'astro';
import { accountLimit, apiJson, ipLimit, logError, readObject, sessionAddress } from '../../../../server/markets-api';
import { createCrew, CrewError, crewDeps, invitePreview, joinCrew, myCrews } from '../../../../server/markets-crews';

export const prerender = false;

/**
 * Crews (P2), signed-in only; nothing here is public.
 *  GET                         → { crews: CrewSummary[] }
 *  GET ?invite=<code>          → { invite: { name, size, max } }
 *  POST { action: 'create', name }  → { id }
 *  POST { action: 'join', invite }  → { id }
 */
const unavailable = () => apiJson({ error: 'Crews are unavailable right now.' }, 503);

export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  const limited = await ipLimit('crews-read', request, clientAddress, 60);
  if (limited) return limited;
  const address = await sessionAddress(request);
  if (!address) return apiJson({ error: 'Sign in first.' }, 401);
  const deps = crewDeps();
  if (!deps) return unavailable();
  try {
    const invite = url.searchParams.get('invite');
    if (invite !== null) return apiJson({ invite: await invitePreview(invite, deps) });
    return apiJson({ crews: await myCrews(address, deps) });
  } catch (error) {
    if (error instanceof CrewError) return apiJson({ error: error.message }, error.status);
    logError('markets/crews', error);
    return unavailable();
  }
};

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('crews-write', request, clientAddress, 20);
  if (limited) return limited;
  const address = await sessionAddress(request);
  if (!address) return apiJson({ error: 'Sign in first.' }, 401);
  const accountLimited = await accountLimit('crews-write-account', address, 10);
  if (accountLimited) return accountLimited;
  const body = await readObject(request, 300);
  if (body instanceof Response) return body;
  const deps = crewDeps();
  if (!deps) return unavailable();
  try {
    if (body.action === 'create') return apiJson({ id: (await createCrew(address, body.name, deps)).id });
    if (body.action === 'join') return apiJson({ id: (await joinCrew(address, body.invite, deps)).id });
    return apiJson({ error: 'Invalid request.' }, 400);
  } catch (error) {
    if (error instanceof CrewError) return apiJson({ error: error.message }, error.status);
    logError('markets/crews POST', error);
    return unavailable();
  }
};
