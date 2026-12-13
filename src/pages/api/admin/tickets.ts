import type { APIRoute } from 'astro';
import { perpsJson, readSmallJson } from '../../../server/perps-accounts';
import { adminFailed, adminGuard, adminStepUpRefusal } from '../../../server/admin-api';
import { QUEUE_FILTERS, type QueueFilter } from '../../../server/admin';
import {
  messageView, supportNote, supportReply, supportSetStatus, ticketIdFromRef, ticketView, TICKET_STATUSES, type TicketStatus,
} from '../../../server/support';
import { supportDeps } from '../../../server/support-api';

export const prerender = false;

/**
 * Admin › Tickets (docs/ASSISTANT-PLAN.md, Phase 3). Admin only; 404 to everyone else.
 *  GET ?filter=needs_reply|in_progress|waiting|closed|all&q=  → { tickets: [TicketView + account, username, supportUnread] }
 *  GET ?ref=ARC-1042 → { ticket, account, messages (internal notes included) }
 *  POST { action: 'reply', ref, message, status? }   → the user is told (push + email); status default waiting_on_you
 *  POST { action: 'note', ref, message }              → internal, never shown to the user
 *  POST { action: 'status', ref, status }             → closing tells the user
 * Every write needs a step-up proof (x-arcto-step-up, action 'admin.ticket'; server/step-up.ts) and is in the admin log.
 */
const STATUS_SET = new Set<string>(TICKET_STATUSES);

export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  const context = await adminGuard(request, url, clientAddress);
  if ('response' in context) return context.response;
  try {
    const deps = supportDeps();
    if (!deps) return perpsJson({ error: 'Storage is unavailable.' }, 503);
    const now = context.api.now();
    const refParam = url.searchParams.get('ref');
    if (refParam !== null) {
      const id = ticketIdFromRef(refParam);
      const ticket = id ? await deps.store.getAny(id) : null;
      if (!ticket) return perpsJson({ error: 'Ticket not found.' }, 404);
      const [messages, account] = await Promise.all([deps.store.messages(ticket.id), context.store.account(ticket.account)]);
      // Opening it in Admin counts as read for Support.
      if (ticket.supportUnread) await deps.store.update(ticket.id, { supportUnread: false }, new Date(now));
      return perpsJson({
        ticket: { ...ticketView(ticket, now), account: ticket.account, supportUnread: false },
        account: account ? { address: account.address, username: account.username, createdAt: account.createdAt.toISOString(), mfaOn: account.mfaOn } : null,
        messages: messages.map(messageView),
      });
    }
    const filter = (QUEUE_FILTERS as readonly string[]).includes(url.searchParams.get('filter') ?? '') ? url.searchParams.get('filter') as QueueFilter : 'needs_reply';
    const search = (url.searchParams.get('q') ?? '').slice(0, 80);
    const tickets = await context.store.queue(filter, search, 200);
    return perpsJson({
      filter,
      tickets: tickets.map((ticket) => ({ ...ticketView(ticket, now), account: ticket.account, username: ticket.username, supportUnread: ticket.supportUnread })),
    });
  } catch (error) {
    return adminFailed('tickets read', error);
  }
};

export const POST: APIRoute = async ({ request, url, clientAddress }) => {
  const context = await adminGuard(request, url, clientAddress);
  if ('response' in context) return context.response;
  const body = await readSmallJson(request, 16_000);
  if (!body || (body.action !== 'reply' && body.action !== 'note' && body.action !== 'status')) return perpsJson({ error: 'Invalid request.' }, 400);
  const id = ticketIdFromRef(body.ref);
  if (!id) return perpsJson({ error: 'Ticket not found.' }, 404);
  const status = typeof body.status === 'string' && STATUS_SET.has(body.status) ? body.status as TicketStatus : null;
  if (body.action === 'status' && !status) return perpsJson({ error: 'Pick a status.' }, 400);
  try {
    const refused = await adminStepUpRefusal(context, request, 'admin.ticket');
    if (refused) return refused;
    const deps = supportDeps();
    if (!deps) return perpsJson({ error: 'Storage is unavailable.' }, 503);
    const result = body.action === 'reply' ? await supportReply(id, body.message, status ?? 'waiting_on_you', deps)
      : body.action === 'note' ? await supportNote(id, body.message, deps)
        : await supportSetStatus(id, status!, deps);
    if (!result.ok) return perpsJson({ error: result.error }, result.status);
    await context.store.audit({
      adminDid: context.account.did, action: `ticket.${body.action}`, account: result.ticket.account, ticketId: result.ticket.id,
      detail: { status: result.ticket.status, ...(body.action !== 'status' ? { length: String(body.message ?? '').length } : {}) },
    });
    const messages = await deps.store.messages(result.ticket.id);
    const now = context.api.now();
    return perpsJson({ ticket: { ...ticketView(result.ticket, now), account: result.ticket.account, supportUnread: result.ticket.supportUnread }, messages: messages.map(messageView) });
  } catch (error) {
    return adminFailed('tickets write', error);
  }
};
