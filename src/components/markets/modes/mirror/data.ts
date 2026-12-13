import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { hlInfo } from '../../../../lib/hyperliquid';
import { ENGINE_MAINNET_ALLOWED } from '../../../../lib/markets/engine-client';
import { hlNetwork } from '../../../../lib/markets/network';
import { ATTEST_VERSION, attestKey } from '../../../../lib/perps-attest';
import {
  isAddress, parseHoldings, sendVaultTransfer, vaultMoneyAllowed, type Address, type VaultDetail, type VaultHolding, type VaultList,
} from '../../../../lib/markets/vaults';
import { usePerpsAccount } from '../../../perps-account/account-context';
import { cached } from '../debut/live';

/**
 * Mirror's live data in the browser: the ranked list and a vault's page (our cached routes), your money in vaults
 * (Hyperliquid userVaultEquities, read straight from Hyperliquid like the other account reads), free money, and the
 * guarded Join / Leave (lib/markets/vaults.ts sendVaultTransfer, signed by the account's own wallet).
 */

export const VAULTS_API = '/api/markets/vaults';

/** While the server builds its first list (503), keep waiting this long (the page stays in its loading state). */
const WARMING_WAIT_MS = 5 * 60_000;
const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/** The ranked list. A list for another network than this build's is refused (fail closed). */
export const loadVaultList = () => cached('mirror:list', 60_000, async (): Promise<VaultList> => {
  const started = Date.now();
  let response = await fetch(VAULTS_API, { cache: 'no-store' });
  while (response.status === 503 && Date.now() - started < WARMING_WAIT_MS) {
    const after = Number(response.headers.get('retry-after'));
    await pause(Math.min(30, Math.max(5, Number.isFinite(after) ? after : 15)) * 1000);
    response = await fetch(VAULTS_API, { cache: 'no-store' });
  }
  if (!response.ok) throw new Error(`vaults ${response.status}`);
  const body = (await response.json()) as VaultList;
  if (!body || body.network !== hlNetwork().name || !Array.isArray(body.vaults)) throw new Error('vaults: wrong network');
  return body;
});

export const loadVaultDetail = (address: Address) => cached(`mirror:vault:${address}`, 60_000, async (): Promise<VaultDetail> => {
  const response = await fetch(`${VAULTS_API}/${address}`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`vault ${response.status}`);
  const body = (await response.json()) as VaultDetail;
  if (!body || body.network !== hlNetwork().name || body.address !== address || !Array.isArray(body.pnlSeries)) throw new Error('vault: unreadable');
  return body;
});

/** Your money in vaults (equity, lock-up end). Not cached across a transfer: `fresh` skips the cache. */
export const loadHoldings = (user: Address, fresh = false) =>
  cached(`mirror:holdings:${user}`, fresh ? 0 : 8_000, async (): Promise<VaultHolding[]> => parseHoldings(await hlInfo.userVaultEquities({ user })), { staleOnError: false });


/** The selected vault from the address (?vault=0x…), lower case; null when absent or malformed. */
export function vaultFromSearch(search: string): Address | null {
  const value = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search).get('vault');
  return value && isAddress(value) ? (value.toLowerCase() as Address) : null;
}

/** Shows the selected vault in the address bar without a new history entry (the page stays mounted). */
export function writeVaultToUrl(address: Address | null) {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  if (address) url.searchParams.set('vault', address); else url.searchParams.delete('vault');
  const next = `${url.pathname}${url.search}${url.hash}`;
  if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`) window.history.replaceState(window.history.state, '', next);
}

/* ---------- Join / Leave ---------- */

export type VaultMoney = {
  signedIn: boolean;
  address: Address | null;
  /** The build is on mainnet and the engine's mainnet switch is off: no deposits or withdrawals. */
  testnetOnly: boolean;
  /**
   * Deposit (isDeposit) or withdraw, signed by the account's wallet. A deposit goes only into one of `listed` (the ranked
   * vaults on screen) and asks for a fresh two-factor code first, as Withdraw does. Throws Hyperliquid's / the guard's refusal.
   */
  /** `held`: what the account holds in the vault now (Leave: under $5 left behind means everything). */
  transfer(vault: Address, isDeposit: boolean, usd: number, listed: readonly Address[], held?: number): Promise<void>;
  login(): void;
  /** Location confirmation before the first Join (same dialog and storage as the engine's set-up). */
  ensureAttested(): Promise<boolean>;
  attestOpen: boolean;
  confirmAttest(): void;
  cancelAttest(): void;
};

function readAttested(user: string | null) {
  if (!user) return false;
  try { return localStorage.getItem(attestKey(user)) === ATTEST_VERSION; } catch { return false; }
}

export function useVaultMoney(): VaultMoney {
  const perps = usePerpsAccount();
  const network = useMemo(() => hlNetwork(), []);
  const address = perps.signedIn && perps.address && isAddress(perps.address) ? (perps.address.toLowerCase() as Address) : null;
  const testnetOnly = !vaultMoneyAllowed(network, ENGINE_MAINNET_ALLOWED);

  // Attestation: browser copy, then the server's record (/api/geo?address=…), as in engine-client.
  const [attested, setAttested] = useState(false);
  useEffect(() => {
    setAttested(readAttested(address));
    if (!address || readAttested(address)) return;
    let alive = true;
    void fetch(`/api/geo?address=${address}&version=${ATTEST_VERSION}`).then((r) => (r.ok ? r.json() : null)).then((data) => {
      if (!alive || !data?.attested) return;
      try { localStorage.setItem(attestKey(address), ATTEST_VERSION); } catch { /* this visit only */ }
      setAttested(true);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [address]);
  const pending = useRef<((ok: boolean) => void) | null>(null);
  const [attestOpen, setAttestOpen] = useState(false);
  const ensureAttested = useCallback(() => {
    if (attested || readAttested(address)) return Promise.resolve(true);
    pending.current?.(false);
    setAttestOpen(true);
    return new Promise<boolean>((resolve) => { pending.current = resolve; });
  }, [attested, address]);
  const finish = (ok: boolean) => { setAttestOpen(false); const resolve = pending.current; pending.current = null; resolve?.(ok); };
  const confirmAttest = useCallback(() => {
    if (address) {
      setAttested(true);
      try { localStorage.setItem(attestKey(address), ATTEST_VERSION); } catch { /* ask again next time */ }
      void fetch('/api/geo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address, version: ATTEST_VERSION }) }).catch(() => undefined);
    }
    finish(true);
  }, [address]);
  const cancelAttest = useCallback(() => finish(false), []);

  const transfer = useCallback(async (vault: Address, isDeposit: boolean, usd: number, listed: readonly Address[], held?: number) => {
    if (!address) throw new Error('Sign in first.');
    const wallet = await perps.walletClient();
    // Join: sendVaultTransfer asks for the fresh two-factor code (requireMfa) after its own checks, before signing.
    await sendVaultTransfer(
      { vault, isDeposit, usd, account: address, listed, held },
      { wallet, network, mainnetAllowed: ENGINE_MAINNET_ALLOWED, requireMfa: () => perps.requireMfaFor('vault.join') },
    );
  }, [address, network, perps]);

  return { signedIn: Boolean(address), address, testnetOnly, transfer, login: perps.login, ensureAttested, attestOpen, confirmAttest, cancelAttest };
}
