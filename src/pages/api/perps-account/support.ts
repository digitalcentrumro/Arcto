import type { APIRoute } from 'astro';
import { clientIp } from '../../../server/client-ip';
import {
  deviceLabel, isPerpsRequest, perpsAccountRateLimit, perpsJson, perpsNotFound, perpsRateLimit, readSmallJson, requirePerpsAccount,
  sessionWalletOf, tooMany,
} from '../../../server/perps-accounts';
import {
  cleanBody, forUser, markRead, MAX_NEW_PER_DAY, MAX_OPEN_TICKETS, messageView, openTicket, parseNewTicket, ticketIdFromRef, ticketView, userClose, userReply,
  TICKET_CATEGORIES,
} from '../../../server/support';
import { supportDeps } from '../../../server/support-api';

export const prerender = false;

/**
 * Support Tickets (docs/ASSISTANT-PLAN.md, Phase 1; rules in server/support.ts). App site only, account session.
 *  GET                → { tickets: TicketView[], unread, categories, limits }
 *  GET ?ref=ARC-1042  → { ticket: TicketView, messages: MessageView[] } (and its Support messages count as read)
 *  POST { action: 'create', category, subject, message, page?, appVersion? } → { ticket } (201)
 *  POST { action: 'reply', ref, message } → { ticket, messages }   (a closed ticket reopens within 14 days)
 *  POST { action: 'close', ref } → { ticket, messages }
 * No database → 503 (fail closed). Someone else's ticket is 404, the same as one that doesn't exist.
 */
const READ = { globalCapacity: 120, globalPerSecond: 2, clientCapacity: 30, clientPerSecond: 0.5 };
const WRITE = { globalCapacity: 30, globalPerSecond: 0.5, clientCapacity: 8, clientPerSecond: 0.05 };
const LIST_LIMIT = 100;
/** The Assistant conversation copied onto a ticket opened from it. */
const TRANSCRIPT_MAX = 6_000;
const commit = () => (process.env.RAILWAY_GIT_COMMIT_SHA || '').trim().slice(0, 7);

const unavailable = () => perpsJson({ error: 'Support is unavailable right now. Try again later.' }, 503);
const failed = (where: string, error: unknown) => {
  console.error(`[perps-account/support] ${where}`, error instanceof Error ? error.message.slice(0, 160) : 'unknown');
  return perpsJson({ error: 'Couldn’t do that. Try again.' }, 500);
};

export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const wait = perpsRateLimit('support', clientIp(request, clientAddress), READ);
  if (wait) return tooMany(wait);
  try {
    const found = await requirePerpsAccount(request, url);
    if ('response' in found) return found.response;
    const accountWait = perpsAccountRateLimit('support', found.account.address, READ);
    if (accountWait) return tooMany(accountWait);
    const deps = supportDeps();
    if (!deps) return unavailable();
    const now = deps.now();
    const refParam = url.searchParams.get('ref');
    if (refParam !== null) {
      const id = ticketIdFromRef(refParam);
      const ticket = id ? await deps.store.get(found.account.address, id) : null;
      if (!ticket) return perpsJson({ error: 'Ticket not found.' }, 404);
      const messages = await deps.store.messages(ticket.id);
      if (ticket.userUnread) await markRead(found.account.address, ticket.id, deps);
      return perpsJson({ ticket: { ...ticketView(ticket, now), unread: false }, messages: forUser(messages).map(messageView) });
    }
    const [tickets, unread] = await Promise.all([deps.store.list(found.account.address, LIST_LIMIT), deps.store.unreadCount(found.account.address)]);
    return perpsJson({
      tickets: tickets.map((ticket) => ticketView(ticket, now)), unread,
      categories: TICKET_CATEGORIES, limits: { open: MAX_OPEN_TICKETS, perDay: MAX_NEW_PER_DAY },
    });
  } catch (error) {
    return failed('read', error);
  }
};

export const POST: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const wait = perpsRateLimit('support-write', clientIp(request, clientAddress), WRITE);
  if (wait) return tooMany(wait);
  const body = await readSmallJson(request, 16_000);
  if (!body || (body.action !== 'create' && body.action !== 'reply' && body.action !== 'close')) return perpsJson({ error: 'Invalid request.' }, 400);
  try {
    const found = await requirePerpsAccount(request, url);
    if ('response' in found) return found.response;
    const accountWait = perpsAccountRateLimit('support-write', found.account.address, WRITE);
    if (accountWait) return tooMany(accountWait);
    const deps = supportDeps();
    if (!deps) return unavailable();
    const account = found.account.address;

    if (body.action === 'create') {
      const parsed = parseNewTicket(body);
      if (!parsed.ok) return perpsJson({ error: parsed.error }, 400);
      const result = await openTicket({ address: account, did: found.account.did },
        {
          ...parsed.value,
          // The running build, from the server (the browser's word isn't needed): the commit it was built from.
          diagnostics: { ...parsed.value.diagnostics, ...(commit() ? { appVersion: commit() } : {}) },
          browser: deviceLabel(request.headers.get('user-agent')), space: sessionWalletOf(found.session) ?? undefined,
          source: body.source === 'assistant' ? 'assistant' : 'manual',
        }, deps);
      if (!result.ok) {
        return perpsJson({ error: result.reason === 'too_many_open'
          ? `You have ${MAX_OPEN_TICKETS} open tickets. Reply on one of them, or close one first.`
          : 'You’ve opened a lot of tickets today. Try again tomorrow, or reply on an open one.' }, 429);
      }
      // Opened from Arcto Assistant: the conversation goes on the ticket, after the user's description (the user sees it too).
      const transcript = body.source === 'assistant' ? cleanBody(body.transcript).slice(0, TRANSCRIPT_MAX) : '';
      const ticket = transcript
        ? await deps.store.addMessage(result.ticket.id, { author: 'assistant', body: `Conversation with Arcto Assistant:

${transcript}`, now: new Date(deps.now()) }, {}) ?? result.ticket
        : result.ticket;
      return perpsJson({ ticket: ticketView(ticket, deps.now()) }, 201);
    }

    const id = ticketIdFromRef(body.ref);
    if (!id) return perpsJson({ error: 'Ticket not found.' }, 404);
    const result = body.action === 'reply' ? await userReply(account, id, body.message, deps) : await userClose(account, id, deps);
    if (!result.ok) return perpsJson({ error: result.error }, result.status);
    const messages = await deps.store.messages(result.ticket.id);
    return perpsJson({ ticket: ticketView(result.ticket, deps.now()), messages: forUser(messages).map(messageView) });
  } catch (error) {
    return failed('write', error);
  }
};
