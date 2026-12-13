import { database } from './db';
import { privyUser, PrivyUnavailable, type PrivyUserInfo } from './privy-api';
import { normalizeEmail } from './privy-email';
import { checkStepUp } from './step-up';
import type { StepUpAction } from '../lib/step-up';
import { perpsJson, perpsStore, requirePerpsAccount, type PerpsAccountRow, type PerpsSessionRow, type PerpsStore } from './perps-accounts';
import { ensureSupportSchema, isClosed, memorySupportStore, ticketFrom, ticketRef, type Ticket } from './support';

/**
 * The operator area (docs/ASSISTANT-PLAN.md, Phase 3). Exactly one person is the admin: the account whose
 *   - Privy user id equals ADMIN_PRIVY_DID (pinned: changing the email on another account can't make it admin),
 *   - Privy-verified sign-in email equals ADMIN_EMAIL (read from Privy, never stored),
 *   - two-factor is on (our flag AND Privy's enrolled methods).
 * Both variables live in Railway only. Missing or malformed → nobody is admin. Privy unreachable → nobody is admin
 * (fail closed). To everyone else /admin redirects home and /api/admin/* answers 404, the same as a path that doesn't
 * exist. Every change (ticket replies, notes and status, user actions, deletions) also needs a step-up proof signed by the
 * admin's embedded wallet after the two-step code (server/step-up.ts), and every action is written to arcto_admin_actions.
 */

const env = (name: string) => (process.env[name] ?? (import.meta.env as Record<string, string | undefined> | undefined)?.[name] ?? '').trim();

export type AdminConfig = { email: string; did: string };
export function adminConfig(): AdminConfig | null {
  const email = normalizeEmail(env('ADMIN_EMAIL'));
  const did = env('ADMIN_PRIVY_DID');
  if (!email || !/^did:privy:[A-Za-z0-9_-]{1,100}$/.test(did)) return null;
  return { email, did };
}

type UserLookup = (did: string) => Promise<PrivyUserInfo | undefined>;
let lookup: UserLookup = (did) => privyUser(did);
const CACHE_MS = 60_000;
const cache = new Map<string, { at: number; ok: boolean }>();
/** Tests: replace the Privy lookup and the config source (and clear the cache). */
export function setAdminLookupForTests(next: UserLookup | null) { lookup = next ?? ((did) => privyUser(did)); cache.clear(); }

/**
 * True only for the admin (see above). Cheap for everyone else: the pinned id is compared first, so Privy is never asked
 * about other accounts. The answer is kept a minute.
 */
export async function isAdmin(account: Pick<PerpsAccountRow, 'did' | 'mfaOn'>, now = Date.now()): Promise<boolean> {
  const config = adminConfig();
  if (!config || account.did !== config.did || !account.mfaOn) return false;
  const hit = cache.get(account.did);
  if (hit && now - hit.at < CACHE_MS) return hit.ok;
  let ok = false;
  try {
    const user = await lookup(account.did);
    ok = Boolean(user
      && user.mfaMethods.some((method) => method === 'totp' || method === 'passkey')
      && (user.emails ?? []).includes(config.email));
  } catch (error) {
    if (!(error instanceof PrivyUnavailable)) console.error('[admin] check failed', error instanceof Error ? error.message.slice(0, 120) : 'unknown');
    return false; // not cached: try again on the next request
  }
  cache.set(account.did, { at: now, ok });
  return ok;
}

/** The admin's session and account, or a 404 (never 401/403: the area doesn't exist for anyone else). */
export async function requireAdmin(request: Request, url: URL): Promise<{ session: PerpsSessionRow; account: PerpsAccountRow } | { response: Response }> {
  const notFound = { response: perpsJson({ error: 'Not found.' }, 404) };
  if (!adminConfig()) return notFound;
  const found = await requirePerpsAccount(request, url).catch(() => null);
  if (!found || 'response' in found) return notFound;
  return (await isAdmin(found.account)) ? found : notFound;
}

/** An admin change: the request carries a step-up proof for `action`, signed by the admin account's embedded wallet. */
export const adminStepUp = (request: Request, account: string, action: StepUpAction): Promise<boolean> =>
  checkStepUp(request, { account, action }).catch(() => false);

/* ---------- Data ---------- */

