import { MODES, modeById, modeHref, type MarketMode, type ModeId } from './registry';
import { BASKETS_PATH } from './baskets-path';
import { PLACES, type Place, type PlaceId } from './places';
import { BUCKETS, type Bucket } from '../perps-app/buckets';
import type { HubBasket, HubCoin, HubSnapshot } from './hub-types';
import { formatNumber } from '../intl-cache';

/**
 * Pure helpers for the Markets hub UI (plan §3; v2 polish): search over places, modes, markets and baskets, the hub's
 * sections (Popular now, Ready-made baskets, Friends & creators), line geometry, number formats and the "For you"
 * suggestion rule. No React, no DOM: tests/markets-hub-ui.test.ts covers them.
 */

// ---------- Search ----------

/** Words people type that are not in a mode's name or tagline ("vault" → Mirror, "earn" → Harvest). */
export const MODE_KEYWORDS: Record<ModeId, readonly string[]> = {
  calls: ['perps', 'perp', 'long', 'short', 'up', 'down', 'leverage', 'trade', 'market'],
  packs: ['bucket', 'buckets', 'theme', 'themes', 'basket', 'index', 'ai', 'memes'],
  rivals: ['versus', 'vs', 'pair', 'matchup', 'compare'],
  steps: ['ladder', 'dip', 'limit', 'dca', 'average'],
  debut: ['pre-ipo', 'ipo', 'pre-launch', 'prelaunch', 'early', 'listing', 'openai', 'spacex'],
  blend: ['studio', 'custom', 'mix', 'weights', 'build'],
  moments: ['events', 'event', 'news', 'fed', 'cpi', 'earnings', 'jobs'],
  cruise: ['hold', 'stocks', 'stock', 'gold', 'silver', 'invest', 'shares', '1x', 'index', 'etf'],
  harvest: ['earn', 'yield', 'funding', 'apr', 'apy', 'interest', 'neutral', 'passive', 'carry'],
  // No "copy" words until copy trading exists (P3): Mirror has vaults only.
  mirror: ['follow', 'pros', 'vault', 'vaults', 'traders', 'hlp'],
  autopilot: ['bot', 'bots', 'rules', 'automate', 'auto', 'strategy', 'sleep'],
  shield: ['shield', 'hedge', 'protection', 'insure', 'wallet', 'keep'],
  lifeline: ['rescue', 'liquidation', 'margin', 'top-up', 'topup', 'buffer', 'wick'],
  ping: ['alert', 'alerts', 'watch', 'notify', 'notifications', 'price alert'],
  crews: ['squad', 'squads', 'friends', 'group', 'team'],
  showdown: ['duel', '1v1', 'challenge', 'battle'],
  climb: ['league', 'leagues', 'leaderboard', 'rank', 'ranking', 'competition'],
  treat: ['gift', 'present', 'friend', 'invite', 'send'],
  onair: ['stream', 'streaming', 'live', 'twitch', 'viewers', 'streamer'],
  clips: ['video', 'share', 'brag', 'card'],
  logbook: ['journal', 'history', 'stats', 'insights', 'pnl', 'diary'],
  taxpack: ['tax', 'taxes', 'report', 'csv', 'export', 'accountant'],
};

/** Words people type that are not in a place's name or its line ("portfolio" → Positions, "yield" → Earn). */
export const PLACE_KEYWORDS: Record<PlaceId, readonly string[]> = {
  positions: ['open', 'portfolio', 'my trades', 'pnl', 'close', 'stop', 'target'],
  trade: ['buy', 'sell', 'long', 'short', 'perps', 'perp', 'up', 'down', 'leverage', 'market'],
  baskets: ['basket', 'bucket', 'buckets', 'theme', 'themes', 'index', 'pack', 'packs', 'mix', 'versus', 'vs'],
  automate: ['bot', 'bots', 'rules', 'auto', 'alert', 'alerts', 'protect', 'hedge'],
  earn: ['yield', 'funding', 'vault', 'vaults', 'apr', 'apy', 'interest', 'passive'],
  social: ['friends', 'crew', 'crews', 'league', 'duel', 'duels', 'gift', 'gifts', 'copy', 'creators', 'people'],
};

