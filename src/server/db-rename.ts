import type { PoolClient } from 'pg';

/**
 * One-time rename of the tables created before 7 Dec 2026 under the old "pico_" prefix (owner, 7 Dec: no PicoSwap names
 * left). Runs before the first query of every instance (server/db.ts), inside one transaction under an advisory lock, so
 * the web and the worker never race. Each step only runs when the old name exists and the new one doesn't, so it is a
 * no-op on every boot after the first and on a fresh database. Indexes and sequences that belong to a renamed table are
 * renamed with it ("pico_accounts_username_idx" → "arcto_accounts_username_idx").
 */
export const TABLE_RENAMES: ReadonlyArray<readonly [string, string]> = [
  ['pico_accounts', 'arcto_accounts'],
  ['pico_account_events', 'arcto_account_events'],
  ['pico_archive_state', 'arcto_archive_state'],
  ['pico_builder_moves', 'arcto_builder_moves'],
  ['pico_consents', 'arcto_consents'],
  ['pico_fill_archive', 'arcto_fill_archive'],
  ['pico_funding_archive', 'arcto_funding_archive'],
  ['pico_mode_positions', 'arcto_mode_positions'],
  ['pico_news_briefs', 'arcto_news_briefs'],
  ['pico_perps_attestations', 'arcto_perps_attestations'],
  // The builder fills ledger kept its cashback-era name; nothing is paid back from it since 4 Dec 2026.
  ['pico_perps_cashback', 'arcto_builder_fills'],
  ['pico_perps_days', 'arcto_builder_days'],
  ['pico_push_subscriptions', 'arcto_push_subscriptions'],
  ['pico_referral_attributions', 'arcto_referral_attributions'],
  ['pico_referral_profiles', 'arcto_referral_profiles'],
  ['pico_server_agents', 'arcto_server_agents'],
  ['pico_server_key_log', 'arcto_server_key_log'],
  ['pico_terms_acceptances', 'arcto_terms_acceptances'],
  ['pico_username_history', 'arcto_username_history'],
  ['pico_wallet_sessions', 'arcto_wallet_sessions'],
  ['pico_withdraw_watch', 'arcto_withdraw_watch'],
];

const LOCK_ID = 720_261_207;

/** The SQL, one statement (a DO block), so it can run under the advisory lock in a single round trip. */
export function renameSql(renames = TABLE_RENAMES) {
  const pairs = renames.map(([from, to]) => `('${from}','${to}')`).join(',');
  return `DO $rename$
DECLARE
  pair record;
  dep record;
  new_name text;
BEGIN
  FOR pair IN SELECT * FROM (VALUES ${pairs}) AS t(old_name, new_name) LOOP
    IF to_regclass(pair.old_name) IS NOT NULL AND to_regclass(pair.new_name) IS NULL THEN
      EXECUTE format('ALTER TABLE %I RENAME TO %I', pair.old_name, pair.new_name);
    END IF;
    IF to_regclass(pair.new_name) IS NOT NULL THEN
      -- Its indexes (primary keys and unique constraints included) and serial sequences, still named after the old table.
      FOR dep IN
        SELECT c.relname, c.relkind FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
          WHERE i.indrelid = to_regclass(pair.new_name) AND c.relname LIKE pair.old_name || '%'
        UNION ALL
        SELECT c.relname, c.relkind FROM pg_depend d JOIN pg_class c ON c.oid = d.objid
          WHERE d.refobjid = to_regclass(pair.new_name) AND d.deptype IN ('a', 'i') AND c.relkind = 'S' AND c.relname LIKE pair.old_name || '%'
      LOOP
        new_name := pair.new_name || substr(dep.relname, length(pair.old_name) + 1);
        IF to_regclass(quote_ident(new_name)) IS NULL THEN
          IF dep.relkind = 'S' THEN
            EXECUTE format('ALTER SEQUENCE %I RENAME TO %I', dep.relname, new_name);
          ELSE
            EXECUTE format('ALTER INDEX %I RENAME TO %I', dep.relname, new_name);
          END IF;
        END IF;
      END LOOP;
    END IF;
  END LOOP;
END
$rename$;`;
}

/** Renames the old tables. True when done (or nothing to do); false on a failure, which is logged. Never throws. */
export async function renameLegacyTables(connect: () => Promise<PoolClient>): Promise<boolean> {
  let client: PoolClient | null = null;
  try {
    client = await connect();
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [LOCK_ID]);
    await client.query(renameSql());
    await client.query('COMMIT');
    return true;
  } catch (error) {
    try { await client?.query('ROLLBACK'); } catch { /* connection gone */ }
    console.error('[db] table rename failed', error instanceof Error ? error.message : 'unknown');
    return false;
  } finally {
    client?.release();
  }
}