export type AdminAccount = {
  address: string; did: string; username: string | null; createdAt: Date; mfaOn: boolean; profilePublic: boolean;
};
export type QueueFilter = 'needs_reply' | 'in_progress' | 'waiting' | 'closed' | 'all';
export const QUEUE_FILTERS: readonly QueueFilter[] = ['needs_reply', 'in_progress', 'waiting', 'closed', 'all'];
export type QueueTicket = Ticket & { username: string | null };
export type Overview = {
  accounts: number; newAccounts7d: number;
  tickets: { needsReply: number; inProgress: number; waiting: number; closed7d: number; total: number };
};
export type AuditRow = { id: number; at: Date; action: string; account: string | null; ticket: string | null; detail: Record<string, unknown> };
export type AuditEntry = { adminDid: string; action: string; account?: string | null; ticketId?: number | null; detail?: Record<string, unknown> };

export interface AdminStore {
  overview(now: Date): Promise<Overview>;
  queue(filter: QueueFilter, search: string, limit: number): Promise<QueueTicket[]>;
  /** By exact address (the account's or one of its Spaces), Privy id, ticket ref, or username prefix. */
  findAccounts(query: string, limit: number): Promise<AdminAccount[]>;
  recentAccounts(limit: number): Promise<AdminAccount[]>;
  account(address: string): Promise<AdminAccount | null>;
  accountByDid(did: string): Promise<AdminAccount | null>;
  accountTickets(address: string): Promise<Ticket[]>;
  clearUsername(address: string): Promise<boolean>;
  hideProfile(address: string): Promise<boolean>;
  audit(entry: AuditEntry): Promise<void>;
  auditLog(limit: number, account?: string | null): Promise<AuditRow[]>;
}

/** Which tickets a queue tab shows. */
export function inQueue(ticket: Pick<Ticket, 'status' | 'supportUnread'>, filter: QueueFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'closed') return isClosed(ticket.status);
  if (filter === 'needs_reply') return ticket.status === 'open' || (ticket.status === 'in_progress' && ticket.supportUnread);
  if (filter === 'in_progress') return ticket.status === 'in_progress';
  return ticket.status === 'waiting_on_you';
}
const QUEUE_SQL: Record<QueueFilter, string> = {
  needs_reply: `(t.status = 'open' OR (t.status = 'in_progress' AND t.support_unread))`,
  in_progress: `t.status = 'in_progress'`,
  waiting: `t.status = 'waiting_on_you'`,
  closed: `t.status IN ('resolved','unresolved','closed_by_user')`,
  all: 'true',
};

export const ADMIN_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS arcto_admin_actions (
    id bigserial PRIMARY KEY,
    at timestamptz NOT NULL DEFAULT now(),
    admin_did text NOT NULL,
    action text NOT NULL,
    account_address text,
    ticket_id bigint,
    detail jsonb NOT NULL DEFAULT '{}'::jsonb
  );
  CREATE INDEX IF NOT EXISTS arcto_admin_actions_at_idx ON arcto_admin_actions (at DESC);
  CREATE INDEX IF NOT EXISTS arcto_admin_actions_account_idx ON arcto_admin_actions (account_address, at DESC);
