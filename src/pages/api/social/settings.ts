import type { APIRoute } from 'astro';
import { accountLimit, apiJson, ipLimit, logError, readObject, sessionAddress } from '../../../server/markets-api';
import { CopyError } from '../../../server/markets-mirror-copy';
import { followDeps, setAllowCopy } from '../../../server/social-follow';
import { publicProfiles } from '../../../server/public-identity';

export const prerender = false;

/**
 * Social v2 account settings (per ACCOUNT). Signed in.
 *  GET  → { allowCopy, public, followers }
 *  POST { allowCopy: boolean } → { allowCopy }   ("Allow copying", off by default; on needs a public profile)
 */
const isPublic = async (account: string) => (await publicProfiles([account])).has(account);
const unavailable = () => apiJson({ error: 'Settings are unavailable right now.' }, 503);

export const GET: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('social-settings-read', request, clientAddress, 30);
  if (limited) return limited;
  const account = await sessionAddress(request);
  if (!account) return apiJson({ error: 'Sign in first.' }, 401);
  const d = followDeps();
  if (!d) return unavailable();
  try {
    const [allowCopy, pub, followers] = await Promise.all([d.optIn.get(account), isPublic(account), d.followers(account)]);
    return apiJson({ allowCopy, public: pub, followers });
  } catch (error) { logError('social/settings', error); return unavailable(); }
};

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('social-settings-write', request, clientAddress, 20);
  if (limited) return limited;
  const account = await sessionAddress(request);
  if (!account) return apiJson({ error: 'Sign in first.' }, 401);
  const accountLimited = await accountLimit('social-settings-write-account', account, 10);
  if (accountLimited) return accountLimited;
  const body = await readObject(request, 200);
  if (body instanceof Response) return body;
  const d = followDeps();
  if (!d) return unavailable();
  try {
    return apiJson(await setAllowCopy(account, body.allowCopy, { optIn: d.optIn, now: d.now, isPublic }));
  } catch (error) {
    if (error instanceof CopyError) return apiJson({ error: error.message }, error.status);
    logError('social/settings POST', error);
    return unavailable();
  }
};
