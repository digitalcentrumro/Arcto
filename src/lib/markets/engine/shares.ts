import type { ModeId } from '../registry';
import type { HlFill, HlPosition } from './ownership';
import { normalizeGroupId, parseCloid } from './tags';
import type { ModePosition } from './types';

/**
 * Phase 1 · shares (docs/phase1-shares-design.md, decisions 1–3). PURE: no network.
 *
 * Hyperliquid keeps ONE position per coin per account. Several (mode, group) shares may hold it, all in the same
 * direction (phase 1). A share's size is never stored: it comes from the account's fills. Walk the coin's fills of the
 * CURRENT trade (from its opening fill: start 0, or a flip through 0) in time order:
 *   - our tagged fill (cloid with this account's check bytes) that grows the trade → that share grows; its entry is the
 *     weighted average of its growing fills;
 *   - our tagged fill that shrinks the trade → that share shrinks, capped at its size; the overflow shrinks the other
 *     shares pro rata;
 *   - an untagged fill that grows → the "other" share (opened outside the app);
 *   - an untagged fill that shrinks (a manual close on Hyperliquid, a liquidation) → every share shrinks pro rata.
 * A TWAP slice carries no cloid: a fill whose `twapId` was recorded on a share row (rows' `twapIds`, verified by the
 * server against Hyperliquid's twapHistory) counts as tagged with that row's mode + group.
 * At the end the shares are scaled so their sum equals the Hyperliquid position (rounding, missed fills). A held coin
 * whose opening fill is not in the read (older than Hyperliquid's history or the read): when the table has exactly one
 * confirmed row on the coin (not a claim), that share holds the whole position (a long-held Cruise trade stays
 * closable); otherwise it is one "other" share of the whole position (`unattributed`): nothing proves who holds it, so
 * no mode may close it. Position 0 → no shares.
 */

/** Modes whose legs belong together (a basket, a pair, a ladder): their share is (mode, group) exactly. The other modes
 *  keep one share per coin: an add or a close without the exact group uses the mode's share on the coin. */
export const GROUPED_MODES: ReadonlySet<ModeId> = new Set<ModeId>(['packs', 'rivals', 'steps', 'blend']);

export type Share = {
  coin: string;
  mode: ModeId | 'other';
  /** 14 hex (normalizeGroupId) for our modes; null for "other". */
  groupId: string | null;
  /** Signed, in coins (> 0 long / Up, < 0 short / Down). */
  size: number;
  /** Weighted average of the share's growing fills (0 = unknown). */
  entryPx: number;
  /** Time of the share's first growing fill in this trade (0 = unknown). */
  openedAt: number;
  /** Time of the last fill that changed the share (0 = unknown). */
  lastFillAt: number;
  /** The trade's opening fill was not in the read: the whole position is "other" until it can be checked. */
  unattributed?: true;
  /** (optional, display only) What the user put in (USD) and the leverage the share acts like, from its server row
   *  (live-account-state.ts attachShareInputs). Never used for orders. */
  marginUsd?: number;
  leverage?: number;
};

export type SharesByCoin = ReadonlyMap<string, readonly Share[]>;
type SharesInput = SharesByCoin | readonly Share[];

/** Shares below this many coins are gone (floating-point dust from pro-rata shrinks). */
const DUST = 1e-12;
const clean = (value: number) => Math.round(value * 1e10) / 1e10;

/** True when the fill opens a trade: it starts from 0, or flips the position through 0. */
export function fillOpens(fill: HlFill): boolean {
  const start = Number(fill.startPosition);
  const size = Number(fill.sz);
  if (!Number.isFinite(start) || !(size > 0)) return false;
  const end = start + (fill.side === 'B' ? size : -size);
  return start === 0 || (start > 0 && end < 0) || (start < 0 && end > 0);
}

export const shareKey = (mode: ModeId | 'other', groupId: string | null | undefined) => (mode === 'other' ? 'other' : `${mode}:${groupId ? normalizeGroupId(groupId) : ''}`);

