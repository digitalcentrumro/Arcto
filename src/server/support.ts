import { database } from './db';

/**
 * Support Tickets (docs/ASSISTANT-PLAN.md, Phase 1). A ticket belongs to an ACCOUNT (every Space of it), has a readable
 * reference (ARC-1042), a category, a status and a thread of messages. Users open them on Account › Support (or, from
 * Phase 2, through Arcto Assistant); the operator answers them in Admin (Phase 3, `supportReply`).
 *
 * Statuses:
 *   open            waiting for Support (new, or the user replied)
 *   in_progress     Support is on it
 *   waiting_on_you  Support asked the user something
 *   resolved        closed: solved                      ┐
 *   unresolved      closed: couldn't be solved           ├ closed: the user may reopen (by replying) within REOPEN_DAYS
 *   closed_by_user  closed by the user                   ┘
 *
 * Every rule lives here; routes only parse and call. The store is Postgres, or memory in tests.
 */

export const TICKET_STATUSES = ['open', 'in_progress', 'waiting_on_you', 'resolved', 'unresolved', 'closed_by_user'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
export const CLOSED_STATUSES: readonly TicketStatus[] = ['resolved', 'unresolved', 'closed_by_user'];
export const isClosed = (status: TicketStatus) => CLOSED_STATUSES.includes(status);

export const STATUS_LABELS: Record<TicketStatus, string> = {
  open: 'Open',
  in_progress: 'In progress',
  waiting_on_you: 'Waiting on you',
  resolved: 'Closed · resolved',
  unresolved: 'Closed · unresolved',
  closed_by_user: 'Closed by you',
};

export const TICKET_CATEGORIES = [
  { id: 'deposit', label: 'Deposit' },
  { id: 'withdrawal', label: 'Withdrawal' },
  { id: 'trade', label: 'Trade or order' },
  { id: 'signin', label: 'Sign-in & two-factor' },
  { id: 'gifts', label: 'Gifts' },
  { id: 'automate', label: 'Automate' },
  { id: 'bug', label: 'Something is broken' },
  { id: 'deletion', label: 'Account deletion' },
  { id: 'other', label: 'Something else' },
] as const;
export type TicketCategory = (typeof TICKET_CATEGORIES)[number]['id'];
const CATEGORY_IDS = new Set<string>(TICKET_CATEGORIES.map((category) => category.id));

export type TicketSource = 'manual' | 'assistant';
/** 'note': an internal Support note, never shown to the user (filtered by `forUser`). */
export type MessageAuthor = 'user' | 'support' | 'assistant' | 'note';
/** The messages a user may see: every one but Support's internal notes. */
export const forUser = <T extends { author: MessageAuthor }>(messages: T[]) => messages.filter((message) => message.author !== 'note');

/** What the browser told us about where the user was (shown back to them on the ticket). */
export type TicketDiagnostics = { page?: string; appVersion?: string; browser?: string; space?: string };

export type Ticket = {
  id: number;
  ref: string;
  account: string;
  category: TicketCategory;
  subject: string;
  status: TicketStatus;
  source: TicketSource;
  /** The sign-in email when the ticket was opened (Privy-verified), for reply emails. Null when it couldn't be read. */
  contactEmail: string | null;
  diagnostics: TicketDiagnostics;
  createdAt: Date;
  updatedAt: Date;
  closedAt: Date | null;
  /** A Support message the user hasn't opened yet. */
  userUnread: boolean;
  /** A user message Support hasn't opened yet (Admin, Phase 3). */
  supportUnread: boolean;
  messageCount: number;
};
export type TicketMessage = { id: number; ticketId: number; author: MessageAuthor; body: string; createdAt: Date };

export const SUBJECT_MIN = 4;
export const SUBJECT_MAX = 120;
export const BODY_MIN = 10;
export const BODY_MAX = 5_000;
export const MAX_OPEN_TICKETS = 5;
export const MAX_NEW_PER_DAY = 10;
export const MAX_MESSAGES = 200;
export const REOPEN_DAYS = 14;
const DAY_MS = 86_400_000;
/** Ticket numbers start here, so the first one is ARC-1001. */
export const REF_OFFSET = 1_000;

export const ticketRef = (id: number) => `ARC-${id + REF_OFFSET}`;
/** "arc-1042" / "ARC-1042" → 42; null for anything else. */
export function ticketIdFromRef(raw: unknown): number | null {
  const match = typeof raw === 'string' ? /^ARC-(\d{4,9})$/i.exec(raw.trim()) : null;
  const id = match ? Number(match[1]) - REF_OFFSET : NaN;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/* ---------- Input ---------- */

/** One line: spaces folded, control characters dropped, trimmed. */
const line = (raw: unknown, max: number) => (typeof raw === 'string' ? raw.normalize('NFC').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
/** A message: newlines kept (at most two in a row), other control characters dropped, trimmed. */
export function cleanBody(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.normalize('NFC').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ')
    .replace(/[^\S\n]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export type NewTicketInput = { category: TicketCategory; subject: string; body: string; diagnostics: TicketDiagnostics };

/** A new ticket from a request body, or the one-line reason it can't be one. */
export function parseNewTicket(body: Record<string, unknown>): { ok: true; value: NewTicketInput } | { ok: false; error: string } {
  const category = typeof body.category === 'string' && CATEGORY_IDS.has(body.category) ? body.category as TicketCategory : null;
  if (!category) return { ok: false, error: 'Pick what it’s about.' };
  const subject = line(body.subject, SUBJECT_MAX + 1);
  if (subject.length < SUBJECT_MIN) return { ok: false, error: `Add a short title (at least ${SUBJECT_MIN} characters).` };
  if (subject.length > SUBJECT_MAX) return { ok: false, error: `Keep the title under ${SUBJECT_MAX} characters.` };
  const message = cleanBody(body.message);
  const check = checkBody(message);
  if (check) return { ok: false, error: check };
  return { ok: true, value: { category, subject, body: message, diagnostics: parseDiagnostics(body) } };
}

/** null when a message body is fine, else why not. */
export function checkBody(message: string): string | null {
  if (message.length < BODY_MIN) return `Add a bit more detail (at least ${BODY_MIN} characters).`;
  if (message.length > BODY_MAX) return `Keep it under ${BODY_MAX.toLocaleString('en-US')} characters.`;
  return null;
}

/** The page (an app path only), the app version (short), as the browser sent them. */
export function parseDiagnostics(body: Record<string, unknown>): TicketDiagnostics {
  const page = line(body.page, 200);
  const appVersion = line(body.appVersion, 40);
  return {
    ...(page.startsWith('/') && !page.startsWith('//') ? { page } : {}),
    ...(/^[\w.+-]{1,40}$/.test(appVersion) ? { appVersion } : {}),
  };
}

/* ---------- Store ---------- */

export type CreateResult = { ok: true; ticket: Ticket } | { ok: false; reason: 'too_many_open' | 'daily_limit' };

export interface SupportStore {
  /** Opens a ticket with its first message, atomically checking MAX_OPEN_TICKETS and MAX_NEW_PER_DAY for the account. */
  create(input: { account: string; category: TicketCategory; subject: string; body: string; author: MessageAuthor; source: TicketSource;
    contactEmail: string | null; diagnostics: TicketDiagnostics; now: Date }): Promise<CreateResult>;
  /** The account's tickets, newest activity first (at most `limit`). */
  list(account: string, limit: number): Promise<Ticket[]>;
  /** One ticket, only when it belongs to the account. */
  get(account: string, id: number): Promise<Ticket | null>;
  /** One ticket by id, any account (Support side). */
  getAny(id: number): Promise<Ticket | null>;
  messages(ticketId: number): Promise<TicketMessage[]>;
  /** Adds a message and applies the ticket changes in one step. null when the ticket is gone. */
  addMessage(ticketId: number, message: { author: MessageAuthor; body: string; now: Date },
    patch: Partial<Pick<Ticket, 'status' | 'closedAt' | 'userUnread' | 'supportUnread'>>): Promise<Ticket | null>;
  update(ticketId: number, patch: Partial<Pick<Ticket, 'status' | 'closedAt' | 'userUnread' | 'supportUnread'>>, now: Date): Promise<Ticket | null>;
  /** How many of the account's tickets have an unread Support message. */
  unreadCount(account: string): Promise<number>;
}

/* ---------- Rules ---------- */

export type SupportDeps = {
  store: SupportStore;
  now: () => number;
  /** The verified sign-in email for reply emails (null when it can't be read: the ticket still opens). */
  contactEmail: (did: string) => Promise<string | null>;
  notify: SupportNotifier;
};

/** Who hears about what. Every call is best effort: a failed email or push never fails the ticket. */
export type SupportNotifier = {
  /** The team inbox: a new ticket, or the user wrote again. */
  team: (ticket: Ticket, message: string, kind: 'new' | 'reply') => Promise<unknown>;
  /** The user: Support answered or changed the status (push + email). */
  user: (ticket: Ticket, kind: 'reply' | 'status') => Promise<unknown>;
  /** The user: we got your ticket (email). */
  received: (ticket: Ticket) => Promise<unknown>;
};

const quietly = (promise: Promise<unknown>) => { void promise.catch(() => undefined); };

export async function openTicket(account: { address: string; did: string }, input: NewTicketInput & { browser?: string; space?: string; source?: TicketSource },
  deps: SupportDeps): Promise<CreateResult> {
  const contactEmail = await deps.contactEmail(account.did).catch(() => null);
  const diagnostics: TicketDiagnostics = {
    ...input.diagnostics,
    ...(input.browser ? { browser: input.browser.slice(0, 80) } : {}),
    ...(input.space && /^0x[0-9a-f]{40}$/.test(input.space) ? { space: input.space } : {}),
  };
  const result = await deps.store.create({
    account: account.address, category: input.category, subject: input.subject, body: input.body, author: 'user',
    source: input.source ?? 'manual', contactEmail, diagnostics, now: new Date(deps.now()),
  });
  if (result.ok) {
    quietly(deps.notify.team(result.ticket, input.body, 'new'));
    quietly(deps.notify.received(result.ticket));
  }
  return result;
}

export type ReplyResult = { ok: true; ticket: Ticket } | { ok: false; status: 400 | 404 | 409; error: string };

/** The user writes on their ticket. A closed one reopens when it closed ≤ REOPEN_DAYS ago. */
export async function userReply(account: string, ticketId: number, raw: unknown, deps: SupportDeps): Promise<ReplyResult> {
  const body = cleanBody(raw);
  const bad = checkBody(body);
  if (bad) return { ok: false, status: 400, error: bad };
  const ticket = await deps.store.get(account, ticketId);
  if (!ticket) return { ok: false, status: 404, error: 'Ticket not found.' };
  const now = deps.now();
  if (isClosed(ticket.status) && !canReopen(ticket, now)) return { ok: false, status: 409, error: 'This ticket is closed. Open a new one.' };
  if (ticket.messageCount >= MAX_MESSAGES) return { ok: false, status: 409, error: 'This ticket is full. Open a new one.' };
  const status: TicketStatus = ticket.status === 'in_progress' ? 'in_progress' : 'open';
  const updated = await deps.store.addMessage(ticket.id, { author: 'user', body, now: new Date(now) }, { status, closedAt: null, supportUnread: true });
  if (!updated) return { ok: false, status: 404, error: 'Ticket not found.' };
  quietly(deps.notify.team(updated, body, 'reply'));
  return { ok: true, ticket: updated };
}

export const canReopen = (ticket: Pick<Ticket, 'status' | 'closedAt'>, now: number) =>
  isClosed(ticket.status) && ticket.closedAt != null && now - ticket.closedAt.getTime() <= REOPEN_DAYS * DAY_MS;

/** The user closes their ticket. Closing a closed one changes nothing. */
export async function userClose(account: string, ticketId: number, deps: SupportDeps): Promise<ReplyResult> {
  const ticket = await deps.store.get(account, ticketId);
  if (!ticket) return { ok: false, status: 404, error: 'Ticket not found.' };
  if (isClosed(ticket.status)) return { ok: true, ticket };
  const updated = await deps.store.update(ticket.id, { status: 'closed_by_user', closedAt: new Date(deps.now()) }, new Date(deps.now()));
  return updated ? { ok: true, ticket: updated } : { ok: false, status: 404, error: 'Ticket not found.' };
}

/** The user opened the ticket: its Support messages are read. */
export async function markRead(account: string, ticketId: number, deps: Pick<SupportDeps, 'store' | 'now'>): Promise<void> {
  const ticket = await deps.store.get(account, ticketId);
  if (ticket?.userUnread) await deps.store.update(ticket.id, { userUnread: false }, new Date(deps.now()));
}

/**
 * Support answers (Admin, Phase 3). The status goes to `status` (default: waiting on the user); a closing status sets
 * closedAt. The user gets a push and an email.
 */
export async function supportReply(ticketId: number, raw: unknown, status: TicketStatus = 'waiting_on_you', deps: SupportDeps): Promise<ReplyResult> {
  const body = cleanBody(raw);
  if (!body) return { ok: false, status: 400, error: 'Write a reply.' };
  if (body.length > BODY_MAX) return { ok: false, status: 400, error: `Keep it under ${BODY_MAX.toLocaleString('en-US')} characters.` };
  const ticket = await deps.store.getAny(ticketId);
  if (!ticket) return { ok: false, status: 404, error: 'Ticket not found.' };
  const now = new Date(deps.now());
  const updated = await deps.store.addMessage(ticket.id, { author: 'support', body, now: now },
    { status, closedAt: isClosed(status) ? now : null, userUnread: true, supportUnread: false });
  if (!updated) return { ok: false, status: 404, error: 'Ticket not found.' };
  quietly(deps.notify.user(updated, 'reply'));
  return { ok: true, ticket: updated };
}

/** An internal note on a ticket (Admin, Phase 3): never shown or sent to the user, changes nothing else. */
export async function supportNote(ticketId: number, raw: unknown, deps: Pick<SupportDeps, 'store' | 'now'>): Promise<ReplyResult> {
  const body = cleanBody(raw);
  if (!body) return { ok: false, status: 400, error: 'Write a note.' };
  if (body.length > BODY_MAX) return { ok: false, status: 400, error: `Keep it under ${BODY_MAX.toLocaleString('en-US')} characters.` };
  const updated = await deps.store.addMessage(ticketId, { author: 'note', body, now: new Date(deps.now()) }, {});
  return updated ? { ok: true, ticket: updated } : { ok: false, status: 404, error: 'Ticket not found.' };
}

/** Support changes the status without writing (Admin, Phase 3). The user is told only when it closes. */
export async function supportSetStatus(ticketId: number, status: TicketStatus, deps: SupportDeps): Promise<ReplyResult> {
  const ticket = await deps.store.getAny(ticketId);
  if (!ticket) return { ok: false, status: 404, error: 'Ticket not found.' };
  if (ticket.status === status) return { ok: true, ticket };
  const now = new Date(deps.now());
  const closing = isClosed(status);
  const updated = await deps.store.update(ticket.id, { status, closedAt: closing ? now : null, ...(closing ? { userUnread: true } : {}) }, now);
  if (!updated) return { ok: false, status: 404, error: 'Ticket not found.' };
  if (closing) quietly(deps.notify.user(updated, 'status'));
  return { ok: true, ticket: updated };
}

/* ---------- What the browser sees ---------- */

export type TicketView = {
  ref: string; category: TicketCategory; categoryLabel: string; subject: string; status: TicketStatus; statusLabel: string;
  closed: boolean; canReply: boolean; source: TicketSource; unread: boolean; contactEmail: string | null; diagnostics: TicketDiagnostics;
  createdAt: string; updatedAt: string; closedAt: string | null; messageCount: number;
};
export type MessageView = { id: number; author: MessageAuthor; body: string; createdAt: string };

export const categoryLabel = (id: TicketCategory) => TICKET_CATEGORIES.find((category) => category.id === id)?.label ?? 'Something else';

export function ticketView(ticket: Ticket, now: number): TicketView {
  const closed = isClosed(ticket.status);
  return {
    ref: ticket.ref, category: ticket.category, categoryLabel: categoryLabel(ticket.category), subject: ticket.subject,
    status: ticket.status, statusLabel: STATUS_LABELS[ticket.status], closed,
    canReply: (!closed || canReopen(ticket, now)) && ticket.messageCount < MAX_MESSAGES,
    source: ticket.source, unread: ticket.userUnread, contactEmail: ticket.contactEmail, diagnostics: ticket.diagnostics,
    createdAt: ticket.createdAt.toISOString(), updatedAt: ticket.updatedAt.toISOString(), closedAt: ticket.closedAt?.toISOString() ?? null,
    messageCount: ticket.messageCount,
  };
}
export const messageView = (message: TicketMessage): MessageView => ({ id: message.id, author: message.author, body: message.body, createdAt: message.createdAt.toISOString() });

/* ---------- Postgres ---------- */

export const SUPPORT_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS arcto_support_tickets (
    id bigserial PRIMARY KEY,
    account_address text NOT NULL,
    category text NOT NULL,
    subject text NOT NULL,
    status text NOT NULL DEFAULT 'open',
    source text NOT NULL DEFAULT 'manual',
    contact_email text,
    diagnostics jsonb NOT NULL DEFAULT '{}'::jsonb,
    user_unread boolean NOT NULL DEFAULT false,
    support_unread boolean NOT NULL DEFAULT true,
    message_count integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    closed_at timestamptz
  );
  CREATE INDEX IF NOT EXISTS arcto_support_tickets_account_idx ON arcto_support_tickets (account_address, updated_at DESC);
  CREATE INDEX IF NOT EXISTS arcto_support_tickets_status_idx ON arcto_support_tickets (status, updated_at DESC);
  CREATE TABLE IF NOT EXISTS arcto_support_messages (
    id bigserial PRIMARY KEY,
    ticket_id bigint NOT NULL REFERENCES arcto_support_tickets(id) ON DELETE CASCADE,
    author text NOT NULL,
    body text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS arcto_support_messages_ticket_idx ON arcto_support_messages (ticket_id, id);
`;

let schemaReady: Promise<void> | undefined;
export async function ensureSupportSchema() {
  const db = database();
  if (!db) throw new Error('Database is not configured.');
  schemaReady ??= db.query(SUPPORT_SCHEMA_SQL).then(() => undefined).catch((error) => { schemaReady = undefined; throw error; });
  return schemaReady;
}

type Row = Record<string, unknown>;
export const ticketFrom = (row: Record<string, unknown>): Ticket => {
  const id = Number(row.id);
  const diagnostics = row.diagnostics && typeof row.diagnostics === 'object' ? row.diagnostics as TicketDiagnostics : {};
  return {
    id, ref: ticketRef(id), account: String(row.account_address), category: (CATEGORY_IDS.has(String(row.category)) ? row.category : 'other') as TicketCategory,
    subject: String(row.subject), status: (TICKET_STATUSES as readonly string[]).includes(String(row.status)) ? row.status as TicketStatus : 'open',
    source: row.source === 'assistant' ? 'assistant' : 'manual', contactEmail: row.contact_email == null ? null : String(row.contact_email), diagnostics,
    createdAt: new Date(row.created_at as string), updatedAt: new Date(row.updated_at as string), closedAt: row.closed_at == null ? null : new Date(row.closed_at as string),
    userUnread: row.user_unread === true, supportUnread: row.support_unread === true, messageCount: Number(row.message_count) || 0,
  };
};
const messageFrom = (row: Row): TicketMessage => ({
  id: Number(row.id), ticketId: Number(row.ticket_id), author: (row.author === 'support' || row.author === 'assistant' || row.author === 'note' ? row.author : 'user') as MessageAuthor,
  body: String(row.body), createdAt: new Date(row.created_at as string),
});

const PATCH_COLUMNS = { status: 'status', closedAt: 'closed_at', userUnread: 'user_unread', supportUnread: 'support_unread' } as const;
function patchSql(patch: Partial<Pick<Ticket, 'status' | 'closedAt' | 'userUnread' | 'supportUnread'>>, first: number) {
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const [key, column] of Object.entries(PATCH_COLUMNS) as Array<[keyof typeof PATCH_COLUMNS, string]>) {
    if (!(key in patch)) continue;
    const value = patch[key];
    values.push(value instanceof Date ? value.toISOString() : value);
    sets.push(`${column}=$${first + values.length - 1}`);
  }
  return { sets, values };
}

export function pgSupportStore(): SupportStore | null {
  const db = database();
  if (!db) return null;
  const q = async (sql: string, params: unknown[] = []) => { await ensureSupportSchema(); return db.query(sql, params); };
  return {
    async create(input) {
      await ensureSupportSchema();
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`support:${input.account}`]);
        const { rows: counts } = await client.query(
          `SELECT count(*) FILTER (WHERE status NOT IN ('resolved','unresolved','closed_by_user'))::int AS open,
                  count(*) FILTER (WHERE created_at > $2::timestamptz - interval '1 day')::int AS today
             FROM arcto_support_tickets WHERE account_address=$1`, [input.account, input.now.toISOString()]);
        if (Number(counts[0]?.open) >= MAX_OPEN_TICKETS) { await client.query('ROLLBACK'); return { ok: false, reason: 'too_many_open' }; }
        if (Number(counts[0]?.today) >= MAX_NEW_PER_DAY) { await client.query('ROLLBACK'); return { ok: false, reason: 'daily_limit' }; }
        const { rows } = await client.query(
          `INSERT INTO arcto_support_tickets (account_address, category, subject, source, contact_email, diagnostics, message_count, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6::jsonb,1,$7,$7) RETURNING *`,
          [input.account, input.category, input.subject, input.source, input.contactEmail, JSON.stringify(input.diagnostics), input.now.toISOString()]);
        await client.query(`INSERT INTO arcto_support_messages (ticket_id, author, body, created_at) VALUES ($1,$2,$3,$4)`,
          [rows[0].id, input.author, input.body, input.now.toISOString()]);
        await client.query('COMMIT');
        return { ok: true, ticket: ticketFrom(rows[0]) };
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    async list(account, limit) {
      const { rows } = await q(`SELECT * FROM arcto_support_tickets WHERE account_address=$1 ORDER BY updated_at DESC, id DESC LIMIT $2`, [account, limit]);
      return rows.map(ticketFrom);
    },
    async get(account, id) {
      const { rows } = await q(`SELECT * FROM arcto_support_tickets WHERE id=$1 AND account_address=$2`, [id, account]);
      return rows[0] ? ticketFrom(rows[0]) : null;
    },
    async getAny(id) {
      const { rows } = await q(`SELECT * FROM arcto_support_tickets WHERE id=$1`, [id]);
      return rows[0] ? ticketFrom(rows[0]) : null;
    },
    async messages(ticketId) {
      const { rows } = await q(`SELECT * FROM arcto_support_messages WHERE ticket_id=$1 ORDER BY id`, [ticketId]);
      return rows.map(messageFrom);
    },
    async addMessage(ticketId, message, patch) {
      await ensureSupportSchema();
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        const { sets, values } = patchSql(patch, 3);
        const { rows } = await client.query(
          `UPDATE arcto_support_tickets SET message_count=message_count+1, updated_at=$2${sets.length ? `, ${sets.join(', ')}` : ''}
            WHERE id=$1 RETURNING *`, [ticketId, message.now.toISOString(), ...values]);
        if (!rows[0]) { await client.query('ROLLBACK'); return null; }
        await client.query(`INSERT INTO arcto_support_messages (ticket_id, author, body, created_at) VALUES ($1,$2,$3,$4)`,
          [ticketId, message.author, message.body, message.now.toISOString()]);
        await client.query('COMMIT');
        return ticketFrom(rows[0]);
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    async update(ticketId, patch, now) {
      const { sets, values } = patchSql(patch, 3);
      if (!sets.length) return this.getAny(ticketId);
      // Reading it doesn't count as activity: only a status change moves the ticket up the list.
      const touch = 'status' in patch ? ', updated_at=$2' : '';
      const { rows } = await q(`UPDATE arcto_support_tickets SET ${sets.join(', ')}${touch} WHERE id=$1 AND ($2::timestamptz IS NOT NULL) RETURNING *`,
        [ticketId, now.toISOString(), ...values]);
      return rows[0] ? ticketFrom(rows[0]) : null;
    },
    async unreadCount(account) {
      const { rows } = await q(`SELECT count(*)::int AS n FROM arcto_support_tickets WHERE account_address=$1 AND user_unread`, [account]);
      return Number(rows[0]?.n) || 0;
    },
  };
}

/* ---------- In memory (tests) ---------- */

export function memorySupportStore() {
  const tickets: Ticket[] = [];
  const thread: TicketMessage[] = [];
  const copy = (ticket: Ticket): Ticket => ({ ...ticket, diagnostics: { ...ticket.diagnostics } });
  const store: SupportStore & { tickets: Ticket[]; thread: TicketMessage[]; fail?: boolean } = {
    tickets, thread,
    async create(input) {
      if (store.fail) throw new Error('store down');
      const own = tickets.filter((ticket) => ticket.account === input.account);
      if (own.filter((ticket) => !isClosed(ticket.status)).length >= MAX_OPEN_TICKETS) return { ok: false, reason: 'too_many_open' };
      if (own.filter((ticket) => input.now.getTime() - ticket.createdAt.getTime() < DAY_MS).length >= MAX_NEW_PER_DAY) return { ok: false, reason: 'daily_limit' };
      const id = tickets.length + 1;
      const ticket: Ticket = {
        id, ref: ticketRef(id), account: input.account, category: input.category, subject: input.subject, status: 'open', source: input.source,
        contactEmail: input.contactEmail, diagnostics: { ...input.diagnostics }, createdAt: input.now, updatedAt: input.now, closedAt: null,
        userUnread: false, supportUnread: true, messageCount: 1,
      };
      tickets.push(ticket);
      thread.push({ id: thread.length + 1, ticketId: id, author: input.author, body: input.body, createdAt: input.now });
      return { ok: true, ticket: copy(ticket) };
    },
    async list(account, limit) {
      if (store.fail) throw new Error('store down');
      return tickets.filter((ticket) => ticket.account === account)
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.id - a.id).slice(0, limit).map(copy);
    },
    async get(account, id) { const ticket = tickets.find((item) => item.id === id && item.account === account); return ticket ? copy(ticket) : null; },
    async getAny(id) { const ticket = tickets.find((item) => item.id === id); return ticket ? copy(ticket) : null; },
    async messages(ticketId) { return thread.filter((message) => message.ticketId === ticketId).map((message) => ({ ...message })); },
    async addMessage(ticketId, message, patch) {
      const ticket = tickets.find((item) => item.id === ticketId);
      if (!ticket) return null;
      thread.push({ id: thread.length + 1, ticketId, author: message.author, body: message.body, createdAt: message.now });
      Object.assign(ticket, patch, { messageCount: ticket.messageCount + 1, updatedAt: message.now });
      return copy(ticket);
    },
    async update(ticketId, patch, now) {
      const ticket = tickets.find((item) => item.id === ticketId);
      if (!ticket) return null;
      Object.assign(ticket, patch, 'status' in patch ? { updatedAt: now } : {});
      return copy(ticket);
    },
    async unreadCount(account) { return tickets.filter((ticket) => ticket.account === account && ticket.userUnread).length; },
  };
  return store;
}

let override: SupportStore | null | undefined;
/** The store routes use: the test store when set, else Postgres (null without a database: routes answer 503). */
export const supportStore = (): SupportStore | null => (override !== undefined ? override : pgSupportStore());
export function setSupportStoreForTests(store: SupportStore | null | undefined) { override = store; }
