import type { APIRoute } from 'astro';
import { accountLimit, apiJson, ipLimit, logError, readObject, sessionAddress } from '../../../../server/markets-api';
import { actOnCrew, CrewError, crewDeps, crewView, isCrewAction, isCrewId } from '../../../../server/markets-crews';

export const prerender = false;

/** One crew, members only. GET → { crew: CrewView } · POST { action: leave | rotate | remove, member? } → { closed }. */
const unavailable = () => apiJson({ error: 'Crews are unavailable right now.' }, 503);

export const GET: APIRoute = async ({ params, request, clientAddress }) => {
  const limited = await ipLimit('crew-read', request, clientAddress, 60);
  if (limited) return limited;
  const address = await sessionAddress(request);
  if (!address) return apiJson({ error: 'Sign in first.' }, 401);
  const id = String(params.id ?? '');
  if (!isCrewId(id)) return apiJson({ error: 'Not found.' }, 404);
  const deps = crewDeps();
  if (!deps) return unavailable();
  try { return apiJson({ crew: await crewView(address, id, deps) }); } catch (error) {
    if (error instanceof CrewError) return apiJson({ error: error.message }, error.status);
    logError('markets/crews/id', error);
    return unavailable();
  }
};

export const POST: APIRoute = async ({ params, request, clientAddress }) => {
  const limited = await ipLimit('crew-write', request, clientAddress, 20);
  if (limited) return limited;
  const address = await sessionAddress(request);
  if (!address) return apiJson({ error: 'Sign in first.' }, 401);
  const accountLimited = await accountLimit('crew-write-account', address, 10);
  if (accountLimited) return accountLimited;
  const id = String(params.id ?? '');
  if (!isCrewId(id)) return apiJson({ error: 'Not found.' }, 404);
  const body = await readObject(request, 200);
  if (body instanceof Response) return body;
  if (!isCrewAction(body.action)) return apiJson({ error: 'Invalid request.' }, 400);
  const deps = crewDeps();
  if (!deps) return unavailable();
  try { return apiJson(await actOnCrew(address, id, body.action, body.member, deps, body.name)); } catch (error) {
    if (error instanceof CrewError) return apiJson({ error: error.message }, error.status);
    logError('markets/crews/id POST', error);
    return unavailable();
  }
};
