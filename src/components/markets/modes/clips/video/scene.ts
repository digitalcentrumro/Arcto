import { fmtPct, fmtSignedUsd } from '../../../../../lib/markets/hub-ui';
import { cardTone, cardWords, type ClipCard, type ClosedCall } from '../model';

/**
 * Clips video (Markets plan §4 "Clips", P2): what a 7-second clip shows and when. Pure (no DOM, no network), so the
 * renderer (render.ts), the encoder (encode.ts) and the tests read one timeline.
 *
 * A clip is one closed call: the real price path from the opening fill to the closing fill (Hyperliquid candle closes
 * in between, never invented points), entry and exit marks, the card's result counting from zero to the card's exact
 * figure (down for a loss, in the down colour from the first frame), market, side, pace and held time, with the logo in
 * (0.6 s) and out. The scene carries the CARD (ClipCard), never the call's dollar result: with dollars hidden there are
 * no dollars in the scene to draw.
 */

export const VIDEO_FPS = 30;
export const VIDEO_SECONDS = 7;
export const VIDEO_FRAMES = VIDEO_FPS * VIDEO_SECONDS;

export type VideoFormatId = 'wide' | 'square';
export type VideoFormat = { id: VideoFormatId; width: number; height: number; label: string; slug: string };
export const VIDEO_FORMATS: Record<VideoFormatId, VideoFormat> = {
  wide: { id: 'wide', width: 1920, height: 1080, label: '16:9', slug: '16x9' },
  square: { id: 'square', width: 1080, height: 1080, label: 'Square', slug: '1x1' },
};

/* ---------- The price path (real candles) ---------- */

export type CandleInterval = '1m' | '5m' | '15m' | '1h' | '4h' | '1d';
export const INTERVAL_MS: Record<CandleInterval, number> = {
  '1m': 60_000, '5m': 300_000, '15m': 900_000, '1h': 3_600_000, '4h': 14_400_000, '1d': 86_400_000,
};
const INTERVALS = Object.keys(INTERVAL_MS) as CandleInterval[];
/** Hyperliquid serves only the newest 5,000 candles of each interval; keep a margin. */
export const CANDLES_BACK = 4_900;
/** At most this many candles across the call (a smooth line without thousands of points). */
export const MAX_PATH_CANDLES = 360;

/**
 * The finest candle interval that still reaches back to the call's start (Hyperliquid's 5,000-candle window) and keeps
 * the call under MAX_PATH_CANDLES candles.
 */
export function pickInterval(openedAt: number, closedAt: number, now: number): CandleInterval {
  for (const interval of INTERVALS) {
    const ms = INTERVAL_MS[interval];
    if ((now - openedAt) / ms <= CANDLES_BACK && (closedAt - openedAt) / ms <= MAX_PATH_CANDLES) return interval;
  }
  return '1d';
}

/** The candle request for a call: from the candle holding the opening fill to the close. */
export function candleWindow(openedAt: number, closedAt: number, interval: CandleInterval) {
  const ms = INTERVAL_MS[interval];
  return { interval, startTime: Math.floor(openedAt / ms) * ms, endTime: Math.max(closedAt, openedAt) };
}

export type PathCandle = { t: number; c: number };
export type PricePoint = { t: number; px: number };

/**
 * The call's price line: the opening fill (entry price, opening time), every candle that CLOSED while the call was open
 * (its close price at its close time), then the closing fill (exit price, closing time). A call shorter than one candle
 * is the straight line between its two real fills.
 */
export function pricePath(call: Pick<ClosedCall, 'openedAt' | 'closedAt' | 'entryPx' | 'exitPx'>, candles: readonly PathCandle[], interval: CandleInterval): PricePoint[] {
  const ms = INTERVAL_MS[interval];
  const inside = candles
    .map((candle) => ({ t: candle.t + ms, px: candle.c }))
    .filter((point) => Number.isFinite(point.t) && Number.isFinite(point.px) && point.px > 0 && point.t > call.openedAt && point.t < call.closedAt)
    .sort((a, b) => a.t - b.t);
  const unique = inside.filter((point, index) => index === 0 || point.t !== inside[index - 1].t);
  return [{ t: call.openedAt, px: call.entryPx }, ...unique, { t: call.closedAt, px: call.exitPx }];
}

/* ---------- The scene ---------- */

export type VideoScene = {
  /** The card: every figure the clip shows comes from here (same numbers as the still card). */
  card: ClipCard;
  path: PricePoint[];
  entryPx: number;
  exitPx: number;
};

