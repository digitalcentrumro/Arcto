import type { APIRoute } from 'astro';
import { takeRateLimitToken } from '../../../server/rate-limit';
import { clientIp } from '../../../server/client-ip';

export const prerender = false;

/** Same-origin relay for PostHog ingestion. Only forwards to PostHog hosts; never adds credentials. */
const INGEST_HOST = (process.env.POSTHOG_INGEST_HOST || 'https://eu.i.posthog.com').replace(/\/$/, '');
const ASSET_HOST = INGEST_HOST.replace('.i.posthog.com', '-assets.i.posthog.com');
const MAX_BODY_BYTES = 2 * 1024 * 1024;

const proxy: APIRoute = async ({ request, params, clientAddress }) => {
  const { retryAfterSeconds } = takeRateLimitToken('posthog', clientIp(request, clientAddress), {
    globalCapacity: 3000, globalPerSecond: 200, clientCapacity: 120, clientPerSecond: 4,
  });
  if (retryAfterSeconds) return new Response(null, { status: 429 });
  const path = String(params.path || '');
  if (!/^[A-Za-z0-9/_.-]{1,200}$/.test(path) || path.includes('..')) return new Response(null, { status: 404 });
  const url = new URL(request.url);
  const upstream = new URL(`${path.startsWith('static/') ? ASSET_HOST : INGEST_HOST}/${path}`);
  upstream.search = url.search;
  // A visitor leaving the page often closes the connection while the last events are still being sent (send-on-leave).
  // Reading the body then fails: that's the visitor gone, not a server error (F11), so answer quietly.
  if (Number(request.headers.get('content-length') || 0) > MAX_BODY_BYTES) return new Response(null, { status: 413 });
  let body: ArrayBuffer | undefined;
  try { body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer(); }
  catch { return new Response(null, { status: 204 }); }
  if (body && body.byteLength > MAX_BODY_BYTES) return new Response(null, { status: 413 });
  const headers = new Headers();
  for (const name of ['content-type', 'content-encoding', 'accept']) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  // "fetch failed" (TypeError) is almost always a pooled connection PostHog already closed (ECONNRESET / socket closed):
  // one retry on a fresh connection gets the event through (PostHog drops duplicate events by their uuid).
  const send = () => fetch(upstream, { method: request.method, headers, body, signal: AbortSignal.timeout(10_000) });
  try {
    let response: Response;
    try { response = await send(); }
    catch (error) {
      if (!(error instanceof TypeError)) throw error;
      response = await send();
    }
    const out = new Headers();
    for (const name of ['content-type', 'cache-control']) {
      const value = response.headers.get(name);
      if (value) out.set(name, value);
    }
    return new Response(await response.arrayBuffer(), { status: response.status, headers: out });
  } catch (error) {
    // Log why (timeout, DNS, reset) instead of hiding it. Events are fire-and-forget: a failed one is dropped with 204,
    // so browsers don't retry into a struggling relay and our own error rate shows real failures only.
    const cause = (error as { cause?: { code?: string } } | null)?.cause?.code;
    console.warn('[ph] PostHog relay failed', error instanceof Error ? error.name : 'unknown', cause ?? '');
    return new Response(null, { status: request.method === 'POST' ? 204 : 502 });
  }
};

export const GET = proxy;
export const POST = proxy;