`;
let schemaReady: Promise<void> | undefined;
async function ensureAdminSchema() {
  const db = database();
  if (!db) throw new Error('Database is not configured.');
  schemaReady ??= db.query(ADMIN_SCHEMA_SQL).then(() => undefined).catch((error) => { schemaReady = undefined; throw error; });
  await schemaReady;
  await ensureSupportSchema();
}

type Row = Record<string, unknown>;
const ACCOUNT_SELECT = `SELECT a.address, a.privy_user_id, a.username, a.created_at, a.mfa_on, COALESCE(p.is_public, false) AS profile_public
  FROM arcto_accounts a LEFT JOIN arcto_public_profiles p ON p.address = a.address WHERE a.model = 'perps-v1'`;
const accountFrom = (row: Row): AdminAccount => ({
  address: String(row.address), did: String(row.privy_user_id ?? ''), username: row.username == null ? null : String(row.username),
  createdAt: new Date(row.created_at as string), mfaOn: row.mfa_on === true,
  profilePublic: row.profile_public === true,
});
const auditFrom = (row: Row): AuditRow => ({
  id: Number(row.id), at: new Date(row.at as string), action: String(row.action), account: row.account_address == null ? null : String(row.account_address),
  ticket: row.ticket_id == null ? null : ticketRef(Number(row.ticket_id)), detail: (row.detail && typeof row.detail === 'object' ? row.detail : {}) as Record<string, unknown>,
});

export function pgAdminStore(): AdminStore | null {
  const db = database();
  if (!db) return null;
  const q = async (sql: string, params: unknown[] = []) => { await ensureAdminSchema(); return db.query(sql, params); };
  // arcto_public_profiles is made by its own module; make sure the join has a table to read.
  const profiles = `CREATE TABLE IF NOT EXISTS arcto_public_profiles (address text PRIMARY KEY, is_public boolean NOT NULL DEFAULT false, avatar text, public_since timestamptz, updated_at timestamptz NOT NULL DEFAULT now())`;
  let profilesReady: Promise<unknown> | undefined;
  const qa = async (sql: string, params: unknown[] = []) => { profilesReady ??= q(profiles); await profilesReady; return q(sql, params); };
  return {
    async overview(now) {
      const [accounts, tickets] = await Promise.all([
        qa(`SELECT count(*)::int AS n, count(*) FILTER (WHERE created_at > $1::timestamptz - interval '7 days')::int AS new7 FROM arcto_accounts WHERE model='perps-v1'`, [now.toISOString()]),
        q(`SELECT count(*) FILTER (WHERE ${QUEUE_SQL.needs_reply})::int AS needs, count(*) FILTER (WHERE ${QUEUE_SQL.in_progress})::int AS prog,
                  count(*) FILTER (WHERE ${QUEUE_SQL.waiting})::int AS wait,
                  count(*) FILTER (WHERE ${QUEUE_SQL.closed} AND t.closed_at > $1::timestamptz - interval '7 days')::int AS closed7, count(*)::int AS total
             FROM arcto_support_tickets t`, [now.toISOString()]),
      ]);
      const t = tickets.rows[0] ?? {};
      return {
        accounts: Number(accounts.rows[0]?.n) || 0, newAccounts7d: Number(accounts.rows[0]?.new7) || 0,
        tickets: { needsReply: Number(t.needs) || 0, inProgress: Number(t.prog) || 0, waiting: Number(t.wait) || 0, closed7d: Number(t.closed7) || 0, total: Number(t.total) || 0 },
      };
    },
    async queue(filter, search, limit) {
      const params: unknown[] = [limit];
      let where = QUEUE_SQL[filter];
      const term = search.trim();
      if (term) {
        params.push(`%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
        const id = /^ARC-(\d{4,9})$/i.exec(term);
        where += ` AND (t.subject ILIKE $2 OR t.account_address ILIKE $2 OR a.username ILIKE $2${id ? ` OR t.id = ${Number(id[1]) - 1000}` : ''})`;
      }
      const { rows } = await qa(`SELECT t.*, a.username FROM arcto_support_tickets t LEFT JOIN arcto_accounts a ON a.address = t.account_address
        WHERE ${where} ORDER BY t.support_unread DESC, t.updated_at DESC LIMIT $1`, params);
      return rows.map((row: Row) => ({ ...ticketFrom(row), username: row.username == null ? null : String(row.username) }));
    },
    async findAccounts(query, limit) {
      const term = query.trim();
      if (/^0x[0-9a-fA-F]{40}$/.test(term)) {
        const { rows } = await qa(`${ACCOUNT_SELECT} AND (a.address = $1 OR a.address IN (SELECT account_address FROM arcto_account_wallets WHERE wallet_address = $1))`, [term.toLowerCase()]);
        return rows.map(accountFrom);
      }
      if (/^did:privy:/.test(term)) return (await qa(`${ACCOUNT_SELECT} AND a.privy_user_id = $1`, [term])).rows.map(accountFrom);
      const ref = /^ARC-(\d{4,9})$/i.exec(term);
      if (ref) return (await qa(`${ACCOUNT_SELECT} AND a.address = (SELECT account_address FROM arcto_support_tickets WHERE id = $1)`, [Number(ref[1]) - 1000])).rows.map(accountFrom);
      const name = term.replace(/^@/, '').toLowerCase();
      if (!/^[a-z0-9_]{1,32}$/.test(name)) return [];
      return (await qa(`${ACCOUNT_SELECT} AND lower(a.username) LIKE $1 ORDER BY a.username LIMIT $2`, [`${name}%`, limit])).rows.map(accountFrom);
    },
    async recentAccounts(limit) {
      return (await qa(`${ACCOUNT_SELECT} ORDER BY a.created_at DESC LIMIT $1`, [limit])).rows.map(accountFrom);
    },
    async account(address) {
      const { rows } = await qa(`${ACCOUNT_SELECT} AND a.address = $1`, [address]);
      return rows[0] ? accountFrom(rows[0]) : null;
    },
    async accountByDid(did) {
      const { rows } = await qa(`${ACCOUNT_SELECT} AND a.privy_user_id = $1`, [did]);
      return rows[0] ? accountFrom(rows[0]) : null;
    },
    async accountTickets(address) {
      return (await q(`SELECT * FROM arcto_support_tickets WHERE account_address = $1 ORDER BY updated_at DESC LIMIT 50`, [address])).rows.map(ticketFrom);
    },
    async clearUsername(address) {
      const { rowCount } = await q(`UPDATE arcto_accounts SET username = NULL, updated_at = now() WHERE address = $1 AND model = 'perps-v1' AND username IS NOT NULL`, [address]);
      return (rowCount ?? 0) > 0;
    },
    async hideProfile(address) {
      const { rowCount } = await qa(`UPDATE arcto_public_profiles SET is_public = false, updated_at = now() WHERE address = $1 AND is_public`, [address]);
      return (rowCount ?? 0) > 0;
    },
    async audit(entry) {
      await q(`INSERT INTO arcto_admin_actions (admin_did, action, account_address, ticket_id, detail) VALUES ($1,$2,$3,$4,$5::jsonb)`,
        [entry.adminDid, entry.action, entry.account ?? null, entry.ticketId ?? null, JSON.stringify(entry.detail ?? {})]);
    },
    async auditLog(limit, account) {
      const { rows } = account
        ? await q(`SELECT * FROM arcto_admin_actions WHERE account_address = $1 ORDER BY at DESC LIMIT $2`, [account, limit])
        : await q(`SELECT * FROM arcto_admin_actions ORDER BY at DESC LIMIT $1`, [limit]);
      return rows.map(auditFrom);
    },
  };
}

