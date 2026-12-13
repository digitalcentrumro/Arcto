import type { APIRoute } from 'astro';
import { clientIp } from '../../../server/client-ip';
import { perpsSession, perpsStore, readSmallJson } from '../../../server/perps-accounts';
import { verifyTurnstile, turnstileEnabled, TURNSTILE_ERROR } from '../../../server/turnstile';
import { chatConfigured, runChat } from '../../../server/ai-chat';
import {
  accountSummary, ASSISTANT_FEATURE, assistantTools, issuePass, modelMessages, parseTurns, passValid, sanitizeAnswer,
} from '../../../server/assistant';
import { assistantApi, cachedSystemPrompt, feedback } from '../../../server/assistant-api';
import { arctoPageSite, arctoOrigins } from '../../../lib/site';
import { isTimeZone } from '../../../lib/time';

export const prerender = false;

/**
 * Arcto Assistant (docs/ASSISTANT-PLAN.md, Phase 2). Both sites; signed in only on the app (the session cookie lives
 * there). POST { messages: [{role, content}], page, shareAccount?, turnstileToken?, pass? } → a stream of JSON lines:
 *   { type: 'pass', pass }           signed out: proof of the bot check for the next hour (send it back as `pass`)
 *   { type: 'text', delta }          the answer as it is written (show as plain text)
 *   { type: 'event', event }         e.g. { type: 'ticket_draft', category, subject, message }
 *   { type: 'done', text }           the final answer, links checked: replace the streamed text with it
 *   { type: 'error', error }         one line for the user
 * Nothing of the conversation is stored. No caps or limits on AI use (owner, 7 Dec 2026); signed-out visitors pass a
 * bot check once an hour when Turnstile is on.
 */
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export const POST: APIRoute = async ({ request, url, clientAddress }) => {
  const body = await readSmallJson(request, 64_000);
  const turns = parseTurns(body?.messages);
  if (!body || !turns) return json({ error: 'Invalid request.' }, 400);
  if (!chatConfigured()) return json({ error: 'Arcto Assistant is unavailable right now. The Docs and Contact page are still here.' }, 503);

  const site = arctoPageSite(url, request);
  const ip = clientIp(request, clientAddress);
  const session = site === 'app' ? await perpsSession(request, url).catch(() => null) : null;
  const account = session ? await perpsStore().accountByDid(session.did).catch(() => null) : null;
  const signedIn = Boolean(account && session && account.address === session.address);

  // Signed out: a bot check once an hour (Turnstile), then a signed pass for this IP.
  let pass: string | null = null;
  if (!signedIn && turnstileEnabled() && !passValid(body.pass, ip)) {
    if (!(await verifyTurnstile(body.turnstileToken, ip))) return json({ error: TURNSTILE_ERROR, needsCheck: true }, 403);
    pass = issuePass(ip);
  }

  const origins = arctoOrigins(url);
  const api = assistantApi();
  let system: { prompt: string; docIds: Set<string> };
  try { system = await cachedSystemPrompt(origins); } catch { return json({ error: 'Arcto Assistant is unavailable right now.' }, 503); }
  const page = typeof body.page === 'string' && body.page.startsWith('/') && !body.page.startsWith('//') ? body.page.slice(0, 200) : '/';

  let summary: string | null = null;
  if (signedIn && body.shareAccount === true) {
    const wallets = await perpsStore().accountWallets(account!.address).catch(() => []);
    const spaces = [{ wallet: account!.address, name: wallets.find((w) => w.address === account!.address)?.name ?? 'Main' },
      ...wallets.filter((w) => w.address !== account!.address).map((w) => ({ wallet: w.address, name: w.name }))];
    summary = await accountSummary({ username: account!.username, mfaOn: account!.mfaOn, spaces, dexes: api.dexes(), info: api.info, autoTrading: api.autoTrading })
      .catch(() => 'Account details could not be read right now.');
  }

  const tools = assistantTools({
    signedIn,
    myTickets: () => api.myTickets(account!.address),
    status: api.status,
    noteGap: async (question) => { await feedback()?.add({ kind: 'gap', question, page }); },
  });
  // The browser's time zone is not sent yet: the Privacy Policy (OpenRouter) lists what reaches the model, and it isn't
  // there. Once the owner adds it, AssistantPanel sends `timeZone` and this passes it on.
  const timeZone = typeof body.timeZone === 'string' && isTimeZone(body.timeZone) ? body.timeZone : null;
  const messages = modelMessages(system.prompt, { site, page, signedIn, account: summary, timeZone }, turns);

  const encoder = new TextEncoder();
  const abort = new AbortController();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (line: unknown) => controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
      if (pass) send({ type: 'pass', pass });
      try {
        for await (const event of runChat({ feature: ASSISTANT_FEATURE, messages, tools, maxTokens: 800, temperature: 0.2, signal: abort.signal })) {
          if (event.type === 'text') send({ type: 'text', delta: event.delta });
          else if (event.type === 'event') send({ type: 'event', event: event.event });
          else {
            const text = sanitizeAnswer(event.text, origins, system.docIds);
            send(text ? { type: 'done', text } : { type: 'error', error: 'I couldn’t put an answer together. Try asking another way.' });
          }
        }
      } catch (error) {
        console.warn('[assistant] chat failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
        send({ type: 'error', error: 'Arcto Assistant couldn’t answer just now. Try again in a moment.' });
      } finally {
        controller.close();
      }
    },
    cancel() { abort.abort(); },
  });
  return new Response(stream, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' } });
};