type Running = { mode: ModeId | 'other'; groupId: string | null; size: number; cost: number; grown: number; openedAt: number; lastFillAt: number; order: number };

const fillEnd = (fill: HlFill) => Number(fill.startPosition) + (fill.side === 'B' ? 1 : -1) * Number(fill.sz);
const nearly = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
const tidOf = (fill: HlFill) => { const tid = Number(fill.tid); return fill.tid != null && Number.isFinite(tid) ? tid : null; };

/**
 * One coin's fills in the order they happened, whatever order they came in (the live feed keeps them newest first with
 * same-millisecond ties by tid DESC; userFillsByTime oldest first): by time; within one millisecond (a market order
 * filling several resting orders) first by trade id ascending, then as a CHAIN of startPositions: the first fill is the
 * one no other fill of that millisecond ends at, each next one starts where the previous ended. A broken chain (missed
 * fill) goes on in trade-id order. Pure; never drops a fill.
 */
export function orderFills(fills: readonly HlFill[]): HlFill[] {
  const base = fills.map((fill, index) => ({ fill, index })).sort((a, b) => {
    const time = (Number(a.fill.time) || 0) - (Number(b.fill.time) || 0);
    if (time) return time;
    const ta = tidOf(a.fill);
    const tb = tidOf(b.fill);
    if (ta != null && tb != null && ta !== tb) return ta - tb;
    return a.index - b.index;
  }).map(({ fill }) => fill);
  const out: HlFill[] = [];
  for (let i = 0; i < base.length;) {
    let j = i + 1;
    while (j < base.length && (Number(base[j].time) || 0) === (Number(base[i].time) || 0)) j += 1;
    if (j - i === 1) { out.push(base[i]); i = j; continue; }
    const left = base.slice(i, j);
    // A fill some other fill of this millisecond ends at is not the first of the chain.
    const follows = (fill: HlFill) => left.some((other) => other !== fill && nearly(fillEnd(other), Number(fill.startPosition)));
    let current: HlFill | undefined = left.find((fill) => !follows(fill)) ?? left[0];
    while (current) {
      out.push(current);
      left.splice(left.indexOf(current), 1);
      if (!left.length) break;
      const end = fillEnd(current);
      current = left.find((fill) => nearly(Number(fill.startPosition), end)) ?? left.find((fill) => !follows(fill)) ?? left[0];
    }
    i = j;
  }
  return out;
}

/** A share row's recorded TWAPs (server-verified twapIds; `twapId` is the single form). */
export type TwapRow = { coin: string; mode: ModeId | 'other'; groupId?: string | null; twapId?: number | null; twapIds?: readonly number[] | null };
type Tag = { mode: ModeId; groupId: string };
const twapKey = (coin: string, twapId: number) => `${coin}|${twapId}`;

/** Pure: (coin, twapId) → the (mode, group) of the row that recorded it ("other" rows never tag). */
export function twapTags(rows: readonly TwapRow[] | undefined): Map<string, Tag> {
  const tags = new Map<string, Tag>();
  for (const row of rows ?? []) {
    if (row.mode === 'other' || !row.groupId) continue;
    const ids = [...(row.twapIds ?? []), ...(row.twapId != null ? [row.twapId] : [])];
    for (const id of ids) {
      if (!Number.isSafeInteger(id) || id < 0) continue;
      const key = twapKey(row.coin, id);
      if (!tags.has(key)) tags.set(key, { mode: row.mode, groupId: normalizeGroupId(row.groupId) });
    }
  }
  return tags;
}

/** The fill's tag: its cloid (ours for this address), else its recorded TWAP. */
function fillTag(fill: HlFill, address: string, twaps: ReadonlyMap<string, Tag>): Tag | null {
  const tag = parseCloid(fill.cloid, address);
  if (tag) return tag;
  const id = fill.twapId == null ? NaN : Number(fill.twapId);
  return Number.isSafeInteger(id) && id >= 0 ? twaps.get(twapKey(fill.coin, id)) ?? null : null;
}

