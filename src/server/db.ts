import { Pool, type PoolClient } from 'pg';
import { renameLegacyTables } from './db-rename';

let pool: Pool | null | undefined;
let schemaReady: Promise<void> | undefined;

/** Pool size per app instance (DB_POOL_MAX, default 20). Railway Postgres allows 100 connections in total. */
function poolMax() {
  const value = Math.floor(Number(process.env.DB_POOL_MAX || import.meta.env.DB_POOL_MAX));
  return Number.isFinite(value) && value >= 1 && value <= 100 ? value : 20;
}

export function database() {
  if (pool === undefined) {
    const connectionString = process.env.DATABASE_URL || import.meta.env.DATABASE_URL;
    // statement_timeout: a stuck query fails after 15 s instead of holding a connection for ever.
    pool = connectionString ? new Pool({ connectionString, max: poolMax(), idleTimeoutMillis: 30_000, connectionTimeoutMillis: 8_000, statement_timeout: 15_000 }) : null;
    // An idle client can lose its connection (Postgres restart, network blip). Without a listener that error would
    // crash the process; log it and let the pool replace the client.
    pool?.on('error', (error) => console.error('[db] idle client error', error instanceof Error ? error.message : 'unknown'));
    if (pool) holdUntilRenamed(pool);
  }
  return pool;
}

/**
 * Every query and connection of this pool waits for the one-time table rename (server/db-rename.ts) to finish first, so
 * no module creates or reads a table under the old name. Fails closed: while the rename hasn't succeeded, queries are
 * refused (and the next one tries again), so a failed rename can never leave new empty tables beside the old ones.
 * Once it succeeds the pool's own methods are back in place.
 */
export function holdUntilRenamed(target: Pool, rename = renameLegacyTables) {
  const query = target.query.bind(target) as (...args: unknown[]) => unknown;
  const connect = target.connect.bind(target) as (...args: unknown[]) => unknown;
  const patched = target as unknown as { query: unknown; connect: unknown };
  let attempt: Promise<void> | null = null;
  const ready = () => (attempt ??= rename(() => connect() as Promise<PoolClient>).then((ok) => {
    if (ok) { patched.query = query; patched.connect = connect; return; }
    attempt = null;
    throw new Error('The database is being upgraded. Try again in a moment.');
  }));
  patched.query = (...args: unknown[]) => ready().then(() => query(...args));
  patched.connect = (...args: unknown[]) => ready().then(() => connect(...args));
}

