import { database } from './db';
import { DEFAULT_CODE_PREFS, parseCodePrefs, type CodePrefs } from '../lib/code-prefs';

/**
 * Which actions ask for the two-step code, per account (lib/code-prefs.ts). One row per account; no row = every action
 * asks. The API (pages/api/perps-account/code-prefs.ts) wants a step-up proof for any change that asks less.
 */

export const CODE_PREFS_SQL = `CREATE TABLE IF NOT EXISTS arcto_code_prefs (
  account text PRIMARY KEY, prefs jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now()
)`;

export interface CodePrefsStore {
  get(account: string): Promise<CodePrefs>;
  set(account: string, prefs: CodePrefs): Promise<void>;
}

type Queryable = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> };

export function pgCodePrefsStore(db: Queryable): CodePrefsStore {
  let ready: Promise<unknown> | null = null;
  const ensure = () => { ready ??= db.query(CODE_PREFS_SQL).catch((error) => { ready = null; throw error; }); return ready; };
  return {
    async get(account) {
      await ensure();
      const { rows } = await db.query('SELECT prefs FROM arcto_code_prefs WHERE account=$1', [account.toLowerCase()]);
      return rows[0] ? parseCodePrefs(rows[0].prefs) : { ...DEFAULT_CODE_PREFS };
    },
    async set(account, prefs) {
      await ensure();
      await db.query(`INSERT INTO arcto_code_prefs (account, prefs) VALUES ($1, $2::jsonb)
        ON CONFLICT (account) DO UPDATE SET prefs = EXCLUDED.prefs, updated_at = now()`, [account.toLowerCase(), JSON.stringify(parseCodePrefs(prefs))]);
    },
  };
}

export function memoryCodePrefsStore(): CodePrefsStore & { _rows: Map<string, CodePrefs> } {
  const rows = new Map<string, CodePrefs>();
  return {
    _rows: rows,
    async get(account) { return { ...(rows.get(account.toLowerCase()) ?? DEFAULT_CODE_PREFS) }; },
    async set(account, prefs) { rows.set(account.toLowerCase(), parseCodePrefs(prefs)); },
  };
}

let override: CodePrefsStore | null = null;
let live: { db: unknown; store: CodePrefsStore } | null = null;
export function setCodePrefsStoreForTests(store: CodePrefsStore | null) { override = store; }
/** The live store, or null without a database (the API then fails closed: nothing can be switched off). */
export function codePrefsStore(): CodePrefsStore | null {
  if (override) return override;
  const db = database();
  if (!db) return null;
  if (!live || live.db !== db) live = { db, store: pgCodePrefsStore(db as unknown as Queryable) };
  return live.store;
}
