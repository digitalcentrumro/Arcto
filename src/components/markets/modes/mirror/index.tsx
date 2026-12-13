import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLiveActivity, useLiveSelect } from '../../../../lib/markets/live-account';
import { trackMode } from '../../../../lib/markets/analytics';
import { hlNetwork } from '../../../../lib/markets/network';
import type { Address, VaultHolding } from '../../../../lib/markets/vaults';
import type { ShellParts, ShellStatus } from '../../ModeShell';
import { GEO_POLL, loadGeo, useLoaded } from '../debut/live';
import { loadHoldings, loadVaultDetail, loadVaultList, vaultFromSearch, writeVaultToUrl, type VaultMoney } from './data';
import MirrorView from './MirrorView';
import { useCopyTab } from './copy';
import type { Side } from './VaultTicket';

export type MirrorModeProps = {
  money: VaultMoney;
  onNavigate?(href: string): void;
  onDeposit?(): void;
  /** Earn / Social (phase 5): the page frames the stage, ticket and tabs itself. Absent: this mode's own page, unchanged. */
  frame?: (parts: ShellParts) => ReactNode;
};

/**
 * Mirror (plan §4.1, P1b vaults): live data wired into MirrorView. Lists and pages come from our cached routes; your
 * holdings and free money from Hyperliquid; Join / Leave through `money.transfer` (testnet only while the engine's
 * mainnet switch is off). Region fails closed for Join; Leave never waits on it.
 */
