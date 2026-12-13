import { coinsAgainst, type HlFill, type HlOpenOrder, type HlPosition } from '../engine/ownership';
import { GROUPED_MODES, computeShares, shareKey, type Share } from '../engine/shares';
import { normalizeGroupId } from '../engine/tags';
import type { ModePosition } from '../engine/types';
import type { ModeId } from '../registry';

/**
 * Phase 1 · shares on the mode pages (docs/phase1-shares-design.md). PURE: no React, no network.
 *
 * Hyperliquid keeps one position per coin; several products may hold a share of it, all in the same direction. A page
 * shows and closes ONLY its own share: its size, its entry, its result (mark − share entry) × share size. Where the
 * share comes from, first that works:
 *  1. the live fills (engine/shares.ts computeShares over the account's recent fills, with the table rows): exact when
 *     the trade's opening fill is in the read;
 *  2. the rows' own `size` / `entryPx` (the server's reconcile view, or the live merge, when they carry them);
 *  3. the coin's rows name ONE share only (not resting): that share holds the whole trade.
 * Otherwise the page doesn't know its share and shows none (the engine still sizes every close to the share itself).
 */

/** A position as the pages have it (lib/hyperliquid Position, rivals/market-data ModeAccountPosition). */
export type AccountPositionLike = {
  coin: string;
  size: number;
  entryPx: number;
  pnlUsd?: number;
  valueUsd?: number;
  leverage?: number;
  liquidationPx?: number | null;
  marginUsd?: number;
};

export type ShareInput = {
  /** Every row of the account on this network, all modes (useModeEngine().positions). */
  rows?: readonly ModePosition[] | null;
  /** The account's open positions. */
  positions: readonly AccountPositionLike[];
  /** The account's recent fills (live feed) and its address: shares from the fills when given. */
  fills?: readonly HlFill[] | null;
  address?: string | null;
};

/** One share a mode holds, ready to show. */
export type HeldShare = {
  coin: string;
  mode: ModeId;
  /** 14 hex, or null when the row had none. */
  groupId: string | null;
  /** Signed, in coins. */
  size: number;
  /** The share's own entry (0 = unknown). */
  entryPx: number;
  openedAt: number;
  /** The coin's mark (from the position), null when unknown. */
  markPx: number | null;
  /** |size| × mark (or the position's value × part). */
  valueUsd: number;
  /** (mark − share entry) × share size; the position's result × part when either price is unknown. */
  pnlUsd: number;
  /** The share's part of the coin's trade (0..1). */
  part: number;
  /** The coin's trade (one per coin): leverage, liquidation price, its margin × part. */
  leverage?: number;
  liquidationPx: number | null;
  marginUsd: number | null;
};

/** The coin's mark from a position: value ÷ size, else entry + result ÷ size. Null when neither is known. */
export function markOf(position: AccountPositionLike): number | null {
  const size = Math.abs(position.size);
  if (!(size > 0)) return null;
  if (position.valueUsd !== undefined && Math.abs(position.valueUsd) > 0) return Math.abs(position.valueUsd) / size;
  if (position.pnlUsd !== undefined && Number.isFinite(position.pnlUsd) && position.entryPx > 0) {
    const mark = position.entryPx + position.pnlUsd / position.size;
    return mark > 0 ? mark : null;
  }
  return null;
}

type Raw = { groupId: string | null; size: number; entryPx: number; openedAt: number };
const group = (groupId: string | null | undefined) => (groupId ? normalizeGroupId(groupId) : null);

/** The raw shares `mode` holds on one held coin (see the order at the top). */
function rawShares(position: AccountPositionLike, mode: ModeId, input: ShareInput, computed: Map<string, Share[]> | null): Raw[] {
  const coinRows = (input.rows ?? []).filter((row) => row.coin === position.coin);
  const sign = Math.sign(position.size);
  const list = computed?.get(position.coin);
  if (list && list.length && !list.some((share) => share.unattributed)) {
    return list.filter((share) => share.mode === mode).map((share) => {
      const row = coinRows.find((r) => r.mode === mode && shareKey(r.mode, r.groupId ?? null) === shareKey(mode, share.groupId));
      return { groupId: share.groupId, size: share.size, entryPx: share.entryPx, openedAt: row?.openedAt || share.openedAt };
    });
  }
  // The rows carry sizes (server reconcile with fills, or the live merge): the ones on the trade's side count.
  const sized = coinRows.filter((row) => typeof row.size === 'number' && Number.isFinite(row.size) && Math.sign(row.size) === sign);
  if (sized.length) {
    return sized.filter((row) => row.mode === mode).map((row) => ({
      groupId: group(row.groupId), size: sign * Math.min(Math.abs(row.size!), Math.abs(position.size)),
      entryPx: row.entryPx && row.entryPx > 0 ? row.entryPx : position.entryPx, openedAt: row.openedAt,
    }));
  }
  // Nothing sized: one holder (by its rows) holds the whole trade; several = unknown (none shown).
  const holders = coinRows.filter((row) => !row.resting);
  const keys = new Set(holders.map((row) => shareKey(row.mode, row.groupId ?? null)));
  if (keys.size === 1 && holders[0].mode === mode) {
    return [{ groupId: group(holders[0].groupId), size: position.size, entryPx: position.entryPx, openedAt: Math.min(...holders.map((row) => row.openedAt)) }];
  }
  return [];
}

