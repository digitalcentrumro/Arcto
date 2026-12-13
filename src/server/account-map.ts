import type { Pool } from 'pg';
import { database } from './db';
import { ACCOUNT_WALLETS_TABLE_SQL } from './account-wallets-table';

/**
 * Phase 6b (docs/phase6-wallets-design.md, "Model" + "6b"): one identity per account across its wallets.
 *
 * The account key is the sign-in wallet (index 0) = arcto_accounts.address. Phase 6a registers more wallets in
 * arcto_account_wallets (account_address, wallet_address UNIQUE, wallet_index, name, created_at). Here:
 *  - accountOf(address): the account a wallet belongs to (lower case); an address not in the table is its own account.
 *  - walletsOf(account): [account, ...registered wallets] in index order (an address that is itself a registered
 *    wallet is resolved to its account first).
 *  - accountsOf / walletsOfAll: the same for lists, one query per call for whatever isn't cached.
 *
 * Cached per instance: CACHE_MS for addresses found in the table, NEGATIVE_MS for addresses that aren't (a wallet that
 * was just registered is seen quickly). forgetAccounts() drops entries at once (call it after registering a wallet).
 * Accepted (phase 6 security review #5): forgetAccounts() only clears THIS instance. Another instance may still treat a
 * wallet registered moments ago as its own account for up to NEGATIVE_MS (10 s); wallets are only ever added (never
 * moved between accounts; removed only with a deleted account), so the window can only under-merge an account briefly,
 * never join two accounts.
 *
 * Failure modes (the table missing is handled: the reader makes it from the one definition in account-wallets-table.ts):
 *  - strict (default): a read that fails THROWS (AccountMapUnavailable). Use it wherever money or eligibility is decided
 *    (free start, fee tier, own-invite / own-showdown checks, scoring that settles or ranks).
 *  - { lenient: true }: a read that fails falls back to the identity mapping (each address its own account), not cached.
 *    Only for reads that display something.
 * Without a database at all there are no registered wallets: identity mapping in both modes.
 */

export const CACHE_MS = 60_000;
export const NEGATIVE_MS = 10_000;
const CACHE_MAX = 20_000;
const BATCH = 500;
const EVM = /^0x[0-9a-f]{40}$/;

export type WalletLink = { account: string; wallet: string; index: number };
export type MapMode = { lenient?: boolean };

export class AccountMapUnavailable extends Error {
  constructor(cause?: unknown) {
    super(`Account wallets are unavailable${cause instanceof Error ? `: ${cause.message.slice(0, 120)}` : ''}.`);
    this.name = 'AccountMapUnavailable';
  }
}

export interface AccountMap {
  accountOf(address: string, mode?: MapMode): Promise<string>;
  accountsOf(addresses: readonly string[], mode?: MapMode): Promise<Map<string, string>>;
  walletsOf(account: string, mode?: MapMode): Promise<string[]>;
  /** Keyed by each given address (lower case): its account's wallets, account first. */
  walletsOfAll(accounts: readonly string[], mode?: MapMode): Promise<Map<string, string[]>>;
  /** Drops cached answers for these addresses (and every wallet of their accounts). No argument = all. */
  forget(addresses?: readonly string[]): void;
}

export type AccountMapDeps = {
  /**
   * Every arcto_account_wallets row of the accounts these (lower-case EVM) addresses resolve to: for an address that is a
   * registered wallet, all rows of its account; for an address that is an account, all its rows. Throws when unreadable.
   * null = no database (no wallets can exist).
   */
  load(addresses: readonly string[]): Promise<WalletLink[] | null>;
  now(): number;
};

const norm = (address: string) => String(address ?? '').trim().toLowerCase();

