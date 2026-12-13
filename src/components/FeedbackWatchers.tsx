import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useToast } from './ToastProvider';
import { usesFeature } from '../lib/feedback-flags';
import { hlInfo } from '../lib/hyperliquid';

/**
 * Feedback for things that happen while you're elsewhere in the app. Always mounted (pages kept alive in the
 * background pause their own effects), and each watcher starts from what is already there, so only news is announced.
 *
 * Live (polled, only for what you use):
 * - Perps deposits (an EVM wallet that has used Perps): Hyperliquid's ledger every 60 s.
 * Once per visit, against what you had last time (these endpoints do heavy work, so they're never polled):
 * - New friends who joined with your invite link (/api/referrals).
 */
type Referrals = { profile?: { referredWallets?: number } | null };

const usd = (value: number) => `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const read = <T,>(key: string): T | null => { try { return JSON.parse(localStorage.getItem(key) || 'null') as T | null; } catch { return null; } };
const write = (key: string, value: unknown) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* this visit only */ } };
async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { credentials: 'same-origin' });
  if (!response.ok) throw new Error(`${response.status}`);
  return response.json() as Promise<T>;
}

export default function FeedbackWatchers({ account, evmAddress }: {
  /** The signed-in account (address), if any. */
  account: string | null;
  evmAddress?: string | null;
}) {
  const notify = useToast();

  // ---- Perps deposits (live) ----
  const perpsUser = evmAddress && usesFeature('perps') ? evmAddress as `0x${string}` : null;
  const since = useRef(Date.now() - 10 * 60_000);
  const ledger = useQuery({
    queryKey: ['arcto', 'feedback-hl-ledger', perpsUser],
    queryFn: () => hlInfo.userNonFundingLedgerUpdates({ user: perpsUser!, startTime: since.current }),
    enabled: Boolean(perpsUser),
    refetchInterval: 60_000,
    staleTime: 50_000,
  });
  const ledgerSeen = useRef<Set<string> | null>(null);
  useEffect(() => {
    const list = ledger.data as Array<{ hash: string; delta: { type: string; usdc?: string; toPerp?: boolean } }> | undefined;
    if (!list) return;
    const previous = ledgerSeen.current;
    ledgerSeen.current = new Set(list.map((item) => item.hash));
    if (!previous) return;
    for (const item of list) {
      if (previous.has(item.hash)) continue;
      // Deposits only: a spot → perps move already gets its own "moved to your perps balance" toast from the Move
      // button on Perps (PerpsPage SpotFunds), so announcing it here too showed the same event twice.
      const arrived = item.delta.type === 'deposit';
      const amount = Number(item.delta.usdc);
      if (arrived && amount > 0) notify(`${usd(amount)} added to your balance`, 'success', 'deposit');
    }
  }, [ledger.data, notify]);

  // ---- Since your last visit: friends who joined with your link (one read, per account) ----
  const referrals = useQuery({
    queryKey: ['arcto', 'feedback-referrals', account],
    queryFn: () => getJson<Referrals>('/api/referrals'),
    enabled: Boolean(account) && usesFeature('referrals'),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  useEffect(() => {
    const profile = referrals.data?.profile;
    if (!account || !profile) return;
    const key = `arcto:seen-referrals:${account}`;
    const before = read<{ wallets: number }>(key);
    write(key, { wallets: profile.referredWallets ?? 0 });
    if (!before) return;
    const joined = (profile.referredWallets ?? 0) - before.wallets;
    if (joined > 0) notify(joined === 1 ? 'Someone joined with your link' : `${joined} people joined with your link`, 'success', 'referral');
  }, [referrals.data, account, notify]);

  return null;
}
