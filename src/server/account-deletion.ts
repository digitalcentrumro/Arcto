import { database } from './db';
import type { SpaceSnapshot } from './admin';

/**
 * Account deletion (docs/ASSISTANT-PLAN.md, Phase 4; owner, 7 Dec 2026: "Auto after 14 days").
 *
 * The user asks from Account › Danger zone (step-up: two-step code and the wallet's signature; backup confirmed, types DELETE). The request is scheduled
 * DELETION_DAYS later and can be cancelled until then. A support ticket (category "Account deletion") carries the
 * conversation. Each day the job looks at requests that are due:
 *  - every Space empty (under DUST_USD on Hyperliquid, no positions, orders or other coins) and no gift waiting →
 *    the account is deleted: every session signed out, Auto trading turned off, the Privy user deleted, the account
 *    row deleted (the daily clean-up then removes what belonged to it);
 *  - anything left, or a Space that can't be read → the request is held, the user is told on the ticket (push and email)
 *    what to withdraw, and Admin sees it. It is checked again every day and goes ahead once clear. Admin can also delete
 *    it anyway (the user's money stays at their addresses, usable with the key they backed up).
 * Arcto is non-custodial: deleting never moves money.
 */

export const DELETION_DAYS = 14;
export const DUST_USD = 1;
export const CONFIRM_WORD = 'DELETE';
const DAY_MS = 86_400_000;

export type DeletionStatus = 'scheduled' | 'held' | 'deleting' | 'deleted' | 'cancelled';
export const ACTIVE_STATUSES: readonly DeletionStatus[] = ['scheduled', 'held', 'deleting'];

/* ---------- The check ---------- */

export type DeletionCheck = { clear: boolean; reasons: string[]; totalUsd: number; checkedAt: string };

