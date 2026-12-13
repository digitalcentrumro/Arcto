import { roundTrips, type ReplayFill } from '../../../../lib/trade-replay';
import { fmtPct, fmtSignedUsd } from '../../../../lib/markets/hub-ui';
import { modeById, type ModeId } from '../../../../lib/markets/registry';

/**
 * Clips (Markets plan §4 "Clips", §6.7 F6; P1b = the still card). Pure: closed calls from the account's archived fills
 * (server/markets-archive.ts), the card's numbers and their words. No React, no network: the server
 * (server/markets-clips.ts), the card image (pages/og/clip/_card.ts) and the page all read this one file.
 *
 * A call = one round trip on one market: flat → position → flat (lib/trade-replay roundTrips: a fill that crosses zero
 * ends one call and starts the next). Only finished calls whose opening fill is in the archive count (a call opened
 * before the oldest archived fill has no known start, so it never becomes a card). Spot fills are left out.
 *
 * Result in dollars = realised PnL − every fee (Hyperliquid's fee already includes the builder fee) + the funding paid or
 * received on that market while the call was open. Result in % = that ÷ the money put in (size × entry ÷ leverage) when
 * the pace (leverage) is known; otherwise the card shows the price move in the call's direction, labelled "move".
 */

export type CallSide = 'up' | 'down';
export type ClipTheme = 'day' | 'night';
export const CLIP_THEMES: readonly ClipTheme[] = ['night', 'day'];

/** An archived fill, as the store reads it. */
export type ClipFill = {
  tid: number; oid: number; coin: string; time: number; buy: boolean; px: number; sz: number;
  /** Total fee in USDC (incl. builder fee); 0 for fees paid in another token. */
  feeUsd: number; closedPnl: number; startPosition: number; liquidation: boolean;
  /** The mode from the fill's cloid (F3 tags, checked against the account), or null. */
  mode: string | null;
};
export type ClipFunding = { coin: string; time: number; usdc: number };
/** A continuous stretch in which the account's open position on `coin` was seen at this leverage (server snapshots). */
export type LeverageSpan = { coin: string; leverage: number; firstSeen: number; lastSeen: number };

export type ClosedCall = {
  /** The tid of the fill that ended the call (unique per account): the call's id. */
  id: string;
  coin: string;
  /** Display name ("BTC", "TSLA" for xyz:TSLA). */
  market: string;
  side: CallSide;
  /** The mode that opened it (its cloid), null when placed without a mode tag. */
  mode: ModeId | null;
  openedAt: number;
  closedAt: number;
  heldMs: number;
  entryPx: number;
  exitPx: number;
  /** Realised PnL − fees + funding, USD. */
  pnlUsd: number;
  feesUsd: number;
  fundingUsd: number;
  /** Leverage while open, when known (server snapshots; Cruise is always 1×). */
  leverage: number | null;
  /** Size × entry ÷ leverage (largest size held), when the leverage is known. */
  putInUsd: number | null;
  /** pnlUsd ÷ putInUsd, percent; null without a known leverage. */
  returnPct: number | null;
  /** Price move from entry to exit in the call's direction, percent. */
  movePct: number;
  liquidated: boolean;
};

/** Modes whose orders always use one leverage. */
const FIXED_LEVERAGE: Partial<Record<ModeId, number>> = { cruise: 1 };

export const isSpotCoin = (coin: string) => coin.startsWith('@') || coin.includes('/');
/** "BTC", "TSLA" (HIP-3 "xyz:TSLA"). */
export const marketName = (coin: string) => (coin.includes(':') ? coin.slice(coin.indexOf(':') + 1) : coin);

const round = (value: number, digits: number) => {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
};

/** The leverage seen while the call was open: the overlapping span seen last (null when none). */
export function leverageFor(spans: readonly LeverageSpan[], coin: string, openedAt: number, closedAt: number): number | null {
  let best: LeverageSpan | null = null;
  for (const span of spans) {
    if (span.coin !== coin || !(span.leverage > 0)) continue;
    if (span.firstSeen > closedAt || span.lastSeen < openedAt) continue;
    if (!best || span.lastSeen > best.lastSeen) best = span;
  }
  return best ? best.leverage : null;
}

/**
 * The account's closed calls, newest first (all of them: wins and losses). `fills` in any order; `funding` and `spans`
 * may be empty.
 */
