import type { ModeId } from '../registry';
import { GROUPED_MODES, computeShares, fillOpens, ownShare, shareKey, sharesOf, type Share, type SharesByCoin } from './shares';
import { normalizeGroupId, parseCloid } from './tags';
import type { ModePosition, PlanLeg } from './types';

/**
 * F3 · shares, per account (docs/phase1-shares-design.md). PURE. Hyperliquid keeps one position per coin per account;
 * several (mode, group) shares may hold it, all in the SAME direction (phase 1). Each mode closes and protects only its
 * own share (shares.ts computes them from the fills); a position opened outside the app is the "other" share and no
 * mode ever closes it.
 *
 * May a leg go (legDecision)?
 *  - opening legs: refused 'wrong-side' when the coin's position points the other way, or when opening orders wait on
 *    the coin in the other direction (ours of any mode or untagged): "You're Up on BTC. Pick Up, or close it first."
 *    Never refused because another mode or group holds the coin;
 *  - reduce-only and trigger legs: only on the mode + group's OWN share, in its closing direction (no share →
 *    'no-position'); the engine sizes them to that share.
 *
 * The server table (rows = shares; reconcile below) says which shares exist and since when; sizes always come from the
 * fills.
 */

export const ROW_GRACE_MS = 60_000;
export { GROUPED_MODES };
/** How far back to look for the opening fill of a position nobody has a row for. */
export const UNKNOWN_FILLS_MS = 30 * 86_400_000;

/** A Hyperliquid position (clearinghouseState). `leverage` / `leverageType`: the coin's leverage (one per coin), when
 *  read from the position. */
export type HlPosition = { coin: string; size: number; entryPx?: number; leverage?: number; leverageType?: 'isolated' | 'cross' };
/** An open order (frontendOpenOrders). `side`: 'B' buy / 'A' sell (opening orders in the other direction refuse an open).
 *  `isPositionTpsl`: a legacy whole-position target/stop (grouping 'positionTpsl': it follows the WHOLE trade). */
export type HlOpenOrder = { coin: string; cloid?: string | null; reduceOnly?: boolean; isTrigger?: boolean; side?: 'B' | 'A'; isPositionTpsl?: boolean };
/** A Hyperliquid fill (userFills / userFillsByTime): startPosition is the position before this fill (signed, as text);
 *  `px` the fill price (a share's entry). */
export type HlFill = { coin: string; cloid?: string | null; startPosition: string | number; side: 'B' | 'A'; sz: string | number; time: number; px?: string | number; tid?: number | string; hash?: string; oid?: number | string;
  /** A TWAP slice's twapId (slices carry no cloid; shares.ts tags them through the share row that recorded the TWAP). */
  twapId?: number | null };

/** userFillsByTime answers at most this many fills per call (oldest first from startTime). */
export const FILLS_PAGE = 2_000;
/** Most pages one read may take; a read that still has more fails closed. */
export const MAX_FILL_PAGES = 5;
/** Hyperliquid keeps a user's newest 10,000 fills: a read that reaches this many may have lost the opening fill. */
export const HL_FILL_HISTORY_CAP = 10_000;

/** A fills read that could not be completed (too many fills, or no progress): callers fail closed. */
export class FillsIncompleteError extends Error {
  constructor(message = 'Too many fills to check this account. Try again later.') { super(message); this.name = 'FillsIncompleteError'; }
}

const fillKey = (fill: HlFill) => (fill.tid != null ? `t${String(fill.tid)}` : `${fill.time}|${fill.coin}|${String(fill.oid ?? '')}|${String(fill.hash ?? '')}|${fill.side}|${String(fill.sz)}|${String(fill.startPosition)}|${String(fill.cloid ?? '')}`);

/**
 * Every fill since `startTime`, paged: userFillsByTime returns at most FILLS_PAGE fills, oldest first, so a full page is
 * followed by another read from the last fill's time (fills at that same millisecond come back twice and are dropped by
 * their tid). Throws FillsIncompleteError past MAX_FILL_PAGES pages, at HL_FILL_HISTORY_CAP fills, or when a full page
 * makes no progress (all at one millisecond); an unreadable answer throws too. Never returns a partial read.
 */