/** In memory (tests): accounts as given, tickets from a memory support store. */
export function memoryAdminStore(accounts: AdminAccount[], support: ReturnType<typeof memorySupportStore>, wallets: Array<{ account: string; wallet: string }> = []) {
  const log: AuditRow[] = [];
  const store: AdminStore & { log: AuditRow[]; accounts: AdminAccount[] } = {
    log, accounts,
    async overview(now) {
      const t = support.tickets;
      return {
        accounts: accounts.length, newAccounts7d: accounts.filter((a) => now.getTime() - a.createdAt.getTime() < 7 * 86_400_000).length,
        tickets: {
          needsReply: t.filter((x) => inQueue(x, 'needs_reply')).length, inProgress: t.filter((x) => x.status === 'in_progress').length,
          waiting: t.filter((x) => x.status === 'waiting_on_you').length,
          closed7d: t.filter((x) => isClosed(x.status) && x.closedAt && now.getTime() - x.closedAt.getTime() < 7 * 86_400_000).length, total: t.length,
        },
      };
    },
    async queue(filter, search, limit) {
      const term = search.trim().toLowerCase();
      return support.tickets.filter((t) => inQueue(t, filter))
        .filter((t) => !term || t.subject.toLowerCase().includes(term) || t.ref.toLowerCase() === term || t.account.includes(term))
        .sort((a, b) => Number(b.supportUnread) - Number(a.supportUnread) || b.updatedAt.getTime() - a.updatedAt.getTime())
        .slice(0, limit).map((t) => ({ ...t, username: accounts.find((a) => a.address === t.account)?.username ?? null }));
    },
    async findAccounts(query, limit) {
      const term = query.trim().toLowerCase();
      if (/^0x[0-9a-f]{40}$/.test(term)) return accounts.filter((a) => a.address === term || wallets.some((w) => w.wallet === term && w.account === a.address));
      if (term.startsWith('did:privy:')) return accounts.filter((a) => a.did.toLowerCase() === term);
      const ref = /^arc-(\d{4,9})$/.exec(term);
      if (ref) { const t = support.tickets.find((x) => x.id === Number(ref[1]) - 1000); return t ? accounts.filter((a) => a.address === t.account) : []; }
      const name = term.replace(/^@/, '');
      return accounts.filter((a) => a.username?.toLowerCase().startsWith(name)).slice(0, limit);
    },
    async recentAccounts(limit) { return [...accounts].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, limit); },
    async account(address) { return accounts.find((a) => a.address === address) ?? null; },
    async accountByDid(did) { return accounts.find((a) => a.did === did) ?? null; },
    async accountTickets(address) { return support.list(address, 50); },
    async clearUsername(address) { const a = accounts.find((x) => x.address === address && x.username); if (a) a.username = null; return Boolean(a); },
    async hideProfile(address) { const a = accounts.find((x) => x.address === address && x.profilePublic); if (a) a.profilePublic = false; return Boolean(a); },
    async audit(entry) {
      log.unshift({ id: log.length + 1, at: new Date(), action: entry.action, account: entry.account ?? null, ticket: entry.ticketId ? ticketRef(entry.ticketId) : null, detail: entry.detail ?? {} });
    },
    async auditLog(limit, account) { return log.filter((row) => !account || row.account === account).slice(0, limit); },
  };
  return store;
}