export async function ensureDatabaseSchema() {
  const db = database();
  if (!db) throw new Error('Database is not configured.');
  // Perps only (plan §17). Tables of removed features (swaps, rewards, payouts, tracker, safety, watchlist…) are no longer
  // created here; existing databases keep them (nothing is dropped). Tables owned by one module are created there
  // (perps-accounts, builder-fills, markets-archive, markets-positions, news-brief…).
  schemaReady ??= db.query(`
    CREATE TABLE IF NOT EXISTS arcto_wallet_sessions (
      token_hash text PRIMARY KEY, address text NOT NULL, namespace text NOT NULL,
      expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS arcto_wallet_sessions_expiry_idx ON arcto_wallet_sessions (expires_at);
    -- Invites (api/referrals.ts, server/fee-tier.ts): each address's invite code, and who invited whom.
    CREATE TABLE IF NOT EXISTS arcto_referral_profiles (
      address text NOT NULL, namespace text NOT NULL,
      referral_id text NOT NULL UNIQUE,
      public_opt_in boolean NOT NULL DEFAULT false, public_opted_in_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (address, namespace)
    );
    CREATE TABLE IF NOT EXISTS arcto_referral_attributions (
      referred_address text NOT NULL, referred_namespace text NOT NULL,
      referrer_address text NOT NULL, referrer_namespace text NOT NULL,
      referral_id text NOT NULL, attributed_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (referred_address, referred_namespace),
      CHECK (referred_address <> referrer_address OR referred_namespace <> referrer_namespace)
    );
    CREATE INDEX IF NOT EXISTS arcto_referral_attributions_referrer_idx ON arcto_referral_attributions (referrer_address, referrer_namespace);
    -- The partner cashback split ended with cashback (4 Dec 2026): the column is gone (7 Dec).
    ALTER TABLE arcto_referral_attributions DROP COLUMN IF EXISTS perps_cashback_bps;
    CREATE TABLE IF NOT EXISTS arcto_consents (
      account_address text NOT NULL, account_namespace text NOT NULL, analytics boolean NOT NULL,
      policy_version text NOT NULL DEFAULT '', updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (account_address, account_namespace)
    );
    CREATE TABLE IF NOT EXISTS arcto_push_subscriptions (
      endpoint text PRIMARY KEY, account_address text NOT NULL, account_namespace text NOT NULL,
      p256dh text NOT NULL, auth text NOT NULL, kinds text[] NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS arcto_push_subscriptions_account_idx ON arcto_push_subscriptions (account_address, account_namespace);
    -- The wallet that signed a session in, when it is a linked wallet of the account (it signs protected changes).
    ALTER TABLE arcto_wallet_sessions ADD COLUMN IF NOT EXISTS signer_address text;
    ALTER TABLE arcto_wallet_sessions ADD COLUMN IF NOT EXISTS signer_namespace text;
    -- One row per account (perps accounts use model 'perps-v1', server/perps-accounts.ts adds its own columns): its
    -- Privy user, the sign-out-everywhere epoch and security settings.
    CREATE TABLE IF NOT EXISTS arcto_accounts (
      address text NOT NULL, namespace text NOT NULL, privy_user_id text UNIQUE, perps_wallet text,
      key_trades_perps boolean NOT NULL DEFAULT false, model text NOT NULL DEFAULT 'v1', session_epoch timestamptz,
      security jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (address, namespace)
    );
    -- Sessions: the device they came from and when they were last used (Account → Security).
    ALTER TABLE arcto_wallet_sessions ADD COLUMN IF NOT EXISTS device text;
    ALTER TABLE arcto_wallet_sessions ADD COLUMN IF NOT EXISTS last_used_at timestamptz;
    ALTER TABLE arcto_wallet_sessions ADD COLUMN IF NOT EXISTS privy_user_id text;
    ALTER TABLE arcto_wallet_sessions ADD COLUMN IF NOT EXISTS privy_session_id text;
    -- Security alerts: the last balance seen per Hyperliquid wallet, to notice money leaving it (withdraw-alerts.ts).
    CREATE TABLE IF NOT EXISTS arcto_withdraw_watch (
      hl_user text PRIMARY KEY, account_address text NOT NULL, account_namespace text NOT NULL, last_value numeric,
      ledger_at bigint, checked_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS arcto_perps_attestations (
      address text PRIMARY KEY, country text NOT NULL DEFAULT '', region text NOT NULL DEFAULT '',
      terms_version text NOT NULL DEFAULT '', attested_at timestamptz NOT NULL DEFAULT now()
    );
    -- Auto trading key (server/server-key.ts): the sealed Hyperliquid API wallet per user, and a log of everything done
    -- or refused with it (no secrets). sealed is NULL once turned off or replaced.
    CREATE TABLE IF NOT EXISTS arcto_server_agents (
      user_address text NOT NULL, agent_address text NOT NULL, sealed jsonb, key_version int NOT NULL DEFAULT 1,
      limits jsonb NOT NULL, status text NOT NULL DEFAULT 'pending', valid_until timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(), approved_at timestamptz, revoked_at timestamptz,
      PRIMARY KEY (user_address, agent_address)
    );
    CREATE INDEX IF NOT EXISTS arcto_server_agents_status_idx ON arcto_server_agents (user_address, status);
    CREATE TABLE IF NOT EXISTS arcto_server_key_log (
      id bigserial PRIMARY KEY, user_address text NOT NULL, agent_address text, action text NOT NULL, purpose text,
      notional_usd double precision NOT NULL DEFAULT 0, ok boolean NOT NULL, detail jsonb NOT NULL DEFAULT '{}'::jsonb,
      at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS arcto_server_key_log_user_idx ON arcto_server_key_log (user_address, at);
    -- The network each key and log row belongs to (keys, limits and the 24 h sum are per network). Rows from before
    -- the column are testnet's (the only network Auto has run on): the default fills them. The code writes the network
    -- on every insert; the default stays only so an older instance still running during a deploy (testnet) keeps working.
    ALTER TABLE arcto_server_agents ADD COLUMN IF NOT EXISTS network text NOT NULL DEFAULT 'testnet';
    ALTER TABLE arcto_server_key_log ADD COLUMN IF NOT EXISTS network text NOT NULL DEFAULT 'testnet';
    -- One active key per user and network: any older duplicate is turned off (key destroyed) before the index exists.
    UPDATE arcto_server_agents a SET status='off', sealed=NULL, revoked_at=now()
      WHERE a.status='active' AND EXISTS (SELECT 1 FROM arcto_server_agents b WHERE b.user_address=a.user_address AND b.network=a.network
        AND b.status='active' AND (COALESCE(b.approved_at, b.created_at), b.agent_address) > (COALESCE(a.approved_at, a.created_at), a.agent_address));
    CREATE UNIQUE INDEX IF NOT EXISTS arcto_server_agents_one_active_idx ON arcto_server_agents (user_address, network) WHERE status='active';
  `).then(() => undefined).catch((error) => { schemaReady = undefined; throw error; });
  await schemaReady;
}

export function normalizeAccountAddress(address: string, namespace: string) {
  return namespace === 'eip155' ? address.toLowerCase() : address;
}