const money = (usd: number) => `$${usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** What stands in the way of deleting, in words the user can act on. Fails closed: an unreadable Space is a reason. */
export function checkFrom(spaces: SpaceSnapshot[], openGifts: number, now: number): DeletionCheck {
  const reasons: string[] = [];
  let totalUsd = 0;
  for (const space of spaces) {
    const name = `${space.name}${space.main && space.name.toLowerCase() !== 'main' ? ' (main)' : ''}`;
    if (space.perpsUsd == null || space.spotUsdc == null || space.positions == null || space.openOrders == null || space.otherCoins == null) {
      reasons.push(`${name}: couldn’t be read right now`);
      continue;
    }
    const usd = space.perpsUsd + space.spotUsdc;
    totalUsd += usd;
    if (usd >= DUST_USD) reasons.push(`${name}: ${money(usd)} on Hyperliquid`);
    if (space.positions > 0) reasons.push(`${name}: ${space.positions} open position${space.positions === 1 ? '' : 's'}`);
    if (space.openOrders > 0) reasons.push(`${name}: ${space.openOrders} open order${space.openOrders === 1 ? '' : 's'}`);
    if (space.otherCoins.length) reasons.push(`${name}: other coins in spot (${space.otherCoins.slice(0, 4).join(', ')})`);
  }
  if (openGifts > 0) reasons.push(`${openGifts} gift${openGifts === 1 ? '' : 's'} not yet claimed or returned`);
  return { clear: reasons.length === 0, reasons, totalUsd: Math.round(totalUsd * 100) / 100, checkedAt: new Date(now).toISOString() };
}

/* ---------- Requests ---------- */

export type DeletionRequest = {
  id: number;
  account: string;
  did: string;
  status: DeletionStatus;
  requestedAt: Date;
  scheduledFor: Date;
  backupConfirmed: boolean;
  ticketId: number | null;
  lastCheck: DeletionCheck | null;
  cancelledAt: Date | null;
  deletedAt: Date | null;
  /** Who deleted it: 'schedule' (the daily job) or 'admin'. */
  deletedBy: string | null;
};
type Patch = Partial<Pick<DeletionRequest, 'status' | 'lastCheck' | 'cancelledAt' | 'deletedAt' | 'deletedBy' | 'ticketId'>>;

export interface DeletionStore {
  /** The account's open request (scheduled, held or deleting), if any. */
  active(account: string): Promise<DeletionRequest | null>;
  /** Creates one; null when the account already has an open request. */
  create(row: Omit<DeletionRequest, 'id' | 'cancelledAt' | 'deletedAt' | 'deletedBy'>): Promise<DeletionRequest | null>;
  get(id: number): Promise<DeletionRequest | null>;
  update(id: number, patch: Patch): Promise<DeletionRequest | null>;
  /**
   * Applies `patch` only while the status is one of `from`, atomically (one UPDATE … WHERE status IN …); null when it
   * wasn't (cancelled, already deleting or gone). Every status change goes through here, so a cancel and a deletion that
   * run at the same time can't both win.
   */
  transition(id: number, from: readonly DeletionStatus[], patch: Patch): Promise<DeletionRequest | null>;
  /** Open requests whose date has come (scheduled or held, due ≤ now), oldest first. */
  due(now: Date, limit: number): Promise<DeletionRequest[]>;
  list(filter: 'open' | 'all', limit: number): Promise<DeletionRequest[]>;
}

/* ---------- Rules ---------- */

/** What the rules need from outside (tests replace every piece). */
export type DeletionDeps = {
  store: DeletionStore;
  now: () => number;
  /** The account's Spaces, main first. */
  spaces: (account: string) => Promise<Array<{ wallet: string; name: string; main: boolean }>>;
  snapshot: (space: { wallet: string; name: string; main: boolean }) => Promise<SpaceSnapshot>;
  /** Gifts this account gave that are still open (not claimed, not returned). */
  openGifts: (wallets: string[]) => Promise<number>;
  /** The ticket that carries the request: open one, write on it, change its state. */
  ticket: {
    open: (account: { address: string; did: string }, subject: string, message: string) => Promise<number | null>;
    /** A message from Support: the user gets a push and an email. */
    tell: (ticketId: number, message: string, close: boolean) => Promise<void>;
    /** A note from the user (they cancelled). */
    userNote: (account: string, ticketId: number, message: string) => Promise<void>;
  };
  /** The deletion itself, in this order; each throws on failure (the request stays for the next day). */
  remove: {
    emailOf: (did: string) => Promise<string | null>;
    signOut: (account: string) => Promise<void>;
    autoOff: (wallets: string[]) => Promise<void>;
    privyUser: (did: string) => Promise<void>;
    account: (account: string) => Promise<void>;
    farewell: (email: string) => Promise<void>;
  };
  audit: (entry: { action: string; account: string; detail: Record<string, unknown>; by: string }) => Promise<void>;
};

/** The live check for an account: every Space, and open gifts. */
export async function checkAccount(account: string, deps: Pick<DeletionDeps, 'spaces' | 'snapshot' | 'openGifts' | 'now'>): Promise<DeletionCheck> {
  const spaces = await deps.spaces(account);
  const [snapshots, gifts] = await Promise.all([
    Promise.all(spaces.map((space) => deps.snapshot(space).catch(() => ({ ...space, perpsUsd: null, spotUsdc: null, positions: null, openOrders: null, otherCoins: null })))),
    deps.openGifts(spaces.map((space) => space.wallet)).catch(() => -1),
  ]);
  const check = checkFrom(snapshots, Math.max(0, gifts), deps.now());
  if (gifts < 0) return { ...check, clear: false, reasons: [...check.reasons, 'Gifts couldn’t be checked right now'] };
  return check;
}

export type RequestResult = { ok: true; request: DeletionRequest; check: DeletionCheck } | { ok: false; status: 400 | 409; error: string };

const dateText = (date: Date) => date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

export async function requestDeletion(account: { address: string; did: string }, input: { confirm: unknown; backupConfirmed: unknown }, deps: DeletionDeps): Promise<RequestResult> {
  if (input.confirm !== CONFIRM_WORD) return { ok: false, status: 400, error: `Type ${CONFIRM_WORD} to confirm.` };
  if (input.backupConfirmed !== true) return { ok: false, status: 400, error: 'Confirm that you backed up your wallet keys, or don’t need them.' };
  if (await deps.store.active(account.address)) return { ok: false, status: 409, error: 'Your account is already scheduled for deletion.' };
  const now = deps.now();
  const check = await checkAccount(account.address, deps);
  const scheduledFor = new Date(now + DELETION_DAYS * DAY_MS);
  const request = await deps.store.create({
    account: account.address, did: account.did, status: 'scheduled', requestedAt: new Date(now), scheduledFor, backupConfirmed: true, ticketId: null, lastCheck: check,
  });
  if (!request) return { ok: false, status: 409, error: 'Your account is already scheduled for deletion.' };
  const lines = [
    `I asked to delete my Arcto account. It is scheduled for ${dateText(scheduledFor)} (UTC); I can cancel until then in Account › Danger zone.`,
    'I confirmed that I backed up my wallet keys, or don’t need them.',
    check.clear ? 'Every Space was empty when I asked.' : `Still in my account when I asked:\n- ${check.reasons.join('\n- ')}`,
  ];
  const ticketId = await deps.ticket.open(account, 'Delete my account', lines.join('\n\n')).catch(() => null);
  const saved = ticketId ? await deps.store.update(request.id, { ticketId }) ?? request : request;
  await deps.audit({ action: 'deletion.requested', account: account.address, detail: { scheduledFor: scheduledFor.toISOString(), clear: check.clear }, by: 'user' }).catch(() => undefined);
  return { ok: true, request: saved, check };
}

const OPEN: readonly DeletionStatus[] = ['scheduled', 'held'];

export async function cancelDeletion(account: string, deps: DeletionDeps): Promise<{ ok: true } | { ok: false; status: 404 | 409; error: string }> {
  const request = await deps.store.active(account);
  if (!request) return { ok: false, status: 404, error: 'There is no deletion to cancel.' };
  if (request.status === 'deleting') return { ok: false, status: 409, error: 'Your account is being deleted right now.' };
  // Only while still open: the deletion may have started since the read above.
  if (!(await deps.store.transition(request.id, OPEN, { status: 'cancelled', cancelledAt: new Date(deps.now()) }))) {
    return { ok: false, status: 409, error: 'Your account is being deleted right now.' };
  }
  if (request.ticketId) await deps.ticket.userNote(account, request.ticketId, 'I cancelled the deletion. Please keep my account.').catch(() => undefined);
  await deps.audit({ action: 'deletion.cancelled', account, detail: {}, by: 'user' }).catch(() => undefined);
  return { ok: true };
}

/**
 * Deletes the account now. Order: mark deleting → email address read (for the goodbye) → sign out everywhere → Auto
 * trading off → Privy user → account row. Any step failing puts the request back (held) for the next day. Stops before
 * anything when the request is no longer open (cancelled, or another run already deleting it).
 */
export async function executeDeletion(request: DeletionRequest, by: 'schedule' | 'admin', deps: DeletionDeps): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!(await deps.store.transition(request.id, OPEN, { status: 'deleting' }))) return { ok: false, error: 'the request is no longer open' };
  try {
    const email = await deps.remove.emailOf(request.did).catch(() => null);
    const wallets = (await deps.spaces(request.account)).map((space) => space.wallet);
    await deps.remove.signOut(request.account);
    await deps.remove.autoOff(wallets);
    await deps.remove.privyUser(request.did);
    await deps.remove.account(request.account);
    await deps.store.transition(request.id, ['deleting'], { status: 'deleted', deletedAt: new Date(deps.now()), deletedBy: by });
    if (request.ticketId) await deps.ticket.tell(request.ticketId, 'Your Arcto account has been deleted. Thank you for using Arcto.', true).catch(() => undefined);
    if (email) await deps.remove.farewell(email).catch(() => undefined);
    await deps.audit({ action: 'deletion.done', account: request.account, detail: { by }, by }).catch(() => undefined);
    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 160) : 'unknown';
    await deps.store.transition(request.id, ['deleting'], { status: 'held' });
    await deps.audit({ action: 'deletion.failed', account: request.account, detail: { error: message, by }, by }).catch(() => undefined);
    return { ok: false, error: message };
  }
}

/** The daily pass: every due request is deleted when clear, else held (the user told once per new reason list). */
export async function runDueDeletions(deps: DeletionDeps, limit = 50): Promise<{ deleted: number; held: number; failed: number }> {
  const outcome = { deleted: 0, held: 0, failed: 0 };
  for (const request of await deps.store.due(new Date(deps.now()), limit)) {
    const check = await checkAccount(request.account, deps).catch(() => null);
    if (!check) { outcome.failed += 1; continue; }
    if (check.clear) {
      const done = await executeDeletion({ ...request, lastCheck: check }, 'schedule', deps);
      if (done.ok) outcome.deleted += 1; else outcome.failed += 1;
      continue;
    }
    const changed = request.status !== 'held' || JSON.stringify(request.lastCheck?.reasons ?? []) !== JSON.stringify(check.reasons);
    // Not over a cancel made since the list was read.
    if (!(await deps.store.transition(request.id, OPEN, { status: 'held', lastCheck: check }))) continue;
    if (changed && request.ticketId) {
      await deps.ticket.tell(request.ticketId, [
        'Your account is due for deletion, but we can’t delete it yet:',
        `- ${check.reasons.join('\n- ')}`,
        'Withdraw or close these and we’ll delete it on the next daily check. Or cancel the deletion in Account › Danger zone. Reply here if you need help.',
      ].join('\n\n'), false).catch(() => undefined);
    }
    outcome.held += 1;
  }
  return outcome;
}

/** What the browser sees about a request. */
export const requestView = (request: DeletionRequest) => ({
  status: request.status, requestedAt: request.requestedAt.toISOString(), scheduledFor: request.scheduledFor.toISOString(),
  lastCheck: request.lastCheck, ticketRef: request.ticketId ? `ARC-${request.ticketId + 1000}` : null,
});

/* ---------- Postgres ---------- */

export const DELETION_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS arcto_deletion_requests (
    id bigserial PRIMARY KEY,
    account_address text NOT NULL,
    privy_user_id text NOT NULL,
    status text NOT NULL,
    requested_at timestamptz NOT NULL,
    scheduled_for timestamptz NOT NULL,
    backup_confirmed boolean NOT NULL DEFAULT false,
    ticket_id bigint,
    last_check jsonb,
    cancelled_at timestamptz,
    deleted_at timestamptz,
    deleted_by text
  );
  CREATE UNIQUE INDEX IF NOT EXISTS arcto_deletion_requests_open ON arcto_deletion_requests (account_address) WHERE status IN ('scheduled','held','deleting');
  CREATE INDEX IF NOT EXISTS arcto_deletion_requests_due ON arcto_deletion_requests (status, scheduled_for);
`;
let schemaReady: Promise<void> | undefined;
async function ensureSchema() {
  const db = database();
  if (!db) throw new Error('Database is not configured.');
  schemaReady ??= db.query(DELETION_SCHEMA_SQL).then(() => undefined).catch((error) => { schemaReady = undefined; throw error; });
  return schemaReady;
}
type Row = Record<string, unknown>;
const date = (value: unknown) => (value == null ? null : new Date(value as string));
const fromRow = (row: Row): DeletionRequest => ({
  id: Number(row.id), account: String(row.account_address), did: String(row.privy_user_id), status: String(row.status) as DeletionStatus,
  requestedAt: new Date(row.requested_at as string), scheduledFor: new Date(row.scheduled_for as string), backupConfirmed: row.backup_confirmed === true,
  ticketId: row.ticket_id == null ? null : Number(row.ticket_id), lastCheck: (row.last_check ?? null) as DeletionCheck | null,
  cancelledAt: date(row.cancelled_at), deletedAt: date(row.deleted_at), deletedBy: row.deleted_by == null ? null : String(row.deleted_by),
});
const COLUMNS: Record<keyof Patch, string> = { status: 'status', lastCheck: 'last_check', cancelledAt: 'cancelled_at', deletedAt: 'deleted_at', deletedBy: 'deleted_by', ticketId: 'ticket_id' };

