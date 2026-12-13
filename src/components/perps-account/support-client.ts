/**
 * Support Tickets in the browser (docs/ASSISTANT-PLAN.md, Phase 1): reads and sends /api/perps-account/support. Rules
 * live on the server (server/support.ts); this file only parses, sends and formats.
 */
export const SUPPORT_API = '/api/perps-account/support';

export type TicketStatus = 'open' | 'in_progress' | 'waiting_on_you' | 'resolved' | 'unresolved' | 'closed_by_user';
export type TicketView = {
  ref: string; category: string; categoryLabel: string; subject: string; status: TicketStatus; statusLabel: string; closed: boolean;
  canReply: boolean; source: 'manual' | 'assistant'; unread: boolean; contactEmail: string | null;
  diagnostics: { page?: string; appVersion?: string; browser?: string; space?: string };
  createdAt: string; updatedAt: string; closedAt: string | null; messageCount: number;
};
export type MessageView = { id: number; author: 'user' | 'support' | 'assistant'; body: string; createdAt: string };
export type Category = { id: string; label: string };
export type TicketList = { tickets: TicketView[]; unread: number; categories: Category[]; limits: { open: number; perDay: number } };
export type TicketThread = { ticket: TicketView; messages: MessageView[] };

const STATUSES = new Set<TicketStatus>(['open', 'in_progress', 'waiting_on_you', 'resolved', 'unresolved', 'closed_by_user']);
const str = (value: unknown) => (typeof value === 'string' ? value : '');

export function parseTicket(raw: unknown): TicketView | null {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const ref = str(r.ref);
  const status = str(r.status) as TicketStatus;
  if (!/^ARC-\d+$/.test(ref) || !STATUSES.has(status)) return null;
  const d = (r.diagnostics && typeof r.diagnostics === 'object' ? r.diagnostics : {}) as Record<string, unknown>;
  return {
    ref, category: str(r.category), categoryLabel: str(r.categoryLabel) || 'Something else', subject: str(r.subject), status,
    statusLabel: str(r.statusLabel) || status, closed: r.closed === true, canReply: r.canReply === true, source: r.source === 'assistant' ? 'assistant' : 'manual',
    unread: r.unread === true, contactEmail: str(r.contactEmail) || null,
    diagnostics: {
      ...(str(d.page) ? { page: str(d.page) } : {}), ...(str(d.appVersion) ? { appVersion: str(d.appVersion) } : {}),
      ...(str(d.browser) ? { browser: str(d.browser) } : {}), ...(str(d.space) ? { space: str(d.space) } : {}),
    },
    createdAt: str(r.createdAt), updatedAt: str(r.updatedAt), closedAt: str(r.closedAt) || null, messageCount: Number(r.messageCount) || 0,
  };
}

export function parseMessages(raw: unknown): MessageView[] {
  return (Array.isArray(raw) ? raw : []).flatMap((item): MessageView[] => {
    const r = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const author = r.author === 'support' || r.author === 'assistant' ? r.author : r.author === 'user' ? 'user' : null;
    if (!author || typeof r.body !== 'string') return [];
    return [{ id: Number(r.id) || 0, author, body: r.body, createdAt: str(r.createdAt) }];
  });
}

export function parseList(body: unknown): TicketList {
  const r = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const limits = (r.limits && typeof r.limits === 'object' ? r.limits : {}) as Record<string, unknown>;
  return {
    tickets: (Array.isArray(r.tickets) ? r.tickets : []).map(parseTicket).filter((ticket): ticket is TicketView => ticket !== null),
    unread: Number(r.unread) || 0,
    categories: (Array.isArray(r.categories) ? r.categories : []).flatMap((c): Category[] => {
      const item = (c ?? {}) as Record<string, unknown>;
      return typeof item.id === 'string' && typeof item.label === 'string' ? [{ id: item.id, label: item.label }] : [];
    }),
    limits: { open: Number(limits.open) || 5, perDay: Number(limits.perDay) || 10 },
  };
}

async function send(init?: RequestInit, query = ''): Promise<Record<string, unknown>> {
  const response = await fetch(`${SUPPORT_API}${query}`, { credentials: 'same-origin', ...init, headers: { ...(init?.body ? { 'content-type': 'application/json' } : {}), ...(init?.headers ?? {}) } });
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new Error(typeof body.error === 'string' ? body.error : 'Couldn’t reach Support. Try again.');
  return body;
}

export const loadTickets = async () => parseList(await send());

function threadFrom(body: Record<string, unknown>): TicketThread {
  const ticket = parseTicket(body.ticket);
  if (!ticket) throw new Error('Couldn’t read that ticket.');
  return { ticket, messages: parseMessages(body.messages) };
}
export const loadThread = async (ref: string) => threadFrom(await send(undefined, `?ref=${encodeURIComponent(ref)}`));

export async function createTicket(input: { category: string; subject: string; message: string; page?: string }): Promise<TicketView> {
  const body = await send({ method: 'POST', body: JSON.stringify({ action: 'create', ...input }) });
  const ticket = parseTicket(body.ticket);
  if (!ticket) throw new Error('Couldn’t read the new ticket.');
  return ticket;
}
export const replyTicket = async (ref: string, message: string) => threadFrom(await send({ method: 'POST', body: JSON.stringify({ action: 'reply', ref, message }) }));
export const closeTicket = async (ref: string) => threadFrom(await send({ method: 'POST', body: JSON.stringify({ action: 'close', ref }) }));

/** Status tone for the chip: needs the user / in hand / done. */
export function statusTone(status: TicketStatus): 'attention' | 'active' | 'done' {
  if (status === 'waiting_on_you') return 'attention';
  if (status === 'open' || status === 'in_progress') return 'active';
  return 'done';
}

export const AUTHOR_NAMES: Record<MessageView['author'], string> = { user: 'You', support: 'Arcto Support', assistant: 'Arcto Assistant' };

/** "7 Dec, 14:05" in the device's time zone. */
export function stamp(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  return date.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
