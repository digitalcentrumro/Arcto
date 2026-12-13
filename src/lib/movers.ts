/**
 * The movers bar's shared pieces (owner, 4 Dec 2026). The server keeps the perps list fresh in the background
 * (server/movers.ts) and writes it into every app page (`#pico-movers`), so the bar is full on the first frame: no
 * "Loading…" for anyone. After that, it updates from the live markets.
 */

export type PerpMover = { name: string; change: number };
export type PerpMovers = { best: PerpMover[]; worst: PerpMover[]; at: number };
export type EmbeddedMovers = {
  perps: PerpMovers | null;
};

/** Markets that count as busy: traded at least this much in 24 hours. */
const BUSY_USD = 1_000_000;
/** Fewer busy markets than this (testnet: only BTC and ETH pass $1M), and the bar takes the busiest markets instead. */
const MIN_POOL = 24;
/** How many of the busiest markets it takes then. */
const FALLBACK_POOL = 48;

/**
 * Perps markets that traded at least $1M in 24 hours: the 12 best and the 12 worst by 24-hour change. When too few
 * markets clear $1M (Hyperliquid's testnet), the 48 busiest markets that traded at all, so the bar shows a real list
 * rather than one coin a side, repeated.
 */
export function perpsMovers(markets: Array<{ name: string; change24h: number; volume24hUsd: number }>, at = Date.now()): PerpMovers {
  const moved = markets.filter((m) => Number.isFinite(m.change24h) && m.change24h !== 0 && Number.isFinite(m.volume24hUsd) && m.volume24hUsd > 0);
  const strict = moved.filter((m) => m.volume24hUsd >= BUSY_USD);
  const busy = strict.length >= MIN_POOL ? strict : [...moved].sort((a, b) => b.volume24hUsd - a.volume24hUsd).slice(0, Math.max(FALLBACK_POOL, strict.length));
  const pick = (list: typeof busy) => list.slice(0, 12).map((m) => ({ name: m.name, change: m.change24h }));
  return {
    best: pick(busy.filter((m) => m.change24h > 0).sort((a, b) => b.change24h - a.change24h)),
    worst: pick(busy.filter((m) => m.change24h < 0).sort((a, b) => a.change24h - b.change24h)),
    at,
  };
}

/** The lists the server wrote into the page (read once). */
let embedded: EmbeddedMovers | undefined;
export function embeddedMovers(): EmbeddedMovers {
  if (embedded) return embedded;
  embedded = { perps: null };
  if (typeof document === 'undefined') return embedded;
  try {
    const raw = document.getElementById('pico-movers')?.textContent;
    if (raw) embedded = { perps: null, ...(JSON.parse(raw) as Partial<EmbeddedMovers>) };
  } catch { /* none: the bars load their lists */ }
  return embedded;
}

/** JSON safe to put inside a <script> tag. */
export const scriptJson = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');
