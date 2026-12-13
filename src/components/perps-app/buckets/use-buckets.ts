import { useEffect, useMemo, useState } from 'react';
import { claimTaggedOpen } from '../../../lib/markets/tagged-open';
import { resyncLive } from '../../../lib/markets/live-account';
import {
  cancelOrders, closedInFull, closeShare, coinLabel, ensureDexAbstraction, filledSizeOf, placeOrder, setLeverage, setShareTpsl, shareSizeText, updateIsolatedMargin, type Market, type Position,
} from '../../../lib/hyperliquid';
import { ownShare, shareOf, type Share } from '../../../lib/markets/engine/shares';
import { makeCloid } from '../../../lib/markets/engine/tags';
import { reportTrade } from '../../../lib/first-trade';
import { track } from '../../../lib/analytics';
import { friendlyWalletError } from '../../../lib/wallet-errors';
import { bucketById, groupPositions, legTargets, pruneRecords, type BucketPlan, type BucketRecord } from '../../../lib/perps-app/buckets';
import { closedToast } from '../../../lib/perps-app/words';
import { useToast } from '../../ToastProvider';
import type { PerpsData } from '../use-perps-data';

/* ---------- Which open trades belong to which bucket: kept in this browser, per account ---------- */

const EVENT = 'arcto:perps-buckets';
const storeKey = (user: string) => `arcto:perps-buckets:${user.toLowerCase()}`;
const NO_RECORDS: BucketRecord[] = [];

