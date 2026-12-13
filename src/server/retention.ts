import { heartbeat } from './heartbeat';
import { database, ensureDatabaseSchema } from './db';
import { tryLock } from './redis';
import { ACCOUNT_WALLETS_TABLE_SQL } from './account-wallets-table';

/**
 * Daily data clean-up, matching the retention table in the Privacy Policy.
 * Runs inside the web service; a Redis lock makes sure only one instance (replica) does the work per day.
 */
const CHECK_EVERY_MS = 60 * 60_000;
let started = false;

/**
 * Phase 6a: an address whose account is gone, for "until the account is deleted" rows: neither an account (arcto_accounts)
 * nor a registered wallet of one (arcto_account_wallets). Rows of every wallet of a live account are kept.
 */
export const gone = (column: string) =>
  `NOT EXISTS (SELECT 1 FROM arcto_accounts a WHERE a.address = ${column}) AND NOT EXISTS (SELECT 1 FROM arcto_account_wallets w WHERE w.wallet_address = ${column})`;

/**
 * The wallets table (one definition, server/account-wallets-table.ts; server/perps-accounts.ts makes it with the account schema), made here too so the steps below can
 * always read it. If this fails, every step that reads it fails as well: nothing is deleted (fails safe).
 */
export const RETENTION_WALLETS_SQL = ACCOUNT_WALLETS_TABLE_SQL;

