import { startTransition, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type WalletClient } from 'viem';
import { usePerpsAccount } from '../perps-account/account-context';
import { useToast } from '../ToastProvider';
import { ATTEST_VERSION, attestKey } from '../../lib/perps-attest';
import { friendlyWalletError } from '../../lib/wallet-errors';
import { reportTrade } from '../../lib/first-trade';
import { track } from '../../lib/analytics';
import { trackMode } from '../../lib/markets/analytics';
import type { ModeId } from '../../lib/markets/registry';
import { subscriptions } from '../../lib/perps-chart-shared';
import { againstTrade, callGroupFor, claimTaggedOpen, rememberCallGroup, type TaggedLeg, type TaggedOpen } from '../../lib/markets/tagged-open';
import { liveSharesOf, resyncLive, useLiveAccount, useOnLiveActivity } from '../../lib/markets/live-account';
import { attachShareInputs, sharePosition, shareTriggers, type ShareTriggers } from '../../lib/markets/live-account-state';
import { fetchModePositions } from '../../lib/markets/engine-client';
import { GROUPED_MODES, shareOf, sharesOf, type Share } from '../../lib/markets/engine/shares';
import { makeCloid, parseCloid } from '../../lib/markets/engine/tags';
import { legacyTpslMessage } from '../../lib/markets/engine/ownership';
import { LEVERAGE_NOT_SET, crossMarginMessage } from '../../lib/markets/engine/execute';
import { hlNetwork } from '../../lib/markets/network';
import { refreshFills } from '../../lib/fills-store';
import { roundTrips, type Trip } from '../../lib/trade-replay';
import {
  HIP3_DEXES, approvalStatus, approveTrading, attachArctoReferral, builderConfigured, builderRefusedThisSession, cancelOrders, closedInFull, closeShare, coinLabel, coinLeverageSetting,
  ensureDexAbstraction, freePerpsLeft, loadMarkets, marketBuilderFeeTenthsBps, placeOrder, roundSize, setLeverage, setShareTpsl, shareSizeText, tpslFromOrders,
  updateIsolatedMargin, type Market, type Position, type Tpsl,
} from '../../lib/hyperliquid';
import { HL_TAKER_FEE } from '../../lib/perps-app/sizing';
import { coinsHeldAgainst } from '../../lib/perps-app/buckets';

/**
 * Everything the Perps app reads and does, in one hook. It uses the same Hyperliquid calls and React Query keys as the
 * old terminal (PerpsPage / PerpsSimple), so caches are shared and nothing about signing changes.
 */

const NO_POSITIONS: Position[] = [];
const NO_TPSL: Record<string, Tpsl> = {};

async function loadGeo(): Promise<{ perpsAllowed: boolean; country: string }> {
  const preview = import.meta.env.DEV ? new URLSearchParams(window.location.search).get('previewGeo') : null;
  if (preview) return { perpsAllowed: false, country: preview.toUpperCase() };
  const response = await fetch('/api/geo', { cache: 'no-store' });
  if (!response.ok) return { perpsAllowed: false, country: '' };
  return response.json();
}

function readAttested(user: string | null) {
  if (!user) return false;
  try { return localStorage.getItem(attestKey(user)) === ATTEST_VERSION; } catch { return false; }
}

const byVolume = (a: Market, b: Market) => b.volume24hUsd - a.volume24hUsd;

/** A coin this product has no share of (another product's, or opened outside the app): closed from Positions. */
const notHere = (coin: string) => `${coinLabel(coin)} · close it in Positions`;

/** Fill details from Hyperliquid's order response. */
function filledOf(result: unknown) {
  const filled = (result as { response?: { data?: { statuses?: Array<{ filled?: { totalSz?: string; avgPx?: string } }> } } })?.response?.data?.statuses?.[0]?.filled;
  return { px: Number(filled?.avgPx) || 0, size: Number(filled?.totalSz) || 0 };
}

export type PerpsData = ReturnType<typeof usePerpsData>;

/**
 * `mode`: the Markets mode page using the hook (plan §6.11 F12). Given, trading events also go out as mode events
 * (mode_order_submit / _filled / _failed, mode_close) tagged with it; today's Perps page passes none (no new events).
 */