export function closedCalls(fills: readonly ClipFill[], funding: readonly ClipFunding[] = [], spans: readonly LeverageSpan[] = []): ClosedCall[] {
  const perp = fills.filter((fill) => !isSpotCoin(fill.coin) && fill.sz > 0 && Number.isFinite(fill.px));
  const modeByOid = new Map<string, string>();
  for (const fill of perp) if (fill.mode && !modeByOid.has(`${fill.coin}:${fill.oid}`)) modeByOid.set(`${fill.coin}:${fill.oid}`, fill.mode);
  const replay: ReplayFill[] = perp.map((fill) => ({
    tid: fill.tid, oid: fill.oid, coin: fill.coin, time: fill.time, buy: fill.buy, px: fill.px, sz: fill.sz,
    feeUsd: fill.feeUsd, closedPnl: fill.closedPnl, startPosition: fill.startPosition, liquidation: fill.liquidation,
  }));
  const fundingByCoin = new Map<string, ClipFunding[]>();
  for (const row of funding) fundingByCoin.set(row.coin, [...(fundingByCoin.get(row.coin) ?? []), row]);

  const calls: ClosedCall[] = [];
  for (const trip of roundTrips(replay)) {
    if (trip.closedAt == null || trip.partial || trip.closeTid == null || !(trip.entryPx > 0) || !(trip.exitPx! > 0)) continue;
    const openedAt = trip.openedAt;
    const closedAt = trip.closedAt;
    const rawMode = trip.openOid != null ? modeByOid.get(`${trip.coin}:${trip.openOid}`) : undefined;
    const mode = rawMode && modeById(rawMode) ? (rawMode as ModeId) : null;
    const fundingUsd = (fundingByCoin.get(trip.coin) ?? [])
      .filter((row) => row.time > openedAt && row.time <= closedAt)
      .reduce((sum, row) => sum + row.usdc, 0);
    const pnlUsd = trip.closedPnl - trip.fees + fundingUsd;
    const leverage = (mode ? FIXED_LEVERAGE[mode] : undefined) ?? leverageFor(spans, trip.coin, openedAt, closedAt);
    const putInUsd = leverage ? (trip.maxSize * trip.entryPx) / leverage : null;
    const move = (trip.exitPx! / trip.entryPx - 1) * (trip.isLong ? 1 : -1) * 100;
    calls.push({
      id: String(trip.closeTid),
      coin: trip.coin,
      market: marketName(trip.coin),
      side: trip.isLong ? 'up' : 'down',
      mode,
      openedAt,
      closedAt,
      heldMs: Math.max(0, closedAt - openedAt),
      entryPx: trip.entryPx,
      exitPx: trip.exitPx!,
      pnlUsd: round(pnlUsd, 6),
      feesUsd: round(trip.fees, 6),
      fundingUsd: round(fundingUsd, 6),
      leverage,
      putInUsd: putInUsd != null ? round(putInUsd, 6) : null,
      returnPct: putInUsd && putInUsd > 0 ? round((pnlUsd / putInUsd) * 100, 4) : null,
      movePct: round(move, 4),
      liquidated: trip.liquidated,
    });
  }
  return calls.sort((a, b) => b.closedAt - a.closedAt || Number(b.id) - Number(a.id));
}

/* ---------- The card ---------- */

/** The card's colours per look (Arctic Day / Aurora Night): the card image (pages/og/clip/_card.ts) and the video frames. */
export const CLIP_COLORS: Record<ClipTheme, { bg: string; text: string; text2: string; text3: string; accent: string; line: string; up: string; down: string; ridge: string; glowA: string; glowB: string }> = {
  night: {
    bg: '#1E1E1C', text: '#F3EEE3', text2: '#D8C8B3', text3: '#A39A8B', accent: '#6E95FF', line: '#3A3833', up: '#4CC38A', down: '#FF7A6B',
    ridge: 'rgba(38, 38, 36, 0.55)', glowA: 'rgba(47, 107, 255, 0.14)', glowB: 'rgba(94, 224, 168, 0.14)',
  },
  day: {
    bg: '#F3EEE3', text: '#111111', text2: '#3D3A35', text3: '#666056', accent: '#2458E6', line: '#DDD5C6', up: '#12784A', down: '#B3261E',
    ridge: 'rgba(216, 200, 179, 0.45)', glowA: 'rgba(47, 107, 255, 0.10)', glowB: 'rgba(255, 255, 255, 0.9)',
  },
};