export async function readFillsPaged(read: (startTime: number) => Promise<unknown>, startTime: number, options: {
  maxPages?: number;
  /** Before each page (the server takes the page's base weight from its budget here; a throw stops the read). */
  beforePage?: (page: number) => Promise<void> | void;
  /** After each page with the number of fills Hyperliquid returned (its extra weight: 1 per 20 fills). */
  afterPage?: (page: number, count: number) => Promise<void> | void;
} = {}): Promise<HlFill[]> {
  const maxPages = options.maxPages ?? MAX_FILL_PAGES;
  const seen = new Set<string>();
  const all: HlFill[] = [];
  let from = Math.max(0, Math.floor(startTime));
  for (let page = 0; page < maxPages; page += 1) {
    await options.beforePage?.(page);
    const answer = await read(from);
    if (!Array.isArray(answer)) throw new Error('Couldn’t read fills from Hyperliquid. Try again.');
    const fills = answer as HlFill[];
    await options.afterPage?.(page, fills.length);
    for (const fill of fills) {
      const key = fillKey(fill);
      if (seen.has(key)) continue;
      seen.add(key);
      all.push(fill);
    }
    if (all.length >= HL_FILL_HISTORY_CAP) throw new FillsIncompleteError();
    if (fills.length < FILLS_PAGE) return all;
    const last = Math.max(...fills.map((fill) => Number(fill.time) || 0));
    if (!(last > from)) throw new FillsIncompleteError();
    from = last;
  }
  throw new FillsIncompleteError();
}

/**
 * The HIP-3 dexes of `wanted` that exist on this network, from a `perpDexs` answer (`[null, {name}, …]`; index 0 is the
 * main dex). A dex missing on the network (e.g. `io` on testnet answers HTTP 500) is never read. '' (main) always
 * stays. An unreadable answer throws (fail closed).
 */
export function dexesOnNetwork(wanted: readonly string[], perpDexs: unknown): string[] {
  if (!Array.isArray(perpDexs)) throw new Error('Couldn’t read the markets list from Hyperliquid. Try again.');
  const names = new Set(perpDexs.flatMap((dex) => (dex && typeof dex === 'object' && typeof (dex as { name?: unknown }).name === 'string' ? [(dex as { name: string }).name] : [])));
  return [...new Set(wanted)].filter((dex) => !dex || names.has(dex));
}


/** For each coin, the fill that opened its current trade (start 0, or a flip through 0), newest first wins. */
export function openingFills(fills: readonly HlFill[]): Map<string, HlFill> {
  const opened = new Map<string, HlFill>();
  for (const fill of [...fills].sort((a, b) => b.time - a.time)) {
    if (opened.has(fill.coin)) continue;
    if (fillOpens(fill)) opened.set(fill.coin, fill);
  }
  return opened;
}

/**
 * Where a fills read must start so every held coin among `coins` can be checked: 1 s before the OLDEST row of each held
 * coin (rows are shares: the oldest one is nearest the trade's opening), or UNKNOWN_FILLS_MS back when a held coin has
 * no row. null = nothing held, no read needed. The engine reads again from UNKNOWN_FILLS_MS back when a held coin's
 * opening fill isn't in the first read.
 */
export function fillsWindowStart(input: { coins: readonly string[]; positions: readonly HlPosition[]; rows: readonly ModePosition[]; now: number }): number | null {
  let start: number | null = null;
  for (const coin of new Set(input.coins)) {
    if (!input.positions.some((p) => p.coin === coin && p.size !== 0)) continue;
    const times = input.rows.filter((r) => r.coin === coin && r.openedAt > 0).map((r) => r.openedAt);
    const from = times.length ? Math.min(...times) - 1_000 : input.now - UNKNOWN_FILLS_MS;
    start = start == null ? from : Math.min(start, from);
  }
  return start == null ? null : Math.max(0, Math.floor(start));
}

/* ---------- Messages (stable: the UI may show them as is) ---------- */

/** The coin without its dex prefix (`GOLD` for `xyz:GOLD`). */
export const coinLabel = (coin: string) => (coin.includes(':') ? coin.split(':').slice(1).join(':') : coin);
const sideWord = (side: 'up' | 'down') => (side === 'up' ? 'Up' : 'Down');
/** Opening leg against the coin's trade (or its waiting opening orders): "You're Up on BTC. Pick Up, or close it first." */
export const wrongSideMessage = (coin: string, trade: 'up' | 'down') => `You’re ${sideWord(trade)} on ${coinLabel(coin)}. Pick ${sideWord(trade)}, or close it first.`;
/** Closing or trigger leg with no share of this mode + group on the coin. */
export const NO_SHARE = 'No open position to close.';
/** Closing or trigger leg in the opening direction. */
export const ADDS_NOT_CLOSES = 'This would add to the position, not close it.';
/** Opening orders of unknown direction wait on the coin (fail closed). */
export const cancelOrdersFirst = (coin: string) => `Cancel the open orders on ${coinLabel(coin)} first.`;
/** A new share would join a trade that has a legacy whole-position target/stop (positionTpsl, from before shares or
 *  Hyperliquid's own app): it would close the new share too. */
