import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { usePerpsAccount, type AccountWallet } from './account-context';
import { useLiveAccount, useOnLiveActivity } from '../../lib/markets/live-account';
import { useLiveBalances } from '../../lib/perps-account/live-balances';
import { exposureLegs, spaceFigures, sumFigures, type ExposureLeg, type MoneyFigures } from '../../lib/perps-account/portfolio-money';
import { loadHoldings } from '../markets/modes/mirror/data';

/**
 * The account's money, read once for every Space and shared (owner, 9 Dec 2026: one portfolio, numbers that match on
 * every screen). Each Space's live feed (balances, positions) and its Mirror vaults become MoneyFigures
 * (lib/perps-account/portfolio-money.ts); the header and Positions read them from here, for every Space or one.
 */
export type SpaceMoney = { address: string; name: string; current: boolean; figures: MoneyFigures | null; legs: ExposureLeg[] };
export type PortfolioMoney = {
  /** Every Space has reported. */
  ready: boolean;
  spaces: SpaceMoney[];
  /** Every Space together (null until ready). */
  all: MoneyFigures | null;
  /** Every Space's trades, merged by coin and side, for the Exposure bar. */
  allLegs: ExposureLeg[];
};

const Ctx = createContext<PortfolioMoney | null>(null);
const EMPTY: PortfolioMoney = { ready: false, spaces: [], all: null, allLegs: [] };

type Report = { figures: MoneyFigures; legs: ExposureLeg[] } | null;
const sameReport = (a: Report | undefined, b: Report) => {
  if (a === b) return true;
  if (!a || !b) return false;
  const keys = Object.keys(a.figures) as Array<keyof MoneyFigures>;
  return keys.every((key) => a.figures[key] === b.figures[key]) && a.legs.length === b.legs.length
    && a.legs.every((leg, i) => leg.coin === b.legs[i].coin && leg.side === b.legs[i].side && leg.valueUsd === b.legs[i].valueUsd);
};

/** One Space's live money, reported up (its own feed; no UI). */
function SpaceFeed({ address, onReport }: { address: string; onReport: (address: string, report: Report) => void }) {
  const balances = useLiveBalances(address);
  const live = useLiveAccount(address);
  const [tick, setTick] = useState(0);
  // Vaults are not on the feed: read again when money moves (Mirror join/leave).
  useOnLiveActivity(live, ['ledger'], () => setTick((n) => n + 1));
  const vaults = useQuery({
    queryKey: ['arcto', 'space-vaults', address, tick],
    queryFn: () => loadHoldings(address as `0x${string}`, tick > 0),
    staleTime: 60_000, placeholderData: (previous) => previous,
  });
  const account = live.account;
  const vaultUsd = (vaults.data ?? []).reduce((sum, holding) => sum + (holding.equityUsd > 0.005 ? holding.equityUsd : 0), 0);
  const report: Report = balances && account
    ? { figures: spaceFigures({ balances, account, vaultUsd }), legs: exposureLegs(account.positions) }
    : null;
  // Report only when something changed (the feed ticks often).
  const key = report ? JSON.stringify(report) : 'null';
  useEffect(() => { onReport(address, report); }, [address, key]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

export function PortfolioMoneyProvider({ children }: { children: ReactNode }) {
  const account = usePerpsAccount();
  const [reports, setReports] = useState<Record<string, Report>>({});
  const onReport = useCallback((address: string, report: Report) => {
    setReports((current) => (sameReport(current[address], report) ? current : { ...current, [address]: report }));
  }, []);
  const signedIn = account.signedIn && Boolean(account.address);
  // The session's Space first when the list doesn't have it yet (a fresh sign-in).
  const wallets: AccountWallet[] = !signedIn ? [] : account.wallets.length ? account.wallets
    : [{ address: account.address as `0x${string}`, index: 0, name: account.walletName ?? 'Main', main: true }];
  const current = account.address?.toLowerCase() ?? '';
  const value = useMemo<PortfolioMoney>(() => {
    if (!wallets.length) return EMPTY;
    const spaces = wallets.map((wallet) => {
      const report = reports[wallet.address];
      return { address: wallet.address, name: wallet.name, current: wallet.address.toLowerCase() === current, figures: report?.figures ?? null, legs: report?.legs ?? [] };
    });
    const ready = spaces.every((space) => space.figures != null);
    const merged = new Map<string, ExposureLeg>();
    for (const leg of spaces.flatMap((space) => space.legs)) {
      const key = `${leg.coin}:${leg.side}`;
      merged.set(key, { ...leg, valueUsd: (merged.get(key)?.valueUsd ?? 0) + leg.valueUsd });
    }
    return {
      ready,
      spaces,
      all: ready ? sumFigures(spaces.map((space) => space.figures!)) : null,
      allLegs: [...merged.values()].sort((a, b) => b.valueUsd - a.valueUsd),
    };
  }, [wallets.map((w) => `${w.address}:${w.name}`).join(','), current, reports]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Ctx.Provider value={value}>
      {wallets.map((wallet) => <SpaceFeed key={wallet.address} address={wallet.address} onReport={onReport} />)}
      {children}
    </Ctx.Provider>
  );
}

/** The shared money (every Space and each one). Outside the provider (or signed out): nothing ready. */
export const usePortfolioMoney = () => useContext(Ctx) ?? EMPTY;
