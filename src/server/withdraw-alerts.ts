import { database, ensureDatabaseSchema } from './db';
import { deliverAlert } from './alert-delivery';
import { tryLock } from './redis';
import { publicUrl } from '../lib/site';
import { BRAND } from '../lib/brand';
import { hlNetwork } from '../lib/markets/network';

/**
 * Withdrawal watch (security alerts): a push when money leaves a Hyperliquid address whose wallet turned on push
 * notifications on a device (wallet model v3: no accounts; the signed-in wallet owns its push subscriptions). Every 2 minutes. The opt-in perps alerts (liquidation, funding, closed positions)
 * were removed on 4 Dec 2026 (owner): no screen could turn them on or off any more.
 */

const usd = (value: number) => `${value < 0 ? '-' : ''}$${Math.abs(value).toLocaleString('en-US', { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`;

async function info<T>(body: Record<string, unknown>): Promise<T> {
  // The build's network: a testnet build watches testnet balances (the same switch as every other Hyperliquid call).
  const response = await fetch(hlNetwork().infoUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`Hyperliquid info ${response.status}`);
  return response.json() as Promise<T>;
}

const SENDS = new Set(['send', 'spotTransfer', 'internalTransfer', 'subAccountTransfer']);

/**
 * `own` (phase 6a): the account's other wallets; a move between them is not money leaving the account.
 * Money out: withdrawals; sends (send, spotTransfer, internalTransfer = how Hyperliquid records a usdSend,
 * subAccountTransfer) from this wallet to anyone else; and deposits into a vault (Hyperliquid's vaultDeposit names the
 * vault, never the wallet, so it always counts).
 */
export function moneyOutMessages(updates: Array<{ time: number; delta?: Record<string, unknown> }>, wallet: string, own: ReadonlySet<string> = new Set()) {
  const me = wallet.toLowerCase();
  const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;
  const lines: string[] = [];
  for (const update of updates) {
    const delta = update.delta ?? {};
    const type = String(delta.type ?? '');
    const from = String(delta.user ?? '').toLowerCase();
    const to = String(delta.destination ?? '').toLowerCase();
    const amount = Math.abs(Number(delta.usdc ?? delta.usdcValue ?? delta.amount));
    if (!(amount > 0)) continue;
    if (type === 'withdraw') lines.push(`Withdrawal of ${usd(amount)} USDC from your Hyperliquid account ${short(me)}.`);
    else if (SENDS.has(type) && from === me && to && to !== me && !own.has(to)) {
      lines.push(`${usd(amount)} ${String(delta.token ?? 'USDC')} sent from ${short(me)} to ${short(to)}.`);
    } else if (type === 'vaultDeposit') {
      const vault = String(delta.vault ?? '').toLowerCase();
      lines.push(`${usd(amount)} USDC moved from ${short(me)} into a vault${/^0x[0-9a-f]{40}$/.test(vault) ? ` (${short(vault)})` : ''}.`);
    }
  }
  return lines;
}

/** Accounts watched per cycle query (each with all its wallets, so up to WATCH_ACCOUNTS × 5 rows). */
export const WATCH_ACCOUNTS = 300;

/**
 * Who to watch: every account with a 'wallet' push subscription, and (phase 6a, `withWallets`) every registered wallet
 * of those accounts (arcto_account_wallets), newest subscriptions first. Rows: { account, wallet }.
 *
 * Phase 6 review #4: the limit is on ACCOUNTS (inside `subs`), and the wallets are joined after it, so an account is
 * either read with ALL its wallets or not at all. A row limit could cut an account's wallets in half; its "own wallets"
 * set would then miss some and a move between its own wallets would alert as money leaving.
 */
export function withdrawWatchSql(withWallets: boolean) {
  const subs = `SELECT lower(account_address) AS account, max(updated_at) AS at FROM arcto_push_subscriptions
    WHERE account_namespace='eip155' AND account_address ~* '^0x[0-9a-f]{40}$' AND 'wallet' = ANY(kinds)
    GROUP BY lower(account_address) ORDER BY at DESC, account LIMIT ${WATCH_ACCOUNTS}`;
  const wallets = withWallets
    ? `UNION SELECT s.account, lower(w.wallet_address) AS wallet, s.at FROM subs s JOIN arcto_account_wallets w ON w.account_address = s.account
      WHERE w.wallet_address ~ '^0x[0-9a-f]{40}$'`
    : '';
  return `WITH subs AS (${subs}) SELECT account, wallet FROM (SELECT s.account, s.account AS wallet, s.at FROM subs s ${wallets}) x
    ORDER BY at DESC, account, (account = wallet) DESC, wallet`;
}