export function usePerpsData(coin: string | null, { mode }: { mode?: ModeId } = {}) {
  const notify = useToast();
  const queryClient = useQueryClient();
  // Perps accounts (design 2026-12-05 §4.11): the account's created wallet is the ONLY trading wallet = its Hyperliquid
  // account. The address comes from the account session (PerpsAccountProvider); no provider mounted = signed out.
  const perpsAccount = usePerpsAccount();
  const address = perpsAccount.signedIn ? perpsAccount.address : null;
  const user = (address && /^0x[0-9a-fA-F]{40}$/.test(address) ? address : null) as `0x${string}` | null;
  const signedIn = Boolean(user);

  /* ---------- Markets (crypto every 15 s; stocks, gold… every 20 s) ---------- */
  // The coin in view has its live price over the websocket (below); the list around it needs no 5 s reload (owner,
  // 9 Dec 2026, performance audit: every reload redrew the whole Trade page).
  const mainMarkets = useQuery({ queryKey: ['arcto', 'hl-markets', ''], queryFn: () => loadMarkets(''), staleTime: 10_000, refetchInterval: 15_000 });
  const hip3Markets = useQuery({
    queryKey: ['arcto', 'hl-markets-other', HIP3_DEXES.join(',')],
    queryFn: async () => (await Promise.all(HIP3_DEXES.map((dex) => loadMarkets(dex).catch(() => [] as Market[])))).flat(),
    staleTime: 15_000, refetchInterval: 20_000,
  });
  const marketList = useMemo(() => [...(mainMarkets.data ?? []), ...(hip3Markets.data ?? [])].sort(byVolume), [mainMarkets.data, hip3Markets.data]);

  // The market in view gets a live price over Hyperliquid's shared websocket (about once a second).
  const [live, setLive] = useState<{ coin: string; px: number; prevDayPx: number } | null>(null);
  useEffect(() => {
    if (!coin) return;
    let cancelled = false;
    let stop: (() => Promise<void>) | null = null;
    setLive(null);
    void subscriptions().activeAssetCtx({ coin }, (event) => {
      if (cancelled || event.coin !== coin) return;
      const px = Number(event.ctx.midPx ?? event.ctx.markPx) || Number(event.ctx.markPx);
      // A background update: the page redraws between frames, so rolling figures and the chart never stall on it.
      if (Number.isFinite(px) && px > 0) startTransition(() => setLive({ coin, px, prevDayPx: Number(event.ctx.prevDayPx) }));
    }).then((sub) => { if (cancelled) void sub.unsubscribe(); else stop = () => sub.unsubscribe(); }).catch(() => undefined);
    return () => { cancelled = true; void stop?.().catch(() => undefined); };
  }, [coin]);
  const markets = useMemo(() => {
    if (!live) return marketList;
    return marketList.map((m) => (m.name === live.coin
      ? { ...m, markPx: live.px, prevDayPx: live.prevDayPx || m.prevDayPx, change24h: live.prevDayPx ? (live.px / live.prevDayPx - 1) * 100 : m.change24h }
      : m));
  }, [marketList, live]);
  // Live price included: the ticket, the cards and every order read from here.
  const marketByName = useMemo(() => new Map(markets.map((m) => [m.name, m])), [markets]);

  /* ---------- Region ---------- */
  const geo = useQuery({ queryKey: ['arcto', 'geo'], queryFn: loadGeo, staleTime: 10 * 60_000 });

  /* ---------- Account: the live account feed (lib/markets/live-account.ts), no polling here ---------- */
  const feed = useLiveAccount(user);
  const accountData = user ? feed.account : null;

  /* ---------- Shares (phase 1, docs/phase1-shares-design.md): this product closes and protects only its own share ---------- */
  // The product the orders are tagged with: the Markets mode page using the hook, or Calls (today's Perps page).
  const tagMode: ModeId = mode ?? 'calls';
  const network = useMemo(() => hlNetwork(), []);
  // Shares from the live feed's fills (a fill shows in its share at once). A held coin whose opening fill is older than
  // the feed's fills takes its shares from the server's rows: read only while such a coin exists.
  const feedShares = useMemo(() => (user ? liveSharesOf(user, feed) : null), [user, feed]);
  const needRows = Boolean(feedShares && [...feedShares.values()].some((list) => list.some((share) => share.unattributed)));
  // The rows also carry each share's own money (what was put in, the leverage it acts like): read while any share is
  // held, and again when the feed sees a fill or a position change (an open just claimed its row).
  const anyShare = Boolean(feedShares && [...feedShares.values()].some((list) => list.some((share) => share.mode !== 'other')));
  const rowsQuery = useQuery({
    queryKey: ['arcto', 'mode-positions', network.name, user], queryFn: () => fetchModePositions(network.name),
    enabled: Boolean(user && (needRows || anyShare)), staleTime: 10_000,
  });
  useOnLiveActivity(feed, ['fills', 'positions'], () => { if (user && (needRows || anyShare)) void rowsQuery.refetch({ cancelRefetch: false }); });
  const shares = useMemo(
    () => attachShareInputs(user && needRows && rowsQuery.data ? liveSharesOf(user, feed, rowsQuery.data) : feedShares, user ? rowsQuery.data : null),
    [user, needRows, rowsQuery.data, feed, feedShares],
  );
  /** This product's shares of a coin (grouped products: every group; never an unattributed position). */
  const ownShares = (coin: string, from = shares): Share[] => (from ? sharesOf(from, coin).filter((share) => share.mode === tagMode && !share.unattributed && share.groupId) : []);
  const triggersOf = (share: Share): ShareTriggers => shareTriggers(feed.openOrders, user, share, shares ? sharesOf(shares, share.coin) : [share]);
  const cloidFor = (share: Pick<Share, 'groupId'>, leg: number) => makeCloid({ mode: tagMode, groupId: share.groupId!, leg, address: user! });

  // Target / stop per coin: the triggers of this product's shares (Hyperliquid's own reading for coins it has none of).
  const tpslData = useMemo(() => {
    if (!user || !feed.openOrders) return NO_TPSL;
    const all = tpslFromOrders(feed.openOrders);
    if (!shares) return all;
    const out: Record<string, Tpsl> = mode ? {} : { ...all };
    for (const coin of shares.keys()) {
      const own = sharesOf(shares, coin).filter((share) => share.mode === tagMode && !share.unattributed);
      if (!own.length) continue;
      const lines = own.map((share) => shareTriggers(feed.openOrders, user, share, sharesOf(shares, coin)));
      const tp = lines.flatMap((line) => line.tp)[0] ?? null;
      const sl = lines.flatMap((line) => line.sl)[0] ?? null;
      if (tp || sl) out[coin] = { tp, sl };
      else delete out[coin];
    }
    return out;
  }, [user, feed.openOrders, shares, mode, tagMode]);
  // Trade history (the fills store keeps the full list): read once, then again whenever the feed sees a new fill.
  const history = useQuery({ queryKey: ['arcto', 'hl-history', user], queryFn: () => refreshFills(user!), enabled: Boolean(user), staleTime: 10_000 });
  const newestFill = feed.fills[0] ? `${feed.fills[0].tid}:${feed.fills[0].time}` : '';
  const seenFill = useRef('');
  useEffect(() => {
    if (!user || !newestFill) return;
    if (seenFill.current && seenFill.current !== newestFill) void queryClient.invalidateQueries({ queryKey: ['arcto', 'hl-history', user] });
    seenFill.current = newestFill;
  }, [user, newestFill, queryClient]);
  useEffect(() => { seenFill.current = ''; }, [user]);
  const trips = useMemo<Trip[]>(() => roundTrips(history.data ?? []), [history.data]);
  const results = useMemo<Trip[]>(() => trips.filter((trip) => trip.closedAt != null && !trip.partial).slice(0, 50), [trips]);
  /** Trades still open, by coin: what they have really paid in fees so far (for "after fees" on the trade cards). */
  const openTrips = useMemo(() => new Map(trips.filter((trip) => trip.closedAt == null).map((trip) => [trip.coin, trip])), [trips]);
  const approvals = useQuery({ queryKey: ['arcto', 'hl-approvals', user], queryFn: () => approvalStatus(user!), enabled: Boolean(user), staleTime: 60_000 });
  const ready = Boolean(approvals.data?.agentApproved && (approvals.data.builderApproved || (user && builderRefusedThisSession(user))));

  // A mode page (Calls, Packs) shows its own part of each trade; today's Perps page every position of the account.
  const allPositions = accountData?.positions ?? NO_POSITIONS;
  const positions = useMemo(() => {
    if (!mode || !shares) return mode ? NO_POSITIONS : allPositions;
    return allPositions.flatMap((position) => {
      const own = sharesOf(shares, position.coin).filter((share) => share.mode === tagMode && !share.unattributed);
      return own.length ? [sharePosition(position, own)] : [];
    });
  }, [mode, shares, allPositions, tagMode]);
  const balance = accountData ? accountData.withdrawable : null;
  // Until the feed has read the account, nothing is offered (never a trade without money in).
  const checking = Boolean(user) && accountData == null;
  // USDC on the spot side of a default (not unified) account: it counts once the account is unified (set-up does it).
  const spotUsdc = Number(feed.spotBalances?.find((b) => b.coin === 'USDC')?.total) || 0;
  const spotWaiting = !accountData || accountData.unified ? 0 : spotUsdc;
  const unfunded = Boolean(user) && spotWaiting <= 0 && accountData != null && accountData.accountValue < 0.01 && allPositions.length === 0;

  /* ---------- Risk + location confirmation (same storage as the terminal) ---------- */
  const [attested, setAttested] = useState(false);
  const [attestThen, setAttestThen] = useState<null | (() => void)>(null);
  useEffect(() => {
    setAttested(readAttested(user));
    if (!user || readAttested(user)) return;
    let alive = true;
    void fetch(`/api/geo?address=${user}&version=${ATTEST_VERSION}`).then((r) => (r.ok ? r.json() : null)).then((data) => {
      if (!alive || !data?.attested) return;
      try { localStorage.setItem(attestKey(user), ATTEST_VERSION); } catch { /* this visit only */ }
      setAttested(true);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [user]);
  const requireAttest = (then: () => void) => { if (attested) then(); else setAttestThen(() => then); };
  function confirmAttest() {
    const next = attestThen;
    setAttestThen(null);
    if (user) {
      setAttested(true);
      try { localStorage.setItem(attestKey(user), ATTEST_VERSION); } catch { /* ask again next time */ }
      void fetch('/api/geo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: user, version: ATTEST_VERSION }) }).catch(() => undefined);
    }
    next?.();
  }

  /* ---------- Wallet ---------- */
  /** Runs something with the account wallet's signer (Privy's created wallet: signs with no extra window). */
  async function withWallet<T>(run: (client: WalletClient) => Promise<T>) {
    if (!user) throw new Error('Sign in first.');
    return run(await perpsAccount.walletClient());
  }

  /** After an action: one REST read of the live feed now (the socket brings the rest within a second). */
  const refresh = () => { void resyncLive(user); };

  /* ---------- Set up trading (two approvals; the account wallet signs with no window) ---------- */
  const [busy, setBusy] = useState<string | null>(null);
  async function enable(confirmed = false) {
    if (!user) return;
    if (!attested && !confirmed) { requireAttest(() => void enable(true)); return; }
    setBusy('enable');
    try {
      await withWallet((client) => approveTrading(client as never, user, approvals.data ?? { builderApproved: false, agentApproved: false }));
      // One balance for spot and trading (unified account): USDC sent to the account's spot side counts at once.
      await ensureDexAbstraction(user).catch(() => undefined);
      await queryClient.invalidateQueries({ queryKey: ['arcto', 'hl-approvals'] });
      notify('Ready to trade', 'success');
      void attachArctoReferral(user);
    } catch (cause) { notify(friendlyWalletError(cause), 'error'); }
    finally { setBusy(null); }
  }
  // An account with money in sets itself up once the location was confirmed (its wallet always signs silently).
  const autoEnabled = useRef<string | null>(null);
  useEffect(() => {
    if (!user || ready || !attested || busy || approvals.isPending || !accountData || accountData.accountValue < 1) return;
    if (autoEnabled.current === user) return;
    autoEnabled.current = user;
    void enable(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, ready, attested, busy, approvals.isPending, accountData?.accountValue]);

  /* ---------- Fees ---------- */
  /** Arcto's builder fee rate on `market` (a fraction); `postOnly`: a Maker only (ALO) order's lower rate, as sent
   *  (lib/hyperliquid.ts placeOrder). */
  const builderRate = (market: Market | null, options: { postOnly?: boolean } = {}) =>
    (market && builderConfigured() ? marketBuilderFeeTenthsBps(market, { postOnly: Boolean(options.postOnly) }) / 100_000 : 0);
  const feeRate = (market: Market | null) => HL_TAKER_FEE + builderRate(market);

  /* ---------- Orders ---------- */
  /** Opening legs against their coin's trade or its waiting opening orders: the one line to show, or null (same direction
   *  only, phase 1). From the live feed: held sizes (fills included) and open orders. */
  const liveHeld = () => [...(feed.held ?? new Map<string, number>())].map(([coin, size]) => ({ coin, size }));
  const liveWaiting = () => (feed.openOrders ?? []).map((order) => ({ coin: order.coin, cloid: order.cloid ?? null, reduceOnly: order.reduceOnly, isTrigger: order.isTrigger, side: order.side }));
  function wrongSide(legs: TaggedLeg[]) {
    return againstTrade(legs, liveHeld(), liveWaiting());
  }
  /** Baskets: the coins of `coins` the Space holds the other way (whatever product opened the trade) or has opening
   *  orders waiting on the other way. Same inputs as wrongSide (what Confirm checks), so the ticket can leave them out. */
  const heldAgainst = (coins: readonly string[], isLong: boolean) => coinsHeldAgainst(coins, isLong, liveHeld(), liveWaiting());
  /** One leverage per coin: false while the coin has a trade or waiting opening orders (a new share joins at its leverage). */
  const coinFree = (coin: string) => !feed.held?.get(coin) && !allPositions.some((p) => p.coin === coin && p.size !== 0)
    && !feed.openOrders?.some((order) => order.coin === coin && !order.reduceOnly);
  /**
   * Before an open on `coin` (review 6 Dec, findings 5–6; the engine's rules): may it JOIN the coin's trade (or its
   * waiting opening orders)? Refused with one line when the coin's trade (or leverage setting) is on cross margin (the
   * engine's line), when its leverage can't be read, or when a legacy whole-position target/stop (positionTpsl) sits on a
   * held coin. Adding to the coin's ONLY share (`own`, this product's: its own margin choice, its own old target/stop) is
   * always fine. A free coin: nothing to join (the product's own margin choice stands). Also gives the coin's leverage
   * (the isolated margin top-up after a join).
   */
  async function joinCheck(coin: string, own: Share | null): Promise<{ problem: string | null; leverage: number; isolated: boolean }> {
    const position = allPositions.find((p) => p.coin === coin && p.size !== 0) ?? null;
    const list = shares ? sharesOf(shares, coin) : [];
    const alone = Boolean(own && !own.unattributed && list.length === 1 && list[0].mode === own.mode && list[0].groupId === own.groupId);
    if (alone) return { problem: null, leverage: position?.leverage ?? 0, isolated: Boolean(position?.isolated) };
    const held = Boolean(feed.held?.get(coin)) || Boolean(position);
    if (held && feed.openOrders?.some((order) => order.coin === coin && order.isPositionTpsl)) return { problem: legacyTpslMessage(coin), leverage: 0, isolated: false };
    if (coinFree(coin)) return { problem: null, leverage: 0, isolated: false };
    if (position) return position.isolated ? { problem: null, leverage: position.leverage, isolated: true } : { problem: crossMarginMessage(coin), leverage: 0, isolated: false };
    const setting = user ? await coinLeverageSetting(user, coin) : null;
    if (!setting) return { problem: LEVERAGE_NOT_SET, leverage: 0, isolated: false };
    return setting.isolated ? { problem: null, leverage: setting.leverage, isolated: true } : { problem: crossMarginMessage(coin), leverage: 0, isolated: false };
  }
  /**
   * A free coin (no trade): our tagged reduce-only leftovers on it (old targets/stops of any product) protect no share and
   * would act on the new trade: cancelled before an open (the engine's rule, review 6 Dec finding 1). Untagged ones are
   * left alone (not ours to cancel; the trigger sweep never touches them either).
   */
  async function clearLeftovers(market: Market) {
    if (!user || !coinFree(market.name)) return;
    const oids = (feed.openOrders ?? []).filter((order) => order.coin === market.name && order.reduceOnly && parseCloid(order.cloid ?? null, user)).map((order) => order.oid);
    if (oids.length) await cancelOrders(user, market, oids);
  }
  /**
   * Opens (or adds to) an isolated market trade as this product's share, then sets its finish lines from the fill price.
   * Shares (phase 1): refused at once against the coin's trade ("You're Up on BTC…"); the leverage is set only while the
   * coin is free (a share joining a trade uses the coin's leverage, with isolated margin added up to what was put in);
   * finish lines are reduce-only triggers sized to this share, tagged with its group.
   */
  async function openCall(market: Market, input: { isLong: boolean; notional: number; leverage: number; isCross?: boolean; goalUsd?: number; floorUsd?: number; existing?: Position | null;
    /** Trade v2 "At a price": one limit order at `px` (GTC, or ALO = maker only) instead of the market order. What
     *  doesn't fill rests on the book (still this share's claim); target/stop are set only on what filled now. */
    limit?: { px: number; postOnly?: boolean } }) {
    if (!user) return false;
    const side = input.isLong ? 'up' as const : 'down' as const;
    const against = wrongSide([{ coin: market.name, side }]);
    if (against) { notify(against, 'error'); return false; }
    setBusy('open');
    const modeProps = { coin: market.name, side: input.isLong ? 'long' : 'short', leverage: input.leverage, goal: Boolean(input.goalUsd), floor: Boolean(input.floorUsd), add: Boolean(input.existing) };
    if (mode) trackMode(mode, 'mode_order_submit', modeProps);
    let claim: TaggedOpen | null = null;
    try {
      // Adding grows this product's open share on the coin (its group); a new trade gets its own group.
      const before = input.existing ? shareOf(shares ?? [], market.name, tagMode) : null;
      const groupId = before?.groupId ?? callGroupFor(tagMode, user, market.name, Boolean(input.existing) && !GROUPED_MODES.has(tagMode));
      if (before?.groupId) rememberCallGroup(tagMode, user, market.name, before.groupId);
      // Joining another product's trade: never on cross margin, never next to a legacy whole-position target/stop.
      const join = await joinCheck(market.name, before);
      if (join.problem) { notify(join.problem, 'error'); if (mode) trackMode(mode, 'mode_order_failed', modeProps); return false; }
      // Claim-first (with its side) on the share table; the order carries the product's tag. The claim also says what is
      // put in and the leverage this share acts like (display only): a lower one than the coin's gets margin added below.
      const acts = join.isolated && join.leverage >= 1 && join.leverage < input.leverage ? join.leverage : input.leverage;
      claim = await claimTaggedOpen(tagMode, user, [{ coin: market.name, side, marginUsd: input.notional / acts, leverage: acts }], groupId);
      if (market.dex) await ensureDexAbstraction(user);
      // One leverage per coin: set only while the coin has no trade and no waiting opening orders (then Calls' own margin
      // choice, isolated or cross, stands); leftovers of any product on the free coin go first.
      const coinBusy = !coinFree(market.name);
      if (!coinBusy) {
        await clearLeftovers(market);
        await setLeverage(user, market, input.leverage, Boolean(input.isCross));
      }
      const result = input.limit
        ? await placeOrder(user, market, { isBuy: input.isLong, sizeUsd: input.notional, type: 'limit', limitPx: input.limit.px, postOnly: Boolean(input.limit.postOnly), cloid: claim.cloids[0] })
        : await placeOrder(user, market, { isBuy: input.isLong, sizeUsd: input.notional, type: 'market', cloid: claim.cloids[0] });
      const fill = filledOf(result);
      // A limit that rests: nothing filled yet, so no margin top-up and no target/stop (they'd act on nothing).
      if (input.limit && !(fill.size > 0)) {
        track('perps_order_placed', { coin: market.name, side: input.isLong ? 'long' : 'short', type: 'limit', leverage: input.leverage, view: 'app', postOnly: Boolean(input.limit.postOnly) });
        if (mode) trackMode(mode, 'mode_order_filled', { ...modeProps, filled: false, limit: true });
        refresh();
        return true;
      }
      const fillPx = fill.px || market.markPx;
      const added = Math.abs(fill.size || Number(roundSize(input.notional / market.markPx, market.szDecimals)));
      reportTrade(user, 'perps', input.notional, `${input.isLong ? 'Long' : 'Short'} ${market.name} ${input.leverage}×`);
      track('perps_order_placed', { coin: market.name, side: input.isLong ? 'long' : 'short', type: 'market', leverage: input.leverage, view: 'app', goal: Boolean(input.goalUsd), floor: Boolean(input.floorUsd) });
      if (mode) trackMode(mode, 'mode_order_filled', { ...modeProps, filled: Boolean(fill.size) });
      // Joined a trade at a higher leverage (isolated): add margin so this share's margin is what was put in.
      const coinLeverage = join.leverage;
      if (coinBusy && join.isolated && coinLeverage > input.leverage && fill.size > 0) {
        const extra = Math.floor(((added * fillPx) / input.leverage - (added * fillPx) / coinLeverage) * 100) / 100;
        if (extra >= 0.01) {
          try { await updateIsolatedMargin(user, market, input.isLong, extra); }
          catch (cause) { notify(`Margin not added · ${friendlyWalletError(cause)}`, 'error'); }
        }
      }
      const signedAdded = input.isLong ? added : -added;
      const cloids = (kind: 'tp' | 'sl') => makeCloid({ mode: tagMode, groupId, leg: kind === 'tp' ? 1 : 2, address: user });
      const lines = before ? triggersOf(before) : null;
      if (before && lines && (lines.tp.length || lines.sl.length)) {
        // Adding: the share's finish lines were sized for what it held; set them again at the same prices for all of it.
        const total = { coin: market.name, size: before.size + signedAdded };
        try { await setShareTpsl(user, market, total, { tpPx: lines.tp[0]?.px ?? null, slPx: lines.sl[0]?.px ?? null }, lines, cloids); }
        catch (cause) { notify(`Target & stop not updated · ${friendlyWalletError(cause)}`, 'error'); }
      } else if (!before && (input.goalUsd || input.floorUsd)) {
        const goalPx = input.goalUsd ? fillPx + input.goalUsd / signedAdded : null;
        const floorPx = input.floorUsd ? fillPx - input.floorUsd / signedAdded : null;
        try { await setShareTpsl(user, market, { coin: market.name, size: signedAdded }, { tpPx: goalPx, slPx: floorPx }, null, cloids); }
        catch (cause) { notify(`Target & stop not set · ${friendlyWalletError(cause)}`, 'error'); }
      }
      refresh();
      return true;
    } catch (cause) {
      // The order never went out (or was refused): free the coin. A fill keeps its claim (the reconcile adopts it).
      if (claim && !/filled/i.test(String((cause as Error)?.message ?? ''))) void claim.release();
      if (mode) trackMode(mode, 'mode_order_failed', modeProps);
      notify(cause instanceof Error && cause.name === 'CoinInUseError' ? cause.message : friendlyWalletError(cause), 'error');
      return false;
    }
    finally { setBusy(null); }
  }

  /**
   * Closes this product's share(s) of a coin: reduce-only IOC sized to each share, tagged with its group; a share closed
   * in full takes its target/stop with it. Other products' shares on the coin stay.
   */
  async function cashOut(position: Position) {
    const market = marketByName.get(position.coin);
    if (!user || !market) return false;
    const own = ownShares(position.coin);
    if (!own.length) { notify(notHere(position.coin), 'error'); return false; }
    setBusy(`close:${position.coin}`);
    try {
      for (const share of own) {
        const lines = triggersOf(share);
        // A share under half a size step rounds to nothing: there is nothing to send, it counts as closed.
        const sent = Number(shareSizeText(share.size, market.szDecimals));
        const filled = sent > 0 ? filledOf(await closeShare(user, market, share, cloidFor(share, 0))).size : 0;
        // Compared with what could be sent (the step), never with the unrounded share: a remainder under one step is closed.
        if (!closedInFull(share.size, filled, market.szDecimals)) throw new Error('Partly closed. Try again.');
        // Its triggers would close part of another share later: they go with it (gone already counts).
        await cancelOrders(user, market, [...lines.tp, ...lines.sl].map((order) => order.oid)).catch(() => undefined);
      }
      if (mode) trackMode(mode, 'mode_close', { coin: position.coin, side: position.size > 0 ? 'long' : 'short', won: position.pnlUsd >= 0 });
      refresh();
      return true;
    }
    catch (cause) { notify(friendlyWalletError(cause), 'error'); refresh(); return false; }
    finally { setBusy(null); }
  }

  /** Takes half of this product's share off the table (reduce-only, tagged), then sizes its target/stop to what's left. */
  async function bankHalf(position: Position) {
    const market = marketByName.get(position.coin);
    if (!user || !market) return false;
    const own = ownShares(position.coin);
    if (!own.length) { notify(notHere(position.coin), 'error'); return false; }
    setBusy(`half:${position.coin}`);
    try {
      for (const share of own) {
        const half = { coin: share.coin, size: share.size / 2 };
        if (!(Number(shareSizeText(half.size, market.szDecimals)) > 0)) continue;
        const lines = triggersOf(share);
        const filled = filledOf(await closeShare(user, market, half, cloidFor(share, 0))).size;
        if (!(lines.tp.length || lines.sl.length) || !(filled > 0)) continue;
        const left = { coin: share.coin, size: share.size - Math.sign(share.size) * filled };
        try { await setShareTpsl(user, market, left, { tpPx: lines.tp[0]?.px ?? null, slPx: lines.sl[0]?.px ?? null }, lines, (kind) => cloidFor(share, kind === 'tp' ? 1 : 2)); }
        catch (cause) { notify(`Target & stop not updated · ${friendlyWalletError(cause)}`, 'error'); }
      }
      refresh();
      return true;
    } catch (cause) { notify(friendlyWalletError(cause), 'error'); refresh(); return false; }
    finally { setBusy(null); }
  }

  /** Target and stop for this product's share(s) of a coin: reduce-only triggers sized to each share, tagged. */
  async function saveFinish(position: Position, lines: { goalPx: number | null; floorPx: number | null }) {
    const market = marketByName.get(position.coin);
    if (!user || !market) return false;
    const own = ownShares(position.coin);
    if (!own.length) { notify(notHere(position.coin), 'error'); return false; }
    setBusy(`finish:${position.coin}`);
    try {
      for (const share of own) {
        await setShareTpsl(user, market, share, { tpPx: lines.goalPx, slPx: lines.floorPx }, triggersOf(share), (kind) => cloidFor(share, kind === 'tp' ? 1 : 2));
      }
      refresh();
      return true;
    } catch (cause) { notify(friendlyWalletError(cause), 'error'); return false; }
    finally { setBusy(null); }
  }

  async function unifySpot() {
    if (!user) return;
    setBusy('unify');
    try {
      await ensureDexAbstraction(user);
      refresh();
      await queryClient.invalidateQueries({ queryKey: ['arcto'] });
      notify('One balance for spot and trades', 'success');
    } catch (cause) { notify(friendlyWalletError(cause), 'error'); }
    finally { setBusy(null); }
  }

  return {
    user, signedIn,
    markets, marketByName, marketsLoading: mainMarkets.isPending,
    /** Stocks, gold, FX… (HIP-3 dexes) still loading: a link to one of them waits for it before falling back. */
    otherMarketsLoading: hip3Markets.isPending,
    geoBlocked: geo.data ? !geo.data.perpsAllowed : false,
    account: accountData, balance, checking, unfunded, positions, tpsl: tpslData, results, openTrips,
    /** Every held coin's shares (phase 1) and a share's own target/stop orders: Packs closes and protects per group. */
    shares, shareTriggersOf: triggersOf, wrongSide, heldAgainst, coinFree, joinCheck, clearLeftovers, allPositions,
    ready, approvalsPending: approvals.isPending,
    attested, attestOpen: Boolean(attestThen), requireAttest, confirmAttest, cancelAttest: () => setAttestThen(null),
    busy, enable, openCall, cashOut, bankHalf, saveFinish,
    /** Spot USDC a default account can't trade with yet, and the one-tap switch to one balance (trading key, no signature). */
    spotWaiting, unifySpot,
    /** Runs something with the account wallet's signer (Auto trading uses it to approve the server key). */
    withWallet,
    builderRate, feeRate, freeLeft: () => (builderConfigured() ? freePerpsLeft() : 0),
  };
}