/** What a card shows (and the public page / image read). Never an address; `pnlUsd` is null when the owner hid it. */
export type ClipCard = {
  id: string;
  market: string;
  side: CallSide;
  network: 'mainnet' | 'testnet';
  theme: ClipTheme;
  showUsd: boolean;
  pnlUsd: number | null;
  returnPct: number | null;
  movePct: number;
  leverage: number | null;
  heldMs: number;
  closedAt: number;
  liquidated: boolean;
};

/** Longest market name drawn on a card (characters; Hyperliquid's names are short, this only bounds odd input). */
export const MAX_MARKET_CHARS = 24;
const clampName = (name: string) => Array.from(name.replace(/[\u0000-\u001f\u007f]/g, '')).slice(0, MAX_MARKET_CHARS).join('');

/** The card for a call with the owner's choices. */
export function cardFor(call: ClosedCall, options: { id: string; network: 'mainnet' | 'testnet'; theme: ClipTheme; showUsd: boolean }): ClipCard {
  return {
    id: options.id, market: clampName(call.market), side: call.side, network: options.network, theme: options.theme, showUsd: options.showUsd,
    pnlUsd: options.showUsd ? round(call.pnlUsd, 2) : null,
    returnPct: call.returnPct, movePct: call.movePct, leverage: call.leverage,
    heldMs: call.heldMs, closedAt: call.closedAt, liquidated: call.liquidated,
  };
}

/** The result's sign: the dollar result when known to the server, else the % shown. */
export function cardWon(card: Pick<ClipCard, 'pnlUsd' | 'returnPct' | 'movePct'>): boolean {
  if (card.pnlUsd != null) return card.pnlUsd >= 0;
  return (card.returnPct ?? card.movePct) >= 0;
}

/**
 * The colour of the card's figures: the result's sign when the card shows the result (dollars or a return), 'flat' when it
 * shows only the price move (dollars hidden, pace unknown): a move isn't a result (fees and funding can turn a good move
 * into a loss), so it is never painted as a win or a loss.
 */
export function cardTone(card: Pick<ClipCard, 'pnlUsd' | 'returnPct'>): 'up' | 'down' | 'flat' {
  if (card.pnlUsd != null) return card.pnlUsd >= 0 ? 'up' : 'down';
  if (card.returnPct != null) return card.returnPct >= 0 ? 'up' : 'down';
  return 'flat';
}

/** "3h 12m", "45s", "2d 4h". */
export function heldText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}

/** "5×", "2.5×". */
export const paceText = (leverage: number) => `${Number(leverage.toFixed(1))}×`;
export const sideText = (side: CallSide) => (side === 'up' ? 'Up' : 'Down');
/** "5 Dec 2026" (UTC, so the server and the page agree). */
export const dateText = (ms: number) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** The card's figures in words: the big line, the second line, and the % label. */
export function cardWords(card: Pick<ClipCard, 'pnlUsd' | 'returnPct' | 'movePct'>) {
  const pct = card.returnPct ?? card.movePct;
  const pctLabel = card.returnPct != null ? 'return' : 'move';
  return {
    big: card.pnlUsd != null ? fmtSignedUsd(card.pnlUsd) : fmtPct(pct),
    /** The % beside a dollar headline; null when the % is the headline. */
    second: card.pnlUsd != null ? fmtPct(pct) : null,
    pctLabel,
  };
}

/** One line for link previews and posts: "BTC Up · +24.6% return". No dollars when hidden. */
export function cardSummary(card: ClipCard): string {
  const words = cardWords(card);
  const pct = fmtPct(card.returnPct ?? card.movePct);
  const money = card.pnlUsd != null ? `${words.big} · ` : '';
  return `${card.market} ${sideText(card.side)} · ${money}${pct} ${words.pctLabel}`;
}

/* ---------- Ids and input checks ---------- */

/** Card ids: 16 random bytes, base64url (22 characters). Unguessable; stored server-side. */
export const CLIP_ID_RE = /^[A-Za-z0-9_-]{22}$/;
export const isClipId = (value: unknown): value is string => typeof value === 'string' && CLIP_ID_RE.test(value);
/** Call ids are fill tids (decimal digits). */
export const isCallId = (value: unknown): value is string => typeof value === 'string' && /^\d{1,20}$/.test(value);
export const isClipTheme = (value: unknown): value is ClipTheme => value === 'day' || value === 'night';