export type HubMarket = HubSnapshot['markets'][number];
export type HubSearchResult = { places: Place[]; modes: MarketMode[]; markets: HubMarket[]; baskets: Bucket[] };

/** Lower case, no accents, no curly quotes: "Today’s" ~ "todays". */
export const normalize = (text: string) =>
  text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[’'`]/g, '').replace(/\s+/g, ' ').trim();

const words = (text: string) => normalize(text).split(/[^a-z0-9×%+-]+/).filter(Boolean);
/** "xyz:GOLD" → "gold" (normalized ticker). */
const tickerOf = (symbol: string) => normalize(symbol.replace(/^[a-z0-9]+:/i, ''));

function termScorePlace(place: Place, term: string): number {
  const name = normalize(place.name);
  const keys = PLACE_KEYWORDS[place.id] ?? [];
  if (name === term) return 100;
  if (name.startsWith(term)) return 80;
  if (keys.some((key) => key === term)) return 70;
  if (term.length >= 2 && keys.some((key) => key.startsWith(term))) return 55;
  if (term.length >= 2 && words(place.inside).some((word) => word.startsWith(term))) return 30;
  return 0;
}

function termScoreMode(mode: MarketMode, term: string): number {
  const name = normalize(mode.name);
  const keys = MODE_KEYWORDS[mode.id] ?? [];
  if (name === term) return 100;
  if (name.startsWith(term)) return 80;
  if (keys.some((key) => key === term)) return 70;
  if (term.length >= 2 && keys.some((key) => key.startsWith(term))) return 55;
  if (term.length >= 2 && name.includes(term)) return 45;
  if (term.length >= 2 && words(mode.tagline).some((word) => word.startsWith(term))) return 30;
  if (term.length >= 3 && normalize(mode.tagline).includes(term)) return 20;
  return 0;
}

function termScoreMarket(market: HubMarket, term: string): number {
  const symbol = normalize(market.symbol);
  const name = normalize(market.name);
  if (symbol === term) return 100;
  if (name === term) return 90;
  if (symbol.startsWith(term)) return 80;
  if (name.startsWith(term)) return 60;
  if (term.length >= 2 && words(market.name).some((word) => word.startsWith(term))) return 50;
  if (term.length >= 3 && name.includes(term)) return 35;
  if (term.length >= 3 && normalize(market.category) === term) return 30;
  return 0;
}

/** A basket by its name ("AI", "Majors"), its line ("biggest coins") or one of its coins ("TAO" → AI). */
function termScoreBasket(bucket: Bucket, term: string): number {
  const name = normalize(bucket.name);
  if (name === term) return 100;
  if (name.startsWith(term)) return 80;
  if (term.length >= 2 && words(bucket.name).some((word) => word.startsWith(term))) return 60;
  if (term.length >= 3 && words(bucket.line).some((word) => word.startsWith(term))) return 40;
  if (term.length >= 2 && bucket.coins.some((coin) => tickerOf(coin) === term)) return 35;
  return 0;
}

/** Every term must match; the score is the sum. */
function scoreAll<T>(item: T, terms: string[], score: (item: T, term: string) => number): number {
  let total = 0;
  for (const term of terms) {
    const value = score(item, term);
    if (!value) return 0;
    total += value;
  }
  return total;
}

/**
 * The hub search: places (name, keywords, what's inside), modes (name, tagline, keywords), markets (symbol, name,
 * category) and ready-made baskets (name, line, coins), best first. Only the modes in `enabled` are found. An empty
 * query finds nothing.
 */
export function searchHub(
  query: string,
  enabled: readonly ModeId[],
  markets: readonly HubMarket[],
  limits: { places?: number; modes?: number; markets?: number; baskets?: number } = {},
): HubSearchResult {
  const terms = normalize(query).split(' ').filter(Boolean);
  if (!terms.length) return { places: [], modes: [], markets: [], baskets: [] };
  const on = new Set(enabled);
  const rank = <T>(list: readonly T[], score: (item: T, term: string) => number, max: number) =>
    list
      .map((item, index) => ({ item, index, score: scoreAll(item, terms, score) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .slice(0, max)
      .map((entry) => entry.item);
  return {
    places: rank(PLACES, termScorePlace, limits.places ?? 3),
    modes: rank(MODES.filter((mode) => on.has(mode.id)), termScoreMode, limits.modes ?? 6),
    markets: rank(markets, termScoreMarket, limits.markets ?? 6),
    baskets: rank(BUCKETS, termScoreBasket, limits.baskets ?? 4),
  };
}

/** A market found by search opens the Trade screen on that market (Calls' home; null when Calls is off). */
export function marketHref(symbol: string, enabled: readonly ModeId[]): string | null {
  const calls = modeById('calls');
  if (!calls || !enabled.includes('calls')) return null;
  return modeHref(calls, { market: symbol });
}

/** A ready-made basket opens on Baskets › Ready-made with that basket picked. */
export const basketHref = (id: string) => `${BASKETS_PATH}?tab=ready&bucket=${encodeURIComponent(id)}`;

// ---------- Numbers ----------

const MINUS = '−';

/** "+2.4%", "−1.2%", "0.0%". */
export function fmtPct(value: number, digits = 1): string {
  if (!Number.isFinite(value)) return '–';
  const rounded = Number(value.toFixed(digits));
  const body = Math.abs(rounded).toFixed(digits);
  if (rounded > 0) return `+${body}%`;
  if (rounded < 0) return `${MINUS}${body}%`;
  return `${body}%`;
}

/** "$1,240", "$12.40", "$0.0042": whole dollars from $1,000, cents below, more digits under $1. */
export function fmtUsd(value: number): string {
  if (!Number.isFinite(value)) return '–';
  const abs = Math.abs(value);
  const digits = abs >= 1000 ? 0 : abs >= 1 || abs === 0 ? 2 : 4;
  const body = formatNumber(abs, 'en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${value < 0 ? MINUS : ''}$${body}`;
}

/** "+$12.40", "−$3.10", "$0.00". */
export function fmtSignedUsd(value: number): string {
  if (!Number.isFinite(value)) return '–';
  const abs = Math.abs(value);
  const digits = abs >= 1000 ? 0 : 2;
  const text = `$${formatNumber(abs, 'en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
  if (Number(abs.toFixed(2)) === 0) return '$0.00';
  return `${value > 0 ? '+' : MINUS}${text}`;
}

/** A price: "97,120", "3,366.4", "139.20", "0.0421". */
export function fmtPrice(value: number): string {
  if (!Number.isFinite(value)) return '–';
  const abs = Math.abs(value);
  const digits = abs >= 10_000 ? 0 : abs >= 1000 ? 1 : abs >= 1 ? 2 : abs >= 0.01 ? 4 : 6;
  return formatNumber(value, 'en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export type Tone = 'up' | 'down' | 'none';
/** Direction colour of a value (a rounded zero has no direction). */
export const toneOf = (value: number, digits = 2): Tone => {
  const rounded = Number(value.toFixed(digits));
  return rounded > 0 ? 'up' : rounded < 0 ? 'down' : 'none';
};

// ---------- Line geometry ----------

export type Point = { x: number; y: number };
export type Spark = { line: string; area: string; last: Point; first: Point };

/** [min, max] across several series (a flat range opens to ±1 around the value). */
export function sharedRange(series: ReadonlyArray<readonly number[]>): [number, number] {
  let min = Infinity;
  let max = -Infinity;
  for (const points of series) for (const value of points) if (Number.isFinite(value)) { if (value < min) min = value; if (value > max) max = value; }
  if (!Number.isFinite(min)) return [0, 1];
  if (min === max) return [min - 1, max + 1];
  return [min, max];
}

const round = (value: number) => Math.round(value * 100) / 100;

/**
 * A sparkline in a w × h box (y grows downwards), `pad` px inside top and bottom. `range` puts several series on one
 * scale. Null with fewer than two finite points.
 */
export function sparkPath(points: readonly number[], w: number, h: number, pad = 2, range?: readonly [number, number]): Spark | null {
  const finite = points.filter((value) => Number.isFinite(value));
  if (finite.length < 2) return null;
  const [min, max] = range ?? sharedRange([finite]);
  const span = max - min || 1;
  const step = w / (finite.length - 1);
  const xy = finite.map((value, index) => ({ x: round(index * step), y: round(pad + (1 - (value - min) / span) * (h - pad * 2)) }));
  const line = xy.map((p, index) => `${index ? 'L' : 'M'}${p.x} ${p.y}`).join(' ');
  return { line, area: `${line} L${xy[xy.length - 1].x} ${h} L0 ${h} Z`, first: xy[0], last: xy[xy.length - 1] };
}

/**
 * Optional honesty flags the server may set on a coin (hub-types HubCoin): `approx` = fewer than 2 real closes (a
 * prev-day → now fallback, a single point); `changeKnown: false` = the 24 h change is unknown. Undefined = real/known.
 */
type SeriesFlags = { approx?: boolean; changeKnown?: boolean };
type SeriesLike = { price: number; change24h: number; points: readonly number[] } & SeriesFlags;

/** The 24 h change, or null when it is unknown (then no % is shown at all, never a made-up 0%). */
export function knownChange(series: { change24h: number } & SeriesFlags): number | null {
  if (series.changeKnown === false || !Number.isFinite(series.change24h)) return null;
  return series.change24h;
}

export type SeriesLine = { points: number[]; approx: boolean };

/**
 * Scale for an approximate line: at least ±3% around its middle, so a two-value line never fills the box and reads as
 * a big move (a 1.5% change stays a gentle slope; flat stays flat in the middle).
 */
export function approxRange(points: readonly number[]): [number, number] {
  const [min, max] = sharedRange([points]);
  const mid = (min + max) / 2;
  const half = Math.max((max - min) / 2, Math.abs(mid) * 0.03, 1e-9);
  return [mid - half, mid + half];
}

/**
 * What to draw for a series. Real detail (2+ closes, not approx): the points. Approx or a single point: a quiet straight
 * line from the first to the last value (flat with one value): no curve that suggests detail. Null: nothing real.
 */
export function seriesLine(series: SeriesLike): SeriesLine | null {
  const finite = series.points.filter((value) => Number.isFinite(value));
  if (finite.length >= 2 && !series.approx) return { points: finite, approx: false };
  const first = finite[0] ?? (series.price > 0 ? series.price : undefined);
  if (first === undefined) return null;
  const last = finite.length >= 2 ? finite[finite.length - 1] : finite.length === 1 && series.price > 0 ? series.price : first;
  return { points: [first, last], approx: true };
}

// ---------- For you ----------

export type SuggestionInput = {
  /** USD value of coins in the connected wallet that have a market (Shield can keep their value). */
  walletCoinsUsd?: number;
  /** Trades in the last 30 days. */
  tradesLast30d?: number;
  /** Has shared a call or a win before. */
  hasShared?: boolean;
  /** Modes already used: never suggested again. */
  usedModes?: readonly ModeId[];
};
export type HubSuggestion = { mode: ModeId; reason: string };

/** Plan §3: coins in the wallet → Shield; frequent trader → Steps; never shared → Clips. First rule that fits wins. */
export function suggestMode(input: SuggestionInput, enabled: readonly ModeId[]): HubSuggestion | null {
  const used = new Set(input.usedModes ?? []);
  const can = (id: ModeId) => enabled.includes(id) && !used.has(id);
  if ((input.walletCoinsUsd ?? 0) >= 50 && can('shield')) return { mode: 'shield', reason: 'You hold coins. Keep their value.' };
  if ((input.tradesLast30d ?? 0) >= 10 && can('steps')) return { mode: 'steps', reason: 'You trade often. Buy dips in steps.' };
  if (input.hasShared === false && can('clips')) return { mode: 'clips', reason: 'Turn your next win into a video.' };
  return null;
}

// ---------- Friends & creators ----------

/** A shared basket on the public board (/api/markets/blends/board), as far as the hub reads it. */
export type BoardShare = { id: string; name: string; move: number | null; by: { name: string; avatar?: string | null; path?: string } | null };
/** One of your crews (/api/markets/crews). */
export type CrewLine = { id: string; name: string; size: number };
export type FriendRow =
  | { kind: 'crew'; key: string; name: string; size: number }
  | { kind: 'creator'; key: string; person: string; avatar: string | null; basket: string; shareId: string; move: number | null };

/**
 * "Friends & creators": your crews first, then public creators from the basket board (ranked first, then new; one row
 * per creator, their best-placed basket; anonymous shares left out), at most `limit` rows. Empty: the section hides.
 */
export function friendRows(input: { crews?: readonly CrewLine[] | null; ranked?: readonly BoardShare[] | null; fresh?: readonly BoardShare[] | null }, limit = 4): FriendRow[] {
  const rows: FriendRow[] = (input.crews ?? []).slice(0, 2).map((crew) => ({ kind: 'crew', key: `crew-${crew.id}`, name: crew.name, size: crew.size }));
  const seen = new Set<string>();
  for (const share of [...(input.ranked ?? []), ...(input.fresh ?? [])]) {
    if (rows.length >= limit) break;
    const person = share.by?.name;
    if (!person || seen.has(person.toLowerCase())) continue;
    seen.add(person.toLowerCase());
    rows.push({ kind: 'creator', key: `share-${share.id}`, person, avatar: share.by?.avatar ?? null, basket: share.name, shareId: share.id, move: Number.isFinite(share.move) ? share.move : null });
  }
  return rows.slice(0, limit);
}

/** A shared basket opens in Baskets › Build your own (the board's own link, blend/board.tsx shareLink). */
export const sharedBasketHref = (id: string) => `${BASKETS_PATH}?tab=build&b=${encodeURIComponent(id)}`;

// ---------- Snapshot ----------

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const allFinite = (value: unknown): value is number[] => Array.isArray(value) && value.every(finite);

function parseCoin(value: unknown): HubCoin | null {
  if (!isRecord(value) || typeof value.symbol !== 'string' || !finite(value.price) || !finite(value.change24h) || !allFinite(value.points)) return null;
  return {
    symbol: value.symbol, price: value.price, change24h: value.change24h, volume24hUsd: finite(value.volume24hUsd) ? value.volume24hUsd : 0, points: value.points,
    ...(value.approx === true ? { approx: true } : {}), ...(value.changeKnown === false ? { changeKnown: false } : {}),
  };
}

function parseBasket(value: unknown): HubBasket | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string' || !finite(value.change24h) || !Array.isArray(value.coins)) return null;
  const coins = value.coins.filter((coin): coin is { symbol: string; change24h: number } => isRecord(coin) && typeof coin.symbol === 'string' && finite(coin.change24h))
    .map((coin) => ({ symbol: coin.symbol, change24h: coin.change24h }));
  // Its own 7-day line (the card's background): kept only as a list of finite numbers.
  const line = Array.isArray(value.line) && value.line.length > 1 && value.line.every((point) => finite(point)) ? (value.line as number[]).slice(0, 120) : undefined;
  return { id: value.id, name: value.name, change24h: value.change24h, coins, ...(line ? { line } : {}) };
}

/**
 * A snapshot read from the page or the API, checked: malformed coins and baskets are dropped (a bad row never breaks the
 * hub); older snapshots without a section read as empty. Null when it is not a snapshot at all.
 */
export function parseSnapshot(raw: unknown): HubSnapshot | null {
  if (!isRecord(raw) || !finite(raw.at)) return null;
  const list = <T>(value: unknown, parse: (entry: unknown) => T | null) => (Array.isArray(value) ? value.map(parse).filter((entry): entry is T => entry !== null) : []);
  const markets = list(raw.markets, (market) => (isRecord(market) && typeof market.symbol === 'string' && typeof market.name === 'string'
    ? { symbol: market.symbol, name: market.name, category: typeof market.category === 'string' ? market.category : '' } : null));
  return { at: raw.at, popular: list(raw.popular, parseCoin), baskets: list(raw.baskets, parseBasket), markets };
}
