import type { ModeId } from '../registry';
import { shareKey, type Share } from './shares';
import { parseCloid } from './tags';

/**
 * Trigger sweep (review 6 Dec 2026, finding 1). PURE: no network.
 *
 * A share's target and stop are two SEPARATE reduce-only orders sized to the share (grouping 'na', tagged with its mode +
 * group; never 'positionTpsl'). Hyperliquid doesn't tie them to the share: when A's target fires, A's stop stays on the
 * book at A's old size and would later sell B's share; after a pro-rata shrink (a manual close on Hyperliquid, a partial
 * liquidation) every trigger is bigger than its share. The sweep plans, for each of OUR tagged reduce-only orders
 * (triggers and resting limit closes; address-checked cloids; untagged and legacy whole-position ones are never touched):
 *  - its (mode, group) share is gone (no share, under one size step, or the coin is flat) → cancel. One exception: a flat
 *    coin where that group still has an opening order resting (a ladder waiting to fill) keeps it (a reduce-only order
 *    does nothing on a flat coin; any open of another product cancels it first);
 *  - it closes the wrong way for its share (a leftover of an earlier trade) → cancel;
 *  - the share's orders of one kind (tp, sl, limit close) add up to more than the share + one size step → each is
 *    cancelled and re-placed at its part of the share (pro rata, rounded DOWN to the step: one order = the share size),
 *    same trigger price, kind, limit price and tag (mode + group + leg; a new nonce). A part under one step is cancelled.
 * Orders are never grown. A coin is left for a later sweep while anything on it is fresh (an order placed or a fill
 * within `settleMs`: the feed may not show the fill that made the share yet), and whenever its shares aren't known from
 * the fills (unattributed, or not computed).
 *
 * Executors (browser: lib/markets/trigger-sweep-client.ts; server: src/server/markets-trigger-sweep.ts) place the new
 * order FIRST, then cancel the old one (as everywhere else in the app: a failed send never leaves a share unprotected;
 * for an instant both are on the book), and log what they did.
 */

/** Anything placed or filled on a coin this recently waits for the next sweep. */
export const SWEEP_SETTLE_MS = 20_000;

/** An open order as frontendOpenOrders gives it (the live feed's LiveOpenOrder fits). */
export type SweepOrder = {
  coin: string;
  oid: number;
  cloid?: string | null;
  side?: string;
  sz: string | number;
  limitPx?: string | number;
  triggerPx?: string | number;
  isTrigger?: boolean;
  reduceOnly?: boolean;
  isPositionTpsl?: boolean;
  orderType?: string;
  tif?: string | null;
  /** When it was placed (ms). */
  timestamp?: number;
};

export type SweepKind = 'tp' | 'sl' | 'close';
type Tag = { mode: ModeId; groupId: string; leg: number };

export type SweepAction =
  | ({ type: 'cancel'; coin: string; oid: number; kind: SweepKind; reason: 'share-gone' | 'wrong-side' | 'too-small' } & Tag)
  | ({
    type: 'resize'; coin: string; oid: number; kind: SweepKind; reason: 'too-big';
    /** The order's size now and the size it is re-placed at (coins, on the step). */
    from: number; size: number;
    isBuy: boolean; limitPx: string;
    /** null: a resting reduce-only limit close (re-placed with `tif`). */
    trigger: { triggerPx: string; isMarket: boolean; tpsl: 'tp' | 'sl' } | null;
    tif: 'Gtc' | 'Alo';
  } & Tag);

export const kindOfOrder = (order: Pick<SweepOrder, 'isTrigger' | 'orderType'>): SweepKind | null => {
  const type = String(order.orderType ?? '');
  if (order.isTrigger) return type.startsWith('Take Profit') ? 'tp' : type.startsWith('Stop') ? 'sl' : null;
  return type === 'Limit' || type === '' ? 'close' : null;
};

const floorTo = (value: number, decimals: number) => Math.floor(value * 10 ** decimals + 1e-6) / 10 ** decimals;

