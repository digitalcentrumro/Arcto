import type { APIRoute } from 'astro';
import { apiJson, ipLimit, logError, sessionAddress } from '../../../../server/markets-api';
import { climbDeps, climbView } from '../../../../server/markets-climb';

export const prerender = false;

/** Climb (P2): the signed-in account's group, last week and badges. Others appear only through public profiles. */
export const GET: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('markets-climb-read', request, clientAddress, 60);
  if (limited) return limited;
  const address = await sessionAddress(request);
  if (!address) return apiJson({ error: 'Sign in first.' }, 401);
  const deps = climbDeps();
  if (!deps) return apiJson({ error: 'The league is unavailable right now.' }, 503);
  try { return apiJson(await climbView(address, deps)); } catch (error) { logError('markets/climb', error); return apiJson({ error: 'The league is unavailable right now.' }, 503); }
};