/** `column=$n` for each patched field; the values are pushed onto `values` (which already holds the WHERE params). */
function setClauses(patch: Patch, values: unknown[]): string[] {
  const sets: string[] = [];
  for (const [key, column] of Object.entries(COLUMNS) as Array<[keyof Patch, string]>) {
    if (!(key in patch)) continue;
    const value = patch[key];
    values.push(key === 'lastCheck' ? JSON.stringify(value) : value instanceof Date ? value.toISOString() : value);
    sets.push(`${column}=$${values.length}${key === 'lastCheck' ? '::jsonb' : ''}`);
  }
  return sets;
}

export function pgDeletionStore(): DeletionStore | null {
  const db = database();
  if (!db) return null;
  const q = async (sql: string, params: unknown[] = []) => { await ensureSchema(); return db.query(sql, params); };
  return {
    async active(account) {
      const { rows } = await q(`SELECT * FROM arcto_deletion_requests WHERE account_address=$1 AND status IN ('scheduled','held','deleting') LIMIT 1`, [account]);
      return rows[0] ? fromRow(rows[0]) : null;
    },
    async create(row) {
      const { rows } = await q(`INSERT INTO arcto_deletion_requests (account_address, privy_user_id, status, requested_at, scheduled_for, backup_confirmed, ticket_id, last_check)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb) ON CONFLICT DO NOTHING RETURNING *`,
      [row.account, row.did, row.status, row.requestedAt.toISOString(), row.scheduledFor.toISOString(), row.backupConfirmed, row.ticketId, JSON.stringify(row.lastCheck)]);
      return rows[0] ? fromRow(rows[0]) : null;
    },
    async get(id) { const { rows } = await q(`SELECT * FROM arcto_deletion_requests WHERE id=$1`, [id]); return rows[0] ? fromRow(rows[0]) : null; },
    async update(id, patch) {
      const values: unknown[] = [id];
      const sets = setClauses(patch, values);
      if (!sets.length) return this.get(id);
      const { rows } = await q(`UPDATE arcto_deletion_requests SET ${sets.join(', ')} WHERE id=$1 RETURNING *`, values);
      return rows[0] ? fromRow(rows[0]) : null;
    },
    async transition(id, from, patch) {
      const values: unknown[] = [id, [...from]];
      const sets = setClauses(patch, values);
      if (!sets.length) return null;
      const { rows } = await q(`UPDATE arcto_deletion_requests SET ${sets.join(', ')} WHERE id=$1 AND status = ANY($2::text[]) RETURNING *`, values);
      return rows[0] ? fromRow(rows[0]) : null;
    },
    async due(now, limit) {
      const { rows } = await q(`SELECT * FROM arcto_deletion_requests WHERE status IN ('scheduled','held') AND scheduled_for <= $1 ORDER BY scheduled_for LIMIT $2`, [now.toISOString(), limit]);
      return rows.map(fromRow);
    },
    async list(filter, limit) {
      const { rows } = filter === 'open'
        ? await q(`SELECT * FROM arcto_deletion_requests WHERE status IN ('scheduled','held','deleting') ORDER BY scheduled_for LIMIT $1`, [limit])
        : await q(`SELECT * FROM arcto_deletion_requests ORDER BY requested_at DESC LIMIT $1`, [limit]);
      return rows.map(fromRow);
    },
  };
}