export const legacyTpslMessage = (coin: string) => `Remove the old target/stop on ${coinLabel(coin)} first.`;

/* ---------- Leg decisions ---------- */

export type LegDecision =
  | { ok: true; share?: Share }
  /** Not returned by legDecision any more (shares): kept for claims the server refuses (executePlan). */
  | { ok: false; reason: 'in-use'; ownerMode: ModeId | 'other' }
  | { ok: false; reason: 'no-position' | 'wrong-side'; message: string };

/**
 * May `mode` send this leg?
 *  - Opening legs: refused 'wrong-side' when the coin's position points the other way, or when opening orders (not
 *    reduce-only; ours of any mode or group, or untagged) wait on the coin in the other direction. An opening order
 *    whose direction can't be read refuses too ("Cancel the open orders on BTC first."). Other modes' or groups' shares
 *    never refuse an open; a legacy whole-position target/stop (openOrders' isPositionTpsl) on a held coin refuses any
 *    open but an add to the coin's ONLY share ("Remove the old target/stop on BTC first.").
 *  - Reduce-only and trigger legs: only on the mode's OWN share (ownShare: grouped modes exactly mode + `groupId`, the
 *    others their exact share or their largest on the coin), in its closing direction. No share → 'no-position'. The
 *    answer carries the share: the engine sizes the leg to it.
 */
export function legDecision(
  mode: ModeId,
  leg: Pick<PlanLeg, 'coin' | 'side' | 'reduceOnly' | 'order'>,
  shares: SharesByCoin | readonly Share[],
  positions: readonly HlPosition[],
  options: { groupId?: string | null; openOrders?: readonly HlOpenOrder[] } = {},
): LegDecision {
  const position = positions.find((p) => p.coin === leg.coin && p.size !== 0);
  const closing = Boolean(leg.reduceOnly) || leg.order.type === 'trigger';
  if (closing) {
    const share = position ? ownShare(shares, leg.coin, mode, options.groupId) : null;
    if (!share || !share.size || share.unattributed) return { ok: false, reason: 'no-position', message: NO_SHARE };
    if ((share.size > 0) !== (leg.side === 'down')) return { ok: false, reason: 'wrong-side', message: ADDS_NOT_CLOSES };
    return { ok: true, share };
  }
  if (position && (position.size > 0) !== (leg.side === 'up')) return { ok: false, reason: 'wrong-side', message: wrongSideMessage(leg.coin, position.size > 0 ? 'up' : 'down') };
  // A legacy whole-position target/stop (positionTpsl) follows the whole trade: a SECOND share joining it would be closed
  // by it too. Refused (review 6 Dec, finding 5: refusing is the safe choice; converting needs to know whose it is). Adding
  // to the coin's only share (it owns the trade, so the legacy order is its own) is fine.
  if (position && (options.openOrders ?? []).some((order) => order.coin === leg.coin && order.isPositionTpsl)) {
    const list = sharesOf(shares, leg.coin);
    const own = ownShare(shares, leg.coin, mode, options.groupId);
    if (!(own && !own.unattributed && list.length === 1)) return { ok: false, reason: 'wrong-side', message: legacyTpslMessage(leg.coin) };
  }
  for (const order of options.openOrders ?? []) {
    if (order.coin !== leg.coin || order.reduceOnly) continue;
    if (order.side !== 'B' && order.side !== 'A') return { ok: false, reason: 'wrong-side', message: cancelOrdersFirst(leg.coin) };
    const side = order.side === 'B' ? 'up' : 'down';
    if (side !== leg.side) return { ok: false, reason: 'wrong-side', message: wrongSideMessage(leg.coin, side) };
  }
  return { ok: true };
}

/**
 * Opening legs of `legs` that would go against the coin's trade or its waiting opening orders (for a page to say "You're
 * Up on BTC…" before the ticket opens). Nothing is "in use" between modes any more.
 */
export function coinsAgainst(legs: ReadonlyArray<{ coin: string; side: 'up' | 'down' }>, positions: readonly HlPosition[], openOrders: readonly HlOpenOrder[] = []) {
  return legs.flatMap((leg) => {
    const decision = legDecision('calls', { coin: leg.coin, side: leg.side, order: { type: 'market' } }, [], positions, { openOrders });
    return decision.ok || decision.reason !== 'wrong-side' ? [] : [{ coin: leg.coin, message: decision.message }];
  });
}

