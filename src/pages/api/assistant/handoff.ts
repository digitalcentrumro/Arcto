import type { APIRoute } from 'astro';
import { randomBytes } from 'node:crypto';
import { clientIp } from '../../../server/client-ip';
import { cacheGet, cacheSet, sharedRateLimit } from '../../../server/redis';
import { readSmallJson } from '../../../server/perps-accounts';
import { parseTurns } from '../../../server/assistant';

export const prerender = false;

/**
 * Website → app (Phase 2): the website can't see a sign-in (the session lives on the app), so "Continue in the app"
 * parks the conversation for 10 minutes under a random code and the app picks it up once.
 *  POST { messages } → { code }
 *  GET ?code=… → { messages } (then forgotten)
 * The conversation is never in the address, only the code.
 */
const TTL_SECONDS = 600;
const KEY = (code: string) => `assistant:handoff:${code}`;

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const body = await readSmallJson(request, 64_000);
  const turns = parseTurns([...(Array.isArray(body?.messages) ? body!.messages as unknown[] : []), { role: 'user', content: '.' }])?.slice(0, -1);
  if (!turns?.length) return Response.json({ error: 'Invalid request.' }, { status: 400 });
  if (await sharedRateLimit('assistant-handoff', clientIp(request, clientAddress), 20, 3_600)) return Response.json({ error: 'Try again later.' }, { status: 429 });
  const code = randomBytes(18).toString('base64url');
  await cacheSet(KEY(code), turns, TTL_SECONDS);
  return Response.json({ code }, { headers: { 'Cache-Control': 'no-store' } });
};

export const GET: APIRoute = async ({ url }) => {
  const code = url.searchParams.get('code') ?? '';
  if (!/^[A-Za-z0-9_-]{24}$/.test(code)) return Response.json({ error: 'Not found.' }, { status: 404 });
  const messages = await cacheGet<unknown[]>(KEY(code)).catch(() => null);
  if (!messages) return Response.json({ error: 'Not found.' }, { status: 404 });
  await cacheSet(KEY(code), null, 1).catch(() => undefined);
  return Response.json({ messages }, { headers: { 'Cache-Control': 'no-store' } });
};
