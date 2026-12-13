import type { APIRoute } from 'astro';

export const prerender = false;

/**
 * The running deploy's id (app-version check, review 6 Dec finding 7: open tabs reload after a deploy, so an old page
 * never keeps placing orders with old rules). Railway sets RAILWAY_DEPLOYMENT_ID per deploy (the same on every replica
 * and restart of it); RAILWAY_GIT_COMMIT_SHA as a fallback. null locally: tabs then never reload.
 */
export const GET: APIRoute = () => {
  const version = (process.env.RAILWAY_DEPLOYMENT_ID || process.env.RAILWAY_GIT_COMMIT_SHA || '').trim().slice(0, 80) || null;
  return Response.json({ version }, { headers: { 'Cache-Control': 'no-store' } });
};
