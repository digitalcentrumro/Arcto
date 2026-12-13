import { useCallback, useEffect, useMemo, useState } from 'react';
import { usePerpsAccount } from '../../../perps-account/account-context';
import { builderConfigured, loadCandlesRange, marketBuilderFeeTenthsBps, type Market } from '../../../../lib/hyperliquid';
import { HL_TAKER_FEE } from '../../../../lib/perps-app/sizing';
import type { ModePosition, OrderPlan, PlanResult } from '../../../../lib/markets/engine/types';
import { closeAt, cruiseHoldings, referenceClose, selectCruiseMarkets, wallStreetOpen } from '../../../../lib/markets/modes/cruise';
import { cached, loadDebutMarkets, GEO_POLL, loadGeo, modeStatus, useLoaded } from '../debut/live';
import { useLiveAccount } from '../../../../lib/markets/live-account';
import type { HlFill } from '../../../../lib/markets/engine/ownership';
import { againstLine, type OrderLike } from '../../../../lib/markets/modes/shares';
import CruiseView from './CruiseView';

export type CruiseModeProps = {
  /** The F3 engine: turns the plan into Hyperliquid actions (the page never calls an order endpoint itself). */
  onSubmit(plan: OrderPlan): Promise<PlanResult>;
  onNavigate?(href: string): void;
  /** Position ↔ mode table rows for this account (§6.3). */
  positions?: ModePosition[];
};

const HOUR = 3_600_000;

/** The price here at the reference close (1-hour candles around it), cached for the day. Read-only. */
const loadClose = (coin: string, at: number) =>
  cached(`m2:close:${coin}:${at}`, 6 * HOUR, async () => closeAt(await loadCandlesRange(coin, '1h', at - 3 * HOUR, at + HOUR), at));

/** Cruise (plan §4.1): live data (read-only, cached) wired into CruiseView. */
export default function CruiseMode({ onSubmit, onNavigate, positions }: CruiseModeProps) {
  const account = usePerpsAccount();
  const address = account.signedIn && account.address && /^0x[0-9a-fA-F]{40}$/.test(account.address) ? account.address : null;

  const markets = useLoaded('cruise-markets', loadDebutMarkets, 20_000);
  const geo = useLoaded('geo', loadGeo, 10 * 60_000, GEO_POLL);
  const live = useLiveAccount(address);
  const state = { data: live.account };

  // The clock for "since Friday's close" and Wall Street's hours: once a minute is plenty.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 60_000); return () => window.clearInterval(timer); }, []);
  const reference = useMemo(() => referenceClose(now), [Math.floor(now / HOUR)]); // eslint-disable-line react-hooks/exhaustive-deps

  const list = useMemo(() => selectCruiseMarkets(markets.data ?? []), [markets.data]);
  const byName = useMemo(() => new Map((markets.data ?? []).map((m) => [m.name, m] as [string, Market])), [markets.data]);
  const prices = useMemo(() => new Map((markets.data ?? []).map((m) => [m.name, m.markPx] as [string, number])), [markets.data]);
  // Fee row: Hyperliquid's base taker rate + our builder fee (growth mode included). HIP-3 deployers scale the base
  // rate (fee share, growth mode) and the loaded market data doesn't carry that scale, so the view shows it as "≈".
  const feeRate = useCallback((name: string) => {
    const market = byName.get(name);
    return HL_TAKER_FEE + (market && builderConfigured() ? marketBuilderFeeTenthsBps(market) / 100_000 : 0);
  }, [byName]);

  // Cruise's own SHARES (another product may hold the same coin): from the live fills and the rows.
  const liveShares = useMemo(() => ({ fills: live.fills as unknown as HlFill[], address }), [live.fills, address]);
  const held = useMemo(() => (address && state.data ? cruiseHoldings(state.data.positions, positions, new Map(), new Map(), null, liveShares) : []).map((row) => row.coin), [address, state.data, positions, liveShares]);
  const [closes, setCloses] = useState<Map<string, number>>(new Map());
  useEffect(() => {
    let alive = true;
    void Promise.all(held.map(async (coin) => [coin, await loadClose(coin, reference.at).catch(() => null)] as const)).then((pairs) => {
      if (alive) setCloses(new Map(pairs.filter((pair): pair is readonly [string, number] => pair[1] !== null)));
    });
    return () => { alive = false; };
  }, [held.join(','), reference.at]); // eslint-disable-line react-hooks/exhaustive-deps

  const holdings = address && state.data ? cruiseHoldings(state.data.positions, positions, prices, closes, reference, liveShares) : address ? [] : null;
  // Same direction only: Cruise buys Up; a coin whose trade (or waiting orders) points Down is refused with one line.
  const against = useCallback((coins: readonly string[]) => againstLine(coins.map((coin) => ({ coin, side: 'up' as const })), state.data?.positions ?? [], live.openOrders as unknown as OrderLike[] | null), [state.data, live.openOrders]);

  // Fails closed (live.ts modeStatus): ready only after the region check said yes.
  const status = modeStatus(markets, geo);

  return (
    <CruiseView
      status={status}
      markets={list}
      holdings={holdings}
      reference={reference}
      wallStreetOpen={wallStreetOpen(now)}
      signedIn={Boolean(address)}
      balanceUsd={state.data ? state.data.withdrawable : null}
      onSignIn={account.login}
      against={against}
      feeRate={feeRate}
      onSubmit={onSubmit}
      onNavigate={onNavigate}
    />
  );
}
