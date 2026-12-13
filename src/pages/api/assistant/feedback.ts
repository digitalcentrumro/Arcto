import type { APIRoute } from 'astro';
import { clientIp } from '../../../server/client-ip';
import { sharedRateLimit } from '../../../server/redis';
import { readSmallJson } from '../../../server/perps-accounts';
import { feedback } from '../../../server/assistant-api';

export const prerender = false;

/**
 * POST { kind: 'up' | 'down', question, answer?, page? } → { saved } (Phase 2). A thumbs up or down on one answer: the
 * question and (for a thumbs down) the answer, so the docs can be fixed. Nothing about the account or the person.
 */
export const POST: APIRoute = async ({ request, clientAddress }) => {
  const body = await readSmallJson(request, 8_000);
  if (!body || (body.kind !== 'up' && body.kind !== 'down') || typeof body.question !== 'string' || !body.question.trim()) {
    return Response.json({ error: 'Invalid request.' }, { status: 400 });
  }
  if (await sharedRateLimit('assistant-feedback', clientIp(request, clientAddress), 30, 3_600)) return Response.json({ saved: false }, { status: 429 });
  const store = feedback();
  if (!store) return Response.json({ saved: false }, { status: 503 });
  const page = typeof body.page === 'string' && body.page.startsWith('/') ? body.page.slice(0, 200) : null;
  await store.add({
    kind: body.kind, question: body.question.trim().slice(0, 500),
    answer: body.kind === 'down' && typeof body.answer === 'string' ? body.answer.slice(0, 2_000) : null, page,
  }).catch(() => undefined);
  return Response.json({ saved: true }, { headers: { 'Cache-Control': 'no-store' } });
};
