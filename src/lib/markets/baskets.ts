import { coinLabel } from '../hyperliquid';
import { normalizeGroupId } from './engine/tags';
import { ownerName, type CenterCoin, type Owner } from './positions-center';
import type { ModeId } from './registry';
import { coinTradeOf } from './trade-screen';

/**
 * Phase 3: Baskets (docs/phase3-baskets-design.md). PURE: the page's rules, no React, no network.
 * tests/baskets.test.ts covers it.
 *
 * One page, two tabs, each today's product reused with its own order path and tag (no new order code):
 *  - Ready-made     → Packs  (BucketTicket → use-buckets openBucket: claim + tag 'packs', lib/hyperliquid.ts)
 *  - Build your own → Blend  (BlendMode → useModeEngine('blend').submit: F3 engine, testnet-first guard, tag 'blend')
 * A vs B (Rivals) lives on Trade since round 3 (one home per product); old ?tab=versus links move there (`basketsMoved`).
 * "Your baskets" lists every open group of the two (phase 1 shares) and closes it through its product's own close path.
 *
 * Leverage on held coins (phase 1 decision 6, phase 2): Hyperliquid has ONE leverage per coin. A leg on a coin that is
 * already held never sets it: the order goes at the coin's leverage, and margin is added after the fill when the coin's
 * is higher than the leg's (Packs: use-buckets; Blend, Rivals: the engine). A leg planned ABOVE the coin's leverage would
 * therefore lock up more than its share of the amount (notional ÷ the coin's lower leverage). On this page every leg is
 * capped at its held coin's leverage (`heldLeverages` + `capLeverage`; Rivals caps the pair at its lower held leg, so
 * both sides stay the same size), and one short line says so ("BTC joins at 2×", `joinCapLine`).
 */

export { BASKETS_META, BASKETS_PATH, basketsHref, isBasketsPath, type BasketTab } from './baskets-path';
import type { BasketTab } from './baskets-path';

export const BASKET_TABS: ReadonlyArray<{ id: BasketTab; label: string; mode: ModeId }> = [
  { id: 'ready', label: 'Ready-made', mode: 'packs' },
  { id: 'build', label: 'Build your own', mode: 'blend' },
];
/** The products whose open groups are baskets (Packs, Blend; an A vs B pair is Trade's since round 3). */
export const BASKET_MODES: ReadonlySet<Owner> = new Set<Owner>(BASKET_TABS.map((tab) => tab.mode));

/** `?tab=build` (anything else: Ready-made). */
export function basketTabFrom(search: string): BasketTab {
  return new URLSearchParams(search.startsWith('?') ? search.slice(1) : search).get('tab') === 'build' ? 'build' : 'ready';
}

/**
 * Round 3: A vs B left Baskets. An old `/baskets?tab=versus…` address → Trade's A vs B, every other param kept (?market=,
 * ?tail=, ?ref=…). Null: the address stays on Baskets.
 */
export function basketsMoved(search: string): string | null {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  if (params.get('tab') !== 'versus') return null;
  params.delete('tab');
  params.delete('what');
  const rest = params.toString();
  return `/trade?what=versus${rest ? `&${rest}` : ''}`;
}

/* ---------- Leverage on held coins ---------- */

type PositionLike = { coin: string; size: number; leverage?: number | null; isolated?: boolean };

/** Every held coin's leverage (any product, one per coin on Hyperliquid), as the Trade screen reads it (coinTradeOf). */
export function heldLeverages(positions: readonly PositionLike[] | null | undefined): Map<string, number> {
  const out = new Map<string, number>();
  for (const position of positions ?? []) {
    if (out.has(position.coin)) continue;
    const trade = coinTradeOf([{ coin: position.coin, size: position.size, leverage: Number(position.leverage) || 1, isolated: Boolean(position.isolated) }], position.coin);
    if (trade) out.set(position.coin, trade.leverage);
  }
  return out;
}

/** A leg's leverage: what it wants, never above its held coin's (no cap: as wanted). Always a whole number ≥ 1. */
export function capLeverage(wanted: number, cap: number | null | undefined): number {
  const want = Math.max(1, Math.floor(wanted) || 1);
  return cap != null && Number.isFinite(cap) && cap >= 1 ? Math.min(want, Math.max(1, Math.round(cap))) : want;
}

/** The one line for legs held down to their coin's leverage: "BTC joins at 2×", "BTC, ETH join at 2×",
 *  "BTC joins at 2× · ETH at 3×". Null when none. */
export function joinCapLine(capped: ReadonlyArray<{ coin: string; leverage: number }>): string | null {
  if (!capped.length) return null;
  const list = capped.map((leg) => ({ name: coinLabel(leg.coin), leverage: Math.max(1, Math.round(leg.leverage)) }));
  if (list.length === 1) return `${list[0].name} joins at ${list[0].leverage}×`;
  if (list.every((leg) => leg.leverage === list[0].leverage)) return `${list.map((leg) => leg.name).join(', ')} join at ${list[0].leverage}×`;
  return `${list[0].name} joins at ${list[0].leverage}× · ${list.slice(1).map((leg) => `${leg.name} at ${leg.leverage}×`).join(' · ')}`;
}