/** Pure: each account's own wallets (the account itself included) from the watch rows. */
export function ownWalletsOf(rows: ReadonlyArray<{ account: unknown; wallet: unknown }>): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const row of rows) {
    const account = String(row.account).toLowerCase();
    const set = out.get(account) ?? new Set<string>([account]);
    set.add(String(row.wallet).toLowerCase());
    out.set(account, set);
  }
  return out;
}

/**
 * Security alerts: money leaving a Hyperliquid (EVM) address that has a push subscription for 'wallet' alerts.
 * A cheap balance read each cycle (weight 2); the ledger (weight 20) only when the balance dropped, so a withdrawal
 * made anywhere, not only in Arcto, is noticed within a few minutes.
 */
const WITHDRAW_WEIGHT_PER_CYCLE = 300;
async function checkWithdrawals() {
  const db = database()!;
  const { rows: tables } = await db.query(`SELECT to_regclass('arcto_account_wallets') IS NOT NULL AS wallets`);
  const { rows } = await db.query(withdrawWatchSql(Boolean(tables[0]?.wallets)));
  const walletsOf = ownWalletsOf(rows);
  let weight = 0;
  for (const row of rows) {
    // Phase 6a: every wallet of the account is watched; the alert goes to the account's devices.
    const wallet = String(row.wallet);
    const account = { address: String(row.account), namespace: 'eip155' };
    if (weight + 4 > WITHDRAW_WEIGHT_PER_CYCLE) return;
    try {
      const [perps, spot] = await Promise.all([
        info<{ marginSummary?: { accountValue?: string } }>({ type: 'clearinghouseState', user: wallet }),
        info<{ balances?: Array<{ coin: string; total: string }> }>({ type: 'spotClearinghouseState', user: wallet }),
      ]);
      weight += 4;
      const value = (Number(perps.marginSummary?.accountValue) || 0) + (Number(spot.balances?.find((b) => b.coin === 'USDC')?.total) || 0);
      const seen = await db.query('SELECT last_value, ledger_at FROM arcto_withdraw_watch WHERE hl_user=$1', [wallet]);
      const before = seen.rows[0];
      let ledgerAt = Number(before?.ledger_at) || Date.now();
      if (before && Number(before.last_value) - value >= 1 && weight + 20 <= WITHDRAW_WEIGHT_PER_CYCLE) {
        const updates = await info<Array<{ time: number; delta?: Record<string, unknown> }>>({ type: 'userNonFundingLedgerUpdates', user: wallet, startTime: ledgerAt + 1 });
        weight += 20;
        const lines = moneyOutMessages(updates, wallet, walletsOf.get(account.address));
        if (lines.length) await deliverAlert(account, { subject: `${BRAND.name}: money left your Hyperliquid account`, lines: [...lines, 'Not you? Move what is left to a safe wallet now.'], url: publicUrl('/perps'), pushKind: 'wallet', pushTag: 'security' });
        ledgerAt = updates.reduce((max, update) => Math.max(max, Number(update.time) || 0), ledgerAt);
      }
      await db.query(`INSERT INTO arcto_withdraw_watch (hl_user, account_address, account_namespace, last_value, ledger_at, checked_at) VALUES ($1,$2,$3,$4,$5,now())
        ON CONFLICT (hl_user) DO UPDATE SET account_address=EXCLUDED.account_address, account_namespace=EXCLUDED.account_namespace, last_value=EXCLUDED.last_value, ledger_at=EXCLUDED.ledger_at, checked_at=now()`,
      [wallet, account.address, account.namespace, value, ledgerAt]);
    } catch (error) {
      console.error('[withdraw-alerts] check failed', error instanceof Error ? error.message : 'unknown');
    }
  }
}

let started = false;
export function startWithdrawAlertScheduler() {
  if (started || import.meta.env.DEV) return;
  started = true;
  setInterval(() => {
    void (async () => {
      if (!database()) return;
      try {
        await ensureDatabaseSchema();
        if (!(await tryLock('withdraw-alerts', 100))) return;
        await checkWithdrawals();
      } catch (error) { console.error('[withdraw-alerts] cycle failed', error instanceof Error ? error.message : 'unknown'); }
    })();
  }, 2 * 60_000).unref?.();
}
