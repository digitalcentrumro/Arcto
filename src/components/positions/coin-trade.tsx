import { createContext, isValidElement, memo, useCallback, useContext, useId, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownRight, ArrowRight, ArrowUpRight, ChevronDown, Clock, Crosshair, Plus, SplitSquareHorizontal } from 'lucide-react';
import { bankHalf as halfOf } from '../../lib/perps-app/sizing';
import { toast } from '../ToastProvider';
import { CoinIcon } from '../PerpsMarketPicker';
import { Button, GlassIcon, Icon, IconButton, NumberField, Sheet, type GlassIconSize } from '../ui';
import { productLook } from './product-icons';
import { ShareButton } from '../share';
import { announceTrade } from '../markets/modes/debut/live';
import {
  cancelOrders, closedInFull, closePosition, closeShare, coinLabel, filledSizeOf, loadMarkets, setShareTpsl, shareSizeText, updateIsolatedMargin, type Market,
} from '../../lib/hyperliquid';
import { ENGINE_MAINNET_ALLOWED, fetchModePositions, postPositions } from '../../lib/markets/engine-client';
import { makeCloid } from '../../lib/markets/engine/tags';
import type { ModePosition } from '../../lib/markets/engine/types';
import { liveSharesOf, resyncLive, useLiveAccount, useOnLiveActivity } from '../../lib/markets/live-account';
import { attachShareInputs } from '../../lib/markets/live-account-state';
import { friendlyError } from '../../lib/markets/modes/rivals';
import { hlNetwork } from '../../lib/markets/network';
import {
  buildCenter, groupNamesFrom, liqTone, ownerName, PLAIN_OWNERS, shareTitle, tpslProblem, type CenterCoin, type CenterLeg, type CenterShare, type CenterWaiting, type Owner,
} from '../../lib/markets/positions-center';
import { readStoredBlendTrades } from '../markets/modes/blend/logic';
import { useRecords as usePackRecords } from '../perps-app/buckets/use-buckets';
import { modeById, type ModeId } from '../../lib/markets/registry';
import { BUCKETS } from '../../lib/perps-app/buckets';
import { bucketHue } from '../../lib/perps-app/bucket-hues';
import BucketIcon from '../perps-app/buckets/BucketIcon';
import '../../styles/positions-center.css';
import { formatNumber } from '../../lib/intl-cache';

/**
 * One coin's trade, its shares and its waiting orders, with their actions (phase 1 shares). Shared by the Positions page
 * (components/positions/PositionsCenter.tsx: every coin) and the Trade screen (components/trade/TradePage.tsx: "Your
 * BTC trade", one coin). Moved here unchanged from PositionsCenter.tsx (phase 2): one copy of the order code.
 *
 * Data: the live account feed (lib/markets/live-account.ts, the foundation rule): shares from its fills (liveSharesOf),
 * the server's rows only for trades older than the feed's fills. Actions (lib/hyperliquid.ts, the browser trading key):
 * a share closes with a reduce-only order of its size tagged with its product + group (closeShare); "Close BTC" with one
 * reduce-only order of the whole trade (or share by share when Harvest holds part of it: Harvest stops in its page). The
 * engine's testnet-first guard (ENGINE_MAINNET_ALLOWED) applies to every engine product's share, as on its own page.
 */

const positionsKey = (address: string | null, network: string) => ['arcto', 'mode-positions', network, address] as const;
const EMPTY_ROWS: ModePosition[] = [];

/* ---------- Formatting ---------- */

