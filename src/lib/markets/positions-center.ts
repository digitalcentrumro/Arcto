import { coinLabel, type Position } from '../hyperliquid';
import { bucketById } from '../perps-app/buckets';
import type { Share } from './engine/shares';
import { normalizeGroupId, parseCloid } from './engine/tags';
import { shareOwnMoney, shareTriggers, type LiveOpenOrder, type ShareTriggers } from './live-account-state';
import { modeById, type ModeId } from './registry';

/**
 * Positions control center (owner, 5 Dec 2026: "a control center for his positions across everything"), phase 1 shares
 * (docs/phase1-shares-design.md decision 10): ONE row per coin (the trade Hyperliquid holds: total size, profit/loss,
 * distance to liquidation, leverage), its shares listed under it (which product holds how much, from what entry, with
 * what result), and the coin's waiting orders. Pure: the page (components/positions/PositionsCenter.tsx) feeds it the
 * live account feed (lib/markets/live-account.ts) and the shares (live-account.ts liveSharesOf: the feed's fills, the
 * server's rows for trades older than them).
 *
 * Closing: a share closes on its own (reduce-only of its size, tagged with its mode + group: the fills then say whose
 * share shrank); "Close BTC" closes the whole trade. A share opened outside the app can't be told apart in the fills
 * once it shares the coin, so it closes only with the whole trade. Harvest's stop also sells its spot coins: never closed
 * here, its page is one click away.
 */

export type Owner = ModeId | 'other';

/** Target / stop editing here: only where the product's own page sets them the same way (Calls) and elsewhere. Other
 *  products manage their own triggers (Steps, Lifeline, Shield…): their page is one click away. */
export const TPSL_OWNERS: ReadonlySet<Owner> = new Set<Owner>(['calls', 'other']);
/** Products whose own stop does more than close the perp (Harvest also sells its spot coins): never closed here, nor by
 *  Close all; the row links to the product instead (review, 5 Dec: closing only the short would leave the coins unhedged). */
export const STOP_IN_PAGE: ReadonlySet<Owner> = new Set<Owner>(['harvest']);
/** Products whose orders go out through lib/hyperliquid.ts without the F3 engine (and "other"): the engine's testnet-first
 *  guard (engine-client.ts ENGINE_MAINNET_ALLOWED) applies to every other product's share. */
export const PLAIN_OWNERS: ReadonlySet<Owner> = new Set<Owner>(['calls', 'packs', 'other']);

export type Trigger = { oid: number; px: number };

/** The coin's trade, as Hyperliquid holds it. */
export type CenterLeg = {
  coin: string;
  side: 'up' | 'down';
  /** Signed size in coins (negative = short). */
  size: number;
  valueUsd: number;
  entryPx: number;
  /** Position value ÷ size. */
  markPx: number;
  pnlUsd: number;
  /** Return on the margin, %. */
  roe: number;
  leverage: number;
  liquidationPx: number | null;
  /** How far the price can move against the position before liquidation, as a fraction of the price (0.12 = 12%). */
  liqDistance: number | null;
  marginUsd: number;
  isolated: boolean;
  tp: Trigger | null;
  sl: Trigger | null;
};

