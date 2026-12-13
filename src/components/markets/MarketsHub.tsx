import { createContext, useContext, useId, useMemo, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { motion, useReducedMotion } from 'motion/react';
import { ArrowDownRight, ArrowRight, ArrowUpRight, ChartLine, CircleAlert, History } from 'lucide-react';
import { Basket, ChatsCircle } from '@phosphor-icons/react';
import type { HubBasket, HubCoin, HubSnapshot } from '../../lib/markets/hub-types';
import {
  approxRange, basketHref, fmtPct, fmtPrice, fmtSignedUsd, fmtUsd, friendRows, knownChange, marketHref, seriesLine, sharedBasketHref, sparkPath, toneOf,
  type BoardShare, type CrewLine, type FriendRow, type HubSuggestion,
} from '../../lib/markets/hub-ui';
import { useLiveAccount, type LiveFill } from '../../lib/markets/live-account';
import { BASKETS_PATH, basketsHref } from '../../lib/markets/baskets-path';
import { POSITIONS_PATH } from '../../lib/markets/places';
import { HUB_MODE_IDS, TOOL_COUNT, WAYS_TO_TRADE, modeById, modeHome, type MarketMode, type ModeId } from '../../lib/markets/registry';
import { SOCIAL_PATH, socialHref } from '../../lib/markets/social-path';
import { TRADE_PATH } from '../../lib/markets/trade-path';
import { bucketById, type Bucket } from '../../lib/perps-app/buckets';
import { bucketHue } from '../../lib/perps-app/bucket-hues';
import { coinLabel, loadMarkets, type Market } from '../../lib/hyperliquid';
import { motionProps, staggerProps, variantsFor } from '../../lib/motion';
import { CoinIcon } from '../PerpsMarketPicker';
import BucketIcon from '../perps-app/buckets/BucketIcon';
import { usePerpsAccount } from '../perps-account/account-context';
import { Person } from '../social/Avatar';
import { Button, Card, Empty, Figure, GlassIcon, Icon, Kicker, List, PageHeader, Pagination, Row, Segmented, Skeleton, Stat, usePaged } from '../ui';
import HubSearch from './HubSearch';
import { InviteArt, LogoScatter } from './CardArt';
import { MODE_GLYPHS } from './place-icons';
import { placeOf } from '../../lib/markets/places';
import { ShareButton, type ShareTarget } from '../share';
import { socialFetch } from './modes/social-api';
import { useHubSnapshot } from './use-hub-snapshot';
import '../../styles/markets.css';
import { NewsGrid } from '../news/News';
import Explorer from './explore/Explorer';
import BasketLine from './BasketLine';
import { clockTime, utcDayStart, utcMomentLocal } from '../../lib/time';

/** One open position in a mode, for "For you". */
export type ForYouPosition = {
  /** Market symbol as Hyperliquid names it ("BTC", "xyz:GOLD"). */
  symbol: string;
  /** What it is worth now, USD. */
  valueUsd: number;
  /** Result since 00:00 UTC, USD (negative for a loss). */
  todayUsd: number;
};
/** A mode's open positions (plan §3: "grouped by mode with today's result"). */
export type ForYouGroup = { mode: ModeId; positions: ForYouPosition[] };
export type ForYouData = {
  open?: ForYouGroup[];
  /** Last modes used, newest first (only the first 3 are shown). */
  recent?: ModeId[];
  /** One rule-based suggestion (lib/markets/hub-ui suggestMode). */
  suggestion?: HubSuggestion | null;
};

export type MarketsHubProps = {
  /**
   * The server snapshot. Given: drawn as is (the caller refreshes it). Undefined or null: the hub reads the page's
   * embedded copy and refreshes it itself (use-hub-snapshot), showing skeleton rows until the first snapshot arrives.
   */
  snapshot?: HubSnapshot | null;
  /** No trades yet: the hub leads with what to try (Popular now, Ready-made baskets). Otherwise "For you" first. */
  newcomer: boolean;
  forYou?: ForYouData | null;
  /** In-app navigation (plain left clicks); without it links load the page. */
  onNavigate?: (href: string) => void;
};

/** The snapshot for the parts that draw live previews (the place cards), without threading it through every prop. */
const HubData = createContext<HubSnapshot | null>(null);

const plainClick = (event: MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
const inApp = (href: string, onNavigate?: (href: string) => void) => (event: MouseEvent) => {
  if (onNavigate && plainClick(event)) { event.preventDefault(); onNavigate(href); }
};
const go = (href: string, onNavigate?: (href: string) => void) => (onNavigate ? onNavigate(href) : window.location.assign(href));

function ModeLink({ mode, onNavigate, className, children }: { mode: MarketMode; onNavigate?: (href: string) => void; className?: string; children: ReactNode }) {
  const href = modeHome(mode);
  return <a className={className} href={href} onClick={inApp(href, onNavigate)}>{children}</a>;
}

/* ---------- Live market list (one shared read: the Trade screen's own cache key) ---------- */

/** Markets the hub ranks (gainers, losers, funding): a day's volume of at least $1M, so a thin book never leads. */
const LIQUID_USD = 1_000_000;

/**
 * Hyperliquid's main perps with today's move, volume and funding: the same React Query key as the Trade screen
 * (use-perps-data), so the two share one cache and one poll. Used by the hero's day overview, Popular now's Gainers and
 * Losers, and Earn's best funding.
 */
function useHubMarkets() {
  return useQuery({ queryKey: ['arcto', 'hl-markets', ''], queryFn: () => loadMarkets(''), staleTime: 15_000, refetchInterval: 30_000 });
}
const liquid = (markets: readonly Market[] | undefined) => (markets ?? []).filter((market) => market.volume24hUsd >= LIQUID_USD && market.markPx > 0);
/** Funding per hour → a year, in %. */
const fundingApr = (perHour: number) => perHour * 24 * 365 * 100;

/** Shared baskets on the public board (Social's league of creators); same key as Baskets › Build your own. */
const BOARD_API = '/api/markets/blends/board';
async function readBoard(): Promise<{ ranked: BoardShare[]; fresh: BoardShare[] }> {
  const response = await fetch(BOARD_API, { headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error(`board ${response.status}`);
  const body = await response.json() as { ranked?: BoardShare[]; fresh?: BoardShare[] };
  return { ranked: Array.isArray(body.ranked) ? body.ranked : [], fresh: Array.isArray(body.fresh) ? body.fresh : [] };
}
const useBoard = () => useQuery({ queryKey: ['hub-blend-board'], queryFn: readBoard, staleTime: 60_000, retry: false });

/* ---------- Small live parts: a price, a move, a line, a coin's tint ---------- */

/** Digits of a price, as fmtPrice: whole from 10,000, one from 1,000, two from 1, more below. */
const priceDigits = (value: number) => {
  const abs = Math.abs(value);
  return abs >= 10_000 ? 0 : abs >= 1000 ? 1 : abs >= 1 ? 2 : abs >= 0.01 ? 4 : 6;
};

/** A price that rolls to its next value when the data refreshes. `id` (the coin): a different coin starts fresh, never
 *  rolling one coin's price into another's. */
function Price({ value, className, id }: { value: number; className?: string; id?: string }) {
  const digits = priceDigits(value);
  return <Figure key={id} value={value} prefix="$" format={{ minimumFractionDigits: digits, maximumFractionDigits: digits }} className={className} />;
}

/** Today's move in a tinted pill with an arrow (the kit's Stat delta look); "–" when unknown. */
function Move({ value, size = 'md' }: { value: number | null; size?: 'sm' | 'md' | 'lg' }) {
  if (value == null) return <span className={`mk-move is-none is-${size}`}>–</span>;
  const tone = toneOf(value);
  return (
    <span className={`mk-move is-${tone} is-${size}`}>
      {tone !== 'none' && <Icon icon={tone === 'up' ? ArrowUpRight : ArrowDownRight} size={size === 'sm' ? 12 : size === 'lg' ? 16 : 14} strokeWidth={2} />}
      <Figure value={Math.abs(value)} suffix="%" format={{ minimumFractionDigits: 1, maximumFractionDigits: 1 }} />
    </span>
  );
}

const compactUsd = (value: number) =>
  `$${new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: value >= 1e9 ? 2 : 1 }).format(Math.max(0, value))}`;
const short = (symbol: string) => coinLabel(symbol).replace(/^[a-z]+:/i, '');

/** A coin's own brand tint (cards wash in it); unknown coins take the Trade hue. */
const COIN_TINTS: Record<string, string> = {
  BTC: '#f7931a', ETH: '#8ea2ff', SOL: '#14f195', HYPE: '#50d2c1', XRP: '#b8c4d0', BNB: '#f3ba2f', DOGE: '#d8b84a', ZEC: '#f4b728',
  SUI: '#4da2ff', AVAX: '#e84142', LINK: '#4a7bf7', ADA: '#4a86ff', LTC: '#bcc6d2', TRX: '#ff5a5a', ENA: '#c9d6e2', TON: '#3aa7ff',
  kPEPE: '#5cbf4a', PUMP: '#5fe08f', FARTCOIN: '#a6d65a', WLD: '#d0d6dd', TAO: '#e6e6e6', NEAR: '#4fe0a8', APT: '#5fd6e6',
  ARB: '#4aa3ff', OP: '#ff4d5e', BCH: '#8dc351', DOT: '#ff4f9a', UNI: '#ff5fb0', XPL: '#c9d6e2', STRK: '#ff8a5c', ZK: '#9aa8ff',
};
const coinTint = (symbol: string) => COIN_TINTS[short(symbol)] ?? 'var(--hue-trade)';
const tintStyle = (tint: string) => ({ '--tint': tint }) as CSSProperties;

/**
 * A coin's hourly line with a soft fill under it: real closes as they are; an approximate line (no candles) quiet,
 * straight and dotted, with no fill (never a curve that suggests detail). `tone="hue"` draws it in the place's hue.
 */
function CoinLine({ coin, width = 240, height = 56, className = 'mk-line', tone = 'move' }: { coin: Pick<HubCoin, 'price' | 'change24h' | 'points' | 'approx' | 'changeKnown'>; width?: number; height?: number; className?: string; tone?: 'move' | 'hue' }) {
  const fill = useId().replace(/:/g, '');
  const line = seriesLine(coin);
  const spark = line ? sparkPath(line.points, width, height, 6, line.approx ? approxRange(line.points) : undefined) : null;
  const change = knownChange(coin);
  const shade = tone === 'hue' ? 'hue' : change == null ? 'none' : toneOf(change);
  return (
    <svg className={`${className} is-${shade}`} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={fill} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" className="mk-line-stop" stopOpacity=".26" />
          <stop offset="100%" className="mk-line-stop" stopOpacity="0" />
        </linearGradient>
      </defs>
      {spark && !line?.approx && <path className="mk-line-area" d={spark.area} fill={`url(#${fill})`} />}
      {spark && <path className={`mk-line-path${line?.approx ? ' is-approx' : ''}`} d={spark.line} vectorEffect="non-scaling-stroke" />}
      {spark && !line?.approx && <circle className="mk-line-end" cx={spark.last.x} cy={spark.last.y} r="3" />}
    </svg>
  );
}

/** A market from the live list as a hub coin (no candles: a straight dotted line from yesterday to now). */
const asCoin = (market: Market): HubCoin => ({
  symbol: market.name, price: market.markPx, change24h: market.change24h, volume24hUsd: market.volume24hUsd,
  points: market.prevDayPx > 0 ? [market.prevDayPx, market.markPx] : [market.markPx], approx: true,
});

const coinHref = (coin: Pick<HubCoin, 'symbol'>) => marketHref(coin.symbol, HUB_MODE_IDS) ?? `${TRADE_PATH}?market=${encodeURIComponent(coin.symbol)}`;
const coinName = (coin: HubCoin) => {
  const change = knownChange(coin);
  return `${coinLabel(coin.symbol)} ${fmtPrice(coin.price)}${change == null ? '' : `, ${fmtPct(change)} today`}`;
};

/* ---------- Hero: title, the search, the day on Hyperliquid ---------- */

/**
 * The hero's live card: the day on Hyperliquid at a glance. Volume traded (rolling as it refreshes), how many markets
 * are up and down (a split bar), the day's best and worst liquid market. While the list loads: a skeleton; if it can't
 * be read: the most traded coin from the snapshot instead.
 */
function HeroDay({ coin, onNavigate }: { coin: HubCoin | undefined; onNavigate?: (href: string) => void }) {
  const markets = useHubMarkets();
  const day = useMemo(() => {
    const all = (markets.data ?? []).filter((market) => market.markPx > 0);
    if (!all.length) return null;
    const ranked = liquid(all).sort((a, b) => b.change24h - a.change24h);
    const up = all.filter((market) => toneOf(market.change24h) === 'up').length;
    const down = all.filter((market) => toneOf(market.change24h) === 'down').length;
    const top = [...all].sort((a, b) => b.volume24hUsd - a.volume24hUsd).slice(0, 10).map((market) => market.name);
    return { volume: all.reduce((sum, market) => sum + market.volume24hUsd, 0), count: all.length, up, down, best: ranked[0], worst: ranked[ranked.length - 1], top };
  }, [markets.data]);

  if (!day && markets.isPending) {
    return (
      <div className="ui-card mk-day is-ghost" aria-hidden="true">
        <Skeleton width="45%" height={16} />
        <Skeleton width="70%" height={48} />
        <Skeleton height={10} />
        <Skeleton lines={2} />
      </div>
    );
  }
  if (!day) return coin ? <HeroPulse coin={coin} onNavigate={onNavigate} /> : null;
  const upShare = day.up + day.down ? (day.up / (day.up + day.down)) * 100 : 50;
  const row = (label: string, market: Market | undefined) => {
    if (!market) return null;
    const href = coinHref({ symbol: market.name });
    return (
      <a className="mk-day-row" href={href} onClick={inApp(href, onNavigate)} aria-label={`${label}: ${short(market.name)} ${fmtPct(market.change24h)} today`}>
        <span className="mk-day-row-label">{label}</span>
        <CoinIcon coin={market.name} size={24} />
        <b>{short(market.name)}</b>
        <Price id={market.name} value={market.markPx} className="mk-day-row-px" />
        <Move value={market.change24h} size="sm" />
      </a>
    );
  };
  return (
    <section className="ui-card mk-day" aria-label="Today on Hyperliquid">
      <LogoScatter coins={day.top} scale={1.1} className="is-day" />
      <span className="mk-day-head">
        <span className="mk-live" aria-hidden="true" />
        <span>Today on Hyperliquid</span>
        <span className="mk-day-count num">{day.count} markets</span>
      </span>
      <span className="mk-day-big">
        <Figure value={day.volume} prefix="$" format={{ notation: 'compact', maximumFractionDigits: 2 }} className="mk-day-volume" />
        <span className="mk-day-caption">traded in the last 24 hours</span>
      </span>
      <span className="mk-day-breadth" role="img" aria-label={`${day.up} markets up, ${day.down} down`}>
        <span className="mk-day-bar"><i className="is-up" style={{ width: `${upShare}%` }} /><i className="is-down" /></span>
        <span className="mk-day-legend num"><span className="is-up">▲ {day.up} up</span><span className="is-down">{day.down} down ▼</span></span>
      </span>
      <span className="mk-day-rows">
        {row('Best', day.best)}
        {row('Worst', day.worst !== day.best ? day.worst : undefined)}
      </span>
    </section>
  );
}

/** Fallback hero card: the most traded coin today, its price rolling as the snapshot refreshes, its day's line. */
function HeroPulse({ coin, onNavigate }: { coin: HubCoin; onNavigate?: (href: string) => void }) {
  const href = coinHref(coin);
  return (
    <Card as="a" interactive padding="none" className="mk-pulse" href={href} onClick={inApp(href, onNavigate)} aria-label={`Most traded today: ${coinName(coin)}`} style={tintStyle(coinTint(coin.symbol))}>
      <LogoScatter coins={[coin.symbol]} scale={1.2} count={6} className="is-day" />
      <span className="mk-day-head">
        <span className="mk-live" aria-hidden="true" />
        <span>Most traded today</span>
        <span className="mk-day-count num">{compactUsd(coin.volume24hUsd)} vol</span>
      </span>
      <span className="mk-pulse-coin">
        <CoinIcon coin={coin.symbol} size={32} />
        <b>{coinLabel(coin.symbol)}</b>
        <Move value={knownChange(coin)} />
      </span>
      <Price id={coin.symbol} value={coin.price} className="mk-pulse-price" />
      <CoinLine coin={coin} width={420} height={128} className="mk-line mk-pulse-line" />
    </Card>
  );
}

/* ---------- Your Space today: open trades + recent activity (signed in) ---------- */

const ago = (time: number, now = Date.now()) => {
  const minutes = Math.max(0, Math.round((now - time) / 60_000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
};

/** A fill in plain words: "Opened Up", "Closed Down", "Bought". */
export function fillVerb(dir: string, side: string): string {
  const up = /long/i.test(dir);
  const down = /short/i.test(dir);
  if (/liquidat/i.test(dir)) return 'Liquidated';
  if (/^open/i.test(dir) && (up || down)) return `Opened ${up ? 'Up' : 'Down'}`;
  if (/^close/i.test(dir) && (up || down)) return `Closed ${up ? 'Up' : 'Down'}`;
  if (/>/.test(dir)) return 'Flipped';
  return side === 'B' ? 'Bought' : 'Sold';
}

/**
 * A closing fill as a shareable result: the side it closed, the result after the fee, and the move in % of the position
 * at entry (entry value = exit value ∓ the closed P&L). Null for fills that open, flip or close nothing.
 */
export function fillShareTarget(fill: Pick<LiveFill, 'coin' | 'dir' | 'px' | 'sz' | 'closedPnl' | 'fee'>): Extract<ShareTarget, { kind: 'result' }> | null {
  const closed = Number(fill.closedPnl);
  if (!Number.isFinite(closed) || closed === 0 || /^open/i.test(fill.dir) || />/.test(fill.dir)) return null;
  const side = /long/i.test(fill.dir) ? 'up' : /short/i.test(fill.dir) ? 'down' : null;
  if (!side) return null;
  const exitValue = Number(fill.px) * Number(fill.sz);
  const entryValue = side === 'up' ? exitValue - closed : exitValue + closed;
  const result = closed - (Number(fill.fee) || 0);
  return { kind: 'result', coin: fill.coin, side, usd: result, pct: entryValue > 0 ? (closed / entryValue) * 100 : null };
}

const pct = (n: number) => `${n < 0 ? '−' : '+'}${Math.abs(n).toFixed(1)}%`;

function YourDesk({ onNavigate }: { onNavigate?: (href: string) => void }) {
  const perps = usePerpsAccount();
  const address = perps.signedIn && perps.address && /^0x[0-9a-fA-F]{40}$/.test(perps.address) ? perps.address : null;
  const live = useLiveAccount(address);
  const reduce = useReducedMotion();
  if (!address) return null;

  const account = live.account;
  const positions = [...(account?.positions ?? [])].sort((a, b) => Math.abs(b.valueUsd) - Math.abs(a.valueUsd));
  const openResult = positions.reduce((sum, position) => sum + position.pnlUsd, 0);
  // One row per fill order (a big order fills in several pieces): newest first.
  const fills = mergeFills(live.fills).slice(0, DESK_ROWS);
  const loading = !account && live.status === 'connecting';
  const logbook = modeById('logbook');
  const historyHref = logbook ? modeHome(logbook) : POSITIONS_PATH;
  const value = account?.accountValue ?? 0;

  return (
    <motion.section className="mk-desk" aria-labelledby="mk-desk-h" {...motionProps('rise', reduce)}>
      {/* Owner, 7 Dec 2026 ("I don't like the bottom gap"): the figures in one band over both columns, then two lists of
          the same length, so neither column ends early. */}
      <Card padding="none" className="mk-desk-card">
        <div className="mk-desk-top">
          <Kicker as="h2" id="mk-desk-h" tone="accent">{perps.walletName ?? 'Your Space'}</Kicker>
          {loading ? (
            <div className="mk-desk-stats"><Skeleton width={180} height={44} /><Skeleton width={120} height={44} /></div>
          ) : (
            <div className="mk-desk-stats">
              <Stat label="Value" value={<Figure value={value} prefix="$" format={{ minimumFractionDigits: value >= 1000 ? 0 : 2, maximumFractionDigits: value >= 1000 ? 0 : 2 }} />} size="lg" />
              <Stat label="Open" value={<span className="num">{positions.length}</span>} />
              <Stat label="Open result" value={<span className={`num is-${toneOf(openResult)}`}>{positions.length ? fmtSignedUsd(openResult) : '–'}</span>} />
            </div>
          )}
        </div>
        <div className="mk-desk-col">
          <header className="mk-desk-head">
            <Kicker as="h3">Open trades</Kicker>
            <Button variant="quiet" size="sm" iconEnd={ArrowRight} onClick={() => go(POSITIONS_PATH, onNavigate)}>Positions</Button>
          </header>
          {loading ? <Skeleton lines={4} /> : (positions.length ? (
            <List label="Open trades" className="mk-desk-list">
              {positions.slice(0, DESK_ROWS).map((position) => (
                <Row
                  key={position.coin}
                  leading={<CoinIcon coin={position.coin} size={24} />}
                  label={coinLabel(position.coin)}
                  sub={`${position.size >= 0 ? 'Up' : 'Down'} · ${position.leverage}×`}
                  value={fmtSignedUsd(position.pnlUsd)}
                  valueSub={pct(position.roe)}
                  tone={toneOf(position.pnlUsd) === 'up' ? 'up' : toneOf(position.pnlUsd) === 'down' ? 'down' : 'default'}
                  onClick={() => go(`${TRADE_PATH}?market=${encodeURIComponent(position.coin)}`, onNavigate)}
                />
              ))}
            </List>
          ) : (
            <Empty size="sm" icon={ChartLine} title="No open trades"
              action={<Button variant="secondary" size="sm" onClick={() => go(TRADE_PATH, onNavigate)}>Open a trade</Button>} />
          ))}
        </div>

        <div className="mk-desk-col">
          <header className="mk-desk-head">
            <Kicker as="h3">Recent activity</Kicker>
            <Button variant="quiet" size="sm" iconEnd={ArrowRight} onClick={() => go(historyHref, onNavigate)}>History</Button>
          </header>
          {loading ? <Skeleton lines={4} /> : fills.length ? (
            <List label="Recent activity" className="mk-desk-list">
              {fills.map((fill) => {
                const result = Number(fill.closedPnl) - Number(fill.fee);
                const closing = Number(fill.closedPnl) !== 0;
                const shared = fillShareTarget(fill);
                return (
                  <Row
                    key={`${fill.oid}-${fill.time}`}
                    leading={<CoinIcon coin={fill.coin} size={24} />}
                    label={coinLabel(fill.coin)}
                    sub={`${fillVerb(fill.dir, fill.side)} · ${ago(fill.time)}`}
                    value={fmtUsd(Number(fill.px) * Number(fill.sz))}
                    valueSub={closing ? <span className={`is-${toneOf(result)}`}>{fmtSignedUsd(result)}</span> : undefined}
                    trailing={shared ? <ShareButton {...shared} label={`Share ${coinLabel(fill.coin)} result`} /> : <span className="mk-desk-share-gap" aria-hidden="true" />}
                  />
                );
              })}
            </List>
          ) : <Empty size="sm" icon={History} title="No trades yet" />}
        </div>
      </Card>
    </motion.section>
  );
}

/** Rows in each of the desk's two lists (the same, so the columns end together). */
const DESK_ROWS = 5;

/** Fills of one order (same oid) folded into one line: total size, size-weighted price, summed result and fee. */
function mergeFills(fills: readonly LiveFill[]): LiveFill[] {
  const byOrder = new Map<string, LiveFill>();
  const order: string[] = [];
  for (const fill of fills) {
    const key = `${fill.coin}:${fill.oid}`;
    const seen = byOrder.get(key);
    if (!seen) { byOrder.set(key, fill); order.push(key); continue; }
    const size = Number(seen.sz) + Number(fill.sz);
    const px = size > 0 ? (Number(seen.px) * Number(seen.sz) + Number(fill.px) * Number(fill.sz)) / size : Number(seen.px);
    byOrder.set(key, {
      ...seen,
      sz: String(size),
      px: String(px),
      closedPnl: String(Number(seen.closedPnl) + Number(fill.closedPnl)),
      fee: String(Number(seen.fee) + Number(fill.fee)),
      time: Math.max(seen.time, fill.time),
    });
  }
  return order.map((key) => byOrder.get(key)!);
}

/* ---------- For you ---------- */

/** "For you": open positions by mode with today's result · last 3 modes · one suggestion. Nothing when all empty. */
function ForYou({ data, enabled, onNavigate }: { data: ForYouData; enabled: Set<ModeId>; onNavigate?: (href: string) => void }) {
  const open = (data.open ?? []).filter((group) => group.positions.length > 0 && enabled.has(group.mode) && modeById(group.mode));
  const openPaged = usePaged(open);
  const recent = (data.recent ?? []).map((id) => modeById(id)).filter((mode): mode is MarketMode => Boolean(mode && enabled.has(mode.id))).slice(0, 3);
  const suggestion = data.suggestion && enabled.has(data.suggestion.mode) ? data.suggestion : null;
  const suggested = suggestion ? modeById(suggestion.mode) : null;
  if (!open.length && !recent.length && !suggested) return null;
  const todayTotal = open.reduce((sum, group) => sum + group.positions.reduce((s, p) => s + p.todayUsd, 0), 0);
  return (
    <section className="mk-section mk-foryou" aria-labelledby="mk-foryou-h">
      <header className="mk-section-head">
        <div className="mk-section-titles">
          <h2 id="mk-foryou-h">For you</h2>
          <p className="mk-section-sub">Where you left off</p>
        </div>
        {open.length > 0 && (
          <p className="mk-section-aside num">
            {/* The result counts from 00:00 UTC: said in the reader's clock (lib/time.ts). */}
            <span title={`Since ${utcMomentLocal(utcDayStart())}`}>Since {clockTime(utcDayStart())}</span>
            <b className={`is-${toneOf(todayTotal)}`}>{fmtSignedUsd(todayTotal)}</b>
          </p>
        )}
      </header>
      {/* One column alone (often just Recent) lays its items out as tiles across the card, not a short list in a wide one. */}
      <Card padding="none" className={`mk-foryou-grid${open.length ? '' : ' is-no-open'}${[open.length > 0, recent.length > 0, Boolean(suggested)].filter(Boolean).length === 1 ? ' is-solo' : ''}`}>
        {open.length > 0 && (
          <div className="mk-foryou-col is-open">
            <Kicker as="h3">Open</Kicker>
            <ul className="mk-open-list">
              {openPaged.items.map((group) => {
                const mode = modeById(group.mode)!;
                const value = group.positions.reduce((sum, p) => sum + p.valueUsd, 0);
                const today = group.positions.reduce((sum, p) => sum + p.todayUsd, 0);
                const shown = group.positions.slice(0, 4);
                return (
                  <li key={group.mode}>
                    <ModeLink mode={mode} onNavigate={onNavigate} className="mk-open-row">
                      <span className="mk-open-name">{mode.name}</span>
                      <span className="mk-open-coins" role="img" aria-label={group.positions.map((p) => p.symbol.replace(/^[a-z]+:/i, '')).join(', ')}>
                        {shown.map((p) => <CoinIcon key={p.symbol} coin={p.symbol} size={20} />)}
                        {group.positions.length > shown.length && <small className="num">+{group.positions.length - shown.length}</small>}
                      </span>
                      <span className="mk-open-value num">{fmtUsd(value)}</span>
                      <span className={`mk-open-today num is-${toneOf(today)}`}>{fmtSignedUsd(today)}</span>
                    </ModeLink>
                  </li>
                );
              })}
            </ul>
            <Pagination {...openPaged.control} label="Open pages" />
          </div>
        )}
        {recent.length > 0 && (
          <div className="mk-foryou-col">
            <Kicker as="h3">Recent</Kicker>
            <ul className="mk-recent-list">
              {recent.map((mode) => (
                <li key={mode.id}>
                  <ModeLink mode={mode} onNavigate={onNavigate} className="mk-recent-row">
                    <GlassIcon icon={MODE_GLYPHS[mode.id]} hue={placeOf(mode)?.id ?? 'history'} variant="soft" size="sm" />
                    <span className="mk-recent-name">{mode.name}</span>
                    <span className="mk-recent-tag">{mode.tagline}</span>
                    <Icon icon={ArrowRight} size="sm" className="mk-recent-go" />
                  </ModeLink>
                </li>
              ))}
            </ul>
          </div>
        )}
        {suggested && suggestion && (
          <div className="mk-foryou-col is-next">
            <Kicker as="h3">Try next</Kicker>
            <ModeLink mode={suggested} onNavigate={onNavigate} className="mk-next">
              <GlassIcon icon={MODE_GLYPHS[suggested.id]} hue={placeOf(suggested)?.id ?? 'history'} size="md" className="mk-next-mark" />
              <span className="mk-next-name">{suggested.name}</span>
              <span className="mk-next-why">{suggestion.reason}</span>
              <span className="mk-next-go">Open {suggested.name} <Icon icon={ArrowRight} size="sm" /></span>
            </ModeLink>
          </div>
        )}
      </Card>
    </section>
  );
}

/* ---------- Popular now · Ready-made baskets · Friends & creators ---------- */

/** A section heading: the title, one quiet line under it, an optional control, one quiet link on its right. */
function SectionHead({ id, title, sub, link, control, onNavigate }: { id: string; title: string; sub?: string; link?: { label: string; href: string }; control?: ReactNode; onNavigate?: (href: string) => void }) {
  return (
    <header className="mk-section-head">
      <div className="mk-section-titles">
        <h2 id={id}>{title}</h2>
        {sub && <p className="mk-section-sub">{sub}</p>}
      </div>
      <div className="mk-section-tools">
        {control}
        {link && (
          <a className="ui-button ui-button-secondary ui-button-sm mk-section-link" href={link.href} onClick={inApp(link.href, onNavigate)}>
            <span className="ui-button-label">{link.label}</span>
            <Icon icon={ArrowRight} size="sm" className="ui-button-end" />
          </a>
        )}
      </div>
    </header>
  );
}

type PopularList = 'top' | 'gainers' | 'losers';
const POPULAR_LISTS: Array<{ value: PopularList; label: string }> = [
  { value: 'top', label: 'Most traded' },
  { value: 'gainers', label: 'Gainers' },
  { value: 'losers', label: 'Losers' },
];

/** The featured market: the coin's own tint, its price big and rolling, its line, the day's figures. */
function FeaturedMarket({ coin, market, name, onNavigate }: { coin: HubCoin; market?: Market; name?: string; onNavigate?: (href: string) => void }) {
  const href = coinHref(coin);
  const change = knownChange(coin);
  return (
    <a className="ui-card is-interactive mk-feature" href={href} onClick={inApp(href, onNavigate)} aria-label={coinName(coin)} style={tintStyle(coinTint(coin.symbol))}>
      <LogoScatter coins={[coin.symbol]} scale={1.5} count={6} className="is-feature" />
      <span className="mk-feature-head">
        <span className="mk-feature-mark"><CoinIcon coin={coin.symbol} size={44} /></span>
        <span className="mk-feature-names">
          <b>{coinLabel(coin.symbol)}</b>
          {name && name !== coinLabel(coin.symbol) && <small>{name}</small>}
        </span>
        <Move value={change} size="lg" />
      </span>
      <Price id={coin.symbol} value={coin.price} className="mk-feature-price" />
      <CoinLine coin={coin} width={520} height={170} className="mk-line mk-feature-line" />
      <span className="mk-feature-stats">
        <span><small>Volume 24h</small><b className="num">{compactUsd(coin.volume24hUsd)}</b></span>
        <span><small>Open interest</small><b className="num">{market ? compactUsd(market.openInterestUsd) : '–'}</b></span>
        <span><small>Funding, a year</small><b className="num">{market ? fmtPct(fundingApr(market.funding)) : '–'}</b></span>
      </span>
      <span className="mk-feature-go">Trade {coinLabel(coin.symbol)} <Icon icon={ArrowRight} size="sm" /></span>
    </a>
  );
}

/**
 * "Popular now": a pill track (Most traded · Gainers · Losers), one featured market in its own tint, and a ranked list
 * with each coin's line, price (rolling) and move. Most traded comes from the snapshot (hourly lines); Gainers and Losers
 * from the live list (liquid markets only; no candles there, so their lines are the plain dotted day).
 */
function PopularNow({ coins, onNavigate }: { coins: readonly HubCoin[]; onNavigate?: (href: string) => void }) {
  const reduce = useReducedMotion();
  const snapshot = useContext(HubData);
  const markets = useHubMarkets();
  const [list, setList] = useState<PopularList>('top');
  const byName = useMemo(() => new Map((markets.data ?? []).map((market) => [market.name, market])), [markets.data]);
  const names = useMemo(() => new Map((snapshot?.markets ?? []).map((market) => [market.symbol, market.name])), [snapshot]);
  const shown = useMemo<HubCoin[]>(() => {
    if (list === 'top') return coins.slice(0, 6);
    const ranked = liquid(markets.data).sort((a, b) => (list === 'gainers' ? b.change24h - a.change24h : a.change24h - b.change24h));
    const lines = new Map(coins.map((coin) => [coin.symbol, coin]));
    return ranked.slice(0, 6).map((market) => lines.get(market.name) ?? asCoin(market));
  }, [list, coins, markets.data]);
  if (!coins.length) return null;
  const waiting = list !== 'top' && !shown.length;
  const [first, ...rest] = shown;
  return (
    <section className="mk-section" aria-labelledby="mk-pop-h">
      <SectionHead id="mk-pop-h" title="Popular now" sub="What Hyperliquid is trading today" link={{ label: 'All markets', href: TRADE_PATH }} onNavigate={onNavigate}
        control={<Segmented label="Popular now" size="sm" value={list} onValueChange={setList} options={POPULAR_LISTS} />} />
      {waiting ? (
        markets.isError ? (
          <Card padding="lg" className="mk-pop-empty">
            <Empty icon={CircleAlert} title="Couldn’t load today’s movers." action={<Button variant="secondary" onClick={() => void markets.refetch()}>Try again</Button>} />
          </Card>
        ) : (
          <div className="mk-pop" aria-hidden="true">
            <span className="ui-card mk-feature is-ghost"><Skeleton width="50%" height={44} /><Skeleton width="60%" height={52} /><Skeleton height={170} /></span>
            <span className="ui-card mk-rank is-ghost"><Skeleton lines={5} /></span>
          </div>
        )
      ) : (
        <div className="mk-pop">
          {first && <FeaturedMarket key={first.symbol} coin={first} market={byName.get(first.symbol)} name={names.get(first.symbol)} onNavigate={onNavigate} />}
          <Card padding="none" className="mk-rank">
            <motion.ol className="mk-rank-list" aria-label={POPULAR_LISTS.find((entry) => entry.value === list)?.label} key={list} {...staggerProps(reduce, 0.03)}>
              {rest.map((coin, index) => {
                const href = marketHref(coin.symbol, HUB_MODE_IDS) ?? `${TRADE_PATH}?market=${encodeURIComponent(coin.symbol)}`;
                return (
                  <motion.li key={coin.symbol} variants={variantsFor('rise', reduce)}>
                    <a className="mk-rank-row" href={href} onClick={inApp(href, onNavigate)} aria-label={coinName(coin)} style={tintStyle(coinTint(coin.symbol))}>
                      <span className="mk-rank-n num" aria-hidden="true">{index + 2}</span>
                      <CoinIcon coin={coin.symbol} size={32} />
                      <span className="mk-rank-name"><b>{coinLabel(coin.symbol)}</b><small className="num">{compactUsd(coin.volume24hUsd)} vol</small></span>
                      <CoinLine coin={coin} width={160} height={40} className="mk-line mk-rank-line" />
                      <Price value={coin.price} className="mk-rank-price" />
                      <Move value={knownChange(coin)} size="sm" />
                    </a>
                  </motion.li>
                );
              })}
            </motion.ol>
          </Card>
        </div>
      )}
    </section>
  );
}

/** A basket's coins: each face with its own move today. */
function BasketCoins({ coins, size = 32, max = 6 }: { coins: HubBasket['coins']; size?: number; max?: number }) {
  return (
    <span className="mk-bk-coins" aria-hidden="true">
      {coins.slice(0, max).map((coin) => (
        <span key={coin.symbol} className="mk-bk-coin">
          <CoinIcon coin={coin.symbol} size={size} />
          <b>{short(coin.symbol)}</b>
          <small className={`num is-${toneOf(coin.change24h)}`}>{fmtPct(coin.change24h)}</small>
        </span>
      ))}
    </span>
  );
}

/** "Ready-made baskets": one featured theme big in its own hue (each coin with its move), the next four beside it. */
function ReadyBaskets({ baskets, onNavigate }: { baskets: readonly HubBasket[]; onNavigate?: (href: string) => void }) {
  const reduce = useReducedMotion();
  const shown = baskets.flatMap((basket) => {
    const bucket = bucketById(basket.id);
    return bucket ? [{ basket, bucket }] : [];
  }).slice(0, 5);
  if (!shown.length) return null;
  const [lead, ...rest] = shown;
  const card = ({ basket, bucket }: { basket: HubBasket; bucket: Bucket }, featured: boolean) => {
    const href = basketHref(basket.id);
    return (
      <motion.li key={basket.id} className={featured ? 'is-featured' : undefined} variants={variantsFor('rise', reduce)}>
        <a className={`ui-card is-interactive mk-bk${featured ? ' is-featured' : ''}`} href={href} onClick={inApp(href, onNavigate)}
          aria-label={`${bucket.name} basket, ${fmtPct(basket.change24h)} today`} style={tintStyle(bucketHue(bucket.icon))}>
          {/* Its own background (owner, 9 Dec 2026): the basket's 7-day line in its tint; without one, its icon, big and faint. */}
          {basket.line && basket.line.length > 1
            ? <BasketLine points={basket.line} />
            : <span className="mk-bk-mark" aria-hidden="true"><BucketIcon icon={bucket.icon} size={featured ? 180 : 120} /></span>}
          <span className="mk-bk-head">
            <BucketIcon icon={bucket.icon} size={featured ? 40 : 26} tile className="mk-bk-icon" />
            <Move value={basket.change24h} size={featured ? 'lg' : 'sm'} />
          </span>
          <span className="mk-bk-titles">
            <b className="mk-bk-name">{bucket.name}</b>
            <span className="mk-bk-line">{bucket.line}</span>
          </span>
          {featured && <BasketCoins coins={basket.coins} />}
          {/* Every card says where it goes, bottom right (owner, 9 Dec 2026); small cards keep their coins on the left. */}
          <span className="mk-bk-foot">
            {!featured && (
              <span className="mk-bk-stack" aria-hidden="true">
                {basket.coins.slice(0, 5).map((coin) => <CoinIcon key={coin.symbol} coin={coin.symbol} size={28} />)}
                {basket.coins.length > 5 && <small className="num">+{basket.coins.length - 5}</small>}
              </span>
            )}
            <span className="mk-feature-go">Open {bucket.name} <Icon icon={ArrowRight} size="sm" /></span>
          </span>
        </a>
      </motion.li>
    );
  };
  return (
    <section className="mk-section" aria-labelledby="mk-bk-h">
      <SectionHead id="mk-bk-h" title="Ready-made baskets" sub="One trade, a whole theme" link={{ label: 'All baskets', href: BASKETS_PATH }} onNavigate={onNavigate} />
      <motion.ul className={`mk-bks is-${Math.min(rest.length, 4)}`} {...staggerProps(reduce, 0.04)}>
        {card(lead, true)}
        {rest.map((entry) => card(entry, false))}
      </motion.ul>
    </section>
  );
}

const pctOrDash = (value: number | null) => (value == null ? '–' : fmtPct(value));

/**
 * "Friends & creators": your crews (signed in) and people who shared a basket on the public board (public profiles
 * only). Real data only; with nobody to show yet, two ways in: start a crew, share a basket.
 */
function FriendsAndCreators({ onNavigate }: { onNavigate?: (href: string) => void }) {
  const perps = usePerpsAccount();
  const address = perps.signedIn && perps.address ? perps.address.toLowerCase() : null;
  // Same keys and shapes as Social › Crews and Baskets › Build your own, so the pages share one cache.
  const crews = useQuery({ queryKey: ['crews', address], enabled: Boolean(address), queryFn: () => socialFetch<{ crews: CrewLine[] }>('/api/markets/crews').then((b) => b.crews), staleTime: 60_000 });
  const board = useBoard();
  const rows = useMemo(() => friendRows({ crews: crews.data, ranked: board.data?.ranked, fresh: board.data?.fresh }), [crews.data, board.data]);
  const open = (event: MouseEvent) => {
    const link = (event.target as Element | null)?.closest?.('a[href^="/"]');
    if (!link || !onNavigate || !plainClick(event)) return;
    event.preventDefault();
    onNavigate(link.getAttribute('href')!);
  };
  return (
    <section className="mk-section" aria-labelledby="mk-friends-h" onClickCapture={open}>
      {/* No onNavigate here: the section's click handler above opens every link in it once. */}
      <SectionHead id="mk-friends-h" title="Friends & creators" sub={rows.length ? 'Crews and shared baskets' : 'Trading is better together'} link={{ label: 'Social', href: SOCIAL_PATH }} />
      {rows.length ? (
        <Card padding="sm" className="mk-friends-card">
          <List label="Friends & creators" className="mk-friends">
            {rows.map((row: FriendRow) => (row.kind === 'crew' ? (
              <Row key={row.key} href={socialHref('crews')} leading={<GlassIcon icon={ChatsCircle} hue="social" variant="soft" size="sm" />} label={row.name} sub={`Your crew · ${row.size} ${row.size === 1 ? 'member' : 'members'}`} chevron />
            ) : (
              <Row key={row.key} href={sharedBasketHref(row.shareId)} label={<Person name={row.person} avatar={row.avatar} size="md" />}
                sub={`Shared basket · ${row.basket}`} value={pctOrDash(row.move)} valueSub={row.move == null ? undefined : 'since shared'}
                tone={row.move == null ? 'default' : toneOf(row.move) === 'up' ? 'up' : toneOf(row.move) === 'down' ? 'down' : 'default'} chevron />
            )))}
          </List>
        </Card>
      ) : (
        <div className="mk-invite">
          <a className="ui-card is-interactive mk-invite-card" data-hue="social" href={socialHref('crews')}>
            <InviteArt kind="crew" />
            <GlassIcon icon={ChatsCircle} hue="social" size="lg" />
            <span className="mk-invite-text">
              <b>Start a crew</b>
              <span>A private group for friends: see each other’s trades in %, join one with a tap.</span>
            </span>
            <Icon icon={ArrowUpRight} size="lg" className="mk-place-go" />
          </a>
          <a className="ui-card is-interactive mk-invite-card" data-hue="baskets" href={basketsHref('build')}>
            <InviteArt kind="basket" />
            <GlassIcon icon={Basket} hue="baskets" size="lg" />
            <span className="mk-invite-text">
              <b>Share a basket</b>
              <span>Build your own mix of coins and put it on the board for others to follow.</span>
            </span>
            <Icon icon={ArrowUpRight} size="lg" className="mk-place-go" />
          </a>
        </div>
      )}
    </section>
  );
}

/** Loading: cards shaped like the real ones (no layout shift when the snapshot lands). */
function HubSkeleton() {
  return (
    <div className="mk-section mk-skeleton" aria-hidden="true">
      <Skeleton width={220} height={30} />
      <div className="mk-pop">
        <span className="ui-card mk-feature is-ghost"><Skeleton width="50%" height={44} /><Skeleton width="60%" height={52} /><Skeleton height={170} /></span>
        <span className="ui-card mk-rank is-ghost"><Skeleton lines={5} /></span>
      </div>
    </div>
  );
}

/**
 * The Markets hub ("/", plan §3), v3 "Polar": a hero over the sky (the title, the search as a command bar, the day on
 * Hyperliquid live), the six places as a bento (each in its own hue, with its own live picture), your Space today when
 * signed in (open trades + recent activity, from the one live account feed), "For you" once you have traded, then three
 * sections that help a newcomer pick a first trade: Popular now (most traded, gainers, losers), Ready-made baskets
 * (today's move, each theme in its hue) and Friends & creators.
 */
export default function MarketsHub({ snapshot: given, newcomer, forYou, onNavigate }: MarketsHubProps) {
  const own = given == null;
  const live = useHubSnapshot({ enabled: own });
  const snapshot = given ?? live.snapshot;
  const enabled = useMemo(() => new Set<ModeId>(HUB_MODE_IDS), []);
  const navigate = onNavigate ? (href: string) => onNavigate(href) : undefined;
  const failed = !snapshot && own && live.status === 'error';

  return (
    <HubData.Provider value={snapshot}>
      <div className="mk mk-hub">
        <section className="mk-hero" aria-label="Markets">
          <div className="mk-hero-main">
            <PageHeader
              size="hub"
              className="mk-head"
              kicker="Live on Hyperliquid"
              title="Markets"
              lead={<><span className="num">{WAYS_TO_TRADE}</span> ways to trade, <span className="num">{TOOL_COUNT}</span> tools on your side. Find a coin, a basket or a feature.</>}
            />
            <HubSearch enabled={HUB_MODE_IDS} markets={snapshot?.markets ?? []} onNavigate={navigate} />
          </div>
          <HeroDay coin={snapshot?.popular[0]} onNavigate={navigate} />
        </section>

        <Explorer recent={forYou?.recent} onNavigate={navigate} />

        <YourDesk onNavigate={navigate} />

        {!newcomer && forYou && <ForYou data={forYou} enabled={enabled} onNavigate={navigate} />}

        {failed && (
          <div role="alert" className="mk-section">
            <Card padding="lg" className="mk-hub-error">
              <Empty icon={CircleAlert} title="Couldn’t load the markets."
                action={<Button variant="secondary" onClick={live.refresh}>Try again</Button>} />
            </Card>
          </div>
        )}
        {!snapshot && !failed && <HubSkeleton />}

        {snapshot && <PopularNow coins={snapshot.popular} onNavigate={navigate} />}
        {/* News (owner, 7 Dec 2026): today's stories about markets you can trade here; a coin opens Trade. */}
        <NewsGrid moves={new Map((snapshot?.popular ?? []).map((coin) => [coin.symbol, { change24h: coin.change24h }]))}
          onTrade={(coin) => go(`${TRADE_PATH}?market=${encodeURIComponent(coin)}`, navigate)} />
        {snapshot && <ReadyBaskets baskets={snapshot.baskets} onNavigate={navigate} />}
        <FriendsAndCreators onNavigate={navigate} />
      </div>
    </HubData.Provider>
  );
}