export const money = (value: number) => `$${formatNumber(Math.abs(value), 'en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const signedMoney = (value: number) => `${value > 0.004 ? '+' : value < -0.004 ? '−' : ''}${money(value)}`;
export const tone = (value: number) => (value > 0.004 ? 'is-up' : value < -0.004 ? 'is-down' : '');
export function price(value: number) {
  if (!Number.isFinite(value) || value <= 0) return '–';
  const digits = value >= 1000 ? 1 : value >= 10 ? 2 : value >= 1 ? 3 : Math.min(8, 2 - Math.floor(Math.log10(value)) + 2);
  return formatNumber(value, 'en-US', { minimumFractionDigits: 0, maximumFractionDigits: digits });
}
const pct = (fraction: number) => `${(fraction * 100).toFixed(fraction < 0.1 ? 1 : 0)}%`;
const parseNum = (text: string) => {
  const value = Number(text.replace(/[,\s$]/g, ''));
  return text.trim() && Number.isFinite(value) ? value : null;
};
/** A share's put-in, with the leverage it acts like when that is its own: "$25.00 in · 1×". */
export const shareInLine = (share: Pick<CenterShare, 'putInUsd' | 'leverage'>) =>
  `${money(share.putInUsd)} in${share.leverage ? ` · ${Number(share.leverage.toFixed(1))}×` : ''}`;
export const lineOf = (cause: unknown) => friendlyError(cause instanceof Error ? cause.message : String(cause));

/* ---------- Markets for plain orders (fresh prices: closes are priced from the mark) ---------- */

const dexOfCoin = (coin: string) => (/^[a-z0-9]+:/i.test(coin) ? coin.split(':')[0] : '');
async function marketFor(coin: string): Promise<Market> {
  const market = (await loadMarkets(dexOfCoin(coin))).find((m) => m.name === coin);
  if (!market) throw new Error('Market not found.');
  return market;
}

/* ---------- Data: every coin the account holds or waits on ---------- */

/**
 * The live feed, the server's rows (only for trades older than the feed's fills), the shares and the center. Basket
 * shares carry their own names from this browser's records (a pack's record, a blend's saved name; an A vs B pair from
 * its coins): "Basket · Majors", "Own basket · My AI mix", "A vs B · BTC vs ETH".
 */
export function useCenter(address: `0x${string}` | null, options: { serverRows?: boolean } = {}) {
  const queryClient = useQueryClient();
  const network = useMemo(() => hlNetwork(), []);
  const live = useLiveAccount(address);
  // Phase 6a: the server's rows are the SESSION wallet's only; another wallet of the account reads its feed alone.
  const serverRows = options.serverRows !== false;
  const rowsQuery = useQuery({
    queryKey: positionsKey(address, network.name), queryFn: () => fetchModePositions(network.name),
    enabled: Boolean(address) && serverRows, staleTime: 10_000, refetchInterval: 30_000,
  });
  // Rows follow the feed's activity too (a trade made on another page or by Autopilot shows its product at once).
  useOnLiveActivity(live, ['fills', 'positions'], () => { if (serverRows) void rowsQuery.refetch(); });
  const rows = (address && serverRows && rowsQuery.data) || EMPTY_ROWS;
  // Shares from the feed's fills; the server's rows decide trades whose opening fill is older than the feed's fills.
  // Each share's own money (what was put in, the leverage it acts like) comes from its row.
  const shares = useMemo(() => attachShareInputs(liveSharesOf(address, live, rows), rows), [address, live, rows]);
  const packRecords = usePackRecords(address);
  // Blend names are written when a blend opens: read again whenever the shares change (a new blend shows its name).
  const names = useMemo(() => groupNamesFrom({ packs: packRecords, blend: address ? readStoredBlendTrades({ address, network: network.name }) : [] }), [packRecords, address, network.name, shares]);
  const center = useMemo(() => buildCenter({ address, positions: live.account?.positions, shares, orders: live.openOrders, names }), [address, live.account, live.openOrders, shares, names]);
  const setRows = useCallback((next: ModePosition[]) => queryClient.setQueryData(positionsKey(address, network.name), next), [address, network.name, queryClient]);
  return { live, shares, center, setRows };
}

/* ---------- Actions ---------- */

export type Busy = string | null;
export type Answer = { ok: boolean; text: string };

/**
 * `address`: the wallet whose trades these act on; every order is signed by THAT wallet's trading key (lib/hyperliquid.ts
 * functions take `user`). `serverSync` false (phase 6a, another wallet than the session's): no server rows to re-read.
 */
export function usePositionActions(address: `0x${string}` | null, setRows: (rows: ModePosition[]) => void, options: { serverSync?: boolean } = {}) {
  const serverSync = options.serverSync !== false;
  const network = useMemo(() => hlNetwork(), []);
  const addressRef = useRef(address);
  addressRef.current = address;
  const setRowsRef = useRef(setRows);
  setRowsRef.current = setRows;

  const refresh = useCallback(async () => {
    const user = addressRef.current;
    if (!user) return;
    if (serverSync) {
      const synced = await postPositions<{ positions?: ModePosition[] }>(network.name, { action: 'sync' }).catch(() => null);
      if (synced?.positions) setRowsRef.current(synced.positions);
    }
    await resyncLive(user);
    announceTrade();
  }, [network.name, serverSync]);

  const user = () => {
    const value = addressRef.current;
    if (!value) throw new Error('Sign in first.');
    return value;
  };
  /** The engine's testnet-first guard for its products' shares (Calls, Packs and elsewhere trade on their own path). */
  const guard = (owners: readonly Owner[]) => {
    if (network.isTestnet || ENGINE_MAINNET_ALLOWED) return;
    const engine = owners.find((owner) => !PLAIN_OWNERS.has(owner));
    if (engine) throw new Error(`${ownerName(engine)} works on testnet only for now.`);
  };
  const cloidOf = (share: CenterShare, leg: number) => (share.owner !== 'other' && share.groupId
    ? makeCloid({ mode: share.owner as ModeId, groupId: share.groupId, leg, address: user() }) : undefined);

  /** Closes one share: reduce-only of its size, tagged with its product + group; closed in full, its target/stop goes too. */
  const closeOne = useCallback(async (share: CenterShare, market?: Market): Promise<Answer> => {
    if (!share.closable) return { ok: false, text: share.stopInPage ? `Stop it in ${ownerName(share.owner)}` : `Close ${coinLabel(share.coin)} instead` };
    guard([share.owner]);
    const m = market ?? await marketFor(share.coin);
    // A share under half a size step rounds to nothing: nothing to send, it counts as closed (never "Too small to close").
    const sent = Number(shareSizeText(share.size, m.szDecimals));
    const filled = sent > 0 ? filledSizeOf(await closeShare(user(), m, share, cloidOf(share, 0))) : 0;
    // Compared with what could be sent: a remainder under one size step is closed.
    if (!closedInFull(share.size, filled, m.szDecimals)) return { ok: false, text: `${coinLabel(share.coin)} · partly closed` };
    await cancelOrders(user(), m, [...share.triggers.tp, ...share.triggers.sl].map((order) => order.oid)).catch(() => undefined);
    return { ok: true, text: 'Closed' };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [network]);

  /** "Close BTC": the whole trade in one reduce-only order (then our triggers on the coin go), or share by share when
   *  Harvest holds part of it (Harvest stays). */
  const closeCoin = useCallback(async (coin: CenterCoin): Promise<Answer> => {
    const trade = coin.trade;
    if (!trade) return { ok: true, text: 'Nothing open' };
    guard(coin.close.shares.map((share) => share.owner));
    const market = await marketFor(coin.coin);
    const keptLine = coin.close.kept.length ? ` · ${coin.close.kept.map(ownerName).join(', ')} stays` : '';
    if (coin.close.whole) {
      const filled = filledSizeOf(await closePosition(user(), market, { size: trade.size }));
      // An IOC may fill in part: the targets/stops keep protecting what is left (the trigger sweep resizes them).
      if (!closedInFull(trade.size, filled, market.szDecimals)) return { ok: false, text: `${coinLabel(coin.coin)} · partly closed` };
      // Nothing holds the coin now: our reduce-only triggers on it would act on a later trade.
      await cancelOrders(user(), market, coin.triggerOids).catch(() => undefined);
      return { ok: true, text: `Closed ${coinLabel(coin.coin)}` };
    }
    let firstProblem: string | null = null;
    for (const share of coin.close.shares) {
      try {
        const answer = await closeOne(share, market);
        if (!answer.ok) firstProblem ??= answer.text;
      } catch (cause) { firstProblem ??= `${ownerName(share.owner)} · ${lineOf(cause)}`; }
    }
    return firstProblem ? { ok: false, text: firstProblem } : { ok: true, text: `Closed ${coinLabel(coin.coin)}${keptLine}` };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [closeOne, network]);

  /** Cancels exactly the orders listed (by oid), never a product's whole group: a group cancel would also take away the
   *  target/stop protecting a share that is already open (review, 5 Dec). */
  const cancelWaiting = useCallback(async (entry: CenterWaiting): Promise<Answer> => {
    const byCoin = new Map<string, number[]>();
    for (const order of entry.orders) byCoin.set(order.coin, [...(byCoin.get(order.coin) ?? []), order.oid]);
    const failed: string[] = [];
    for (const [coin, oids] of byCoin) {
      try { await cancelOrders(user(), await marketFor(coin), oids); }
      catch (cause) { failed.push(lineOf(cause)); }
    }
    return failed.length ? { ok: false, text: failed[0] } : { ok: true, text: 'Cancelled' };
  }, []);

  /** A share's target / stop: reduce-only triggers sized to the share, tagged with its group (untagged elsewhere). */
  const setTpsl = useCallback(async (share: CenterShare, tp: number | null, sl: number | null) => {
    if (!share.tpsl) throw new Error(`Set it in ${ownerName(share.owner)}`);
    guard([share.owner]);
    await setShareTpsl(user(), await marketFor(share.coin), share, { tpPx: tp, slPx: sl }, share.triggers, (kind) => cloidOf(share, kind === 'tp' ? 1 : 2));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [network]);

  const addMargin = useCallback(async (leg: CenterLeg, usd: number) => {
    await updateIsolatedMargin(user(), await marketFor(leg.coin), leg.side === 'up', usd);
  }, []);

  /**
   * "Halve": half of the trade off at the market price (owner, 7 Dec 2026: quick actions on every position row, as on the
   * trade cards). Each closable share gives up half of itself (reduce-only, tagged with its product + group) and its
   * target / stop is resized to what is left; shares that only close in their own page (Harvest) stay whole. A coin with
   * no tracked shares closes half the position in one reduce-only order.
   */
  const halveCoin = useCallback(async (coin: CenterCoin): Promise<Answer> => {
    const trade = coin.trade;
    if (!trade) return { ok: true, text: 'Nothing open' };
    const shares = coin.close.shares.filter((share) => share.closable);
    guard(shares.map((share) => share.owner));
    const market = await marketFor(coin.coin);
    if (!shares.length) {
      if (!coin.close.whole) return { ok: false, text: `Halve it in ${coin.close.kept.map(ownerName).join(', ')}` };
      const half = trade.size / 2;
      if (!(Number(shareSizeText(half, market.szDecimals)) > 0)) return { ok: false, text: 'Too small to halve' };
      const filled = filledSizeOf(await closePosition(user(), market, { size: half }));
      return filled > 0 ? { ok: true, text: `Halved ${coinLabel(coin.coin)}` } : { ok: false, text: 'Not filled. Try again.' };
    }
    let done = 0;
    let firstProblem: string | null = null;
    for (const share of shares) {
      try {
        const half = { ...share, size: share.size / 2 };
        if (!(Number(shareSizeText(half.size, market.szDecimals)) > 0)) continue;
        const filled = filledSizeOf(await closeShare(user(), market, half, cloidOf(share, 0)));
        if (!(filled > 0)) { firstProblem ??= 'Not filled. Try again.'; continue; }
        done += 1;
        const tp = share.triggers.tp[0]?.px ?? null;
        const sl = share.triggers.sl[0]?.px ?? null;
        if (share.tpsl && (tp != null || sl != null)) {
          const left = { ...share, size: share.size - Math.sign(share.size) * filled };
          await setShareTpsl(user(), market, left, { tpPx: tp, slPx: sl }, share.triggers, (kind) => cloidOf(share, kind === 'tp' ? 1 : 2))
            .catch((cause) => { firstProblem ??= `Target & stop not updated · ${lineOf(cause)}`; });
        }
      } catch (cause) { firstProblem ??= `${ownerName(share.owner)} · ${lineOf(cause)}`; }
    }
    if (!done) return { ok: false, text: firstProblem ?? 'Too small to halve' };
    return firstProblem ? { ok: false, text: firstProblem } : { ok: true, text: `Halved ${coinLabel(coin.coin)}` };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [network]);

  return { refresh, closeOne, closeCoin, halveCoin, cancelWaiting, setTpsl, addMargin };
}

export type PositionActions = ReturnType<typeof usePositionActions>;

/** One action at a time; one toast line; true when it all went. The rows' re-read runs after, in the background. */
export function useActionRunner(actions: Pick<PositionActions, 'refresh'>) {
  const [busy, setBusy] = useState<Busy>(null);
  const flight = useRef(false);
  const run = useCallback(async (key: string, work: () => Promise<Answer | void>, done = 'Done'): Promise<boolean> => {
    if (flight.current) return false;
    flight.current = true;
    setBusy(key);
    let ok = false;
    try {
      const answer = await work();
      const line = answer ?? { ok: true, text: done };
      ok = line.ok;
      toast(line.text, line.ok ? 'success' : 'error');
    } catch (cause) {
      toast(lineOf(cause), 'error');
    } finally {
      // The live feed shows the change by itself; the rows' re-read runs in the background (never holds the buttons).
      void actions.refresh().catch(() => undefined);
      flight.current = false;
      setBusy(null);
    }
    return ok;
  }, [actions]);
  return { busy, run };
}

/* ---------- One coin: the trade, its shares, its waiting orders ---------- */

/** "Up 10×" / "Down 3×" in a soft pill (colour + arrow + word). */
function SidePill({ side, leverage }: { side: 'up' | 'down'; leverage: number }) {
  const up = side === 'up';
  return (
    <em className={`pos-side ${up ? 'is-up' : 'is-down'}`}>
      <Icon icon={up ? ArrowUpRight : ArrowDownRight} size="xs" />
      {up ? 'Up' : 'Down'}{leverage ? <span className="num">{Math.round(leverage)}×</span> : null}
    </em>
  );
}

/** The result's arrow (never the colour alone). */
function Trend({ value }: { value: number }) {
  if (Math.abs(value) <= 0.004) return null;
  return <Icon icon={value > 0 ? ArrowUpRight : ArrowDownRight} size="sm" className="pos-trend" />;
}

/** How far the price can move against the trade before liquidation: a slim meter (full = 50% or more of room) and the
 *  distance in words. Calm / watch / danger tint it; the number always says it. */
function LiqCell({ distance, px, tone: level }: { distance: number | null; px: number | null; tone: ReturnType<typeof liqTone> }) {
  const fill = distance == null ? 0 : Math.max(0.04, Math.min(1, distance / 0.5));
  return (
    <span className={`pos-cell pos-liq is-${level}`} title={px ? `Liquidation at ${price(px)}` : 'No liquidation price'}>
      {distance == null ? <span className="pos-main pos-dim">None</span> : (
        <>
          <span className="pos-meter" aria-hidden="true"><i style={{ transform: `scaleX(${fill})` }} /></span>
          <small className="num">{pct(distance)} away{px ? <span className="pos-liq-px"> · {price(px)}</span> : null}</small>
        </>
      )}
    </span>
  );
}

const coinSize = (size: number) => formatNumber(Math.abs(size), 'en-US', { maximumSignificantDigits: 6 });

/**
 * The column labels of the coin rows (Positions and the Trade screen's dock): one quiet line, hairline under it, the same
 * grid as `.pos-row` (six columns: the Trade dock sets its own widths for the same six), so the rows read as a table.
 */
export function PositionsHeadRow() {
  return (
    <div className="pos-row is-head" aria-hidden="true">
      <span>Coin</span>
      <span>Size</span>
      <span>Price · entry</span>
      <span>Result</span>
      <span>Liquidation</span>
      <span className="pos-head-end">Actions</span>
    </div>
  );
}

/** The column labels over a Space's position lines (layout 'line'): the same grid as `.pos-line-main`. */
export function PositionLinesHead() {
  return (
    <div className="pos-line-head" aria-hidden="true">
      <span className="is-coin">Position</span>
      <span>Size</span>
      <span className="is-entry">Entry</span>
      <span className="is-price">Price</span>
      <span>Result</span>
      <span className="is-margin">Margin</span>
      <span className="is-liq">Liquidation</span>
      <span />
    </div>
  );
}

/** A CoinBlock wired to the actions and the runner (the same handlers on Positions and on the Trade screen). */
type WiredLatest = { actions: PositionActions; run: ReturnType<typeof useActionRunner>['run']; onOpenPage: (owner: Owner) => void };

/** The free money of the Space a line belongs to: only the add-margin sheet reads it, so a P/L update (which moves it
 *  every few seconds) redraws that sheet, not every line (owner, 9 Dec 2026, performance audit). */
export const FreeMoney = createContext<number | null>(null);

export function WiredCoinBlock({ coin, actions, busy, run, free, onOpenPage, guards, wallet, layout, defaultOpen }: {
  coin: CenterCoin;
  actions: PositionActions;
  busy: Busy;
  run: ReturnType<typeof useActionRunner>['run'];
  free: number | null;
  onOpenPage: (owner: Owner) => void;
  /** Phase 4: the coin's switches (Lifeline, Alert; positions/guards.tsx), under the trade row. Absent: none. */
  guards?: ReactNode;
  /** Phase 6a: the Space's name beside the coin (accounts with several Spaces). */
  wallet?: string | null;
  /** 'row' = a table row (the Trade screen's dock); 'card' = a position card; 'line' = one slim line that opens (Positions). */
  layout?: CoinLayout;
  /** 'line': start opened. */
  defaultOpen?: boolean;
}) {
  // The handlers are read when used, so the line below can skip redrawing while its own numbers are unchanged.
  const latest = useRef<WiredLatest>({ actions, run, onOpenPage });
  latest.current = { actions, run, onOpenPage };
  return (
    <FreeMoney.Provider value={free}>
      <CoinLine coin={coin} busy={busy} guards={guards} wallet={wallet} layout={layout} defaultOpen={defaultOpen} latest={latest} />
    </FreeMoney.Provider>
  );
}

type CoinLineProps = { coin: CenterCoin; busy: Busy; guards?: ReactNode; wallet?: string | null; layout?: CoinLayout; defaultOpen?: boolean; latest: MutableRefObject<WiredLatest> };

/** The same element with the same props (the guards row is a new element every render). */
const sameElement = (a: ReactNode, b: ReactNode) => a === b || (isValidElement(a) && isValidElement(b) && a.type === b.type && a.key === b.key
  && Object.keys(a.props as object).length === Object.keys(b.props as object).length
  && Object.entries(a.props as Record<string, unknown>).every(([key, value]) => Object.is(value, (b.props as Record<string, unknown>)[key])));
const coinText = new WeakMap<CenterCoin, string>();
const textOf = (coin: CenterCoin) => { let text = coinText.get(coin); if (text == null) { text = JSON.stringify(coin); coinText.set(coin, text); } return text; };

/** One position line, redrawn only when what it shows changes (a new feed snapshot with the same numbers draws nothing). */
const CoinLine = memo(function CoinLine({ coin, busy, guards, wallet, layout, defaultOpen, latest }: CoinLineProps) {
  const onOpenPage = useCallback((owner: Owner) => latest.current.onOpenPage(owner), [latest]);
  return (
    <CoinBlock coin={coin} busy={busy} onOpenPage={onOpenPage} guards={guards} wallet={wallet} layout={layout} defaultOpen={defaultOpen}
      onCloseCoin={() => void latest.current.run(`close:${coin.coin}`, () => latest.current.actions.closeCoin(coin))}
      onHalveCoin={() => latest.current.run(`half:${coin.coin}`, () => latest.current.actions.halveCoin(coin))}
      onCloseShare={(share) => void latest.current.run(`share:${share.key}`, () => latest.current.actions.closeOne(share))}
      onTpsl={(share, tp, sl) => latest.current.run(`tpsl:${share.key}`, async () => { await latest.current.actions.setTpsl(share, tp, sl); }, tp == null && sl == null ? 'Target and stop removed' : 'Saved')}
      onMargin={(leg, usd) => latest.current.run(`margin:${leg.coin}`, async () => { await latest.current.actions.addMargin(leg, usd); }, `Added ${money(usd)}`)}
      onCancel={(entry) => void latest.current.run(`cancel:${entry.key}`, () => latest.current.actions.cancelWaiting(entry))} />
  );
}, (a, b) => a.busy === b.busy && a.wallet === b.wallet && a.layout === b.layout && a.defaultOpen === b.defaultOpen && a.latest === b.latest
  && sameElement(a.guards, b.guards) && (a.coin === b.coin || textOf(a.coin) === textOf(b.coin)));

export type CoinLayout = 'row' | 'card' | 'line';

/** The product a share belongs to, as a soft GlassIcon in its place's hue (v3 round 3); a basket shows its own theme icon
 *  (BucketIcon) on the same glass in the theme's colour; "Opened elsewhere" a neutral one. */
export function ProductTile({ share, size = 'sm' }: { share: Pick<CenterShare, 'owner' | 'groupName'>; size?: GlassIconSize }) {
  const bucket = share.owner === 'packs' && share.groupName ? BUCKETS.find((b) => b.name === share.groupName) : null;
  if (bucket) {
    const px = size === 'md' ? 40 : size === 'xs' ? 22 : 28;
    return (
      <span className={`ui-gicon is-soft is-${size} pos-bucket`} style={{ ['--gi' as string]: bucketHue(bucket.icon), ['--gi-size' as string]: `${px}px` }} aria-hidden="true">
        <BucketIcon icon={bucket.icon} size={Math.round(px * 0.56)} />
      </span>
    );
  }
  const look = productLook(share.owner);
  return <GlassIcon icon={look.icon} hue={look.hue} size={size} variant="soft" />;
}

export function CoinBlock({ coin, busy, free, onOpenPage, onCloseCoin, onHalveCoin, onCloseShare, onTpsl, onMargin, onCancel, guards, wallet, layout = 'row', defaultOpen = false }: {
  coin: CenterCoin;
  busy: Busy;
  /** Free money for the add-margin sheet; absent: FreeMoney (the Space's, from WiredCoinBlock). */
  free?: number | null;
  onOpenPage: (owner: Owner) => void;
  onCloseCoin: () => void;
  /** Half of the trade off (after a confirm). Absent: no Halve button. */
  onHalveCoin?: () => Promise<boolean>;
  onCloseShare: (share: CenterShare) => void;
  onTpsl: (share: CenterShare, tp: number | null, sl: number | null) => Promise<boolean>;
  onMargin: (leg: CenterLeg, usd: number) => Promise<boolean>;
  onCancel: (entry: CenterWaiting) => void;
  /** Phase 4: the coin's switches, drawn under the trade row. */
  guards?: ReactNode;
  /** Phase 6a: the Space's name, beside the coin. */
  wallet?: string | null;
  layout?: CoinLayout;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const detailId = useId();
  const [editing, setEditing] = useState<null | { kind: 'tpsl'; key: string } | { kind: 'margin' } | { kind: 'half' }>(null);
  // A sheet is built the first time it opens and kept for its closing animation; never-opened sheets cost nothing on each
  // live update (owner, 9 Dec 2026, performance audit: 14 lines carried 42 closed sheets).
  const [opened, setOpened] = useState<{ tpsl?: true; margin?: true; half?: true }>({});
  if (editing && !opened[editing.kind]) setOpened((was) => ({ ...was, [editing.kind]: true }));
  const trade = coin.trade;
  const label = coinLabel(coin.coin);
  const closing = busy === `close:${coin.coin}` || busy === 'all';
  const canClose = Boolean(trade && (coin.close.whole || coin.close.shares.length));
  const liq = trade ? liqTone(trade.liqDistance) : 'none';
  const editingShare = trade && editing?.kind === 'tpsl' ? coin.shares.find((share) => share.key === editing.key) ?? null : null;
  const card = layout === 'card';
  // Quick actions on the position itself (owner, 7 Dec 2026): Halve, Target/stop (when one share can take it; several
  // shares keep theirs on their own lines), Add margin (isolated), Close.
  const half = trade ? halfOf(trade.size, trade.markPx) : { usd: 0, ok: false };
  const canHalve = Boolean(onHalveCoin && trade && (coin.close.whole || coin.close.shares.some((share) => share.closable)));
  const tpslShares = coin.shares.filter((share) => share.tpsl);
  const soleTpsl = tpslShares.length === 1 ? tpslShares[0] : null;
  const halving = busy === `half:${coin.coin}`;
  const quick = trade ? (
    <>
      {canHalve && (
        <Button variant="secondary" size="sm" icon={SplitSquareHorizontal} aria-haspopup="dialog" disabled={(Boolean(busy) && !halving) || !half.ok}
          title={half.ok ? undefined : 'Too small to halve'} loading={halving} onClick={() => setEditing({ kind: 'half' })}>
          {trade.pnlUsd >= 0 ? 'Bank half' : 'Halve'}
        </Button>
      )}
      {soleTpsl && (
        <Button variant="secondary" size="sm" icon={Crosshair} aria-haspopup="dialog" onClick={() => setEditing({ kind: 'tpsl', key: soleTpsl.key })}>Target/stop</Button>
      )}
    </>
  ) : null;

  const tradeActions = trade ? (
    <span className="pos-actions">
      <ShareButton kind="trade" coin={coin.coin} side={trade.side} pct={trade.roe} usd={trade.pnlUsd} leverage={trade.leverage || null} label={`Share ${label}`} />
      {quick}
      {trade.isolated && (
        <Button variant="quiet" size="sm" icon={Plus} aria-haspopup="dialog" onClick={() => setEditing({ kind: 'margin' })}>Margin</Button>
      )}
      {canClose && (
        <Button variant={card ? 'secondary' : 'danger'} size="sm" className="pos-close" disabled={Boolean(busy) && !closing} loading={closing} onClick={onCloseCoin}>
          {closing ? 'Closing…' : `Close ${label}`}
        </Button>
      )}
    </span>
  ) : null;

  const shareName = (share: CenterShare) => {
    const product = share.owner !== 'other' ? modeById(share.owner) : null;
    return product ? (
      <button type="button" className="pos-product is-link" title={`Open ${product.name}`} onClick={() => onOpenPage(share.owner)}>{shareTitle(share)}</button>
    ) : <span className="pos-product">{ownerName(share.owner)}</span>;
  };
  const chips = (share: CenterShare) => (
    <>
      {share.tp && <span className="pos-chip is-up" title={`Target ${price(share.tp.px)}`}><Icon icon={ArrowUpRight} size="xs" label="Target" /><span className="num">{price(share.tp.px)}</span></span>}
      {share.sl && <span className="pos-chip is-down" title={`Stop ${price(share.sl.px)}`}><Icon icon={ArrowDownRight} size="xs" label="Stop" /><span className="num">{price(share.sl.px)}</span></span>}
    </>
  );
  const shareActions = (share: CenterShare) => {
    const product = share.owner !== 'other' ? modeById(share.owner) : null;
    const sharing = busy === `share:${share.key}`;
    return (
      <span className="pos-actions">
        {coin.shares.length > 1 && trade && (
          <ShareButton kind="trade" coin={share.coin} side={trade.side} usd={share.pnlUsd} label={`Share ${product ? shareTitle(share) : label}`}
            pct={share.putInUsd > 0 ? (share.pnlUsd / share.putInUsd) * 100 : null} leverage={share.leverage ?? (trade.leverage || null)} />
        )}
        {share.tpsl && (
          <Button variant="quiet" size="sm" icon={Crosshair} aria-haspopup="dialog" onClick={() => setEditing({ kind: 'tpsl', key: share.key })}>Target/stop</Button>
        )}
        {share.stopInPage && (
          <Button variant="quiet" size="sm" iconEnd={ArrowRight} onClick={() => onOpenPage(share.owner)}>Stop in {ownerName(share.owner)}</Button>
        )}
        {share.closable && coin.shares.length > 1 && (
          <Button variant="danger" size="sm" disabled={Boolean(busy) && !sharing} loading={sharing} onClick={() => onCloseShare(share)}>
            {sharing ? 'Closing…' : 'Close'}
          </Button>
        )}
      </span>
    );
  };

  const sheets = trade ? (
    <>
      {opened.margin && <MarginSheet open={editing?.kind === 'margin'} coin={label} leg={trade} free={free} busy={busy === `margin:${coin.coin}`}
        onSave={async (usd) => { if (await onMargin(trade, usd)) setEditing(null); }} onClose={() => setEditing(null)} />}
      {onHalveCoin && opened.half && (
        <HalveSheet open={editing?.kind === 'half'} coin={label} leg={trade} busy={halving}
          onConfirm={async () => { if (await onHalveCoin()) setEditing(null); }} onClose={() => setEditing(null)} />
      )}
      {opened.tpsl && <TpslSheet open={Boolean(editingShare)} share={editingShare} coin={label} trade={trade} busy={Boolean(editingShare) && busy === `tpsl:${editingShare?.key}`}
        onSave={async (tp, sl) => { if (editingShare && await onTpsl(editingShare, tp, sl)) setEditing(null); }} onClose={() => setEditing(null)} />}
    </>
  ) : null;

  const sharesList = trade && coin.shares.length > 0 ? (
    <div className="pos-card-shares">
      <span className="pos-card-label">{coin.shares.length === 1 ? 'From' : `From ${coin.shares.length} products`}</span>
      {coin.shares.map((share) => (
        <div key={share.key} className="pos-share">
          <ProductTile share={share} size="md" />
          <span className="pos-share-text">
            {shareName(share)}
            <small className="num">{money(share.valueUsd)} · from {price(share.entryPx)}{share.putInUsd > 0 ? ` · ${shareInLine(share)}` : ''}</small>
          </span>
          <span className={`pos-share-result num ${tone(share.pnlUsd)}`}><Trend value={share.pnlUsd} />{signedMoney(share.pnlUsd)}</span>
          {(share.tp || share.sl || share.tpsl || share.stopInPage || (share.closable && coin.shares.length > 1)) && (
            <span className="pos-share-foot">
              <span className="pos-tpsl">{chips(share)}</span>
              {shareActions(share)}
            </span>
          )}
        </div>
      ))}
    </div>
  ) : null;
  const waitingList = coin.waiting.length > 0 ? (
    <div className="pos-card-shares is-waiting">
      <span className="pos-card-label">Waiting orders</span>
      {coin.waiting.map((entry) => <WaitingRow key={entry.key} entry={entry} busy={busy} onCancel={() => onCancel(entry)} layout="card" />)}
    </div>
  ) : null;

  /*
   * 'line' (Positions, owner 7 Dec 2026: "a more minimalist version per each Space", then "so much empty space … build
   * something properly"): one full-width table row per coin inside its Space's panel. Every figure that matters is on
   * the row (size, entry, price now, result, margin, room to liquidation) with Close at its end; opening the row adds
   * only the extras, side by side: the protection switches and Share / Margin on the left, the products it came from
   * (with target / stop) and waiting orders on the right.
   */
  if (layout === 'line') {
    const owners = [...new Map(coin.shares.map((share) => [`${share.owner}:${share.groupName ?? ''}`, share])).values()];
    const moved = trade && trade.entryPx > 0 ? (trade.markPx - trade.entryPx) / trade.entryPx : 0;
    const extras = trade ? (
      <span className="pos-actions">
        <ShareButton kind="trade" coin={coin.coin} side={trade.side} pct={trade.roe} usd={trade.pnlUsd} leverage={trade.leverage || null} label={`Share ${label}`} />
        {quick}
        {trade.isolated && <Button variant="secondary" size="sm" icon={Plus} aria-haspopup="dialog" onClick={() => setEditing({ kind: 'margin' })}>Add margin</Button>}
        {/* Phones: the row has no room for Close, so it lives here. */}
        {canClose && (
          <Button variant="danger" size="sm" className="pos-close-phone" disabled={Boolean(busy) && !closing} loading={closing} onClick={onCloseCoin}>
            {closing ? 'Closing…' : `Close ${label}`}
          </Button>
        )}
      </span>
    ) : null;
    const toggle = () => setOpen((value) => !value);
    return (
      <article className={`pos-line${trade ? (trade.side === 'up' ? ' is-long' : ' is-short') : ' is-waiting'}${open ? ' is-open' : ''}`} aria-label={label}>
        {/* The whole row opens it (a pointer convenience); the chevron is the real, focusable control. */}
        <div className="pos-line-main" onClick={(event) => { if (!(event.target as HTMLElement).closest('button, a')) toggle(); }}>
          <span className="pos-line-coin">
            <CoinIcon coin={coin.coin} size={30} />
            <span className="pos-line-name">
              <b>{label}</b>
              <span className="pos-coin-sub">
                {trade ? <SidePill side={trade.side} leverage={trade.leverage} /> : <em className="pos-side is-wait"><Icon icon={Clock} size="xs" />Waiting</em>}
                {owners.length > 0 && (
                  <span className="pos-line-from" title={`From ${owners.map((share) => shareTitle(share)).join(', ')}`}>
                    {owners.slice(0, 3).map((share) => <ProductTile key={share.key} share={share} size="xs" />)}
                    {owners.length > 3 && <small className="num">+{owners.length - 3}</small>}
                  </span>
                )}
              </span>
            </span>
          </span>
          {trade ? (
            <>
              <span className="pos-line-cell" title="Position size">
                <span className="num">{money(trade.valueUsd)}</span>
                <small className="num">{coinSize(trade.size)} {label}</small>
              </span>
              <span className="pos-line-cell is-entry" title="Your entry">
                <span className="num">{price(trade.entryPx)}</span>
              </span>
              <span className="pos-line-cell is-price" title="Price now">
                <span className="num">{price(trade.markPx)}</span>
                <small className={`num ${tone(moved)}`}>{moved >= 0 ? '+' : '−'}{Math.abs(moved * 100).toFixed(1)}%</small>
              </span>
              <span className={`pos-line-cell is-result ${tone(trade.pnlUsd)}`} title="Result">
                <span className="num"><Trend value={trade.pnlUsd} />{signedMoney(trade.pnlUsd)}</span>
                <small className="num">{trade.roe >= 0 ? '+' : '−'}{Math.abs(trade.roe).toFixed(1)}%</small>
              </span>
              <span className="pos-line-cell is-margin" title="Margin">
                <span className="num">{money(trade.marginUsd)}</span>
                <small>{trade.isolated ? 'Isolated' : 'Cross'}</small>
              </span>
              <span className={`pos-line-liq is-${liq}`} title={trade.liquidationPx ? `Liquidation at ${price(trade.liquidationPx)}` : 'No liquidation price'}>
                {trade.liqDistance == null ? <small>None</small> : (
                  <>
                    <small className="num"><b>{pct(trade.liqDistance)}</b> away{trade.liquidationPx ? ` · ${price(trade.liquidationPx)}` : ''}</small>
                    <span className="pos-meter" aria-hidden="true"><i style={{ transform: `scaleX(${Math.max(0.04, Math.min(1, trade.liqDistance / 0.5))})` }} /></span>
                  </>
                )}
              </span>
            </>
          ) : (
            <span className="pos-line-cell is-span"><small className="num">{coin.waiting.length} waiting order{coin.waiting.length === 1 ? '' : 's'}</small></span>
          )}
          <span className="pos-line-end">
            {canClose && (
              <Button variant="danger" size="sm" className="pos-close" disabled={Boolean(busy) && !closing} loading={closing} onClick={onCloseCoin}>
                {closing ? 'Closing…' : 'Close'}
              </Button>
            )}
            <button type="button" className="pos-line-toggle" aria-expanded={open} aria-controls={detailId} aria-label={`${open ? 'Hide' : 'Show'} ${label} details`} onClick={toggle}>
              <Icon icon={ChevronDown} size="sm" className="pos-line-chev" />
            </button>
          </span>
        </div>
        {open && (
          <div id={detailId} className="pos-line-detail">
            {/* Where the position came from: one sub-row per product, in the table's own columns. */}
            {trade && coin.shares.map((share) => {
              const sharing = busy === `share:${share.key}`;
              const product = share.owner !== 'other' ? modeById(share.owner) : null;
              return (
                <div key={share.key} className="pos-sub">
                  <span className="pos-sub-name">
                    <ProductTile share={share} size="sm" />
                    <span className="pos-line-name">
                      {shareName(share)}
                      <small className="num">{share.putInUsd > 0 ? shareInLine(share) : 'Opened here'}</small>
                    </span>
                  </span>
                  <span className="pos-line-cell">
                    <span className="num">{money(share.valueUsd)}</span>
                    <small className="num">{coinSize(share.size)} {label}</small>
                  </span>
                  <span className="pos-line-cell is-entry"><span className="num">{price(share.entryPx)}</span></span>
                  <span className="pos-line-cell is-price" />
                  <span className={`pos-line-cell is-result ${tone(share.pnlUsd)}`}>
                    <span className="num"><Trend value={share.pnlUsd} />{signedMoney(share.pnlUsd)}</span>
                    {share.putInUsd > 0 && <small className="num">{share.pnlUsd >= 0 ? '+' : '−'}{Math.abs((share.pnlUsd / share.putInUsd) * 100).toFixed(1)}%</small>}
                  </span>
                  <span className="pos-line-cell is-margin">
                    {share.putInUsd > 0 ? <><span className="num">{money(share.putInUsd)}</span><small>Put in</small></> : null}
                  </span>
                  <span className="pos-sub-tpsl">
                    {share.tp || share.sl ? chips(share) : share.tpsl ? <small>No target / stop</small> : null}
                  </span>
                  <span className="pos-line-end">
                    {share.tpsl && <IconButton icon={Crosshair} label={`Target and stop · ${product ? shareTitle(share) : label}`} size="sm" aria-haspopup="dialog" onClick={() => setEditing({ kind: 'tpsl', key: share.key })} />}
                    {share.stopInPage && <Button variant="quiet" size="sm" iconEnd={ArrowRight} onClick={() => onOpenPage(share.owner)}>{ownerName(share.owner)}</Button>}
                    {share.closable && coin.shares.length > 1 && (
                      <Button variant="danger" size="sm" disabled={Boolean(busy) && !sharing} loading={sharing} onClick={() => onCloseShare(share)}>
                        {sharing ? 'Closing…' : 'Close'}
                      </Button>
                    )}
                  </span>
                </div>
              );
            })}
            {coin.waiting.map((entry) => {
              const cancelling = busy === `cancel:${entry.key}`;
              const total = entry.orders.reduce((sum, order) => sum + (Number.isFinite(order.sizeUsd) ? order.sizeUsd : 0), 0);
              const first = entry.orders[0];
              const where = entry.orders.length === 1 && first ? `${first.side === 'up' ? 'Buy' : 'Sell'} at ${price(first.price)}` : `${price(Math.min(...entry.orders.map((o) => o.price)))} – ${price(Math.max(...entry.orders.map((o) => o.price)))}`;
              return (
                <div key={entry.key} className="pos-sub is-waiting">
                  <span className="pos-sub-name">
                    <ProductTile share={{ owner: entry.owner, groupName: null }} size="sm" />
                    <span className="pos-line-name">
                      <span className="pos-product">{ownerName(entry.owner)}</span>
                      <small className="num"><Icon icon={Clock} size="xs" /> {entry.orders.length === 1 ? 'Waiting' : `${entry.orders.length} waiting`} · {where}</small>
                    </span>
                  </span>
                  <span className="pos-line-cell"><span className="num">{money(total)}</span></span>
                  <span className="pos-line-cell is-entry" /><span className="pos-line-cell is-price" /><span className="pos-line-cell is-result" /><span className="pos-line-cell is-margin" /><span />
                  <span className="pos-line-end">
                    <Button variant="danger" size="sm" disabled={Boolean(busy) && !cancelling} loading={cancelling} onClick={() => onCancel(entry)}>
                      {cancelling ? 'Cancelling…' : 'Cancel'}
                    </Button>
                  </span>
                </div>
              );
            })}
            {/* One slim strip: the figures this window has no columns for, the switches, Share / Add margin. */}
            {(trade || guards) && (
              <div className="pos-line-strip">
                {trade && (
                  <dl className="pos-line-facts">
                    <div className="is-size"><dt>Size</dt><dd className="num">{coinSize(trade.size)} {label}</dd></div>
                    <div className="is-entry"><dt>Entry</dt><dd className="num">{price(trade.entryPx)}</dd></div>
                    <div className="is-price"><dt>Price</dt><dd className="num">{price(trade.markPx)}</dd></div>
                    <div className="is-margin"><dt>Margin</dt><dd className="num">{money(trade.marginUsd)}</dd></div>
                    <div className="is-liq"><dt>Liq.</dt><dd className="num">{trade.liquidationPx ? price(trade.liquidationPx) : 'None'}</dd></div>
                  </dl>
                )}
                {guards && <div className="pos-line-guards">{guards}</div>}
                {extras}
              </div>
            )}
          </div>
        )}
        {sheets}
      </article>
    );
  }

  if (card) {
    const up = trade?.side === 'up';
    return (
      <article className={`pos-card${trade ? (up ? ' is-long' : ' is-short') : ' is-waiting'}`} aria-label={label}>
        <header className="pos-card-head">
          <CoinIcon coin={coin.coin} size={44} />
          <span className="pos-coin-text">
            <b className="pos-card-coin">{label}</b>
            <span className="pos-coin-sub">
              {trade ? <SidePill side={trade.side} leverage={trade.leverage} /> : <em className="pos-side is-wait"><Icon icon={Clock} size="xs" />Waiting</em>}
              {trade && <small className="pos-wallet">{trade.isolated ? 'Isolated' : 'Cross'}</small>}
              {wallet && <small className="pos-wallet">· {wallet}</small>}
            </span>
          </span>
          {tradeActions}
        </header>

        {trade && (
          <>
            <div className={`pos-card-result ${tone(trade.pnlUsd)}`}>
              <span className="pos-card-label">Result</span>
              <span className="pos-card-big num"><Trend value={trade.pnlUsd} />{signedMoney(trade.pnlUsd)}</span>
              <span className="pos-card-roe num">{trade.roe >= 0 ? '+' : '−'}{Math.abs(trade.roe).toFixed(1)}% <small>on margin</small></span>
            </div>
            <dl className="pos-card-facts">
              <div><dt>Size</dt><dd className="num">{money(trade.valueUsd)}</dd><dd className="num pos-card-sub">{coinSize(trade.size)} {label}</dd></div>
              <div><dt>Price</dt><dd className="num">{price(trade.markPx)}</dd><dd className="num pos-card-sub">from {price(trade.entryPx)}</dd></div>
              <div><dt>Margin</dt><dd className="num">{money(trade.marginUsd)}</dd><dd className="num pos-card-sub">{trade.leverage ? `${Math.round(trade.leverage)}× leverage` : '–'}</dd></div>
            </dl>
            <div className={`pos-card-liq is-${liq}`} title={trade.liquidationPx ? `Liquidation at ${price(trade.liquidationPx)}` : 'No liquidation price'}>
              <span className="pos-card-label">Liquidation</span>
              {trade.liqDistance == null ? <span className="pos-card-liqtext">None</span> : (
                <>
                  <span className="pos-card-liqtext num">{pct(trade.liqDistance)} away{trade.liquidationPx ? <small> · at {price(trade.liquidationPx)}</small> : null}</span>
                  <span className="pos-meter is-wide" aria-hidden="true"><i style={{ transform: `scaleX(${Math.max(0.04, Math.min(1, trade.liqDistance / 0.5))})` }} /></span>
                </>
              )}
            </div>
          </>
        )}

        {guards && <div className="pos-card-guards">{guards}</div>}

        {sharesList}
        {waitingList}
        {sheets}
      </article>
    );
  }

  return (
    <section className="pos-block" aria-label={label}>
      {trade ? (
        <div className="pos-row is-trade">
          <span className="pos-coin">
            <CoinIcon coin={coin.coin} size={32} />
            <span className="pos-coin-text">
              <b>{label}</b>
              <span className="pos-coin-sub">
                <SidePill side={trade.side} leverage={trade.leverage} />
                {wallet && <small className="pos-wallet">{wallet}</small>}
              </span>
            </span>
          </span>
          <span className="pos-cell" title="Position size">
            <span className="num pos-main">{money(trade.valueUsd)}</span>
            <small className="num">{coinSize(trade.size)} {label}</small>
          </span>
          <span className="pos-cell" title="Price now · your entry">
            <span className="num pos-main">{price(trade.markPx)}</span>
            <small className="num">from {price(trade.entryPx)}</small>
          </span>
          <span className={`pos-cell pos-result ${tone(trade.pnlUsd)}`}>
            <span className="num pos-main"><Trend value={trade.pnlUsd} />{signedMoney(trade.pnlUsd)}</span>
            <small className="num">{trade.roe >= 0 ? '+' : '−'}{Math.abs(trade.roe).toFixed(1)}%</small>
          </span>
          <LiqCell distance={trade.liqDistance} px={trade.liquidationPx} tone={liq} />
          {tradeActions}
        </div>
      ) : (
        <div className="pos-row is-trade">
          <span className="pos-coin">
            <CoinIcon coin={coin.coin} size={32} />
            <span className="pos-coin-text">
              <b>{label}</b>
              <span className="pos-coin-sub">
                <em className="pos-side is-wait"><Icon icon={Clock} size="xs" />Waiting</em>
                {wallet && <small className="pos-wallet">{wallet}</small>}
              </span>
            </span>
          </span>
        </div>
      )}
      {guards}

      {trade && coin.shares.map((share) => (
        <div key={share.key} className="pos-row is-share">
          <span className="pos-coin">
            <ProductTile share={share} size="sm" />
            <span className="pos-coin-text">
              {shareName(share)}
              {share.putInUsd > 0 && <em className="num pos-putin" title="Put in">{shareInLine(share)}</em>}
            </span>
          </span>
          <span className="pos-cell" title="Share size"><span className="num pos-main">{money(share.valueUsd)}</span></span>
          <span className="pos-cell" title="Share entry"><span className="num pos-main">{price(share.entryPx)}</span></span>
          <span className={`pos-cell pos-result ${tone(share.pnlUsd)}`}><span className="num pos-main"><Trend value={share.pnlUsd} />{signedMoney(share.pnlUsd)}</span></span>
          <span className="pos-tpsl">{chips(share)}</span>
          {shareActions(share)}
        </div>
      ))}

      {coin.waiting.map((entry) => <WaitingRow key={entry.key} entry={entry} busy={busy} onCancel={() => onCancel(entry)} />)}
      {sheets}
    </section>
  );
}

/** Target and stop prices of one share, in a Sheet: two price fields, one line (the problem or now · size), Save. */
function TpslSheet({ open, share, coin, trade, busy, onSave, onClose }: {
  open: boolean; share: CenterShare | null; coin: string; trade: CenterLeg; busy: boolean; onSave: (tp: number | null, sl: number | null) => Promise<void>; onClose: () => void;
}) {
  const [tp, setTp] = useState('');
  const [sl, setSl] = useState('');
  const [shown, setShown] = useState<string | null>(null);
  // Fresh values each time the Sheet opens on a share.
  if (open && share && shown !== share.key) {
    setShown(share.key);
    setTp(share.tp ? String(share.tp.px) : '');
    setSl(share.sl ? String(share.sl.px) : '');
  }
  if (!open && shown !== null) setShown(null);
  const tpPx = parseNum(tp);
  const slPx = parseNum(sl);
  const problem = (tp.trim() && tpPx == null) ? 'Enter a target price.' : (sl.trim() && slPx == null) ? 'Enter a stop price.' : tpslProblem(trade, tpPx, slPx);
  const product = share && share.owner !== 'other' ? shareTitle(share) : null;
  const formId = `pos-tpsl-${share?.key ?? 'none'}`;
  return (
    <Sheet open={open} onOpenChange={(next) => { if (!next) onClose(); }} size="sm" align="start"
      title={`${coin} target / stop`} description={product ? `${product} · ${share ? money(share.valueUsd) : ''}` : share ? money(share.valueUsd) : undefined}
      footer={<Button variant="primary" block type="submit" form={formId} disabled={Boolean(problem)} loading={busy}>{busy ? 'Saving…' : 'Save'}</Button>}>
      <form id={formId} className="pos-sheet-form" onSubmit={(event) => { event.preventDefault(); if (!problem && !busy) void onSave(tpPx, slPx); }}>
        <NumberField label="Target" value={tp} onValueChange={setTp} placeholder="None" suffix="USD" data-autofocus />
        <NumberField label="Stop" value={sl} onValueChange={setSl} placeholder="None" suffix="USD" />
        <p className={`pos-sheet-line${problem ? ' is-bad' : ''}`} role={problem ? 'alert' : undefined}>
          {problem ?? <>Now <span className="num">{price(trade.markPx)}</span> · empty = none</>}
        </p>
      </form>
    </Sheet>
  );
}

/** Halve: what goes off (about half the size, at the market price) and the result it takes, then one button. */
function HalveSheet({ open, coin, leg, busy, onConfirm, onClose }: {
  open: boolean; coin: string; leg: CenterLeg; busy: boolean; onConfirm: () => Promise<void>; onClose: () => void;
}) {
  const banking = leg.pnlUsd >= 0;
  return (
    <Sheet open={open} onOpenChange={(next) => { if (!next) onClose(); }} size="sm" align="start"
      title={banking ? `Bank half of ${coin}` : `Halve ${coin}`}
      description="Closes half at the market price. The rest stays open with its target and stop."
      footer={<Button variant="primary" block loading={busy} onClick={() => { if (!busy) void onConfirm(); }}>{busy ? 'Closing half…' : banking ? 'Bank half' : 'Halve'}</Button>}>
      <dl className="pos-sheet-facts">
        <div><dt>Closes</dt><dd className="num">about {money(Math.abs(leg.valueUsd) / 2)}</dd></div>
        <div><dt>Result taken</dt><dd className={`num ${tone(leg.pnlUsd / 2)}`}>about {signedMoney(leg.pnlUsd / 2)}</dd></div>
        <div><dt>Stays open</dt><dd className="num">about {money(Math.abs(leg.valueUsd) / 2)}</dd></div>
      </dl>
    </Sheet>
  );
}

/** Margin added to an isolated trade, in a Sheet: the amount (big), free money under it, Add. */
function MarginSheet({ open, coin, leg, free: given, busy, onSave, onClose }: {
  open: boolean; coin: string; leg: CenterLeg; free?: number | null; busy: boolean; onSave: (usd: number) => Promise<void>; onClose: () => void;
}) {
  const fromSpace = useContext(FreeMoney);
  const free = given === undefined ? fromSpace : given;
  const [amount, setAmount] = useState('');
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) { setWasOpen(open); if (open) setAmount(''); }
  const usd = parseNum(amount);
  const problem = !amount.trim() ? null : usd == null || usd < 0.01 ? 'Enter an amount.' : free != null && usd > free ? `Only ${money(free)} free.` : null;
  const formId = `pos-margin-${leg.coin}`;
  return (
    <Sheet open={open} onOpenChange={(next) => { if (!next) onClose(); }} size="sm" align="start"
      title={`Add margin · ${coin}`} description={`Margin now ${money(leg.marginUsd)}`}
      footer={<Button variant="primary" block type="submit" form={formId} disabled={!usd || Boolean(problem)} loading={busy}>{busy ? 'Adding…' : 'Add'}</Button>}>
      <form id={formId} className="pos-sheet-form" onSubmit={(event) => { event.preventDefault(); if (usd && !problem && !busy) void onSave(Math.floor(usd * 100) / 100); }}>
        <NumberField size="lg" prefix="$" ariaLabel="Margin to add in dollars" value={amount} onValueChange={setAmount} decimals={2} data-autofocus
          error={problem ?? undefined} hint={free != null ? `${money(free)} free` : undefined}
          action={free != null && free > 0 ? <Button variant="quiet" size="sm" onClick={() => setAmount((Math.floor(free * 100) / 100).toFixed(2))}>Max</Button> : undefined} />
      </form>
    </Sheet>
  );
}

function WaitingRow({ entry, busy, onCancel, layout = 'row' }: { entry: CenterWaiting; busy: Busy; onCancel: () => void; layout?: CoinLayout }) {
  const cancelling = busy === `cancel:${entry.key}`;
  const total = entry.orders.reduce((sum, order) => sum + (Number.isFinite(order.sizeUsd) ? order.sizeUsd : 0), 0);
  const first = entry.orders[0];
  const where = entry.orders.length === 1 && first ? `${first.side === 'up' ? 'Buy' : 'Sell'} at ${price(first.price)}` : `${price(Math.min(...entry.orders.map((o) => o.price)))} – ${price(Math.max(...entry.orders.map((o) => o.price)))}`;
  const cancel = (
    <span className="pos-actions">
      <Button variant="danger" size="sm" disabled={Boolean(busy) && !cancelling} loading={cancelling} onClick={onCancel}>
        {cancelling ? 'Cancelling…' : 'Cancel'}
      </Button>
    </span>
  );
  if (layout === 'card') {
    return (
      <div className="pos-share is-waiting">
        <ProductTile share={{ owner: entry.owner, groupName: null }} size="md" />
        <span className="pos-share-text">
          <span className="pos-product">{ownerName(entry.owner)}</span>
          <small className="num">{entry.orders.length === 1 ? 'Waiting' : `${entry.orders.length} waiting`} · {where}</small>
        </span>
        <span className="pos-share-result num">{money(total)}</span>
        <span className="pos-share-foot">{cancel}</span>
      </div>
    );
  }
  return (
    <div className="pos-row is-share is-waiting">
      <span className="pos-coin">
        <ProductTile share={{ owner: entry.owner, groupName: null }} size="sm" />
        <span className="pos-coin-text">
          <span className="pos-product">{ownerName(entry.owner)}</span>
          <em className="pos-putin"><Icon icon={Clock} size="xs" /> {entry.orders.length === 1 ? 'Waiting' : `${entry.orders.length} waiting`}</em>
        </span>
      </span>
      <span className="pos-cell"><span className="num pos-main">{money(total)}</span></span>
      <span className="pos-cell"><span className="num pos-main pos-dim">{where}</span></span>
      <span />
      <span />
      {cancel}
    </div>
  );
}