/** Every share `mode` holds on the account (one per coin + group), biggest value first. */
export function modeShares(input: ShareInput, mode: ModeId): HeldShare[] {
  const held = input.positions.filter((p) => p.size !== 0 && Number.isFinite(p.size));
  if (!held.length) return [];
  let computed: Map<string, Share[]> | null = null;
  if (input.fills && input.fills.length && input.address) {
    try {
      computed = computeShares({ address: input.address, positions: held.map((p): HlPosition => ({ coin: p.coin, size: p.size, entryPx: p.entryPx })), fills: input.fills, rows: input.rows ?? [] });
    } catch { computed = null; }
  }
  const out: HeldShare[] = [];
  for (const position of held) {
    const mark = markOf(position);
    for (const raw of rawShares(position, mode, input, computed)) {
      if (!raw.size || Math.sign(raw.size) !== Math.sign(position.size)) continue;
      const part = Math.min(1, Math.abs(raw.size) / Math.abs(position.size));
      const entryPx = raw.entryPx > 0 ? raw.entryPx : 0;
      const pnlUsd = mark !== null && entryPx > 0 ? (mark - entryPx) * raw.size : (position.pnlUsd ?? 0) * part;
      const valueUsd = mark !== null ? Math.abs(raw.size) * mark : Math.abs(position.valueUsd ?? 0) * part;
      out.push({
        coin: position.coin, mode, groupId: raw.groupId, size: raw.size, entryPx, openedAt: raw.openedAt, markPx: mark, valueUsd, pnlUsd, part,
        ...(position.leverage !== undefined ? { leverage: position.leverage } : {}),
        liquidationPx: position.liquidationPx ?? null,
        marginUsd: position.marginUsd !== undefined && position.marginUsd > 0 ? position.marginUsd * part : null,
      });
    }
  }
  return out.sort((a, b) => b.valueUsd - a.valueUsd);
}

/**
 * One share of `mode` on a coin, as the engine picks the share it closes (engine/shares.ts ownShare): grouped modes
 * (Packs, Rivals, Steps, Blend) exactly (mode, group); the others their exact group when given and found, else their
 * largest share on the coin.
 */
export function pickShare(shares: readonly HeldShare[], coin: string, mode: ModeId, groupId?: string | null): HeldShare | null {
  const list = shares.filter((share) => share.coin === coin && share.mode === mode);
  const key = groupId ? normalizeGroupId(groupId) : null;
  const exact = key ? list.find((share) => share.groupId === key) ?? null : null;
  if (exact || (GROUPED_MODES.has(mode) && key)) return exact;
  return list.reduce<HeldShare | null>((best, share) => (!best || Math.abs(share.size) > Math.abs(best.size) ? share : best), null);
}

/** A resting order as the pages have it: Hyperliquid's ('B' / 'A') or rivals/market-data's ('up' / 'down'). */
export type OrderLike = { coin: string; side?: 'B' | 'A' | 'up' | 'down' | string; reduceOnly?: boolean; isTrigger?: boolean; cloid?: string | null };
const toHlOrder = (order: OrderLike): HlOpenOrder => {
  const side = order.side === 'B' || order.side === 'up' ? 'B' as const : order.side === 'A' || order.side === 'down' ? 'A' as const : undefined;
  return { coin: order.coin, cloid: order.cloid ?? null, reduceOnly: Boolean(order.reduceOnly), isTrigger: Boolean(order.isTrigger), ...(side ? { side } : {}) };
};

/**
 * The legs that would go against a coin's trade or its waiting opening orders, with the engine's own line ("You're Up on
 * BTC. Pick Up, or close it first."): the only thing that stops a product on a coin another product holds.
 */
export function legsAgainst(legs: ReadonlyArray<{ coin: string; side: 'up' | 'down' }>, positions: readonly AccountPositionLike[], orders: readonly OrderLike[] | null | undefined = []): Array<{ coin: string; message: string }> {
  return coinsAgainst(legs, positions.map((p): HlPosition => ({ coin: p.coin, size: p.size })), (orders ?? []).map(toHlOrder));
}

/** The first wrong-side line for these legs, or null. */
export const againstLine = (legs: ReadonlyArray<{ coin: string; side: 'up' | 'down' }>, positions: readonly AccountPositionLike[], orders?: readonly OrderLike[] | null) =>
  legsAgainst(legs, positions, orders)[0]?.message ?? null;

/** The direction of the coin's trade ('up' = long), null when flat. */
export function tradeSide(positions: readonly AccountPositionLike[], coin: string): 'up' | 'down' | null {
  const size = positions.find((p) => p.coin === coin)?.size ?? 0;
  return size > 0 ? 'up' : size < 0 ? 'down' : null;
}