/** One coin's shares from its fills (see the rules above). `position` is the coin's Hyperliquid position (size ≠ 0). */
function coinShares(address: string, position: HlPosition, fills: readonly HlFill[], twaps: ReadonlyMap<string, Tag> = new Map()): Share[] {
  const coin = position.coin;
  const target = Math.abs(position.size);
  const sign = Math.sign(position.size);
  const fallbackPx = position.entryPx && position.entryPx > 0 ? position.entryPx : 0;
  const whole = (openedAt = 0): Share[] => [{ coin, mode: 'other', groupId: null, size: position.size, entryPx: fallbackPx, openedAt, lastFillAt: openedAt, unattributed: true }];
  // The order they happened in, whatever order they came in (orderFills: time, then trade id and startPosition chain).
  const own = orderFills(fills.filter((fill) => fill.coin === coin));
  let start = -1;
  own.forEach((fill, i) => { if (fillOpens(fill)) start = i; });
  if (start < 0) return whole();

  const shares = new Map<string, Running>();
  let order = 0;
  let direction = 0;
  const shrinkAll = (amount: number, time: number, except?: string) => {
    const others = [...shares.entries()].filter(([key]) => key !== except);
    const total = others.reduce((sum, [, share]) => sum + share.size, 0);
    if (!(total > 0) || !(amount > DUST)) return;
    const part = Math.min(1, amount / total);
    for (const [, share] of others) { share.size -= share.size * part; share.lastFillAt = time; }
  };
  for (let i = start; i < own.length; i += 1) {
    const fill = own[i];
    const size = Number(fill.sz);
    const time = Number(fill.time) || 0;
    if (!(size > 0)) continue;
    const delta = fill.side === 'B' ? size : -size;
    let grows: number;
    let shrinks: number;
    if (i === start) {
      // The opening fill: a flip grows the new trade by what is past 0.
      const end = Number(fill.startPosition) + delta;
      direction = Math.sign(end);
      grows = Math.abs(end);
      shrinks = 0;
    } else if (Math.sign(delta) === direction) { grows = size; shrinks = 0; }
    else { grows = 0; shrinks = size; }
    const tag = fillTag(fill, address, twaps);
    const key = tag ? shareKey(tag.mode, tag.groupId) : 'other';
    if (grows > 0) {
      const px = Number(fill.px) > 0 ? Number(fill.px) : fallbackPx;
      let share = shares.get(key);
      if (!share) {
        share = { mode: tag ? tag.mode : 'other', groupId: tag ? tag.groupId : null, size: 0, cost: 0, grown: 0, openedAt: time, lastFillAt: time, order: order++ };
        shares.set(key, share);
      }
      share.size += grows;
      share.cost += grows * px;
      share.grown += grows;
      share.lastFillAt = time;
    }
    if (shrinks > 0) {
      const share = tag ? shares.get(key) : undefined;
      if (share) {
        const take = Math.min(shrinks, share.size);
        share.size -= take;
        share.lastFillAt = time;
        shrinkAll(shrinks - take, time, key);
      } else {
        shrinkAll(shrinks, time);
      }
    }
    for (const [name, share] of shares) if (share.size <= DUST) shares.delete(name);
  }

  const openedAt = Number(own[start].time) || 0;
  // The walk must end on the position's side with something in it; otherwise the fills don't explain it (missed fills).
  const total = [...shares.values()].reduce((sum, share) => sum + share.size, 0);
  if (direction !== sign || !(total > DUST)) return whole(openedAt);
  const scale = target / total;
  const list = [...shares.values()].sort((a, b) => a.openedAt - b.openedAt || a.order - b.order);
  const result: Share[] = list.map((share) => ({
    coin, mode: share.mode, groupId: share.groupId, size: sign * clean(share.size * scale),
    entryPx: share.grown > 0 && share.cost > 0 ? share.cost / share.grown : fallbackPx, openedAt: share.openedAt, lastFillAt: share.lastFillAt,
  }));
  // The sum must be the position exactly: the largest share takes the rounding remainder.
  const largest = result.reduce((best, share, i) => (Math.abs(share.size) > Math.abs(result[best].size) ? i : best), 0);
  const rest = result.reduce((sum, share, i) => (i === largest ? sum : sum + share.size), 0);
  result[largest] = { ...result[largest], size: clean(position.size - rest) };
  return result.filter((share) => Math.abs(share.size) > DUST);
}