/** @deprecated Shares: no coin is in use by another mode any more (always empty). Use coinsAgainst for directions. */
export function coinsInUse(_mode: ModeId, _coins: readonly string[], _owners?: unknown): Array<{ coin: string; ownerMode: ModeId | 'other' }> {
  return [];
}

/* ---------- Owners (one per share) and the server reconcile ---------- */

export type CoinOwner = {
  mode: ModeId | 'other';
  groupId?: string;
  openedAt: number;
  /** 'table': a row backs it; 'fill': found in the fills with no row; 'order': resting tagged orders; 'none': "other". */
  source: 'table' | 'order' | 'fill' | 'none';
  /** No position for it yet: claimed by resting orders (or a fresh row). */
  resting?: boolean;
  /** (shares) Signed size in coins and entry, when the fills were read. */
  size?: number;
  entryPx?: number;
};

type Attributed = { coin: string; owner: CoinOwner; row?: ModePosition };
const rowKey = (row: ModePosition) => shareKey(row.mode, row.groupId ?? null);
const groupOf = (groupId: string | null | undefined) => (groupId ? { groupId: normalizeGroupId(groupId) } : {});

/**
 * Every share of the account, each with the table row that backs it (if any):
 *  - held coins with the fills read: one owner per share (shares.ts); a row backs the share with its mode + group ("other"
 *    rows: only when not older than the share's first fill, else it was closed and reopened); fresh rows (< ROW_GRACE_MS,
 *    a claim just made, a fill not visible yet) of a share not in the fills stay as resting owners. A position whose
 *    opening fill isn't in the read: its rows (not claims, unless fresh) stand, else one "other" owner;
 *  - held coins without fills: the coin's rows stand as they are (no sizes); no row → one "other" owner;
 *  - coins without a position: tagged opening orders (anything not reduce-only, triggers included) give one resting
 *    owner per mode + group; untagged opening orders one resting "other"; fresh rows stay; reduce-only orders never count.
 */
function attribute(input: { address: string; positions: readonly HlPosition[]; openOrders?: readonly HlOpenOrder[]; rows?: readonly ModePosition[]; fills?: readonly HlFill[]; now: number }): Attributed[] {
  const out: Attributed[] = [];
  const rows = [...(input.rows ?? [])].sort((a, b) => a.openedAt - b.openedAt);
  const used = new Set<ModePosition>();
  const fresh = (row: ModePosition) => row.mode !== 'other' && input.now - row.openedAt < ROW_GRACE_MS;
  const fromRow = (row: ModePosition, extra: Partial<CoinOwner> = {}): CoinOwner => ({ mode: row.mode, openedAt: row.openedAt, source: 'table', ...groupOf(row.groupId), ...extra });
  const take = (row: ModePosition, owner: CoinOwner) => { used.add(row); out.push({ coin: row.coin, owner, row }); };
  const held = input.positions.filter((p) => p.size !== 0 && Number.isFinite(p.size));
  const shares = input.fills ? computeShares({ address: input.address, positions: held, fills: input.fills, twapRows: rows }) : null;

  for (const position of held) {
    const coinRows = rows.filter((row) => row.coin === position.coin);
    const list = shares?.get(position.coin) ?? [];
    const unknown = !shares || list.some((share) => share.unattributed);
    if (unknown) {
      // Nothing in the fills says who holds it: the rows stand (a claim only while fresh when the fills were read).
      for (const row of coinRows) if (!(shares && row.source === 'claim' && !fresh(row))) take(row, fromRow(row));
      if (!coinRows.some((row) => used.has(row))) out.push({ coin: position.coin, owner: { mode: 'other', openedAt: list[0]?.openedAt ?? 0, source: 'none', ...(shares ? { size: position.size, ...(list[0]?.entryPx ? { entryPx: list[0].entryPx } : {}) } : {}) } });
      continue;
    }
    for (const share of list) {
      const sized = { size: share.size, ...(share.entryPx > 0 ? { entryPx: share.entryPx } : {}) };
      const row = coinRows.find((r) => !used.has(r) && rowKey(r) === shareKey(share.mode, share.groupId)
        && (share.mode !== 'other' || share.openedAt <= r.openedAt + 1_000));
      if (row) take(row, { mode: share.mode, openedAt: row.openedAt, source: 'table', ...groupOf(share.groupId), ...sized });
      else out.push({ coin: position.coin, owner: { mode: share.mode, openedAt: share.openedAt, source: share.mode === 'other' ? 'none' : 'fill', ...groupOf(share.groupId), ...sized } });
    }
    for (const row of coinRows) if (!used.has(row) && fresh(row) && !list.some((share) => shareKey(share.mode, share.groupId) === rowKey(row))) take(row, fromRow(row, { resting: true }));
  }

  const heldCoins = new Set(held.map((p) => p.coin));
  const waiting = new Map<string, Map<string, { mode: ModeId | 'other'; groupId: string | null }>>();
  for (const order of input.openOrders ?? []) {
    if (heldCoins.has(order.coin) || order.reduceOnly) continue;
    const tag = parseCloid(order.cloid, input.address);
    const keys = waiting.get(order.coin) ?? new Map();
    const key = tag ? shareKey(tag.mode, tag.groupId) : 'other';
    if (!keys.has(key)) keys.set(key, tag ? { mode: tag.mode, groupId: tag.groupId } : { mode: 'other', groupId: null });
    waiting.set(order.coin, keys);
  }
  for (const [coin, keys] of waiting) {
    for (const [key, item] of keys) {
      if (item.mode === 'other') { out.push({ coin, owner: { mode: 'other', openedAt: 0, source: 'none', resting: true } }); continue; }
      const row = rows.find((r) => r.coin === coin && !used.has(r) && rowKey(r) === key);
      const owner: CoinOwner = { mode: item.mode, openedAt: row?.openedAt ?? 0, source: 'order', resting: true, ...groupOf(item.groupId) };
      if (row) take(row, owner); else out.push({ coin, owner });
    }
  }
  for (const row of rows) if (!used.has(row) && !heldCoins.has(row.coin) && fresh(row)) take(row, fromRow(row, { resting: true }));
  return out;
}

