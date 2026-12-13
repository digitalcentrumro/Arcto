import type { APIRoute } from 'astro';
import { clientIp } from '../../server/client-ip';
import { sharedRateLimit } from '../../server/redis';
import { sessionWallet } from '../../server/session';
import { subscribeAccount, type LiveKind } from '../../server/live-events';

export const prerender = false;

/**
 * The signed-in page's live channel (Server-Sent Events; server/live-events.ts). One stream per open tab, for the
 * session's wallet (Space) and its account: each event is just a kind ("lifeline", "positions"…); the page then re-reads
 * that view through the normal API. A comment every 20 s keeps proxies (Cloudflare closes idle streams at 100 s) from
 * dropping it, and the stream ends after STREAM_MS so a page never holds a connection for good (EventSource reconnects
 * by itself, after `retry`). Signed out: 401 (EventSource then stops).
 */
export const STREAM_MS = 10 * 60_000;
const HEARTBEAT_MS = 20_000;
/** Open streams per account on one instance (several tabs and devices; more is a loop or abuse). */
const MAX_PER_ACCOUNT = 12;
const open = new Map<string, number>();

export const GET: APIRoute = async ({ request, clientAddress }) => {
  if (await sharedRateLimit('live-stream', clientIp(request, clientAddress), 30, 60)) return new Response(null, { status: 429, headers: { 'Retry-After': '30' } });
  const who = await sessionWallet(request);
  if (!who) return new Response(null, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  const account = who.account.toLowerCase();
  const wallet = who.address.toLowerCase();
  if ((open.get(account) ?? 0) >= MAX_PER_ACCOUNT) return new Response(null, { status: 429, headers: { 'Retry-After': '30' } });
  open.set(account, (open.get(account) ?? 0) + 1);

  const encoder = new TextEncoder();
  let closed = false;
  const cleanups: Array<() => void> = [];
  const close = (controller?: ReadableStreamDefaultController) => {
    if (closed) return;
    closed = true;
    for (const cleanup of cleanups) cleanup();
    const left = (open.get(account) ?? 1) - 1;
    if (left > 0) open.set(account, left); else open.delete(account);
    try { controller?.close(); } catch { /* already closed */ }
  };

  const body = new ReadableStream({
    start(controller) {
      const send = (text: string) => { if (!closed) { try { controller.enqueue(encoder.encode(text)); } catch { close(); } } };
      // A burst (several writes for one trade) becomes one event per kind within 150 ms.
      const pending = new Set<LiveKind>();
      let flushTimer: ReturnType<typeof setTimeout> | null = null;
      const onEvent = (kind: LiveKind) => {
        pending.add(kind);
        flushTimer ??= setTimeout(() => {
          flushTimer = null;
          for (const each of pending) send(`event: change\ndata: ${each}\n\n`);
          pending.clear();
        }, 150);
      };
      cleanups.push(subscribeAccount(wallet, onEvent));
      if (account !== wallet) cleanups.push(subscribeAccount(account, onEvent));
      send(`retry: 3000\n: open\n\n`);
      const heartbeat = setInterval(() => send(`: hb\n\n`), HEARTBEAT_MS);
      const end = setTimeout(() => close(controller), STREAM_MS);
      cleanups.push(() => { clearInterval(heartbeat); clearTimeout(end); if (flushTimer) clearTimeout(flushTimer); });
      request.signal.addEventListener('abort', () => close(controller), { once: true });
    },
    cancel() { close(); },
  });

  return new Response(body, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
      Connection: 'keep-alive',
    },
  });
};