/** A vs B: both legs go at one leverage (same size each side), so the pair is held to its LOWER held leg. Null when
 *  neither coin is held. */
export function pairHeldCap(held: ReadonlyMap<string, number>, up: string, down: string): { coin: string; leverage: number } | null {
  const legs = [up, down].flatMap((coin) => (held.has(coin) ? [{ coin, leverage: held.get(coin)! }] : []));
  if (!legs.length) return null;
  return legs.reduce((low, leg) => (leg.leverage < low.leverage ? leg : low));
}

/* ---------- Your baskets ---------- */

export type BasketRow = {
  key: string;
  owner: 'packs' | 'blend' | 'rivals';
  /** Normalized group id; null: shares opened without a group (they close only from Positions). */
  groupId: string | null;
  name: string;
  /** Coins in the group, Up legs first (each side A to Z). */
  coins: string[];
  /** What the group put in (its shares' own money, else their pro-rata part of each trade's margin). */
  putInUsd: number;
  pnlUsd: number;
  /** A coin of the group that another product (or another group) also holds: "BTC also in Calls". */
  also: Array<{ coin: string; owners: string[] }>;
  /** Earliest share (0 when unknown). */
  openedAt: number;
  /** Closes through its product's own path (needs a group). */
  closable: boolean;
};

/**
 * Every open basket (Packs, Blend, Rivals groups) from the phase 1 shares the Positions page builds (positions-center.ts
 * buildCenter): one row per group. Names: a pack's (its bucket's, from this browser's records), a blend's saved trade
 * name, a pair's "BTC vs ETH" (Up first); else the coins.
 */
export function basketRows(coins: readonly CenterCoin[], names: { packs?: ReadonlyMap<string, string>; blend?: ReadonlyMap<string, string> } = {}): BasketRow[] {
  const groups = new Map<string, BasketRow & { up: string[]; down: string[] }>();
  const nameOf = (map: ReadonlyMap<string, string> | undefined, groupId: string | null) => {
    if (!map || !groupId) return null;
    for (const [id, name] of map) if (normalizeGroupId(id) === groupId) return name;
    return null;
  };
  for (const coin of coins) {
    for (const share of coin.shares) {
      if (!BASKET_MODES.has(share.owner) || share.unattributed) continue;
      const owner = share.owner as BasketRow['owner'];
      const groupId = share.groupId ? normalizeGroupId(share.groupId) : null;
      const key = `${owner}:${groupId ?? `solo:${share.coin}`}`;
      let row = groups.get(key);
      if (!row) {
        row = { key, owner, groupId, name: '', coins: [], putInUsd: 0, pnlUsd: 0, also: [], openedAt: 0, closable: Boolean(groupId), up: [], down: [] };
        groups.set(key, row);
      }
      if (!row.up.includes(share.coin) && !row.down.includes(share.coin)) (share.size >= 0 ? row.up : row.down).push(share.coin);
      row.putInUsd += Number.isFinite(share.putInUsd) ? share.putInUsd : 0;
      row.pnlUsd += Number.isFinite(share.pnlUsd) ? share.pnlUsd : 0;
      if (share.openedAt > 0) row.openedAt = row.openedAt ? Math.min(row.openedAt, share.openedAt) : share.openedAt;
      const others = coin.shares.filter((other) => other.key !== share.key).map((other) => ownerName(other.owner));
      if (others.length && !row.also.some((entry) => entry.coin === share.coin)) row.also.push({ coin: share.coin, owners: [...new Set(others)] });
    }
  }
  return [...groups.values()].map(({ up, down, ...row }) => {
    const byName = (x: string, y: string) => coinLabel(x).localeCompare(coinLabel(y));
    up.sort(byName);
    down.sort(byName);
    const list = [...up, ...down];
    const labels = list.map(coinLabel);
    const name = row.owner === 'packs' ? nameOf(names.packs, row.groupId)
      : row.owner === 'blend' ? nameOf(names.blend, row.groupId)
      : up.length === 1 && down.length === 1 ? `${coinLabel(up[0])} vs ${coinLabel(down[0])}` : null;
    return { ...row, coins: list, name: name ?? labels.join(' · ') };
  }).sort((a, b) => b.openedAt - a.openedAt || a.key.localeCompare(b.key));
}

/** "BTC also in Calls · ETH also in Steps, Blend". Null when no coin is shared. */
export function alsoLine(also: BasketRow['also']): string | null {
  return also.length ? also.map((entry) => `${coinLabel(entry.coin)} also in ${entry.owners.join(', ')}`).join(' · ') : null;
}