/**
 * Every held coin's shares (coins with no position have none). Fills must cover each trade from its opening fill
 * (userFillsByTime, paged; an incomplete read throws before this). Cloids count as ours only with this account's check
 * bytes (parseCloid with the address).
 */
export function computeShares(input: {
  address: string; positions: readonly HlPosition[]; fills: readonly HlFill[];
  /** (optional) The share table: decides a position whose opening fill isn't in `fills` (one confirmed row → its share).
   *  Its rows' recorded TWAPs tag their slice fills. */
  rows?: readonly ModePosition[];
  /** (optional) Rows used ONLY for their recorded TWAPs (no say on unattributed positions). */
  twapRows?: readonly TwapRow[];
}): Map<string, Share[]> {
  const result = new Map<string, Share[]>();
  const twaps = twapTags([...(input.rows ?? []), ...(input.twapRows ?? [])]);
  for (const position of input.positions) {
    if (!position.size || !Number.isFinite(position.size)) continue;
    let shares = coinShares(input.address, position, input.fills, twaps);
    if (shares.length === 1 && shares[0].unattributed && input.rows) {
      const rows = input.rows.filter((row) => row.coin === position.coin && row.source !== 'claim');
      const keys = new Set(rows.map((row) => shareKey(row.mode, row.groupId ?? null)));
      if (keys.size === 1) {
        const row = rows[0];
        shares = [{ ...shares[0], mode: row.mode, groupId: row.mode === 'other' || !row.groupId ? null : normalizeGroupId(row.groupId), openedAt: row.openedAt, lastFillAt: 0 }];
        delete shares[0].unattributed;
      }
    }
    result.set(position.coin, shares);
  }
  return result;
}

const listOf = (shares: SharesInput, coin: string): readonly Share[] => (Array.isArray(shares)
  ? (shares as readonly Share[]).filter((share) => share.coin === coin)
  : (shares as SharesByCoin).get(coin) ?? []);

/** The coin's shares (empty when the coin has no position). */
export const sharesOf = (shares: SharesInput, coin: string): readonly Share[] => listOf(shares, coin);

/**
 * One share of a coin: with `groupId`, exactly (mode, group); without, the mode's largest share on the coin. "other"
 * ignores the group.
 */
export function shareOf(shares: SharesInput, coin: string, mode: ModeId | 'other', groupId?: string | null): Share | null {
  const list = listOf(shares, coin).filter((share) => share.mode === mode);
  if (mode === 'other') return list[0] ?? null;
  if (groupId) {
    const key = normalizeGroupId(groupId);
    return list.find((share) => share.groupId === key) ?? null;
  }
  return list.reduce<Share | null>((best, share) => (!best || Math.abs(share.size) > Math.abs(best.size) ? share : best), null);
}

/**
 * The share a mode adds to or closes: grouped modes (Packs, Rivals, Steps, Blend) exactly (mode, group); the others their
 * exact share when it exists, else their largest share on the coin (one Calls share per coin, as adds reuse its group).
 * An unattributed position never belongs to a mode.
 */
export function ownShare(shares: SharesInput, coin: string, mode: ModeId, groupId?: string | null): Share | null {
  const exact = groupId ? shareOf(shares, coin, mode, groupId) : null;
  if (exact || GROUPED_MODES.has(mode)) return exact;
  return shareOf(shares, coin, mode);
}

/** The direction of the coin's trade from its shares ('up' = long), or null when it has none. */
export function sharesSide(shares: SharesInput, coin: string): 'up' | 'down' | null {
  const total = listOf(shares, coin).reduce((sum, share) => sum + share.size, 0);
  return total > 0 ? 'up' : total < 0 ? 'down' : null;
}