/** The scene of a call drawn with a card made for it (cardFor(call, …)). Copies no dollar figure of its own. */
export function videoScene(call: Pick<ClosedCall, 'openedAt' | 'closedAt' | 'entryPx' | 'exitPx'>, card: ClipCard, candles: readonly PathCandle[], interval: CandleInterval): VideoScene {
  return { card, path: pricePath(call, candles, interval), entryPx: call.entryPx, exitPx: call.exitPx };
}

/* ---------- Timeline (seconds) ---------- */

export const TIMELINE = {
  /** Logo alone. */
  intro: [0, 0.6],
  /** The card's layout fades in. */
  contentIn: [0.6, 0.95],
  /** The price line draws from entry to exit; the result counts with it. */
  draw: [0.95, 4.7],
  /** The exit mark lands. */
  exitPop: [4.7, 5.05],
  /** Pace, held time and date. */
  factsIn: [4.85, 5.35],
  /** Everything fades; the logo and domain come back. */
  outro: [6.4, 7],
} as const;
/** The frame shown when motion is reduced: everything in place, before the outro. */
export const STILL_SECONDS = 6.2;

export const clamp01 = (value: number) => (value <= 0 ? 0 : value >= 1 ? 1 : value);
/** 0 → 1 across [from, to]. */
export const phase = (t: number, [from, to]: readonly [number, number]) => clamp01((t - from) / (to - from));
export const easeOutCubic = (x: number) => 1 - (1 - clamp01(x)) ** 3;
export const easeInOutCubic = (x: number) => {
  const v = clamp01(x);
  return v < 0.5 ? 4 * v * v * v : 1 - (-2 * v + 2) ** 3 / 2;
};
/** A small overshoot for the exit mark. */
export const easeOutBack = (x: number) => {
  const v = clamp01(x);
  const c1 = 1.70158;
  return 1 + (c1 + 1) * (v - 1) ** 3 + c1 * (v - 1) ** 2;
};

/** How much of the line is drawn at `t` (0–1). */
export const drawProgress = (t: number) => easeInOutCubic(phase(t, TIMELINE.draw));

/** The card's result words at count progress `p` (0–1): exactly the card's words at 1, scaled towards zero before. */
export function resultWords(card: Pick<ClipCard, 'pnlUsd' | 'returnPct' | 'movePct'>, p: number) {
  const final = cardWords(card);
  if (p >= 1) return final;
  const k = clamp01(p);
  const pct = (card.returnPct ?? card.movePct) * k;
  return {
    big: card.pnlUsd != null ? fmtSignedUsd(card.pnlUsd * k) : fmtPct(pct),
    second: card.pnlUsd != null ? fmtPct(pct) : null,
    pctLabel: final.pctLabel,
  };
}

/** The result's colour role: the card's (losses are 'down' on every frame; a bare price move is 'flat'). */
export const sceneTone = (scene: VideoScene) => cardTone(scene.card);

/** The price range drawn (padded; never zero-height). */
export function priceRange(path: readonly PricePoint[]): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const point of path) { lo = Math.min(lo, point.px); hi = Math.max(hi, point.px); }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1];
  const span = hi - lo || Math.abs(hi) * 0.005 || 1;
  return [lo - span * 0.12, hi + span * 0.12];
}

/** The drawn part of the path at progress `p`: whole points up to the cut, then the point on the cut. */
export function partialPath(path: readonly PricePoint[], p: number): PricePoint[] {
  if (path.length < 2) return [...path];
  const t0 = path[0].t;
  const t1 = path[path.length - 1].t;
  if (p >= 1) return [...path];
  if (t1 <= t0) return p > 0 ? [...path] : [path[0]];
  const cut = t0 + (t1 - t0) * clamp01(p);
  const out: PricePoint[] = [path[0]];
  for (let i = 1; i < path.length; i++) {
    const point = path[i];
    if (point.t <= cut) { out.push(point); continue; }
    const prev = path[i - 1];
    const k = (cut - prev.t) / (point.t - prev.t || 1);
    out.push({ t: cut, px: prev.px + (point.px - prev.px) * k });
    break;
  }
  return out;
}

/** "arcto-btc-up-16x9.mp4": no dollars, no ids. */
export function videoFileName(brand: string, card: Pick<ClipCard, 'market' | 'side'>, format: VideoFormat, ext: string) {
  const market = card.market.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'call';
  return `${brand.toLowerCase()}-${market}-${card.side}-${format.slug}.${ext}`;
}
