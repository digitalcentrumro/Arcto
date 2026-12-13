import type { APIRoute } from 'astro';
import { ipLimit } from '../../../../server/markets-api';
import { joinTarget, onairDeps } from '../../../../server/markets-onair';
import { arctoOrigins } from '../../../../lib/site';

export const prerender = false;

/** A viewer's join link (QR): 302 to the streamer's delayed featured call on Calls with their invite; else the app. */
export const GET: APIRoute = async ({ params, request, clientAddress }) => {
  const limited = await ipLimit('og-onair-join', request, clientAddress, 120);
  if (limited) return limited;
  const app = arctoOrigins(new URL(request.url)).app;
  const deps = onairDeps();
  const path = deps ? await joinTarget(String(params.id ?? ''), deps).catch(() => '/') : '/';
  return new Response(null, { status: 302, headers: { Location: `${app}${path}`, 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });
};