function readRecords(user: string | null): BucketRecord[] {
  if (!user) return NO_RECORDS;
  try {
    const parsed = JSON.parse(localStorage.getItem(storeKey(user)) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((r) => r && typeof r.bucketId === 'string' && Array.isArray(r.legs)) : NO_RECORDS;
  } catch { return NO_RECORDS; }
}

function writeRecords(user: string, records: BucketRecord[]) {
  try { localStorage.setItem(storeKey(user), JSON.stringify(records.slice(0, 40))); } catch { /* this visit only */ }
  window.dispatchEvent(new CustomEvent(EVENT));
}

/** The bucket records for the signed-in account, kept in step across components and tabs (Baskets reads the packs'
 *  names from them). */
export function useRecords(user: string | null) {
  const [records, setRecords] = useState<BucketRecord[]>(() => readRecords(user));
  useEffect(() => {
    setRecords(readRecords(user));
    const reload = () => setRecords(readRecords(user));
    window.addEventListener(EVENT, reload);
    window.addEventListener('storage', reload);
    return () => { window.removeEventListener(EVENT, reload); window.removeEventListener('storage', reload); };
  }, [user]);
  return records;
}

/** Open trades grouped by bucket (TradeCards uses `groups` for bucket cards and `loose` for single cards). */
export function useBucketGroups(data: PerpsData) {
  const records = useRecords(data.user);
  // Coins whose trade is gone are marked closed (only once the account has loaded, and not right after opening).
  useEffect(() => {
    if (!data.user || !data.account || !records.length) return;
    const next = pruneRecords(records, data.positions);
    if (next !== records) writeRecords(data.user, next);
  }, [data.user, data.account, data.positions, records]);
  return useMemo(() => groupPositions(records, data.positions), [records, data.positions]);
}

/** Fill details from Hyperliquid's order response (same as the single-trade path). */
function filledOf(result: unknown) {
  const filled = (result as { response?: { data?: { statuses?: Array<{ filled?: { totalSz?: string; avgPx?: string } }> } } })?.response?.data?.statuses?.[0]?.filled;
  return { px: Number(filled?.avgPx) || 0, size: Number(filled?.totalSz) || 0 };
}

const names = (coins: string[]) => coins.map(coinLabel).join(', ');

/** A pack's record also keeps its Packs group (phase 1 shares: the pack closes only its own share of each coin). Records
 *  from before have none: their share is the largest Packs share of the coin. */
type PackRecord = BucketRecord & { groupId?: string };
/** Share P&L at the coin's mark (a pack's part of a trade another product shares). */
const sharePnl = (share: Share, markPx: number) => (markPx > 0 && share.entryPx > 0 ? share.size * (markPx - share.entryPx) : 0);

/**
 * Opening and cashing out a bucket. Same Hyperliquid calls as a single trade (use-perps-data openCall/cashOut): the
 * trading key sets each coin's isolated leverage, sends an IOC market order (1% slippage) with the builder fee, then sets
 * that coin's take profit / stop loss as trigger orders on Hyperliquid, so nothing on our side has to watch them.
 */
export function useBucketActions(data: PerpsData) {
  const notify = useToast();
  const [busy, setBusy] = useState<string | null>(null);

  /** After an action: the live account feed reads REST once now (lib/markets/live-account.ts). */
  const refresh = () => { void resyncLive(data.user); };

  async function openBucket(bucketId: string, plan: BucketPlan) {
    const user = data.user;
    const bucket = bucketById(bucketId);
    if (!user || !bucket || !plan.legs.length) return false;
    setBusy('open');
    const failed: string[] = [];
    let firstError: unknown = null;
    const fail = (coin: string, cause: unknown) => { failed.push(coin); firstError ??= cause; };
    const filled: Array<{ market: Market; leverage: number; stopPct: number; px: number; size: number; notional: number }> = [];
    let groupId = '';
    const joined = new Map<string, { leverage: number; isolated: boolean } | null>();
    try {
      // Stocks and metals (HIP-3) need the unified account once; the trading key switches it on.
      if (plan.legs.some((leg) => (leg.market as Market).dex)) {
        try { await ensureDexAbstraction(user); } catch { /* their orders fail below and are listed */ }
      }
      // 0 · shares (phase 1): same direction only, then claim the pack's share of each coin first (each claim with its
      // side; refused → nothing is sent); orders carry the pack's tag.
      const coins = plan.legs.map((leg) => leg.coin);
      const side = plan.isLong ? 'up' as const : 'down' as const;
      const against = data.wrongSide(coins.map((coin) => ({ coin, side })));
      if (against) { notify(against, 'error'); return false; }
      // A pack always opens new shares: never joining a trade on cross margin or one with a legacy whole-position
      // target/stop (the engine's rules; review 6 Dec, findings 5–6).
      const joins = new Map<string, Awaited<ReturnType<PerpsData['joinCheck']>>>();
      for (const coin of coins) {
        const join = await data.joinCheck(coin, null);
        if (join.problem) { notify(join.problem, 'error'); return false; }
        joins.set(coin, join);
      }
      // Each claim also says what the leg puts in and the leverage its share acts like (display only): joining a coin
      // held at a lower isolated leverage, the order's margin is taken at that one.
      const claim = await claimTaggedOpen('packs', user, plan.legs.map((leg) => {
        const join = joins.get(leg.coin);
        const acts = join?.isolated && join.leverage >= 1 && join.leverage < leg.leverage ? join.leverage : leg.leverage;
        return { coin: leg.coin, side, marginUsd: leg.notional / acts, leverage: acts };
      }));
      groupId = claim.groupId;
      const cloidOf = (coin: string) => claim.cloids[coins.indexOf(coin)];
      // 1 · leverage for every free coin first, so the orders go out close together. A coin with a trade (or waiting
      // opening orders) keeps its leverage: the pack's share joins it (one leverage per coin).
      const ready: typeof plan.legs = [];
      for (const leg of plan.legs) {
        const market = data.marketByName.get(leg.coin);
        if (!market) { failed.push(leg.coin); continue; }
        if (!data.coinFree(leg.coin)) { joined.set(leg.coin, joins.get(leg.coin) ?? null); ready.push(leg); continue; }
        // A free coin: leftovers of any product go first (they would act on the new trade), then the pack's leverage.
        try { await data.clearLeftovers(market); await setLeverage(user, market, leg.leverage, false); ready.push(leg); } catch (cause) { fail(leg.coin, cause); }
      }
      // 2 · market orders.
      for (const leg of ready) {
        const market = data.marketByName.get(leg.coin)!;
        try {
          const result = await placeOrder(user, market, { isBuy: plan.isLong, sizeUsd: leg.notional, type: 'market', cloid: cloidOf(leg.coin) });
          const fill = filledOf(result);
          const size = Math.abs(fill.size || leg.size);
          filled.push({ market, leverage: leg.leverage, stopPct: leg.stopPct, px: fill.px || market.markPx, size: plan.isLong ? size : -size, notional: leg.notional });
          reportTrade(user, 'perps', leg.notional, `${plan.isLong ? 'Long' : 'Short'} ${market.name} ${leg.leverage}× · ${bucket.name} bucket`);
          // Joined a trade at a higher isolated leverage: add margin so this share's margin is what was put in.
          const coin = joined.get(leg.coin);
          if (coin?.isolated && coin.leverage > leg.leverage && fill.size > 0) {
            const value = size * (fill.px || market.markPx);
            const extra = Math.floor((value / leg.leverage - value / coin.leverage) * 100) / 100;
            if (extra >= 0.01) await updateIsolatedMargin(user, market, plan.isLong, extra).catch(() => undefined);
          }
        } catch (cause) { fail(leg.coin, cause); }
      }
      // Legs that never went out (leverage or order refused) free their coins; filled legs keep their claims.
      const notSent = coins.map((_, leg) => leg).filter((leg) => failed.includes(coins[leg]));
      if (notSent.length) void claim.release(notSent);
      if (filled.length) {
        const record: PackRecord = {
          groupId,
          id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
          bucketId, isLong: plan.isLong, openedAt: Date.now(), targetPct: plan.targetPct, stopPct: plan.stopPct,
          legs: filled.map((leg) => ({ coin: leg.market.name })),
        };
        writeRecords(user, [record, ...readRecords(user)]);
        track('perps_order_placed', {
          coin: bucket.id, side: plan.isLong ? 'long' : 'short', type: 'market', view: 'bucket', legs: filled.length, failed: failed.length,
          goal: plan.targetPct > 0, floor: plan.stopPct > 0,
        });
      }
      // 3 · each coin's target and stop, from its own fill price: reduce-only triggers sized to the pack's share (this
      // fill), tagged with the pack's group, so they never close another product's share.
      const unprotected: string[] = [];
      for (const leg of filled) {
        const { goalPx, floorPx } = legTargets(leg.px, plan.isLong, leg.leverage, plan.targetPct, leg.stopPct);
        if (!goalPx && !floorPx) continue;
        const index = coins.indexOf(leg.market.name);
        try {
          await setShareTpsl(user, leg.market, { coin: leg.market.name, size: leg.size }, { tpPx: goalPx, slPx: floorPx }, null,
            (kind) => makeCloid({ mode: 'packs', groupId, leg: Math.min(255, index + (kind === 'tp' ? 64 : 128)), address: user }));
        } catch { unprotected.push(leg.market.name); }
      }
      refresh();
      // One short line, never two: what opened, what didn't.
      if (!filled.length) notify(`Not opened · ${friendlyWalletError(firstError)}`, 'error');
      else if (failed.length) notify(`${filled.length} of ${plan.legs.length} open · ${names(failed)} failed`, 'info', 'fill');
      else if (unprotected.length) notify(`${bucket.name} open · no target profit on ${names(unprotected)}`, 'info', 'fill');
      else notify(`You’re in · ${bucket.name} ${plan.isLong ? 'Up' : 'Down'} · ${filled.length} coins`, 'success', 'fill');
      return filled.length > 0;
    } catch (cause) { notify(cause instanceof Error && cause.name === 'CoinInUseError' ? cause.message : friendlyWalletError(cause), 'error'); return false; }
    finally { setBusy(null); }
  }

  /**
   * Cashes out a pack: on each coin, only the pack's share (its group; old records: the largest Packs share), with a
   * reduce-only IOC sized to it and tagged with its group; a share closed in full takes its target/stop with it. Other
   * products' shares of the coins stay.
   */
  async function cashOutBucket(record: BucketRecord, legs: Position[]) {
    const user = data.user;
    if (!user || !legs.length) return false;
    setBusy(`close:${record.id}`);
    const failed: string[] = [];
    const groupId = (record as PackRecord).groupId;
    let pnl = 0;
    try {
      for (const position of legs) {
        const market = data.marketByName.get(position.coin);
        const share = data.shares ? (groupId ? ownShare(data.shares, position.coin, 'packs', groupId) : shareOf(data.shares, position.coin, 'packs')) : null;
        if (!market || !share || !share.groupId || share.unattributed) { failed.push(position.coin); continue; }
        try {
          const lines = data.shareTriggersOf(share);
          const cloid = makeCloid({ mode: 'packs', groupId: share.groupId, leg: 0, address: user });
          // A share under half a size step rounds to nothing: nothing to send, it counts as closed (its triggers go).
          const sent = Number(shareSizeText(share.size, market.szDecimals));
          const filled = sent > 0 ? filledSizeOf(await closeShare(user, market, share, cloid)) : 0;
          pnl += sharePnl(share, market.markPx);
          // What is left under one size step counts as closed (the send was rounded to the step).
          if (!closedInFull(share.size, filled, market.szDecimals)) { failed.push(position.coin); continue; }
          await cancelOrders(user, market, [...lines.tp, ...lines.sl].map((order) => order.oid)).catch(() => undefined);
        } catch { failed.push(position.coin); }
      }
      refresh();
      if (failed.length === legs.length) notify(`Not closed · ${names(failed)}`, 'error');
      else if (failed.length) notify(`${names(failed)} still open · try again`, 'info');
      else notify(closedToast(pnl), 'success', pnl >= 0 ? 'profit' : 'loss');
      return failed.length === 0;
    } finally { setBusy(null); }
  }

  /**
   * Changes an open basket's target profit and stop loss (owner, 7 Dec 2026: users couldn't change them after opening).
   * On each coin the basket's own share gets new reduce-only triggers from its own entry and leverage, tagged with the
   * basket's group as at opening; the new ones go out before the old ones are cancelled (setShareTpsl), so a coin is
   * never left unprotected. 0 removes that side. A stop that would sit past the coin's liquidation is pulled inside it.
   */
  async function setBucketTargets(record: BucketRecord, legs: Position[], targetPct: number, stopPct: number) {
    const user = data.user;
    if (!user || !legs.length) return false;
    setBusy(`targets:${record.id}`);
    const failed: string[] = [];
    let pulled = false;
    const groupId = (record as PackRecord).groupId;
    try {
      for (const position of legs) {
        const market = data.marketByName.get(position.coin);
        const share = data.shares ? (groupId ? ownShare(data.shares, position.coin, 'packs', groupId) : shareOf(data.shares, position.coin, 'packs')) : null;
        if (!market || !share || !share.groupId || share.unattributed || !(share.entryPx > 0)) { failed.push(position.coin); continue; }
        const lev = position.leverage || 1;
        let { goalPx, floorPx } = legTargets(share.entryPx, record.isLong, lev, targetPct, stopPct);
        const liq = position.liquidationPx;
        if (floorPx != null && liq != null && liq > 0 && (record.isLong ? floorPx <= liq : floorPx >= liq)) {
          floorPx = share.entryPx + (liq - share.entryPx) * 0.9;
          pulled = true;
        }
        const lines = data.shareTriggersOf(share);
        const index = Math.max(0, record.legs.findIndex((leg) => leg.coin === position.coin));
        try {
          await setShareTpsl(user, market, { coin: share.coin, size: share.size }, { tpPx: goalPx, slPx: floorPx }, { tp: lines.tp, sl: lines.sl },
            (kind) => makeCloid({ mode: 'packs', groupId: share.groupId!, leg: Math.min(255, index + (kind === 'tp' ? 64 : 128)), address: user }));
        } catch { failed.push(position.coin); }
      }
      if (failed.length < legs.length) {
        writeRecords(user, readRecords(user).map((entry) => (entry.id === record.id ? { ...entry, targetPct, stopPct } : entry)));
      }
      refresh();
      if (failed.length === legs.length) notify(`Not changed · ${names(failed)}`, 'error');
      else if (failed.length) notify(`${names(failed)} not changed · try again`, 'info');
      else notify(pulled ? 'Saved · stop set just inside the end price' : 'Target and stop saved', 'success');
      return failed.length === 0;
    } finally { setBusy(null); }
  }

  return { busy, openBucket, cashOutBucket, setBucketTargets };
}
