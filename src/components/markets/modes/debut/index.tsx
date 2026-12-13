import { useCallback, useMemo, useState } from 'react';
import { usePerpsAccount } from '../../../perps-account/account-context';
import { builderConfigured, hip3VenueName, marketBuilderFeeTenthsBps, type Market } from '../../../../lib/hyperliquid';
import { HL_TAKER_FEE } from '../../../../lib/perps-app/sizing';
import type { ModePosition, OrderPlan, PlanResult } from '../../../../lib/markets/engine/types';
import { selectDebutMarkets } from '../../../../lib/markets/modes/debut';
import DebutView, { type DebutOpen } from './DebutView';
import { loadDay, loadDebutMarkets, GEO_POLL, loadGeo, modeStatus, useLoaded } from './live';
import { useLiveAccount } from '../../../../lib/markets/live-account';
import type { HlFill } from '../../../../lib/markets/engine/ownership';
import type { Side } from '../../../../lib/markets/engine/types';
import { againstLine, modeShares, type OrderLike } from '../../../../lib/markets/modes/shares';

export type DebutModeProps = {
  /** The F3 engine: turns the plan into Hyperliquid actions (the page never calls an order endpoint itself). */
  onSubmit(plan: OrderPlan): Promise<PlanResult>;
  onNavigate?(href: string): void;
  /** Position ↔ mode table rows for this account (§6.3). */
  positions?: ModePosition[];
};

/** Debut (plan §4.1): live data (read-only, cached) wired into DebutView. */
export default function DebutMode({ onSubmit, onNavigate, positions }: DebutModeProps) {
  const account = usePerpsAccount();
  const address = account.signedIn && account.address && /^0x[0-9a-fA-F]{40}$/.test(account.address) ? account.address : null;

  const markets = useLoaded('debut-markets', loadDebutMarkets, 15_000);
  const geo = useLoaded('geo', loadGeo, 10 * 60_000, GEO_POLL);
  const live = useLiveAccount(address);
  const state = { data: live.account };
  const [coin, setCoin] = useState<string | null>(null);
  const day = useLoaded(coin ? `day:${coin}` : null, () => loadDay(coin!), 5 * 60_000);

  const { companies, tokens } = useMemo(() => selectDebutMarkets(markets.data ?? []), [markets.data]);
  const byName = useMemo(() => new Map((markets.data ?? []).map((m) => [m.name, m] as [string, Market])), [markets.data]);
  // Fee row: Hyperliquid's base taker rate + our builder fee (growth mode included). HIP-3 deployers scale the base
  // rate (fee share, growth mode) and the loaded market data doesn't carry that scale, so the view shows it as "≈".
  const feeRate = useCallback((name: string) => {
    const market = byName.get(name);
    return HL_TAKER_FEE + (market && builderConfigured() ? marketBuilderFeeTenthsBps(market) / 100_000 : 0);
  }, [byName]);

  // Debut's own SHARES (another product may hold the same coin the same way): size, value and result are the share's.
  const open: DebutOpen[] = useMemo(() => (address ? modeShares({ rows: positions, positions: state.data?.positions ?? [], fills: live.fills as unknown as HlFill[], address }, 'debut') : [])
    .map((share) => ({ coin: share.coin, size: share.size, valueUsd: share.valueUsd, pnlUsd: share.pnlUsd, leverage: share.leverage, groupId: share.groupId })), [address, positions, state.data, live.fills]);
  const against = useCallback((coin: string, side: Side) => againstLine([{ coin, side }], state.data?.positions ?? [], live.openOrders as unknown as OrderLike[] | null), [state.data, live.openOrders]);
  const coinLeverage = useCallback((coin: string) => state.data?.positions.find((p) => p.coin === coin && p.size !== 0)?.leverage ?? null, [state.data]);

  // Fails closed (live.ts modeStatus): ready only after the region check said yes.
  const status = modeStatus(markets, geo);

  return (
    <DebutView
      status={status}
      companies={companies}
      tokens={tokens}
      day={day.data ? { [day.data.coin]: day.data.points } : undefined}
      signedIn={Boolean(address)}
      balanceUsd={state.data ? state.data.withdrawable : null}
      onSignIn={account.login}
      open={open}
      against={against}
      coinLeverage={coinLeverage}
      feeRate={feeRate}
      venueName={hip3VenueName}
      onSelect={setCoin}
      onSubmit={onSubmit}
      onNavigate={onNavigate}
    />
  );
}