/** Every coin's owners: one per share (see attribute above). */
export function coinOwners(input: {
  /** The account: cloids are only ours when their check bytes match it. */
  address: string;
  positions: readonly HlPosition[];
  openOrders?: readonly HlOpenOrder[];
  rows?: readonly ModePosition[];
  fills?: readonly HlFill[];
  now?: number;
}): Map<string, CoinOwner[]> {
  const owners = new Map<string, CoinOwner[]>();
  for (const item of attribute({ ...input, now: input.now ?? Date.now() })) owners.set(item.coin, [...(owners.get(item.coin) ?? []), item.owner]);
  return owners;
}

/**
 * Server reconcile (src/server/markets-positions.ts): rows = shares. `view`: one item per share (size and entry when the
 * fills were read). `stale`: rows that back no share any more (closed, liquidated, reopened elsewhere, a claim that never
 * filled). `adopt`: shares with no row (found through the fills, or resting tagged orders), each with its first fill's
 * time; untagged resting orders are never adopted.
 */
export function reconcile(input: {
  address: string;
  rows: readonly ModePosition[];
  positions: readonly HlPosition[];
  openOrders?: readonly HlOpenOrder[];
  fills?: readonly HlFill[];
  now?: number;
}) {
  const now = input.now ?? Date.now();
  const items = attribute({ ...input, now });
  const toView = ({ coin, owner, row }: Attributed): ModePosition => ({
    address: input.address, coin, mode: owner.mode, openedAt: owner.openedAt,
    ...(owner.groupId ? { groupId: owner.groupId } : {}), ...(owner.resting ? { resting: true } : {}),
    ...(owner.size != null ? { size: owner.size } : {}), ...(owner.entryPx != null ? { entryPx: owner.entryPx } : {}),
    // The share's own money as stored on its row (display only).
    ...(row && owner.mode !== 'other' && row.marginUsd != null && row.marginUsd > 0 ? { marginUsd: row.marginUsd } : {}),
    ...(row && owner.mode !== 'other' && row.leverage != null && row.leverage > 0 ? { leverage: row.leverage } : {}),
    // The TWAPs recorded on the row (the browser's computeShares tags their slice fills with this share too).
    ...(row && owner.mode !== 'other' && row.twapIds?.length ? { twapIds: [...row.twapIds] } : {}),
  });
  const view = items.map(toView);
  const kept = new Set(items.flatMap((item) => (item.row ? [item.row] : [])));
  const stale = input.rows.filter((row) => !kept.has(row));
  const adopt = items.filter((item) => !item.row && !(item.owner.resting && item.owner.mode === 'other'))
    .map((item) => ({ ...toView(item), openedAt: item.owner.openedAt || now }));
  const order = (a: ModePosition, b: ModePosition) => b.openedAt - a.openedAt || a.coin.localeCompare(b.coin) || a.mode.localeCompare(b.mode);
  return { view: view.sort(order), stale, adopt };
}
