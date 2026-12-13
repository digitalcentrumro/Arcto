import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { usePerpsAccount } from './account-context';

/**
 * Trading set-up for the signed-in account, from anywhere (account menu, Account page, and automatically right after
 * sign-up): one signature by the account's own wallet approves the trading key (it can trade, never withdraw) and the
 * builder fee, then the account becomes Hyperliquid's unified account (one USDC balance for spot and trades).
 * Same cache key as the mode pages (['arcto', 'hl-approvals', address]) so every page sees the new state at once.
 * The Hyperliquid SDK loads only when needed (dynamic import), so the shell stays light.
 */
export type TradingSetup = {
  /** 'unknown' while signed out or loading. */
  state: 'unknown' | 'needed' | 'ready';
  /** One USDC balance (spot counts as trading money); null while unknown. */
  unified: boolean | null;
  busy: boolean;
  error: string | null;
  setUp: () => Promise<boolean>;
  /** With the trading key already approved: switches the account to one balance, signed by the key (no wallet
   *  pop-up). The header calls it when money sits apart in spot (lib/hyperliquid.ts ensureUnified). */
  finish: () => Promise<boolean>;
};

const hl = () => import('../../lib/hyperliquid');

export function useTradingSetup(): TradingSetup {
  const perps = usePerpsAccount();
  const queryClient = useQueryClient();
  const address = perps.signedIn && perps.address && /^0x[0-9a-fA-F]{40}$/.test(perps.address) ? perps.address as `0x${string}` : null;
  const approvals = useQuery({
    queryKey: ['arcto', 'hl-approvals', address],
    queryFn: async () => (await hl()).approvalStatus(address!),
    enabled: Boolean(address),
    staleTime: 60_000,
  });
  const mode = useQuery({
    queryKey: ['arcto', 'hl-mode', address],
    queryFn: async () => (await hl()).accountMode(address!),
    enabled: Boolean(address),
    staleTime: 30_000,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const flight = useRef(false);

  const keyApproved = Boolean(approvals.data?.agentApproved);
  const state: TradingSetup['state'] = !address || !approvals.data ? 'unknown' : keyApproved ? 'ready' : 'needed';
  const unified = !address || mode.data === undefined || mode.data === null ? null : mode.data === 'unifiedAccount' || mode.data === 'portfolioMargin';

  const setUp = useCallback(async () => {
    if (!address || flight.current) return false;
    flight.current = true;
    setBusy(true);
    setError(null);
    try {
      const lib = await hl();
      const client = await perps.walletClient();
      // The signer must be this account (a wallet switched in the meantime would approve the wrong one).
      if (client.account?.address?.toLowerCase() !== address.toLowerCase()) throw new Error('Sign in again');
      const status = approvals.data ?? await lib.approvalStatus(address);
      await lib.approveTrading(client as never, address, status);
      // One balance: a brand-new Space with no money yet can't be switched (Hyperliquid has never seen it); the header
      // finishes it once money arrives (finish below).
      await lib.ensureUnified(address).catch(() => undefined);
      void lib.attachArctoReferral(address);
      await queryClient.invalidateQueries({ queryKey: ['arcto'] });
      return true;
    } catch (cause) {
      const { friendlyWalletError } = await import('../../lib/wallet-errors');
      setError(friendlyWalletError(cause));
      return false;
    } finally {
      flight.current = false;
      setBusy(false);
    }
  }, [address, approvals.data, perps, queryClient]);

  const finish = useCallback(async () => {
    if (!address || flight.current) return false;
    flight.current = true;
    setBusy(true);
    setError(null);
    try {
      await (await hl()).ensureUnified(address);
      await queryClient.invalidateQueries({ queryKey: ['arcto', 'hl-mode', address] });
      return true;
    } catch (cause) {
      const { friendlyWalletError } = await import('../../lib/wallet-errors');
      setError(friendlyWalletError(cause));
      return false;
    } finally {
      flight.current = false;
      setBusy(false);
    }
  }, [address, queryClient]);

  return { state, unified, busy, error, setUp, finish };
}

/**
 * Money that sits apart in spot (a Space set up before Hyperliquid knew it, then money moved in) is made to count by
 * itself: with the key approved, the key switches the account to one balance (no pop-up); without a key, set-up runs once
 * now that the account holds money (owner, 7 Dec 2026: "he is expecting his money to just be there once he moves it").
 * Each at most once per account per browser session; a failure leaves "Set up trading" in the menu.
 */
export function useMoneyReady(setup: TradingSetup, spotApart: number | null, total: number | null = spotApart) {
  const perps = usePerpsAccount();
  const tried = useRef(new Set<string>());
  useEffect(() => {
    const address = perps.signedIn ? perps.address?.toLowerCase() : null;
    if (!address || !perps.username || setup.busy || setup.state === 'unknown') return;
    // Key approved: money apart in spot is made to count (one balance). No key: any money at all (a deposit, a claimed
    // gift into perps) is the moment for the one-time set-up the sign-up couldn't finish on an empty Space.
    const due = setup.state === 'ready'
      ? setup.unified === false && Boolean(spotApart && spotApart > 0)
      : setup.unified !== true && Boolean(total && total > 0);
    if (!due) return;
    const step = `${address}:${setup.state}`;
    if (tried.current.has(step)) return;
    tried.current.add(step);
    if (setup.state === 'ready') { void setup.finish(); return; }
    const key = `arcto:auto-setup-funded:${address}`;
    try { if (localStorage.getItem(key)) return; localStorage.setItem(key, String(Date.now())); } catch { return; }
    void setup.setUp();
  }, [perps.signedIn, perps.address, perps.username, spotApart, total, setup]);
}

/**
 * Sets trading up once, right after an account finishes sign-up (username) when it isn't set up yet. Silent:
 * a failure leaves the "Set up trading" item in the account menu and on the Account page.
 */
export function useAutoTradingSetup(setup: TradingSetup) {
  const perps = usePerpsAccount();
  const tried = useRef<string | null>(null);
  useEffect(() => {
    if (!perps.signedIn || !perps.address || !perps.username) return;
    if (setup.state !== 'needed' || setup.busy || tried.current === perps.address) return;
    tried.current = perps.address;
    // Once per account per browser: never a surprise signature (or 2FA code) on every page load.
    const key = `arcto:auto-setup:${perps.address.toLowerCase()}`;
    try { if (localStorage.getItem(key)) return; localStorage.setItem(key, String(Date.now())); } catch { return; }
    void setup.setUp();
  }, [perps.signedIn, perps.address, perps.username, setup]);
}