export function planTriggerSweep(input: {
  address: string;
  /** Signed size held per coin (the live feed's held sizes, or clearinghouseState). */
  held: ReadonlyMap<string, number>;
  /** Shares per held coin, from the fills (computeShares / liveShares). A held coin missing here is skipped. */
  shares: ReadonlyMap<string, readonly Share[]>;
  orders: readonly SweepOrder[];
  /** szDecimals of a coin; a coin without it is skipped. */
  szDecimals: (coin: string) => number | undefined;
  now: number;
  /** Newest fill time per coin (fills within settleMs leave the coin for later). */
  lastFillAt?: ReadonlyMap<string, number>;
  settleMs?: number;
}): SweepAction[] {
  const settle = input.settleMs ?? SWEEP_SETTLE_MS;
  const address = input.address.toLowerCase();
  const actions: SweepAction[] = [];
  const ours = input.orders.flatMap((order) => {
    if (!order || !order.reduceOnly || order.isPositionTpsl) return [];
    const tag = parseCloid(order.cloid ?? null, address);
    const kind = kindOfOrder(order);
    const size = Number(order.sz);
    return tag && kind && size > 0 && Number.isInteger(order.oid) ? [{ order, tag, kind, size }] : [];
  });
  const coins = [...new Set(ours.map((item) => item.order.coin))].sort();
  for (const coin of coins) {
    const decimals = input.szDecimals(coin);
    if (decimals == null || !Number.isInteger(decimals) || decimals < 0) continue;
    const step = 10 ** -decimals;
    const onCoin = input.orders.filter((order) => order?.coin === coin);
    // Anything fresh on the coin (an order just placed, a fill the shares may not show yet): next sweep.
    if (onCoin.some((order) => Number(order.timestamp) > input.now - settle)) continue;
    if ((input.lastFillAt?.get(coin) ?? 0) > input.now - settle) continue;
    const items = ours.filter((item) => item.order.coin === coin);
    const size = input.held.get(coin) ?? 0;
    const tagOf = (item: (typeof items)[number]): Tag => ({ mode: item.tag.mode, groupId: item.tag.groupId, leg: item.tag.leg });
    const cancel = (item: (typeof items)[number], reason: 'share-gone' | 'wrong-side' | 'too-small') => actions.push({ type: 'cancel', coin, oid: item.order.oid, kind: item.kind, reason, ...tagOf(item) });

    if (!size || !Number.isFinite(size)) {
      // Flat: nothing to protect. A group with an opening order still resting here keeps its orders for that fill.
      const waiting = new Set(onCoin.flatMap((order) => {
        if (order.reduceOnly) return [];
        const tag = parseCloid(order.cloid ?? null, address);
        return tag ? [shareKey(tag.mode, tag.groupId)] : [];
      }));
      for (const item of items) if (!waiting.has(shareKey(item.tag.mode, item.tag.groupId))) cancel(item, 'share-gone');
      continue;
    }
    const list = input.shares.get(coin);
    if (!list || !list.length || list.some((share) => share.unattributed)) continue;

    const groups = new Map<string, { share: Share; kind: SweepKind; items: typeof items }>();
    for (const item of items) {
      if (item.order.side !== 'A' && item.order.side !== 'B') continue;
      const share = list.find((one) => one.mode !== 'other' && shareKey(one.mode, one.groupId) === shareKey(item.tag.mode, item.tag.groupId));
      if (!share || Math.abs(share.size) < step - 1e-12) { cancel(item, 'share-gone'); continue; }
      // A reduce-only order closes a long by selling ('A') and a short by buying ('B').
      if ((item.order.side === 'B') !== (share.size < 0)) { cancel(item, 'wrong-side'); continue; }
      const key = `${shareKey(share.mode, share.groupId)}|${item.kind}`;
      const group = groups.get(key) ?? { share, kind: item.kind, items: [] };
      group.items.push(item);
      groups.set(key, group);
    }
    for (const { share, items: group } of groups.values()) {
      const total = group.reduce((sum, item) => sum + item.size, 0);
      const shareSize = Math.abs(share.size);
      if (!(total > shareSize + step + 1e-12)) continue;
      for (const item of group) {
        const part = floorTo((item.size * shareSize) / total, decimals);
        if (part < step - 1e-12) { cancel(item, 'too-small'); continue; }
        if (part >= item.size - 1e-12) continue;
        const trigger = item.order.isTrigger && (item.kind === 'tp' || item.kind === 'sl')
          ? { triggerPx: String(item.order.triggerPx), isMarket: /Market$/.test(String(item.order.orderType ?? '')), tpsl: item.kind }
          : null;
        if (item.order.isTrigger && !(Number(item.order.triggerPx) > 0)) continue;
        if (!(Number(item.order.limitPx) > 0)) continue;
        actions.push({
          type: 'resize', coin, oid: item.order.oid, kind: item.kind, reason: 'too-big', from: item.size, size: part,
          isBuy: item.order.side === 'B', limitPx: String(item.order.limitPx), trigger, tif: item.order.tif === 'Alo' ? 'Alo' : 'Gtc', ...tagOf(item),
        });
      }
    }
  }
  return actions;
}

/** One line per action for the logs (no secrets; the address is the caller's). */
export const sweepLine = (action: SweepAction) => (action.type === 'cancel'
  ? `cancel ${action.coin} ${action.kind} oid ${action.oid} (${action.mode}, ${action.reason})`
  : `resize ${action.coin} ${action.kind} oid ${action.oid} ${action.from} → ${action.size} (${action.mode})`);