/** One product's share of a coin's trade. */
export type CenterShare = {
  key: string;
  coin: string;
  owner: Owner;
  groupId: string | null;
  /** Signed size in coins. */
  size: number;
  valueUsd: number;
  entryPx: number;
  markPx: number;
  /** The share's result: its size × (mark − its entry). */
  pnlUsd: number;
  /** What the share put in: its own money (stored at its claim, live-account-state.ts shareOwnMoney), else its pro-rata
   *  part of the trade's margin (older shares). */
  putInUsd: number;
  /** The leverage the share acts like, when it is its own (stored); null = the trade's. */
  leverage: number | null;
  /** 0 when unknown. */
  openedAt: number;
  /** The trade's opening fill wasn't read: the whole position is "other" until it can be checked. */
  unattributed: boolean;
  /** The share's own target / stop orders (first of each shown; all replaced on a save). */
  tp: Trigger | null;
  sl: Trigger | null;
  triggers: ShareTriggers;
  /** Closes on its own (a reduce-only of its size, tagged). False: Harvest (its page), an unattributed position, or a
   *  share opened elsewhere next to others (only "Close BTC" closes it). */
  closable: boolean;
  /** Target / stop editable here. */
  tpsl: boolean;
  /** Stopped only in its product's page (Harvest). */
  stopInPage: boolean;
  /** The basket's own name, from this browser's records (shareTitle): a pack's ("Majors"), a blend's saved name ("My AI
   *  mix"), an A vs B pair ("BTC vs ETH", Up first). Null: no name known (the row shows the product alone). */
  groupName: string | null;
};

export type CenterOrder = { oid: number; coin: string; side: 'up' | 'down'; price: number; sizeUsd: number; cloid: string | null };
export type CenterWaiting = { key: string; owner: Owner; groupId: string | null; orders: CenterOrder[] };

export type CenterCoin = {
  coin: string;
  /** null: only waiting orders on the coin. */
  trade: CenterLeg | null;
  shares: CenterShare[];
  waiting: CenterWaiting[];
  /** Our reduce-only trigger orders on the coin (any product): removed after the whole trade closes. */
  triggerOids: number[];
  /** "Close BTC": `whole` = one reduce-only of the whole position; else these shares one by one (`kept` stay: Harvest,
   *  and a share opened elsewhere next to it). */
  close: { whole: boolean; shares: CenterShare[]; kept: Owner[] };
  /** Earliest share (0 when unknown). */
  openedAt: number;
};

export type Center = {
  coins: CenterCoin[];
  totals: { pnlUsd: number; marginUsd: number; valueUsd: number; positions: number; orders: number };
};

const finite = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

export const ownerName = (owner: Owner) => (owner === 'other' ? 'Opened elsewhere' : modeById(owner)?.name ?? owner);

/** A share's row title: the product, and the basket's own name when known ("Basket · Majors", "A vs B · BTC vs ETH"). */
export const shareTitle = (share: Pick<CenterShare, 'owner' | 'groupName'>) =>
  (share.groupName ? `${ownerName(share.owner)} · ${share.groupName}` : ownerName(share.owner));

/** Basket names kept in this browser, by group id: packs (their bucket's name) and blends (their saved trade name). */
export type GroupNames = { packs?: ReadonlyMap<string, string>; blend?: ReadonlyMap<string, string> };

/**
 * The names a browser knows for its baskets, from the records the products already keep: a pack's record (use-buckets:
 * groupId + bucketId → the bucket's name) and a blend's saved trade (blend/logic.ts BlendTrade: groupId + name). Group
 * ids normalized, so a lookup by a share's group always matches.
 */
export function groupNamesFrom(records: {
  packs?: ReadonlyArray<{ groupId?: string | null; bucketId?: string | null }> | null;
  blend?: ReadonlyArray<{ groupId: string; name: string }> | null;
}): GroupNames {
  const packs = new Map<string, string>();
  for (const record of records.packs ?? []) {
    const name = bucketById(record.bucketId)?.name;
    if (record.groupId && name) packs.set(normalizeGroupId(record.groupId), name);
  }
  const blend = new Map<string, string>();
  for (const trade of records.blend ?? []) if (trade.groupId && trade.name) blend.set(normalizeGroupId(trade.groupId), trade.name);
  return { packs, blend };
}

const lookup = (map: ReadonlyMap<string, string> | undefined, groupId: string | null) => {
  if (!map || !groupId) return null;
  const key = normalizeGroupId(groupId);
  if (map.has(key)) return map.get(key)!;
  for (const [id, name] of map) if (normalizeGroupId(id) === key) return name;
  return null;
};