/** The clean-up steps (label, SQL), in order. Exported for tests. */
export function retentionSteps(): Array<[string, string]> {
  return [
    // Phase 6a: wallets of deleted accounts go first, so their rows below are no longer kept.
    ['wallets of deleted accounts', `DELETE FROM arcto_account_wallets w WHERE NOT EXISTS (SELECT 1 FROM arcto_accounts a WHERE a.address = w.account_address)`],
    ['expired sessions', 'DELETE FROM arcto_wallet_sessions WHERE expires_at < now()'],
    // Perps account security events: 12 months (F13 §4.1). The table appears with the first perps account
    // (server/perps-accounts.ts), so the step skips itself until then instead of failing.
    ['account security events', `DO $$ BEGIN
      IF to_regclass('arcto_account_events') IS NOT NULL THEN
        DELETE FROM arcto_account_events WHERE created_at < now() - interval '12 months';
      END IF; END $$`],
    // Public profile settings (F5): until the account is deleted.
    ['public profiles of deleted accounts', `DO $$ BEGIN
      IF to_regclass('arcto_public_profiles') IS NOT NULL THEN
        DELETE FROM arcto_public_profiles p WHERE ${gone('p.address')};
      END IF; END $$`],
    // Crews (membership; crews whose starter is gone) and shared blends: until the account is deleted.
    ['crews and shared blends of deleted accounts', `DO $$ BEGIN
      IF to_regclass('arcto_crews') IS NOT NULL THEN
        DELETE FROM arcto_crews c WHERE ${gone('c.owner')};
        DELETE FROM arcto_crew_members m WHERE ${gone('m.address')};
      END IF;
      IF to_regclass('arcto_blend_shares') IS NOT NULL THEN
        DELETE FROM arcto_blend_shares s WHERE ${gone('s.address')};
      END IF; END $$`],
    // Auto trading (P3): rules, moments, copies and the Telegram link until the account is deleted; activity logs 12 months.
    ['auto trading data', `DO $$ BEGIN
      IF to_regclass('arcto_lifeline_rules') IS NOT NULL THEN
        DELETE FROM arcto_lifeline_rules x WHERE ${gone('x.address')};
      END IF;
      IF to_regclass('arcto_moments') IS NOT NULL THEN
        DELETE FROM arcto_moments x WHERE ${gone('x.address')};
      END IF;
      IF to_regclass('arcto_autopilot_rules') IS NOT NULL THEN
        DELETE FROM arcto_autopilot_rules x WHERE ${gone('x.address')};
      END IF;
      IF to_regclass('arcto_mirror_follows') IS NOT NULL THEN
        DELETE FROM arcto_mirror_follows x WHERE ${gone('x.address')};
      END IF;
      IF to_regclass('arcto_telegram_links') IS NOT NULL THEN
        DELETE FROM arcto_telegram_links x WHERE ${gone('x.address')};
      END IF;
      IF to_regclass('arcto_lifeline_events') IS NOT NULL THEN
        DELETE FROM arcto_lifeline_events WHERE at < (extract(epoch FROM now() - interval '12 months') * 1000)::bigint;
      END IF;
      IF to_regclass('arcto_autopilot_events') IS NOT NULL THEN
        DELETE FROM arcto_autopilot_events WHERE at < (extract(epoch FROM now() - interval '12 months') * 1000)::bigint;
      END IF;
      IF to_regclass('arcto_mirror_copy_events') IS NOT NULL THEN
        DELETE FROM arcto_mirror_copy_events WHERE at < (extract(epoch FROM now() - interval '12 months') * 1000)::bigint;
      END IF;
      IF to_regclass('arcto_telegram_codes') IS NOT NULL THEN
        DELETE FROM arcto_telegram_codes WHERE expires_at < (extract(epoch FROM now()) * 1000)::bigint;
      END IF; END $$`],
    // Safety (v2): the withdrawal address book until the account is deleted; a Space's daily loss limit until the Space
    // (wallet) is no longer registered to a live account.
    ['safety settings of deleted accounts', `DO $$ BEGIN
      IF to_regclass('arcto_withdraw_addresses') IS NOT NULL THEN
        DELETE FROM arcto_withdraw_addresses x WHERE ${gone('x.account_address')};
      END IF;
      IF to_regclass('arcto_loss_limits') IS NOT NULL THEN
        DELETE FROM arcto_loss_limits x WHERE ${gone('x.wallet_address')};
      END IF; END $$`],
    // Social v2: tail links (and who tailed them) and the "Allow copying" setting until the account is deleted; trader
    // follows until the follower's Space is gone (a stopped follow also when its leader is gone); copy events 12 months.
    ['social data of deleted accounts', `DO $$ BEGIN
      IF to_regclass('arcto_social_tails') IS NOT NULL THEN
        DELETE FROM arcto_social_tails x WHERE ${gone('x.sharer')};
      END IF;
      IF to_regclass('arcto_social_tail_takers') IS NOT NULL THEN
        DELETE FROM arcto_social_tail_takers x WHERE ${gone('x.account')};
      END IF;
      IF to_regclass('arcto_copy_optin') IS NOT NULL THEN
        DELETE FROM arcto_copy_optin x WHERE ${gone('x.account')};
      END IF;
      IF to_regclass('arcto_trader_follows') IS NOT NULL THEN
        DELETE FROM arcto_trader_follows x WHERE ${gone('x.address')} OR (x.status = 'stopped' AND ${gone('x.vault')});
      END IF;
      IF to_regclass('arcto_trader_copy_events') IS NOT NULL THEN
        DELETE FROM arcto_trader_copy_events x WHERE ${gone('x.address')} OR x.at < (extract(epoch FROM now() - interval '12 months') * 1000)::bigint;
      END IF; END $$`],
    // Crew Telegram groups: while the crew exists (crews of deleted accounts went above); link nonces 1 day; post marks
    // 2 days (they only stop a call being posted twice).
    ['crew telegram data', `DO $$ BEGIN
      IF to_regclass('arcto_crew_telegram') IS NOT NULL THEN
        IF to_regclass('arcto_crews') IS NOT NULL THEN
          DELETE FROM arcto_crew_telegram t WHERE NOT EXISTS (SELECT 1 FROM arcto_crews c WHERE c.id = t.crew_id);
          DELETE FROM arcto_crew_telegram_posts p WHERE NOT EXISTS (SELECT 1 FROM arcto_crews c WHERE c.id = p.crew_id);
        END IF;
        DELETE FROM arcto_crew_telegram_nonces WHERE at < (extract(epoch FROM now() - interval '1 day') * 1000)::bigint;
        DELETE FROM arcto_crew_telegram_posts WHERE at < (extract(epoch FROM now() - interval '2 days') * 1000)::bigint;
      END IF; END $$`],
    // Treat gift records: until the giver's account is deleted.
    ['treat gifts of deleted accounts', `DO $$ BEGIN
      IF to_regclass('arcto_treat_gifts') IS NOT NULL THEN
        DELETE FROM arcto_treat_gifts g WHERE ${gone('g.giver')};
      END IF; END $$`],
    // Support tickets (docs/ASSISTANT-PLAN.md, Phase 1): while the account exists. Once it is deleted, the copy of the
    // sign-in email goes at once and the tickets 12 months after their last activity (messages go with them).
    ['support tickets of deleted accounts', `DO $$ BEGIN
      IF to_regclass('arcto_support_tickets') IS NOT NULL THEN
        UPDATE arcto_support_tickets t SET contact_email = NULL WHERE t.contact_email IS NOT NULL AND ${gone('t.account_address')};
        DELETE FROM arcto_support_tickets t WHERE t.updated_at < now() - interval '12 months' AND ${gone('t.account_address')};
      END IF; END $$`],
    // 8 Dec 2026 audit: everything else that belongs to an account (or one of its Spaces) goes once the account is
    // deleted. Before this, a deleted account's alert rules and push devices stayed and could still fire.
    ['alerts, notifications and devices of deleted accounts', `DO $$ BEGIN
      IF to_regclass('arcto_ping_rules') IS NOT NULL THEN DELETE FROM arcto_ping_rules x WHERE ${gone('x.address')}; END IF;
      IF to_regclass('arcto_ping_alerts') IS NOT NULL THEN DELETE FROM arcto_ping_alerts x WHERE ${gone('x.address')}; END IF;
      IF to_regclass('arcto_ping_devices') IS NOT NULL THEN DELETE FROM arcto_ping_devices x WHERE ${gone('x.address')}; END IF;
      IF to_regclass('arcto_push_subscriptions') IS NOT NULL THEN DELETE FROM arcto_push_subscriptions x WHERE ${gone('x.account_address')}; END IF;
      IF to_regclass('arcto_notifications') IS NOT NULL THEN DELETE FROM arcto_notifications x WHERE ${gone('x.account')}; END IF;
      IF to_regclass('arcto_withdraw_watch') IS NOT NULL THEN DELETE FROM arcto_withdraw_watch x WHERE ${gone('x.account_address')}; END IF;
      END $$`],
    ['trading records of deleted accounts', `DO $$ BEGIN
      IF to_regclass('arcto_trade_notes') IS NOT NULL THEN DELETE FROM arcto_trade_notes x WHERE ${gone('x.address')}; END IF;
      IF to_regclass('arcto_fill_archive') IS NOT NULL THEN DELETE FROM arcto_fill_archive x WHERE ${gone('x.address')}; END IF;
      IF to_regclass('arcto_funding_archive') IS NOT NULL THEN DELETE FROM arcto_funding_archive x WHERE ${gone('x.address')}; END IF;
      IF to_regclass('arcto_archive_state') IS NOT NULL THEN DELETE FROM arcto_archive_state x WHERE ${gone('x.address')}; END IF;
      IF to_regclass('arcto_mode_positions') IS NOT NULL THEN DELETE FROM arcto_mode_positions x WHERE ${gone('x.address')}; END IF;
      IF to_regclass('arcto_blends') IS NOT NULL THEN DELETE FROM arcto_blends x WHERE ${gone('x.address')}; END IF;
      IF to_regclass('arcto_lifeline_days') IS NOT NULL THEN DELETE FROM arcto_lifeline_days x WHERE ${gone('x.address')}; END IF;
      IF to_regclass('arcto_treat_reservations') IS NOT NULL THEN DELETE FROM arcto_treat_reservations x WHERE ${gone('x.account')}; END IF;
      IF to_regclass('arcto_server_agents') IS NOT NULL THEN DELETE FROM arcto_server_agents x WHERE ${gone('x.user_address')}; END IF;
      END $$`],
    ['social and settings of deleted accounts', `DO $$ BEGIN
      IF to_regclass('arcto_clips') IS NOT NULL THEN DELETE FROM arcto_clips x WHERE ${gone('x.address')}; END IF;
      IF to_regclass('arcto_clip_leverage') IS NOT NULL THEN DELETE FROM arcto_clip_leverage x WHERE ${gone('x.address')}; END IF;
      IF to_regclass('arcto_onair') IS NOT NULL THEN DELETE FROM arcto_onair x WHERE ${gone('x.address')}; END IF;
      IF to_regclass('arcto_climb_members') IS NOT NULL THEN DELETE FROM arcto_climb_members x WHERE ${gone('x.address')}; END IF;
      IF to_regclass('arcto_climb_badges') IS NOT NULL THEN DELETE FROM arcto_climb_badges x WHERE ${gone('x.address')}; END IF;
      IF to_regclass('arcto_climb_entries') IS NOT NULL THEN DELETE FROM arcto_climb_entries x WHERE ${gone('x.address')}; END IF;
      IF to_regclass('arcto_score_bots') IS NOT NULL THEN DELETE FROM arcto_score_bots x WHERE ${gone('x.address')}; END IF;
      IF to_regclass('arcto_showdowns') IS NOT NULL THEN
        DELETE FROM arcto_showdowns x WHERE ${gone('x.creator')} AND (x.opponent IS NULL OR ${gone('x.opponent')});
      END IF;
      IF to_regclass('arcto_code_prefs') IS NOT NULL THEN DELETE FROM arcto_code_prefs x WHERE ${gone('x.account')}; END IF;
      IF to_regclass('arcto_perps_attestations') IS NOT NULL THEN DELETE FROM arcto_perps_attestations x WHERE ${gone('x.address')}; END IF;
      IF to_regclass('arcto_username_history') IS NOT NULL THEN DELETE FROM arcto_username_history x WHERE ${gone('x.address')}; END IF;
      END $$`],
    // Time limits the Privacy Policy states: notifications and fired alerts 30 days; Auto trading key log 12 months; fee
    // and invite records 5 years; consent records up to 5 years after the account is gone.
    ['records past their time', `DO $$ BEGIN
      IF to_regclass('arcto_notifications') IS NOT NULL THEN DELETE FROM arcto_notifications WHERE created_at < now() - interval '30 days'; END IF;
      IF to_regclass('arcto_ping_alerts') IS NOT NULL THEN DELETE FROM arcto_ping_alerts WHERE created_at < now() - interval '30 days'; END IF;
      IF to_regclass('arcto_server_key_log') IS NOT NULL THEN DELETE FROM arcto_server_key_log WHERE at < now() - interval '12 months'; END IF;
      IF to_regclass('arcto_builder_fills') IS NOT NULL THEN DELETE FROM arcto_builder_fills WHERE created_at < now() - interval '5 years'; END IF;
      IF to_regclass('arcto_referral_attributions') IS NOT NULL THEN DELETE FROM arcto_referral_attributions WHERE attributed_at < now() - interval '5 years'; END IF;
      IF to_regclass('arcto_consents') IS NOT NULL THEN DELETE FROM arcto_consents x WHERE x.updated_at < now() - interval '5 years' AND ${gone('x.account_address')}; END IF;
      END $$`],
    // Arcto Assistant feedback (Phase 2): thumbs and unanswered questions, no account data: 12 months.
    ['assistant feedback', `DO $$ BEGIN
      IF to_regclass('arcto_assistant_feedback') IS NOT NULL THEN
        DELETE FROM arcto_assistant_feedback WHERE at < now() - interval '12 months';
      END IF; END $$`],
    // Account deletion requests (Phase 4): a cancelled or finished request is kept 12 months, then removed.
    ['finished deletion requests', `DO $$ BEGIN
      IF to_regclass('arcto_deletion_requests') IS NOT NULL THEN
        DELETE FROM arcto_deletion_requests WHERE status IN ('cancelled','deleted') AND COALESCE(deleted_at, cancelled_at, requested_at) < now() - interval '12 months';
      END IF; END $$`],
    // Admin log (Phase 3): what Support did, on which account or ticket: 24 months.
    ['admin actions log', `DO $$ BEGIN
      IF to_regclass('arcto_admin_actions') IS NOT NULL THEN
        DELETE FROM arcto_admin_actions WHERE at < now() - interval '24 months';
      END IF; END $$`],
  ];
}