export function memoryDeletionStore() {
  const rows: DeletionRequest[] = [];
  const copy = (row: DeletionRequest) => ({ ...row });
  const store: DeletionStore & { rows: DeletionRequest[] } = {
    rows,
    async active(account) { const row = rows.find((r) => r.account === account && ACTIVE_STATUSES.includes(r.status)); return row ? copy(row) : null; },
    async create(row) {
      if (rows.some((r) => r.account === row.account && ACTIVE_STATUSES.includes(r.status))) return null;
      const made: DeletionRequest = { ...row, id: rows.length + 1, cancelledAt: null, deletedAt: null, deletedBy: null };
      rows.push(made);
      return copy(made);
    },
    async get(id) { const row = rows.find((r) => r.id === id); return row ? copy(row) : null; },
    async update(id, patch) { const row = rows.find((r) => r.id === id); if (!row) return null; Object.assign(row, patch); return copy(row); },
    async transition(id, from, patch) {
      const row = rows.find((r) => r.id === id);
      if (!row || !from.includes(row.status)) return null;
      Object.assign(row, patch);
      return copy(row);
    },
    async due(now, limit) {
      return rows.filter((r) => (r.status === 'scheduled' || r.status === 'held') && r.scheduledFor.getTime() <= now.getTime())
        .sort((a, b) => a.scheduledFor.getTime() - b.scheduledFor.getTime()).slice(0, limit).map(copy);
    },
    async list(filter, limit) {
      return rows.filter((r) => filter === 'all' || ACTIVE_STATUSES.includes(r.status)).slice(0, limit).map(copy);
    },
  };
  return store;
}

let override: DeletionStore | null | undefined;
export const deletionStore = (): DeletionStore | null => (override !== undefined ? override : pgDeletionStore());
export function setDeletionStoreForTests(store: DeletionStore | null | undefined) { override = store; }

/** Open gifts given by these wallets (Treat; the table may not exist yet). */
export async function openGiftsOf(wallets: string[]): Promise<number> {
  const db = database();
  if (!db || !wallets.length) return 0;
  const exists = await db.query(`SELECT to_regclass('arcto_treat_gifts') AS t`);
  if (!exists.rows[0]?.t) return 0;
  const { rows } = await db.query(`SELECT count(*)::int AS n FROM arcto_treat_gifts WHERE state = 'open' AND lower(giver) = ANY($1)`, [wallets.map((w) => w.toLowerCase())]);
  return Number(rows[0]?.n) || 0;
}