/** Names each basket share (packs, blend: from `names`; A vs B: its pair across coins, "BTC vs ETH" with Up first). */
function nameGroups(coins: readonly CenterCoin[], names: GroupNames | undefined) {
  const pairs = new Map<string, { up: string[]; down: string[] }>();
  for (const coin of coins) for (const share of coin.shares) {
    if (share.owner !== 'rivals' || !share.groupId || share.unattributed) continue;
    const key = normalizeGroupId(share.groupId);
    const pair = pairs.get(key) ?? { up: [], down: [] };
    (share.size >= 0 ? pair.up : pair.down).push(share.coin);
    pairs.set(key, pair);
  }
  for (const coin of coins) for (const share of coin.shares) {
    if (share.unattributed) continue;
    if (share.owner === 'packs') share.groupName = lookup(names?.packs, share.groupId);
    else if (share.owner === 'blend') share.groupName = lookup(names?.blend, share.groupId);
    else if (share.owner === 'rivals' && share.groupId) {
      const pair = pairs.get(normalizeGroupId(share.groupId));
      share.groupName = pair && pair.up.length === 1 && pair.down.length === 1 ? `${coinLabel(pair.up[0])} vs ${coinLabel(pair.down[0])}` : null;
    }
  }
}

/** Target and stop per coin: reduce-only trigger orders (same rule as lib/hyperliquid.ts tpslFromOrders). */
export function triggersByCoin(orders: readonly LiveOpenOrder[] | null | undefined): Map<string, { tp: Trigger | null; sl: Trigger | null }> {
  const out = new Map<string, { tp: Trigger | null; sl: Trigger | null }>();
  for (const order of orders ?? []) {
    if (!order.isTrigger || !order.reduceOnly) continue;
    const type = String(order.orderType ?? '');
    const kind = type.startsWith('Take Profit') ? 'tp' : type.startsWith('Stop') ? 'sl' : null;
    if (!kind) continue;
    const entry = out.get(order.coin) ?? { tp: null, sl: null };
    entry[kind] = { oid: order.oid, px: Number(order.triggerPx) };
    out.set(order.coin, entry);
  }
  return out;
}

export function legOf(position: Position, triggers?: { tp: Trigger | null; sl: Trigger | null }): CenterLeg {
  const size = finite(position.size);
  const valueUsd = Math.abs(finite(position.valueUsd));
  const markPx = size ? valueUsd / Math.abs(size) : 0;
  const liq = position.liquidationPx != null && Number.isFinite(position.liquidationPx) && position.liquidationPx > 0 ? position.liquidationPx : null;
  // Long: liquidated below; short: above. A liquidation price on the wrong side (stale) reads as 0 room.
  const room = liq != null && markPx > 0 ? (size > 0 ? markPx - liq : liq - markPx) / markPx : null;
  return {
    coin: position.coin, side: size > 0 ? 'up' : 'down', size, valueUsd, entryPx: finite(position.entryPx), markPx,
    pnlUsd: finite(position.pnlUsd), roe: finite(position.roe), leverage: finite(position.leverage), liquidationPx: liq,
    liqDistance: room == null ? null : Math.max(0, room), marginUsd: finite(position.marginUsd), isolated: Boolean(position.isolated),
    tp: triggers?.tp ?? null, sl: triggers?.sl ?? null,
  };
}

const shareKeyOf = (coin: string, owner: Owner, groupId: string | null) => `${coin}|${owner}:${groupId ?? ''}`;

/** A share's own money (stored at its claim), or null: "other" and unattributed shares never have any. */
const ownMoneyOf = (leg: CenterLeg, share: Share) => (share.mode !== 'other' && !share.unattributed
  ? shareOwnMoney(share, leg.entryPx, leg.isolated ? leg.leverage : null) : null);