export async function runRetentionOnce() {
  const db = database();
  if (!db) return;
  if (!(await tryLock('retention-daily', 23 * 3600))) return;
  try {
    await ensureDatabaseSchema();
    await db.query(RETENTION_WALLETS_SQL).catch((error) => console.error('Retention: wallets table', error instanceof Error ? error.message : 'unknown'));
    // Account deletions that are due (docs/ASSISTANT-PLAN.md, Phase 4) run first, so the clean-up below removes what
    // belonged to them the same day.
    const deletions = await import('./account-deletion-api').then(({ runDeletionsDaily }) => runDeletionsDaily())
      .catch((error) => { console.error('Account deletions failed', error instanceof Error ? error.message : 'unknown'); return null; });
    if (deletions && (deletions.deleted || deletions.held || deletions.failed)) console.info('Account deletions', JSON.stringify(deletions));
    const steps = retentionSteps();
    const removed: string[] = [];
    for (const [label, sql] of steps) {
      try {
        const result = await db.query(sql);
        if (result.rowCount) removed.push(`${label}: ${result.rowCount}`);
      } catch (error) {
        console.error(`Retention step failed (${label})`, error instanceof Error ? error.message : 'unknown');
      }
    }
    if (removed.length) console.info('Retention clean-up', removed.join(', '));
    // Admin › Stats: today's active accounts (kept per day for the history) and when this job last ran.
    await import('./admin-stats').then(({ snapshotDaily }) => snapshotDaily(async (sql, params = []) => (await db.query(sql, params)).rows))
      .catch((error) => console.error('Daily stats snapshot failed', error instanceof Error ? error.message : 'unknown'));
    await import('./redis').then(({ cacheSet }) => cacheSet('retention:last-run', Date.now(), 7 * 86_400)).catch(() => undefined);
    heartbeat('RETENTION');
  } catch (error) {
    console.error('Retention clean-up failed', error instanceof Error ? error.message : 'unknown');
  }
}

export function startRetentionScheduler() {
  if (started || process.env.ARCTO_RETENTION_ENABLED === 'false') return;
  started = true;
  const first = setTimeout(() => { void runRetentionOnce(); }, 90_000);
  first.unref?.();
  const interval = setInterval(() => { void runRetentionOnce(); }, CHECK_EVERY_MS);
  interval.unref?.();
}