/* ---------- Actions on a user ---------- */

/** Signs the account out on every device (as the user's own "Sign out everywhere"), and notes it in their history. */
export async function signOutEverywhere(store: PerpsStore, address: string): Promise<number> {
  const sids = await store.deleteSessions(address, {});
  const account = await accountRow(store, address);
  const revokeSids = [...new Set([...sids, ...(account?.security?.seenSids ?? [])])].filter(Boolean);
  await store.applyRevocation(address, { revokeSids, moveEpoch: true, exemptSid: null });
  await store.addEvent({ address, kind: 'sessions_revoked', detail: { action: 'revoke-all', count: sids.length, by: 'support' }, source: 'server' }).catch(() => undefined);
  return sids.length;
}
async function accountRow(store: PerpsStore, address: string) {
  const owner = await store.addressOwner(address).catch(() => null);
  return owner?.did ? store.accountByDid(owner.did).catch(() => null) : null;
}

export const perpsStoreForAdmin = () => perpsStore();

/* ---------- Live balances (Hyperliquid) ---------- */

export type SpaceSnapshot = {
  wallet: string; name: string; main: boolean;
  /** Perps account value (main dex + the app's HIP-3 dexes), USDC spot balance, open positions and orders. null = couldn't read. */
  perpsUsd: number | null; spotUsdc: number | null; positions: number | null; openOrders: number | null;
  /** Other coins held in spot (not USDC), with an amount; null = couldn't read. */
  otherCoins?: string[] | null;
};
type Info = <T>(body: Record<string, unknown>) => Promise<T>;

const appDexes = () => String(env('PUBLIC_HIP3_DEXES') || 'xyz,io').split(',').map((dex) => dex.trim()).filter(Boolean);
const numberOf = (value: unknown) => { const n = Number(value); return Number.isFinite(n) ? n : 0; };

/** One Space's money on Hyperliquid, as Hyperliquid reports it. Each part fails on its own (null), never the whole. */
export async function spaceSnapshot(space: { wallet: string; name: string; main: boolean }, info: Info, dexes = appDexes()): Promise<SpaceSnapshot> {
  const user = space.wallet;
  // Only the HIP-3 dexes this network has (`io` answers HTTP 500 on testnet and would blank the whole perps part).
  const { networkDexes } = await import('../lib/markets/engine/execute');
  const onNetwork = dexes.length ? await networkDexes(info as never, dexes).catch(() => dexes) : [];
  const perps = await Promise.all(['', ...onNetwork].map((dex) => info<{ marginSummary?: { accountValue?: string }; assetPositions?: unknown[] }>(
    dex ? { type: 'clearinghouseState', user, dex } : { type: 'clearinghouseState', user })))
    .then((states) => ({
      usd: states.reduce((sum, state) => sum + numberOf(state?.marginSummary?.accountValue), 0),
      positions: states.reduce((sum, state) => sum + (Array.isArray(state?.assetPositions) ? state.assetPositions.length : 0), 0),
    })).catch(() => null);
  const spotState = await info<{ balances?: Array<{ coin?: string; total?: string }> }>({ type: 'spotClearinghouseState', user }).catch(() => null);
  const spot = spotState ? numberOf(spotState.balances?.find((b) => b.coin === 'USDC')?.total) : null;
  const otherCoins = spotState ? (spotState.balances ?? []).filter((b) => b.coin && b.coin !== 'USDC' && numberOf(b.total) > 0).map((b) => String(b.coin)) : null;
  const orders = await info<unknown[]>({ type: 'frontendOpenOrders', user }).then((list) => (Array.isArray(list) ? list.length : null)).catch(() => null);
  return { ...space, perpsUsd: perps?.usd ?? null, spotUsdc: spot, positions: perps?.positions ?? null, openOrders: orders, otherCoins };
}

let override: AdminStore | null | undefined;
/** The store routes use: the test store when set, else Postgres (null without a database: routes answer 503). */
export const adminStore = (): AdminStore | null => (override !== undefined ? override : pgAdminStore());
export function setAdminStoreForTests(store: AdminStore | null | undefined) { override = store; }