/** One share as shown: value and result at the trade's mark, from the share's own entry. */
function centerShare(leg: CenterLeg, share: Share, all: readonly Share[], orders: readonly LiveOpenOrder[] | null | undefined, address: string | null): CenterShare {
  const owner: Owner = share.mode;
  const size = finite(share.size);
  const entryPx = share.entryPx > 0 ? share.entryPx : leg.entryPx;
  const part = leg.size ? Math.min(1, Math.abs(size) / Math.abs(leg.size)) : 0;
  const pnlUsd = leg.markPx > 0 && entryPx > 0 ? size * (leg.markPx - entryPx) : leg.pnlUsd * part;
  const triggers = shareTriggers(orders, address, share, all);
  const unattributed = Boolean(share.unattributed);
  const alone = all.length === 1;
  const stopInPage = STOP_IN_PAGE.has(owner);
  const own = ownMoneyOf(leg, share);
  // Without its own money: its size's part of what the trade's margin holds beyond the shares that know theirs (all
  // unknown = today's pro-rata part).
  const others = all.map((one) => ({ one, money: ownMoneyOf(leg, one) }));
  const knownUsd = others.reduce((sum, item) => sum + (item.money?.marginUsd ?? 0), 0);
  const unknownSize = others.reduce((sum, item) => sum + (item.money ? 0 : Math.abs(finite(item.one.size))), 0);
  const restUsd = unknownSize > 0 ? Math.max(0, leg.marginUsd - knownUsd) * (Math.abs(size) / unknownSize) : 0;
  return {
    key: shareKeyOf(share.coin, owner, share.groupId), coin: share.coin, owner, groupId: share.groupId,
    size, valueUsd: Math.abs(size) * leg.markPx, entryPx, markPx: leg.markPx, pnlUsd,
    putInUsd: own ? own.marginUsd : restUsd, leverage: own ? own.leverage : null,
    openedAt: finite(share.openedAt), unattributed,
    tp: triggers.tp[0] ?? null, sl: triggers.sl[0] ?? null, triggers,
    closable: !stopInPage && !unattributed && (owner !== 'other' ? Boolean(share.groupId) : alone),
    // Elsewhere: untagged triggers can't be told apart from other shares' in the fills, so only while it holds it all.
    tpsl: !stopInPage && TPSL_OWNERS.has(owner) && (owner !== 'other' ? Boolean(share.groupId) && !unattributed : alone),
    groupName: null,
    stopInPage,
  };
}

/**
 * Every coin the account holds or has waiting orders on. `shares`: per held coin (liveSharesOf); a held coin with none
 * (not computed yet) shows as one unattributed "Opened elsewhere" share of the whole position.
 */