export default function MirrorMode({ money, onNavigate, onDeposit, frame }: MirrorModeProps) {
  const network = useMemo(() => hlNetwork(), []);
  const address = money.address;
  const list = useLoaded('mirror-list', loadVaultList, 5 * 60_000, { retryMs: 20_000 });
  const geo = useLoaded('geo', loadGeo, 10 * 60_000, GEO_POLL);
  const [refreshTick, setRefreshTick] = useState(0);
  // Free money: the live account feed. Vault equity (userVaultEquities) is not on the feed: read again whenever the feed
  // sees a ledger event (deposit, vault move…) or a fill, and every 5 minutes for the vault's own drift.
  const free = useLiveSelect(address, (live) => live.account?.withdrawable ?? null);
  const freshNext = useRef(false);
  const holdings = useLoaded(address ? `mirror-holdings:${address}:${refreshTick}` : null, () => {
    const fresh = refreshTick > 0 || freshNext.current;
    freshNext.current = false;
    return loadHoldings(address!, fresh);
  }, 5 * 60_000);
  useLiveActivity(address, ['ledger', 'fills'], () => { freshNext.current = true; holdings.reload(); });

  const [selected, setSelected] = useState<Address | null>(() => (typeof window === 'undefined' ? null : vaultFromSearch(window.location.search)));
  const [side, setSide] = useState<Side>('join');
  // No vault in the address: the top-ranked one.
  const fallback = list.data?.vaults[0]?.address ?? null;
  // A vault from the address bar is kept only when it is listed or one you hold; once both are known, any other
  // (e.g. a crafted ?vault= link) is dropped for the top-ranked one. Join only ever goes to a listed vault anyway.
  const listedSelected = Boolean(selected && list.data?.vaults.some((row) => row.address === selected));
  const heldSelected = Boolean(selected && holdings.data?.some((entry) => entry.vault === selected));
  const holdingsKnown = !address || Boolean(holdings.data) || Boolean(holdings.error);
  const stranger = Boolean(selected && list.data && holdingsKnown && !listedSelected && !heldSelected);
  const current = selected && !stranger ? selected : fallback;
  const select = useCallback((vault: Address) => { setSelected(vault); writeVaultToUrl(vault); }, []);
  const copyTab = useCopyTab({
    address: money.signedIn && address ? address.toLowerCase() : null, vault: current ?? null,
    vaultName: list.data?.vaults.find((row) => row.address === current)?.name ?? null,
    listed: Boolean(current && list.data?.vaults.some((row) => row.address === current)),
    vaults: list.data?.vaults,
    onPickVault: (vault) => select(vault as Address),
  });
  useEffect(() => { if (stranger) { setSelected(null); writeVaultToUrl(null); } }, [stranger]);

  const detail = useLoaded(current ? `mirror-vault:${current}` : null, () => loadVaultDetail(current!), 2 * 60_000, { retryMs: 15_000 });

  // Names for holdings outside the ranked list (one cached page read each).
  const [names, setNames] = useState<Record<string, string>>({});
  const holdingList: VaultHolding[] | null = address ? holdings.data : null;
  const unknown = (holdingList ?? []).map((h) => h.vault).filter((vault) => !names[vault] && !list.data?.vaults.some((row) => row.address === vault));
  useEffect(() => {
    if (!unknown.length) return;
    let alive = true;
    void Promise.all(unknown.map((vault) => loadVaultDetail(vault).then((d) => [vault, d.name] as const, () => null))).then((pairs) => {
      if (!alive) return;
      const found = pairs.filter((pair): pair is readonly [Address, string] => Boolean(pair));
      if (found.length) setNames((old) => ({ ...old, ...Object.fromEntries(found) }));
    });
    return () => { alive = false; };
  }, [unknown.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 30_000); return () => window.clearInterval(timer); }, []);

  const status: ShellStatus = list.data ? { kind: 'ready' } : list.error ? { kind: 'error', onRetry: list.reload } : { kind: 'loading' };
  const regionAllowed = geo.data ? geo.data.perpsAllowed === true : geo.error ? false : null;

  const listed = useMemo(() => (list.data?.vaults ?? []).map((row) => row.address), [list.data]);
  const onConfirm = useCallback(async (vault: Address, isDeposit: boolean, usd: number) => {
    // The vault signed is the one on the confirm screen, and it must still be the page's vault.
    if (!current || vault !== current) throw new Error('Unknown vault.');
    // Join: listed vaults only (sendVaultTransfer checks again), before the location step or the two-factor code.
    if (isDeposit && !listed.includes(vault)) throw new Error('Unknown vault.');
    // Location confirmation before the first Join (Leave is never held back).
    if (isDeposit && !(await money.ensureAttested())) throw new Error('Cancelled.');
    trackMode('mirror', isDeposit ? 'mode_order_submit' : 'mode_close', { kind: 'vault', amount: usd });
    try {
      await money.transfer(vault, isDeposit, usd, listed, holdings.data?.find((entry) => entry.vault === vault)?.equityUsd);
      if (isDeposit) trackMode('mirror', 'mode_order_filled', { kind: 'vault' });
    } catch (error) {
      if (isDeposit) trackMode('mirror', 'mode_order_failed', { kind: 'vault' });
      throw error;
    } finally {
      // Fresh reads after every attempt (the money moved, or we need to know it didn't).
      setRefreshTick((n) => n + 1);
    }
  }, [current, listed, money, holdings.data]);

  return (
    <MirrorView
      status={status}
      vaults={list.data?.vaults ?? []}
      selected={current}
      onSelect={select}
      detail={detail.data}
      detailState={detail.data ? 'ready' : detail.error ? 'error' : 'loading'}
      onRetryDetail={detail.reload}
      side={side}
      onSide={setSide}
      signedIn={money.signedIn}
      testnetOnly={money.testnetOnly}
      regionAllowed={regionAllowed}
      free={address ? free : null}
      holdings={holdingList}
      holdingsState={!address ? 'signed-out' : holdings.data ? 'ready' : holdings.error ? 'error' : 'loading'}
      onRetryHoldings={holdings.reload}
      names={names}
      now={now}
      appUrl={network.appUrl}
      onSignIn={money.login}
      onAddMoney={onDeposit}
      onConfirm={onConfirm}
      onNavigate={onNavigate}
      extraTabs={copyTab ? [copyTab] : []}
      frame={frame}
    />
  );
}
