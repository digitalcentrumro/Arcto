import type { APIRoute } from 'astro';
import { accountLimit, apiJson, ipLimit, logError, sessionAddress } from '../../../../server/markets-api';
import { climbDeps, climbView, joinClimb } from '../../../../server/markets-climb';

export const prerender = false;

/** Climb: join (signed-in account only) → the new ClimbView. */
export const POST: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('markets-climb-write', request, clientAddress, 20);
  if (limited) return limited;
  const address = await sessionAddress(request);
  if (!address) return apiJson({ error: 'Sign in first.' }, 401);
  const accountLimited = await accountLimit('markets-climb-write-account', address, 10);
  if (accountLimited) return accountLimited;
  const deps = climbDeps();
  if (!deps) return apiJson({ error: 'The league is unavailable right now.' }, 503);
  try {
    const result = await joinClimb(address, deps);
    if (!result.ok) return apiJson({ error: result.reason }, 403);
    return apiJson(await climbView(address, deps));
  } catch (error) { logError('markets/climb/join', error); return apiJson({ error: 'The league is unavailable right now.' }, 503); }
};