export function buildCenter(input: {
  address: string | null;
  positions: readonly Position[] | null | undefined;
  shares: ReadonlyMap<string, readonly Share[]> | null | undefined;
  orders: readonly LiveOpenOrder[] | null | undefined;
  /** Basket names known in this browser (groupNamesFrom): each basket share gets its own name (shareTitle). */
  names?: GroupNames;
}): Center {
  const address = input.address?.toLowerCase() ?? null;
  const coins = new Map<string, CenterCoin>();
  const coinOf = (coin: string) => {
    const known = coins.get(coin);
    if (known) return known;
    const created: CenterCoin = { coin, trade: null, shares: [], waiting: [], triggerOids: [], close: { whole: false, shares: [], kept: [] }, openedAt: 0 };
    coins.set(coin, created);
    return created;
  };

  for (const position of input.positions ?? []) {
    if (!finite(position.size)) continue;
    const leg = legOf(position);
    const entry = coinOf(position.coin);
    entry.trade = leg;
    const known = input.shares?.get(position.coin) ?? [];
    const list: readonly Share[] = known.length ? known : [{ coin: position.coin, mode: 'other', groupId: null, size: leg.size, entryPx: leg.entryPx, openedAt: 0, lastFillAt: 0, unattributed: true }];
    entry.shares = list.map((share) => centerShare(leg, share, list, input.orders, address));
    const times = entry.shares.map((share) => share.openedAt).filter((time) => time > 0);
    entry.openedAt = times.length ? Math.min(...times) : 0;
    const stays = entry.shares.filter((share) => share.stopInPage);
    entry.close = stays.length
      ? {
        whole: false,
        shares: entry.shares.filter((share) => share.closable),
        kept: [...new Set(entry.shares.filter((share) => !share.closable).map((share) => share.owner))],
      }
      : { whole: true, shares: entry.shares, kept: [] };
  }

  let orderCount = 0;
  const waiting = new Map<string, CenterWaiting>();
  for (const order of input.orders ?? []) {
    if (order.isTrigger && order.reduceOnly) {
      if (parseCloid(order.cloid ?? null, address)) coinOf(order.coin).triggerOids.push(order.oid);
      continue;
    }
    // Waiting orders: opening (not reduce-only) orders that aren't triggers.
    if (order.reduceOnly || order.isTrigger) continue;
    const tag = parseCloid(order.cloid ?? null, address);
    const owner: Owner = tag?.mode ?? 'other';
    const groupId = tag?.groupId ?? null;
    const key = shareKeyOf(order.coin, owner, groupId);
    const price = Number(order.limitPx);
    let entry = waiting.get(key);
    if (!entry) {
      entry = { key, owner, groupId, orders: [] };
      waiting.set(key, entry);
      coinOf(order.coin).waiting.push(entry);
    }
    entry.orders.push({ oid: order.oid, coin: order.coin, side: order.side === 'B' ? 'up' : 'down', price, sizeUsd: Number(order.sz) * price, cloid: order.cloid ?? null });
    orderCount += 1;
  }

  nameGroups([...coins.values()], input.names);

  // A coin with only our stale triggers (no trade, no waiting orders) isn't shown.
  const list = [...coins.values()].filter((coin) => coin.trade || coin.waiting.length)
    .sort((a, b) => Number(Boolean(b.trade)) - Number(Boolean(a.trade)) || b.openedAt - a.openedAt || (b.trade?.valueUsd ?? 0) - (a.trade?.valueUsd ?? 0) || a.coin.localeCompare(b.coin));
  const trades = list.flatMap((coin) => (coin.trade ? [coin.trade] : []));
  return {
    coins: list,
    totals: {
      pnlUsd: trades.reduce((sum, leg) => sum + leg.pnlUsd, 0),
      marginUsd: trades.reduce((sum, leg) => sum + leg.marginUsd, 0),
      valueUsd: trades.reduce((sum, leg) => sum + leg.valueUsd, 0),
      positions: trades.length,
      orders: orderCount,
    },
  };
}

/** One word for how close a position is to liquidation: calm above 25%, watch from 10%, danger under 10%. */
export function liqTone(distance: number | null): 'calm' | 'watch' | 'danger' | 'none' {
  if (distance == null) return 'none';
  if (distance < 0.1) return 'danger';
  if (distance < 0.25) return 'watch';
  return 'calm';
}

/** Checks a target / stop pair for a position before it is sent: target on the winning side of the price, stop on the
 *  losing side (and before liquidation). Returns one short line, or null when fine. */
export function tpslProblem(leg: Pick<CenterLeg, 'side' | 'markPx' | 'liquidationPx'>, tp: number | null, sl: number | null): string | null {
  const long = leg.side === 'up';
  if (tp != null && !(tp > 0)) return 'Enter a target price.';
  if (sl != null && !(sl > 0)) return 'Enter a stop price.';
  if (tp != null && leg.markPx > 0 && (long ? tp <= leg.markPx : tp >= leg.markPx)) return long ? 'Target must be above the price.' : 'Target must be below the price.';
  if (sl != null && leg.markPx > 0 && (long ? sl >= leg.markPx : sl <= leg.markPx)) return long ? 'Stop must be below the price.' : 'Stop must be above the price.';
  if (sl != null && leg.liquidationPx != null && (long ? sl <= leg.liquidationPx : sl >= leg.liquidationPx)) return 'Stop is past liquidation.';
  return null;
}
