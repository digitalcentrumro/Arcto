/**
 * Phase 6 (docs/phase6-wallets-design.md): the ONE definition of the account wallets table. Idempotent, no parameters
 * (several statements in one query). Used by the account schema (server/perps-accounts.ts, 6a), the account map
 * (server/account-map.ts, 6b) and the daily clean-up (server/retention.ts), so all three always make the same table.
 */
export const ACCOUNT_WALLETS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS arcto_account_wallets (
  account_address text NOT NULL, wallet_address text NOT NULL PRIMARY KEY, wallet_index integer NOT NULL, name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS arcto_account_wallets_account_idx ON arcto_account_wallets (account_address, wallet_index)`;