/** Pure: account and wallets for each queried address from the loaded rows. */
export function resolveLinks(addresses: readonly string[], rows: readonly WalletLink[]): Map<string, { account: string; wallets: string[]; known: boolean }> {
  const accountByWallet = new Map<string, string>();
  const rowsByAccount = new Map<string, WalletLink[]>();
  for (const row of rows) {
    const account = norm(row.account); const wallet = norm(row.wallet);
    accountByWallet.set(wallet, account);
    const list = rowsByAccount.get(account);
    const clean = { account, wallet, index: Number(row.index) || 0 };
    if (list) list.push(clean); else rowsByAccount.set(account, [clean]);
  }
  const out = new Map<string, { account: string; wallets: string[]; known: boolean }>();
  for (const raw of addresses) {
    const address = norm(raw);
    const account = accountByWallet.get(address) ?? address;
    const own = (rowsByAccount.get(account) ?? []).filter((row) => row.wallet !== account)
      .sort((a, b) => a.index - b.index || a.wallet.localeCompare(b.wallet));
    out.set(address, { account, wallets: [account, ...own.map((row) => row.wallet)], known: accountByWallet.has(address) || rowsByAccount.has(account) });
  }
  return out;
}

/** An account map over `deps` (tests give an in-memory loader; the live one reads Postgres). */
export function makeAccountMap(deps: AccountMapDeps): AccountMap {
  type Entry = { at: number; ttl: number; account: string; wallets: string[] };
  const cache = new Map<string, Entry>();
  const fresh = (address: string) => {
    const entry = cache.get(address);
    return entry && deps.now() - entry.at < entry.ttl ? entry : null;
  };
  const remember = (address: string, entry: Entry) => {
    cache.delete(address);
    cache.set(address, entry);
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
  };

  /** account + wallets per address (keys lower case). */
  async function resolve(addresses: readonly string[], mode: MapMode = {}): Promise<Map<string, { account: string; wallets: string[] }>> {
    const out = new Map<string, { account: string; wallets: string[] }>();
    const missing: string[] = [];
    for (const raw of addresses) {
      const address = norm(raw);
      if (out.has(address)) continue;
      if (!EVM.test(address)) { out.set(address, { account: address, wallets: [address] }); continue; }
      const hit = fresh(address);
      if (hit) out.set(address, { account: hit.account, wallets: [...hit.wallets] }); else { missing.push(address); out.set(address, { account: address, wallets: [address] }); }
    }
    for (let i = 0; i < missing.length; i += BATCH) {
      const chunk = missing.slice(i, i + BATCH);
      let rows: WalletLink[] | null;
      try {
        rows = await deps.load(chunk);
      } catch (error) {
        if (!mode.lenient) throw new AccountMapUnavailable(error);
        console.error('[account-map] read failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
        continue; // identity, not cached
      }
      if (rows === null) continue; // no database: no registered wallets
      const now = deps.now();
      const links = resolveLinks(chunk, rows);
      for (const [address, link] of links) {
        out.set(address, { account: link.account, wallets: [...link.wallets] });
        remember(address, { at: now, ttl: link.known ? CACHE_MS : NEGATIVE_MS, account: link.account, wallets: link.wallets });
      }
    }
    return out;
  }

  return {
    async accountOf(address, mode) { return (await resolve([address], mode)).get(norm(address))!.account; },
    async accountsOf(addresses, mode) {
      const found = await resolve(addresses, mode);
      return new Map([...found].map(([address, link]) => [address, link.account]));
    },
    async walletsOf(account, mode) { return (await resolve([account], mode)).get(norm(account))!.wallets; },
    async walletsOfAll(accounts, mode) {
      const found = await resolve(accounts, mode);
      return new Map([...found].map(([address, link]) => [address, link.wallets]));
    },
    forget(addresses) {
      if (!addresses) { cache.clear(); return; }
      const drop = new Set(addresses.map(norm));
      for (const [key, entry] of cache) {
        if (drop.has(key) || drop.has(entry.account) || entry.wallets.some((w) => drop.has(w))) cache.delete(key);
      }
    },
  };
}

/** Each address its own account (tests, and the fallback shape). */
export const IDENTITY_ACCOUNT_MAP: AccountMap = {
  async accountOf(address) { return norm(address); },
  async accountsOf(addresses) { return new Map(addresses.map((a) => [norm(a), norm(a)])); },
  async walletsOf(account) { return [norm(account)]; },
  async walletsOfAll(accounts) { return new Map(accounts.map((a) => [norm(a), [norm(a)]])); },
  forget() {},
};

/** In-memory loader over wallet rows (tests). */
export function memoryAccountMap(rows: WalletLink[], now: () => number = Date.now): AccountMap & { state: { rows: WalletLink[]; fail: boolean; loads: number } } {
  const state = { rows, fail: false, loads: 0 };
  const map = makeAccountMap({
    now,
    async load(addresses) {
      state.loads += 1;
      if (state.fail) throw new Error('unreadable');
      const want = new Set(addresses.map(norm));
      const accounts = new Set(state.rows.filter((r) => want.has(norm(r.wallet)) || want.has(norm(r.account))).map((r) => norm(r.account)));
      for (const a of want) if (!state.rows.some((r) => norm(r.wallet) === a)) accounts.add(a);
      return state.rows.filter((r) => accounts.has(norm(r.account)));
    },
  });
  return { ...map, state };
}

/* ---------- Postgres ---------- */

/** The one table definition (server/account-wallets-table.ts, shared with 6a and retention.ts): reads never fail on a missing table. */
const WALLETS_TABLE_SQL = ACCOUNT_WALLETS_TABLE_SQL;

/** The live loader: one query per batch, after making sure the table exists. */
export function pgAccountLoader(db: Pick<Pool, 'query'>): AccountMapDeps['load'] {
  let ready: Promise<void> | null = null;
  return async (addresses) => {
    if (!addresses.length) return [];
    ready ??= db.query(WALLETS_TABLE_SQL).then(() => undefined).catch((error) => { ready = null; throw error; });
    await ready;
    const { rows } = await db.query(`WITH q(address) AS (SELECT unnest($1::text[])),
        a(account) AS (SELECT DISTINCT coalesce((SELECT x.account_address FROM arcto_account_wallets x WHERE x.wallet_address = q.address), q.address) FROM q)
      SELECT w.account_address, w.wallet_address, w.wallet_index FROM arcto_account_wallets w JOIN a ON w.account_address = a.account`, [addresses]);
    return rows.map((row: Record<string, unknown>) => ({ account: String(row.account_address), wallet: String(row.wallet_address), index: Number(row.wallet_index) || 0 }));
  };
}

let override: AccountMap | null = null;
let live: { db: Pool | null; map: AccountMap } | null = null;

/** Tests: replace the account map (null = back to the live one). */
export function setAccountMapForTests(map: AccountMap | null) { override = map; }

/** The account map: the test override, else the live one over Postgres (identity mapping without a database). */
export function accountMap(): AccountMap {
  if (override) return override;
  const db = database();
  if (!live || live.db !== db) {
    const load = db ? pgAccountLoader(db) : null;
    live = { db, map: makeAccountMap({ now: Date.now, load: async (addresses) => (load ? load(addresses) : null) }) };
  }
  return live.map;
}

/* ---------- Shortcuts over the current map ---------- */

export const accountOf = (address: string, mode?: MapMode) => accountMap().accountOf(address, mode);
export const accountsOf = (addresses: readonly string[], mode?: MapMode) => accountMap().accountsOf(addresses, mode);
export const walletsOf = (account: string, mode?: MapMode) => accountMap().walletsOf(account, mode);
export const walletsOfAll = (accounts: readonly string[], mode?: MapMode) => accountMap().walletsOfAll(accounts, mode);
/** Call after a wallet is registered (or an account deleted) so this instance sees it at once. */
export const forgetAccounts = (addresses?: readonly string[]) => accountMap().forget(addresses);
