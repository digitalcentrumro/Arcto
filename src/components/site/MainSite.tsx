import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { AnimatePresence, MotionConfig, motion, useInView, useReducedMotion } from 'motion/react';
import { BRAND } from '../../lib/brand';
import {
  FREE_PERPS_INVITED_USD, FREE_PERPS_USD, HIP3_TENTHS, INVITE_PERK_DAYS, INVITE_PERK_MAX_DAYS, INVITE_QUALIFY_USD,
  PERPS_TIERS, TWAP_TENTHS, type PerpsTier,
} from '../../lib/fee-rules';
import { LIVE_MODE_IDS, MODE_GROUPS, modesInGroup, type ModeId } from '../../lib/markets/registry';
import type { HubBasket, HubCoin } from '../../lib/markets/hub-types';
import { siteUrl } from '../../lib/site';
import { AppHeader, useTheme } from '../AppHeader';
import AppFooter from '../AppFooter';
import LandingNav from '../LandingNav';
import HeroScene from '../scenes/HeroScene';
import FeeCompare from '../landing/FeeCompare';
import { Figure, type FigureProps } from '../ui/Figure';
import { PERCENT, priceFormat, useLiveHub, type LiveHub } from './live';
import { ease, useLoop } from './site-motion';
import {
  ArrowsDownUp, Check, ClockCounterClockwise, Crown, Export, Fire, Gift, Key, LockKey, Medal, Percent, Plant, Robot, Scales, ShieldCheck,
  SlidersHorizontal, Star, Trophy, UsersThree, Wallet, type Icon as PhosphorIcon,
} from '@phosphor-icons/react';
import { GlassIcon } from '../ui/GlassIcon';
import { Orb } from '../ui/Orb';
import { Segmented } from '../ui/Segmented';
import { MODE_GLASS } from './mode-icons';
import { BUCKETS, type BucketIconId } from '../../lib/perps-app/buckets';
import { bucketHue } from '../../lib/perps-app/bucket-hues';
import BucketIcon from '../perps-app/buckets/BucketIcon';
import SiteCoin from './SiteCoin';
import { ArrowRight, PlusIcon } from './SiteIcons';
import '../../styles/main-site.css';

/**
 * The main site (BRAND.domain): the presentation page (Markets plan §17: perps only, two sites). No wallet, no Privy,
 * no sign-in here: it explains the app and sends people to it (app.<domain>), and links Docs and Status, which this
 * site also serves.
 *
 * v3 "Polar" (owner, 6 Dec 2026: a real redesign). One fixed aurora-and-mountains sky behind the whole page: full
 * strength under the hero, veiled while you read, uncovered again at the end so the last call to action and the footer
 * sit over the mountains. The shared header (glass pill nav) and footer of both sites. Under the hero: a bento of live
 * product cards (the hub's cached snapshot, components/site/live.ts), three numbered steps, fees with the comparison,
 * questions, and one last call to action. Every brand string comes from BRAND; every fee from lib/fee-rules.ts; every
 * mode from the registry. Winning-only examples, with the plain risk line beside them.
 */

export interface MainSiteProps {
  /** The app ("Open app"). Default: https://app.<BRAND.domain>. */
  appUrl?: string;
  /** "Sign in" in the header. Default: <appUrl>/account. */
  signInUrl?: string;
  /** Docs on this same site. Default: /docs. */
  docsUrl?: string;
  /** Markets modes shown as live. Default: every live (built) mode in the registry. */
  liveModes?: readonly ModeId[];
}

/** Pages this site serves (same paths as the app's routes, components/AppHeader.tsx WORKSPACE_ROUTES). */
export const MAIN_SITE_PATHS = {
  docs: '/docs',
  fees: '/docs/trading/fees',
  status: '/uptime',
} as const;

export const defaultAppUrl = () => `https://app.${BRAND.domain}`;

/** A market's ticker without Hyperliquid's dex prefix ("xyz:PLTR" → "PLTR"), as the app shows it. */
const ticker = (symbol: string) => (symbol.includes(':') ? symbol.slice(symbol.indexOf(':') + 1) : symbol);
const pctOfTenths = (tenths: number) => `${(tenths / 1000).toFixed(3)}%`;
const usdWhole = (usd: number) => `$${usd.toLocaleString('en-US')}`;
const shortUsd = (usd: number) => (usd >= 1_000_000 ? `$${usd / 1_000_000}M` : usd >= 1000 ? `$${usd / 1000}k` : `$${usd}`);
const usd2 = (value: number) => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const BASE_FEE = pctOfTenths(PERPS_TIERS[0].tenths);
const HIP3_FEE = pctOfTenths(HIP3_TENTHS);
const FREE = shortUsd(FREE_PERPS_USD);
const FREE_FULL = usdWhole(FREE_PERPS_USD);
const FREE_INVITED = shortUsd(FREE_PERPS_INVITED_USD);
const FREE_INVITED_FULL = usdWhole(FREE_PERPS_INVITED_USD);
/** Deposit networks: the EVM networks of lib/relay-chains.generated.json the Deposit sheet offers (48 on 8 Dec 2026). */
const NETWORKS = '45+';
const RISK_LINE = 'The amount you put in is the most you can lose.';

/** "Under $5M", "$5M to $25M", "Over $25M", from the tier table. */
function tierVolume(index: number): string {
  const tier = PERPS_TIERS[index];
  const next = PERPS_TIERS[index + 1];
  if (index === 0 && next) return `Under ${shortUsd(next.minVolumeUsd)}`;
  if (!next) return `Over ${shortUsd(tier.minVolumeUsd)}`;
  return `${shortUsd(tier.minVolumeUsd)} to ${shortUsd(next.minVolumeUsd)}`;
}

/** Fades a block up once, the first time it scrolls into view (transform + opacity only: no layout shift). */
function Reveal({ children, className, delay = 0, as = 'div', id, style, hue }: {
  children: ReactNode; className?: string; delay?: number; as?: 'div' | 'article' | 'li'; id?: string; style?: CSSProperties;
  /** A place hue (arcto.css --hue-*): data-hue on the block. */
  hue?: string;
}) {
  const Tag = as === 'article' ? motion.article : as === 'li' ? motion.li : motion.div;
  return (
    <Tag id={id} style={style} data-hue={hue} className={className} initial={{ opacity: 0, y: 16 }} whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: '-60px' }} transition={{ duration: .7, delay, ease: [.16, 1, .3, 1] }}>
      {children}
    </Tag>
  );
}

const rise = (ms: number) => ({ '--rise-delay': `${ms}ms` }) as CSSProperties;
const app = (path: string) => siteUrl('app', path);

/* ---------- The sky: one scene behind the whole page ---------- */

/**
 * The presentation's aurora and mountains, fixed behind the page. A veil (the ground colour) rises as you scroll past
 * the hero, so the sections read on a calm ground, and falls again over the last screen, so the closing call to action
 * and the footer sit over the mountains. Opacity only (no motion of its own); both themes' scenes ready, one running.
 */
function Sky() {
  const veil = useRef<HTMLDivElement>(null);
  // The theme in use: its sky runs, the other one is drawn once and paused (switching only flips which one shows).
  const [theme, setTheme] = useState<'dark' | 'light'>(() => (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'));
  useEffect(() => {
    const read = () => setTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
    read();
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const el = veil.current;
      if (!el) return;
      const vh = window.innerHeight || 1;
      const y = window.scrollY;
      const max = Math.max(1, document.documentElement.scrollHeight - vh);
      const into = Math.min(1, y / (vh * 0.7));
      const toEnd = Math.min(1, Math.max(0, (max - y) / (vh * 1.2)));
      el.style.opacity = (into * (0.22 + 0.7 * toEnd)).toFixed(3);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    update();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, []);
  return (
    <div className="ms-sky" aria-hidden="true">
      {/* Both themes' skies are built once and kept ready, the other one paused (as the app's AmbientSky): CSS shows the
          one for html[data-theme], so a theme switch is instant (owner, 7 Dec 2026). */}
      {(['dark', 'light'] as const).map((scene) => (
        <div key={scene} className="ms-sky-layer" data-scene={scene}>
          <HeroScene seedTime={40} theme={scene} active={scene === theme} />
        </div>
      ))}
      <div className="ms-sky-shade" />
      <div ref={veil} className="ms-sky-veil" style={{ opacity: 0 }} />
    </div>
  );
}

/* ---------- Small live pieces ---------- */


/**
 * A number that rolls in (owner, 8 Dec 2026: "I don't want static"): the app's Figure (odometer digits), held at 0 until
 * it scrolls into view, then rolling to its value, and on to every new value after (live prices). Still with reduced
 * motion (Figure). Screen readers and tests always read the real value (Figure's hidden copy), even before it rolls.
 */
function Count(props: FigureProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const seen = useInView(ref, { once: true, margin: '-40px' });
  return <span ref={ref} className="ms-count"><Figure {...props} rollFrom={seen ? undefined : 0} /></span>;
}
const USD_2: FigureProps['format'] = { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 };
const PCT_3: FigureProps['format'] = { minimumFractionDigits: 3, maximumFractionDigits: 3 };
/** A fee in tenths of a basis point, as "0.015%", rolling in. */
const Fee = ({ tenths }: { tenths: number }) => <Count value={tenths / 1000} format={PCT_3} suffix="%" />;

/** A change in a tinted pill with an arrow (never colour alone). */
function Change({ value, size = 'md' }: { value: number; size?: 'sm' | 'md' }) {
  const up = value >= 0;
  return (
    <span className={`ms-change is-${up ? 'up' : 'down'} is-${size}`}>
      <svg viewBox="0 0 10 10" aria-hidden="true"><path d={up ? 'M5 2 9 7.5H1Z' : 'M5 8 1 2.5h8Z'} /></svg>
      <Count value={Math.abs(value) / 100} format={{ style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2 }} />
      <span className="ms-sr">{up ? ' up' : ' down'}</span>
    </span>
  );
}

/** A small line of `points` (oldest first), filled under; with `draw` it is uncovered left to right once on screen. */
function Spark({ points, tone, className, draw = false }: { points: number[]; tone: 'up' | 'down'; className?: string; draw?: boolean }) {
  const id = `ms-spark-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const ref = useRef<SVGSVGElement>(null);
  const seen = useInView(ref, { once: true });
  const W = 120;
  const H = 40;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const xy = points.map((value, index) => [(index / Math.max(1, points.length - 1)) * W, H - 3 - ((value - min) / span) * (H - 6)] as const);
  const line = xy.map(([x, y], index) => `${index ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const area = `${line} L${W},${H} L0,${H} Z`;
  return (
    <svg ref={ref} className={`ms-spark is-${tone}${className ? ` ${className}` : ''}`} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" className="ms-spark-top" />
          <stop offset="1" className="ms-spark-bottom" />
        </linearGradient>
        {draw && (
          <clipPath id={`${id}-clip`}>
            <motion.rect x="0" y="-4" height={H + 8} initial={{ width: 0 }} animate={{ width: seen ? W : 0 }}
              transition={{ duration: 1.6, ease: [.22, 1, .36, 1] }} />
          </clipPath>
        )}
      </defs>
      <g clipPath={draw ? `url(#${id}-clip)` : undefined}>
        <path d={area} fill={`url(#${id})`} className="ms-spark-area" />
        <path d={line} className="ms-spark-line" />
      </g>
    </svg>
  );
}

/** The hero's chip: live price of the busiest coins, one after another. */
function LiveChip({ hub }: { hub: LiveHub }) {
  const coins = hub.popular.slice(0, 4);
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (coins.length < 2) return undefined;
    const timer = window.setInterval(() => setIndex((current) => (current + 1) % coins.length), 4200);
    return () => window.clearInterval(timer);
  }, [coins.length]);
  const coin = coins[index % Math.max(1, coins.length)];
  if (!coin) return null;
  return (
    <div className="ms-chip ms-rise" style={rise(0)}>
      <span className={hub.live ? 'ms-chip-live' : 'ms-chip-live is-example'}><i aria-hidden="true" />{hub.live ? 'Live' : 'Example'}</span>
      <span className="ms-chip-coin">
        <AnimatePresence mode="wait" initial={false}>
          <motion.span key={coin.symbol} className="ms-chip-name" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: .28, ease: [.22, 1, .36, 1] }}>
            <SiteCoin coin={coin.symbol} size={22} />
            <b>{ticker(coin.symbol)}</b>
          </motion.span>
        </AnimatePresence>
        {/* Outside the swap: the price and change roll from one coin's figures to the next instead of restarting at 0. */}
        <Count value={coin.price} format={priceFormat(coin.price)} />
        {coin.changeKnown !== false && <Change value={coin.change24h} size="sm" />}
      </span>
    </div>
  );
}

/* ---------- Hero ---------- */

/**
 * The headline (owner, 8 Dec 2026: "something more astonishing … and make it animated"): "Trade ___ like nowhere else.",
 * the blank rolling through what you can trade here (a coin, a stock, gold, a whole theme, the news) and resting on
 * "anything". Each word rises in from below, sharpening out of a blur, while the old one lifts away; the blank's width
 * glides to the new word so the line never jumps. With reduced motion it shows "anything", still.
 */
const HERO_WORDS = ['Bitcoin', 'Nvidia', 'gold', 'AI', 'the news', 'anything'] as const;
const HERO_WORD_MS = 2200;
/** Under the buttons: whose money it is, and the risk in one line. */
const HERO_TRUST = 'Your wallet, your keys. Trading is risky: you can lose what you put in.';

function HeroWord() {
  const reduced = useReducedMotion();
  const ref = useRef<HTMLSpanElement>(null);
  const inView = useInView(ref);
  const [index, setIndex] = useState(0);
  const [widths, setWidths] = useState<number[]>([]);
  const measure = useRef<HTMLSpanElement>(null);
  // Each word's width in the headline's own font, so the blank can glide between them.
  useEffect(() => {
    const read = () => setWidths([...(measure.current?.children ?? [])].map((el) => (el as HTMLElement).getBoundingClientRect().width));
    read();
    void document.fonts?.ready.then(read);
    window.addEventListener('resize', read);
    return () => window.removeEventListener('resize', read);
  }, []);
  useEffect(() => {
    if (reduced || !inView) return undefined;
    const timer = window.setInterval(() => setIndex((i) => (i + 1) % HERO_WORDS.length), HERO_WORD_MS);
    return () => window.clearInterval(timer);
  }, [reduced, inView]);
  const shown = reduced ? HERO_WORDS.length - 1 : index;
  const word = HERO_WORDS[shown];
  return (
    <span ref={ref} className="ms-hero-word">
      <span ref={measure} className="ms-hero-word-measure">{HERO_WORDS.map((w) => <span key={w}>{w}</span>)}</span>
      <motion.span className="ms-hero-word-slot" animate={{ width: widths[shown] ?? 'auto' }} transition={{ duration: .55, ease: [.22, 1, .36, 1] }}>
        <AnimatePresence initial={false} mode="popLayout">
          <motion.span key={word} className="ms-hero-word-text"
            initial={{ y: '55%', opacity: 0, filter: 'blur(10px)' }}
            animate={{ y: '0%', opacity: 1, filter: 'blur(0px)' }}
            exit={{ y: '-55%', opacity: 0, filter: 'blur(10px)' }}
            transition={{ duration: .55, ease: [.22, 1, .36, 1] }}>
            {word}
          </motion.span>
        </AnimatePresence>
      </motion.span>
    </span>
  );
}

function Hero({ appUrl, hub }: { appUrl: string; hub: LiveHub }) {
  return (
    <section className="ms-hero" aria-labelledby="ms-hero-title">
      <div className="ms-wrap ms-hero-copy">
        <LiveChip hub={hub} />
        <h1 id="ms-hero-title" className="ms-rise" style={rise(80)} aria-label={`Trade ${HERO_WORDS.join(', ')}, like nowhere else.`}>
          <span className="ms-h1-line" aria-hidden="true">Trade <HeroWord /></span>
          <span className="ms-h1-tail" aria-hidden="true">like nowhere else.</span>
        </h1>
        <p className="ms-lead ms-rise" style={rise(160)}>
          Crypto, stocks and gold on Hyperliquid, in plain dollars. Tap Up or Down, buy a whole theme in one trade, or set
          rules that trade while you sleep.
        </p>
        <div className="ms-actions ms-rise" style={rise(240)}>
          <a className="ui-button ui-button-primary ui-button-lg ms-cta" href={appUrl}>
            <span className="ui-button-label">Open app</span><ArrowRight />
          </a>
          <a className="ui-button ui-button-secondary ui-button-lg ms-cta-2" href="#how">
            <span className="ui-button-label">How it works</span>
          </a>
        </div>
        <p className="ms-hero-risk ms-rise" style={rise(320)}>{HERO_TRUST}</p>
      </div>
      {/* Plain names, not links (owner, 8 Dec 2026). */}
      <div className="ms-rails ms-rise" style={rise(420)}>
        <span>Runs on</span>
        <span className="ms-rail"><img src="/integrations/hyperliquid.svg" alt="" width="18" height="18" />Hyperliquid</span>
        <span className="ms-rail"><img src="/integrations/relay-mark.svg" alt="" width="18" height="18" />Relay</span>
        <span className="ms-rail"><img src="/integrations/privy-mark.svg" alt="" width="18" height="18" />Privy</span>
      </div>
    </section>
  );
}

/* ---------- Section heads ---------- */

function Head({ id, kicker, title, lead, align = 'center', children }: {
  id: string; kicker: string; title: ReactNode; lead?: ReactNode; align?: 'center' | 'start'; children?: ReactNode;
}) {
  return (
    <Reveal className={`ms-head is-${align}`}>
      <p className="ms-kicker"><i aria-hidden="true" />{kicker}</p>
      <h2 id={id}>{title}</h2>
      {lead && <p className="ms-head-lead">{lead}</p>}
      {children}
    </Reveal>
  );
}

/* ---------- The bento of live product cards ---------- */

function CardHead({ kicker, title, live, aside, glyph }: { kicker: string; title: string; live?: boolean; aside?: ReactNode; glyph?: PhosphorIcon }) {
  return (
    <header className="ms-card-head">
      {glyph && <GlassIcon icon={glyph} />}
      <div className="ms-card-titles">
        <p className="ms-card-kicker">{live !== undefined && <i className={live ? 'is-live' : undefined} aria-hidden="true" />}{kicker}</p>
        <h3>{title}</h3>
      </div>
      {aside}
    </header>
  );
}

const CardLink = ({ href, children }: { href: string; children: ReactNode }) => (
  <a className="ms-card-link" href={href}>{children}<ArrowRight /></a>
);

/** A trade ticket as it looks in the app: BTC Up with $50 at 5×, on the live price. */
function TicketCard({ hub }: { hub: LiveHub }) {
  const btc = hub.popular.find((coin) => coin.symbol === 'BTC') ?? hub.popular[0];
  const [side, setSide] = useState<'up' | 'down'>('up');
  const PUT_IN = 50;
  const LEVERAGE = 5;
  const tone = btc.change24h >= 0 ? 'up' : 'down';
  const word = side === 'up' ? 'Up' : 'Down';
  return (
    <Reveal as="article" className="ms-card ms-ticket" hue="trade">
      <CardHead kicker="Trade" title="Up or Down on one coin" glyph={ArrowsDownUp} />
      <div className="ms-ticket-body">
        <div className="ms-ticket-market">
          <SiteCoin coin={btc.symbol} size={40} />
          <span className="ms-ticket-name"><b>{btc.symbol}</b><small>{hub.live ? 'Live · 24 hours' : 'Example · 24 hours'}</small></span>
          <span className="ms-ticket-price">
            <Count value={btc.price} format={priceFormat(btc.price)} />
            {btc.changeKnown !== false && <Change value={btc.change24h} size="sm" />}
          </span>
        </div>
        <Spark points={btc.points} tone={tone} className="ms-ticket-chart" draw />
        <Segmented label="Example side" value={side} onValueChange={setSide} block size="lg"
          options={[{ value: 'up', label: '▲ Up', tone: 'up' }, { value: 'down', label: '▼ Down', tone: 'down' }]} />
        <dl className="ms-ticket-fields" aria-label={`Example: $${PUT_IN} at ${LEVERAGE}×`}>
          <div className="ms-well"><dt>Amount</dt><dd><Count value={PUT_IN} format={USD_2} /></dd></div>
          <div className="ms-well">
            <dt>Leverage</dt>
            <dd><Count value={LEVERAGE} suffix="×" /></dd>
            <span className="ms-track" aria-hidden="true"><i style={{ width: '22%' }} /><b style={{ left: '22%' }} /></span>
          </div>
        </dl>
        <p className="ms-ticket-note"><span>Most you can lose</span><b><Count value={PUT_IN} format={USD_2} /></b></p>
        <a className={`ms-go is-${side}`} href={app('/trade')}>{word} ${PUT_IN} at {LEVERAGE}×<span className="ms-go-hint">in the app</span></a>
      </div>
    </Reveal>
  );
}

/** The busiest coins today, with their last 24 hours. */
function PopularCard({ hub }: { hub: LiveHub }) {
  const rows = hub.popular.slice(0, 5);
  return (
    <Reveal as="article" className="ms-card ms-popular" delay={.05} hue="positions">
      <CardHead kicker={hub.live ? 'Live from Hyperliquid' : 'Example'} live={hub.live} title="Popular now" glyph={Fire}
        aside={<CardLink href={app('/')}>All markets</CardLink>} />
      <ul className="ms-rows">
        {rows.map((coin: HubCoin, index) => (
          <li key={coin.symbol}>
            <span className="ms-row-rank num" aria-hidden="true">{index + 1}</span>
            <SiteCoin coin={coin.symbol} size={30} />
            <b className="ms-row-sym">{ticker(coin.symbol)}</b>
            <Spark points={coin.points} tone={coin.change24h >= 0 ? 'up' : 'down'} className="ms-row-spark" />
            <Count className="ms-row-price" value={coin.price} format={priceFormat(coin.price)} />
            {coin.changeKnown === false ? <span className="ms-row-na">–</span> : <Change value={coin.change24h} size="sm" />}
          </li>
        ))}
      </ul>
    </Reveal>
  );
}

/** A ready-made basket: today's best one, coin by coin, in its theme's own icon and colour. */
function BasketCard({ hub }: { hub: LiveHub }) {
  const basket: HubBasket = [...hub.baskets].sort((a, b) => b.change24h - a.change24h)[0];
  const bucket = BUCKETS.find((entry) => entry.id === basket.id);
  const icon: BucketIconId = bucket?.icon ?? 'ai';
  const coins = basket.coins.slice(0, 5);
  const most = Math.max(0.1, ...coins.map((coin) => Math.abs(coin.change24h)));
  const barsRef = useRef<HTMLUListElement>(null);
  const barsSeen = useInView(barsRef, { once: true });
  return (
    <Reveal as="article" className="ms-card ms-basket" delay={.1} hue="baskets" style={{ '--hue': bucketHue(icon) } as CSSProperties}>
      <CardHead kicker="Basket" title="A whole theme in one trade" />
      <div className="ms-basket-top">
        <span className="ms-basket-mark" aria-hidden="true"><BucketIcon icon={icon} size={26} /></span>
        <span className="ms-basket-name">{basket.name}<small>{bucket?.line ?? `${basket.coins.length} coins`}</small></span>
        <Change value={basket.change24h} />
      </div>
      <ul ref={barsRef} className="ms-bars">
        {coins.map((coin, index) => (
          <li key={coin.symbol}>
            <SiteCoin coin={coin.symbol} size={22} />
            <b title={ticker(coin.symbol)}>{ticker(coin.symbol)}</b>
            <span className="ms-bar" aria-hidden="true">
              <i className={coin.change24h >= 0 ? 'is-up' : 'is-down'}
                style={{ transform: `scaleX(${barsSeen ? Math.abs(coin.change24h) / most : 0})`, transitionDelay: `${200 + index * 60}ms` }} />
            </span>
            <span className={`ms-bar-pct ${coin.change24h >= 0 ? 'is-up' : 'is-down'}`}><Count value={coin.change24h} format={{ minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: 'always' }} suffix="%" /></span>
          </li>
        ))}
      </ul>
      <CardLink href={app('/baskets?tab=ready')}>Ready-made baskets</CardLink>
    </Reveal>
  );
}

/** An Autopilot rule, as the one sentence you write in the app, with the moment it fires. */
function AutomateCard() {
  return (
    <Reveal as="article" className="ms-card ms-automate" delay={.15} hue="automate">
      <CardHead kicker="Automate" title="Rules that trade while you sleep" glyph={Robot} />
      <p className="ms-rule" aria-label="Example rule: when BTC drops 5%, open Up with $50.">
        <span aria-hidden="true">When</span>
        <span className="ms-token" aria-hidden="true"><SiteCoin coin="BTC" size={18} />BTC</span>
        <span className="ms-token is-down" aria-hidden="true">drops</span>
        <span className="ms-token num" aria-hidden="true">5%</span>
        <span aria-hidden="true">open</span>
        <span className="ms-token is-up" aria-hidden="true">Up</span>
        <span className="ms-token num" aria-hidden="true">$50</span>
      </p>
      <div className="ms-pulse" aria-hidden="true">
        <span className="ms-pulse-line"><i /><b /></span>
        <span className="ms-pulse-foot"><span className="ms-switch is-on"><i /></span>On · checks every minute</span>
      </div>
      <CardLink href={app('/automate?tab=autopilot')}>Open Automate</CardLink>
    </Reveal>
  );
}

const LEAGUE = [
  { name: 'northwind', pct: 18.4 },
  { name: 'You', pct: 12.7, you: true },
  { name: 'kitepoint', pct: 9.2 },
  { name: 'saltmarsh', pct: 6.1 },
];

/** League: this week's group, by %, the top three on a podium. Example names. */
function LeagueCard() {
  const podium = [LEAGUE[1], LEAGUE[0], LEAGUE[2]];
  return (
    <Reveal as="article" className="ms-card ms-league" delay={.05} hue="social">
      <CardHead kicker="Social · example" title="Weekly leagues, fair for every size" glyph={Trophy} />
      <div className="ms-podium" aria-hidden="true">
        {podium.map((row) => {
          const place = LEAGUE.indexOf(row) + 1;
          return (
            <span key={row.name} className={`ms-podium-step is-${place}${row.you ? ' is-you' : ''}`}>
              <Orb seed={row.you ? 'you-arcto' : row.name} size={38} />
              <b>{row.name}</b>
              <span className="ms-podium-pct"><Count value={row.pct} format={{ minimumFractionDigits: 1, maximumFractionDigits: 1 }} prefix="+" suffix="%" /></span>
              <span className="ms-podium-block num">{place}</span>
            </span>
          );
        })}
      </div>
      <p className="ms-league-you"><Orb seed="you-arcto" size={26} />You are 2nd this week<b><Count value={12.7} format={{ minimumFractionDigits: 1, maximumFractionDigits: 1 }} prefix="+" suffix="%" /></b></p>
      <CardLink href={app('/social?tab=climb')}>Join League</CardLink>
    </Reveal>
  );
}

const SAFETY: ReadonlyArray<{ glyph: PhosphorIcon; title: string; text: string }> = [
  { glyph: Wallet, title: 'Your own wallet', text: `Made when you sign in. ${BRAND.name} never sees its key.` },
  { glyph: Export, title: 'Export anytime', text: 'Take the key with you whenever you like.' },
  { glyph: ShieldCheck, title: 'Two-factor', text: 'An authenticator app or a passkey.' },
  { glyph: Key, title: 'Trading key', text: 'It places trades. It can never move your money.' },
];

function SafetyCard() {
  return (
    <Reveal as="article" className="ms-card ms-safety" delay={.1} hue="account">
      <CardHead kicker="Account and safety" title="Your account. Your wallet." glyph={LockKey} />
      <div className="ms-safety-body">
        <ul className="ms-safety-list">
          {SAFETY.map((item) => (
            <li key={item.title}><GlassIcon icon={item.glyph} variant="soft" size="sm" /><b>{item.title}</b><span>{item.text}</span></li>
          ))}
        </ul>
        <span className="ms-vault" aria-hidden="true">
          <svg viewBox="0 0 120 120">
            <circle className="ms-vault-ring" cx="60" cy="60" r="52" />
            <circle className="ms-vault-ring is-2" cx="60" cy="60" r="38" />
            <path className="ms-vault-shield" d="M60 30 38 39v17c0 14 9.5 25.5 22 31 12.5-5.5 22-17 22-31V39Z" />
            <path className="ms-vault-check" d="m50 60 7 7 14-15" />
          </svg>
        </span>
      </div>
      <CardLink href="/docs/trust-and-security/security">How your account is protected</CardLink>
    </Reveal>
  );
}

/**
 * The ways in, split in two (owner, 8 Dec 2026: "Every way to trade" listed 22, but only 12 open a trade): first the
 * 12 ways to trade, then the 10 tools around them (guards, alerts, friends, your record). One card per group of the
 * registry, in its place's hue, each mode with its mark. Protect opens a trade (a 1× Down cover for coins you hold), so
 * on this page it sits with Invest, not with Lifeline and Alerts.
 */
const GROUP_LOOK: Record<string, { hue: string; glyph: PhosphorIcon; line: string }> = {
  trade: { hue: 'trade', glyph: ArrowsDownUp, line: 'Coins, themes and matchups' },
  invest: { hue: 'earn', glyph: Plant, line: 'Hold, earn, follow and protect' },
  control: { hue: 'automate', glyph: SlidersHorizontal, line: 'Guards and alerts' },
  social: { hue: 'social', glyph: UsersThree, line: 'With your friends' },
  account: { hue: 'history', glyph: ClockCounterClockwise, line: 'Your record' },
};
/** Where a mode's card is on this page when it isn't its registry group. */
const WAY_CARD: Partial<Record<ModeId, string>> = { shield: 'invest' };
const WAY_BLOCKS = [
  { id: 'trading', title: (n: number) => `${n} ways to trade`, lead: 'Each one opens a trade. Pick what fits.', groups: ['trade', 'invest'] },
  { id: 'tools', title: (n: number) => `${n} tools around your trades`, lead: 'Guards, alerts, friends and your record.', groups: ['control', 'social', 'account'] },
] as const;

function Ways({ liveModes }: { liveModes: readonly ModeId[] }) {
  const live = MODE_GROUPS.flatMap((group) => modesInGroup(group.id)).filter((mode) => liveModes.includes(mode.id));
  const cardOf = (mode: (typeof live)[number]) => WAY_CARD[mode.id] ?? mode.group;
  return (
    <div className="ms-ways">
      {WAY_BLOCKS.map((block) => {
        const inBlock = live.filter((mode) => (block.groups as readonly string[]).includes(cardOf(mode)));
        if (!inBlock.length) return null;
        return (
          <section key={block.id} className={`ms-ways-block is-${block.id}`} aria-labelledby={`ms-ways-${block.id}`}>
            <Reveal className="ms-ways-head">
              <h3 id={`ms-ways-${block.id}`}>{block.title(inBlock.length)}</h3>
              <p>{block.lead}</p>
            </Reveal>
            <div className="ms-ways-grid">
              {block.groups.map((groupId, index) => {
                const modes = inBlock.filter((mode) => cardOf(mode) === groupId);
                const group = MODE_GROUPS.find((g) => g.id === groupId);
                const look = GROUP_LOOK[groupId] ?? GROUP_LOOK.trade;
                if (!modes.length || !group) return null;
                return (
                  <Reveal as="article" key={groupId} delay={index * .05} hue={look.hue} className={`ms-card ms-way is-${groupId}`}>
                    <header className="ms-way-head">
                      <GlassIcon icon={look.glyph} />
                      <div><h4>{group.name}</h4><small>{look.line}</small></div>
                    </header>
                    <ul>
                      {modes.map((mode) => (
                        <li key={mode.id} title={mode.tagline}>
                          <GlassIcon icon={MODE_GLASS[mode.id]} variant="soft" size="sm" />
                          <span className="ms-way-text"><b>{mode.name}</b><small>{mode.tagline}</small></span>
                        </li>
                      ))}
                    </ul>
                  </Reveal>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function Showcase({ hub, liveModes }: { hub: LiveHub; liveModes: readonly ModeId[] }) {
  return (
    <section id="markets" className="ms-section ms-showcase" aria-labelledby="ms-markets-title">
      <div className="ms-wrap">
        <Head id="ms-markets-title" kicker="Markets" title={<>One environment<br />for every market.</>}
          lead="Coins, stocks, gold and whole themes. Trade them, automate them, or race your friends." />
        <div className="ms-bento">
          <TicketCard hub={hub} />
          <PopularCard hub={hub} />
          <BasketCard hub={hub} />
          <AutomateCard />
          <LeagueCard />
          <SafetyCard />
        </div>
        <p className="ms-risk">Examples and live prices. {RISK_LINE}</p>
        <Ways liveModes={liveModes} />
      </div>
    </section>
  );
}

/* ---------- How it works ---------- */

/**
 * The three steps as small live scenes (owner, 8 Dec 2026: "make it more alive"). Each is a pure function of `lt`, the
 * ms since its own step began on the section's clock (negative before, past STEP_MS after): it plays once in turn and
 * holds its last frame until the loop starts again. With reduced motion every scene shows its last frame.
 *  - Sign in: the email types itself, Continue is pressed, the form gives way to the wallet made for you.
 *  - Add money: tokens on three networks flow into one USDC balance, which counts up.
 *  - Trade: the chart draws, Up is tapped, the trade's result appears.
 */
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const between = (lt: number, from: number, to: number) => lt >= from && lt < to;
const EMAIL = 'you@email.com';

function SignInArt({ lt }: { lt: number }) {
  const typed = EMAIL.slice(0, Math.floor(clamp01((lt - 150) / 1100) * EMAIL.length));
  const out = ease(lt, 1700, 2100);
  const wallet = ease(lt, 1900, 2450);
  return (
    <span className="ms-art ms-art-signin" aria-hidden="true">
      <span className="ms-art-layer" style={{ opacity: 1 - out, transform: `translateY(${-10 * out}px) scale(${1 - .04 * out})` }}>
        <span className="ms-art-field">{typed || <em>Email</em>}<i /></span>
        <span className={`ms-art-btn${between(lt, 1350, 1600) ? ' is-pressed' : ''}`}>Continue</span>
      </span>
      <span className="ms-art-layer ms-art-wallet" style={{ opacity: wallet, transform: `translateY(${12 * (1 - wallet)}px)` }}>
        <Orb seed="arcto-demo-wallet" size={34} letter={false} />
        <span><small>Your wallet</small><b className="num">0x7a3f…c41e</b></span>
        <span className="ms-art-ok"><Check /></span>
      </span>
    </span>
  );
}

/** Points along a cubic Bézier (the flow lines into the balance). */
function bezier(u: number, p0: number[], p1: number[], p2: number[], p3: number[]) {
  const v = 1 - u;
  return [0, 1].map((i) => v * v * v * p0[i] + 3 * v * v * u * p1[i] + 3 * v * u * u * p2[i] + u * u * u * p3[i]);
}
const FLOWS = [
  { coin: 'ETH', y: 22, c: [[44, 22], [100, 22], [104, 48], [152, 48]] },
  { coin: 'ARB', y: 48, c: [[44, 48], [80, 48], [120, 48], [152, 48]] },
  { coin: 'OP', y: 74, c: [[44, 74], [100, 74], [104, 48], [152, 48]] },
];
const DEPOSIT_USD = 250;

function DepositArt({ lt }: { lt: number }) {
  const arrivals = FLOWS.map((_, i) => 300 + i * 260 + 900);
  const bump = Math.max(0, ...arrivals.map((at) => 1 - Math.abs(lt - at) / 160));
  const balance = DEPOSIT_USD * ease(lt, 1000, 2400);
  return (
    <span className="ms-art ms-art-deposit" aria-hidden="true">
      <svg viewBox="0 0 220 96">
        {FLOWS.map((flow) => {
          const [p0, p1, p2, p3] = flow.c;
          return <path key={flow.coin} className="ms-art-flow" d={`M${p0} C ${p1}, ${p2}, ${p3}`} />;
        })}
        {FLOWS.map((flow, i) => {
          const u = (lt - (300 + i * 260)) / 900;
          if (u <= 0 || u >= 1) return null;
          const [x, y] = bezier(1 - (1 - u) ** 2, flow.c[0], flow.c[1], flow.c[2], flow.c[3]);
          return <circle key={flow.coin} className="ms-art-drop" cx={x} cy={y} r="3.5" />;
        })}
        <circle className="ms-art-usdc" cx="176" cy="48" r="22" style={{ transform: `scale(${1 + .1 * bump})` }} />
        <text className="ms-art-usdc-t" x="176" y="54">$</text>
      </svg>
      {FLOWS.map((flow) => (
        <span key={flow.coin} className="ms-art-src" style={{ top: flow.y - 11 }}><SiteCoin coin={flow.coin} size={22} /></span>
      ))}
      <span className="ms-art-balance"><small>USDC</small><b className="num">${usd2(balance)}</b></span>
    </span>
  );
}

const TRADE_LINE = 'M0 44 L25 38 L50 40 L75 30 L100 32 L125 22 L150 24 L175 10 L200 6';

function TradeArt({ lt }: { lt: number }) {
  const draw = ease(lt, 0, 1300);
  const tap = ease(lt, 1450, 1950);
  const result = ease(lt, 1800, 2200);
  const pnl = 12.4 * ease(lt, 1900, 2700);
  return (
    <span className="ms-art ms-art-trade" aria-hidden="true">
      <span className="ms-art-chart">
        <svg viewBox="0 0 200 48" preserveAspectRatio="none" style={{ clipPath: `inset(-20% ${100 - draw * 100}% -20% 0)` }}>
          <path className="ms-art-area" d={`${TRADE_LINE} L200 48 L0 48Z`} />
          <path className="ms-art-line" d={TRADE_LINE} />
        </svg>
        {draw > .98 && <i className="ms-art-live" />}
        <span className="ms-art-pnl" style={{ opacity: result, transform: `translateY(${8 * (1 - result)}px)` }}>
          <SiteCoin coin="BTC" size={16} /><span>Up</span><b className="num">+${usd2(pnl)}</b>
        </span>
      </span>
      <span className="ms-art-seg">
        <b className={between(lt, 1450, 1650) ? 'is-pressed' : undefined}>
          ▲ Up{tap > 0 && tap < 1 && <i className="ms-art-ripple" style={{ opacity: 1 - tap, transform: `scale(${.4 + tap})` }} />}
        </b>
        <span>▼ Down</span>
      </span>
    </span>
  );
}

function StepArt({ step, lt }: { step: number; lt: number }) {
  if (step === 0) return <SignInArt lt={lt} />;
  if (step === 1) return <DepositArt lt={lt} />;
  return <TradeArt lt={lt} />;
}

const STEPS: ReadonlyArray<{ title: string; text: string; hue: string }> = [
  { title: 'Sign in', text: 'Email or Google. Your wallet is made for you.', hue: 'automate' },
  { title: 'Add money', text: `From any wallet on ${NETWORKS} networks. It arrives as USDC.`, hue: 'positions' },
  { title: 'Trade', text: 'Pick a market and an amount. Tap Up or Down.', hue: 'trade' },
];
const STEP_MS = 3000;
/** The three scenes, then a pause on the finished row before the loop starts again. */
const STEPS_PERIOD = STEP_MS * STEPS.length + 2600;

/** Three numbered cards, each with a small live scene, played one after another. */
function HowItWorks() {
  const { ref, t } = useLoop<HTMLOListElement>(STEPS_PERIOD, STEPS_PERIOD - 1);
  return (
    <section id="how" className="ms-section ms-how" aria-labelledby="ms-how-title">
      <div className="ms-wrap">
        <Head id="ms-how-title" kicker="How it works" title="Three steps. About a minute." lead="No seed phrase, no extension, no bridge to figure out." />
        <ol ref={ref} className="ms-steps">
          {STEPS.map((step, index) => {
            const fill = ease(t, index * STEP_MS, index * STEP_MS + STEP_MS * .8);
            return (
              <Reveal as="li" key={step.title} delay={index * .06} hue={step.hue} className={fill > 0 ? 'ms-card ms-step is-lit' : 'ms-card ms-step'}>
                <span className="ms-step-line" aria-hidden="true"><i style={{ transform: `scaleX(${fill})` }} /></span>
                <span className="ms-step-stage"><StepArt step={index} lt={t - index * STEP_MS} /></span>
                <span className="ms-step-num num" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
                <h3>{step.title}</h3>
                <p>{step.text}</p>
              </Reveal>
            );
          })}
        </ol>
      </div>
    </section>
  );
}

/* ---------- Tiers ---------- */

/** Each tier's mark (as TierBadge in the app: Medal, Star, Crown) and hue. */
const TIER_LOOK: Record<PerpsTier, { glyph: PhosphorIcon; hue: string; line: string }> = {
  standard: { glyph: Medal, hue: 'positions', line: 'Where everyone starts' },
  pro: { glyph: Star, hue: 'trade', line: 'For regular traders' },
  elite: { glyph: Crown, hue: 'automate', line: 'Our lowest fee' },
};

/**
 * The fee tiers (owner, 8 Dec 2026: a section above Fees). One card per tier (lib/fee-rules.ts PERPS_TIERS): its mark,
 * the 30-day volume that earns it, the fee as the big figure, post-only in the footer; then how invites lift you a tier.
 * Every number comes from fee-rules, so the section can't drift from what the app charges.
 */
function Tiers({ docsUrl }: { docsUrl: string }) {
  return (
    <section id="tiers" className="ms-section ms-tiers-section" aria-labelledby="ms-tiers-title">
      <div className="ms-wrap">
        <Head id="ms-tiers-title" kicker="Tiers" title="Three tiers. Each one cheaper."
          lead={`Your tier follows how much you traded through ${BRAND.name} in the last 30 days. It moves up by itself: nothing to apply for.`} />
        <ol className="ms-tier-grid">
          {PERPS_TIERS.map((tier, index) => {
            const look = TIER_LOOK[tier.id];
            return (
              <Reveal as="li" key={tier.id} delay={index * .06} hue={look.hue} className={`ms-card ms-tier is-${tier.id}`}>
                <span className="ms-tier-edge" aria-hidden="true" />
                <header className="ms-tier-head">
                  <GlassIcon icon={look.glyph} />
                  <div><h3>{tier.name}</h3><small>{look.line}</small></div>
                </header>
                <p className="ms-tier-fee"><Fee tenths={tier.tenths} /><small>a trade</small></p>
                <p className="ms-tier-volume">{index === 0 ? 'From your first trade' : `${tierVolume(index)} in 30 days`}</p>
                <p className="ms-tier-foot">Post-only orders <Fee tenths={tier.aloTenths} /></p>
              </Reveal>
            );
          })}
        </ol>
        <Reveal className="ms-card ms-tier-invite" hue="social" delay={.12}>
          <GlassIcon icon={UsersThree} />
          <p>
            <b>Invite friends, move up sooner.</b> Each friend you invite who then trades <span className="num">{usdWhole(INVITE_QUALIFY_USD)}</span> after
            their free start gives you the next tier’s fee for <span className="num">{INVITE_PERK_DAYS}</span> days, banked up to <span className="num">{INVITE_PERK_MAX_DAYS}</span>.
          </p>
          <a className="ms-card-link" href={`${docsUrl}/trading/fees#invites`}>How invites work<ArrowRight /></a>
        </Reveal>
      </div>
    </section>
  );
}

/* ---------- Fees ---------- */

/**
 * Fees (owner, 8 Dec 2026: everything about fees here; tiers have their own section above). The free start, then one
 * line per rate at Standard (fee-rules builderTenths), the Maker only discount marked on its row. Plain and short:
 * one line each, no notes under the rows.
 */
const STANDARD = PERPS_TIERS[0];
const MAKER_SAVES = `${Math.round((1 - STANDARD.aloTenths / STANDARD.tenths) * 100)}% less`;
/** `tenths`: the fee in tenths of a basis point; 0 = free. */
const FEE_ROWS: ReadonlyArray<{ what: string; tenths: number; tag?: string }> = [
  { what: 'Market orders', tenths: STANDARD.tenths },
  { what: 'Maker only orders', tenths: STANDARD.aloTenths, tag: MAKER_SAVES },
  { what: 'Orders over time', tenths: TWAP_TENTHS },
  { what: 'Stocks, gold and FX', tenths: HIP3_TENTHS },
  { what: 'Deposits', tenths: 0 },
  { what: 'Withdrawals', tenths: 0 },
];

function Fees({ docsUrl }: { docsUrl: string }) {
  const facts = [
    { glyph: Gift, value: <Count value={FREE_PERPS_USD / 1000} prefix="$" suffix="k" />, word: 'free to start', label: `Your first ${FREE_FULL} of volume pays no ${BRAND.name} fee` },
    { glyph: Percent, value: <Fee tenths={STANDARD.tenths} />, word: 'a trade after that', label: `Then ${BASE_FEE} a trade, less at higher tiers` },
    { glyph: UsersThree, value: <Count value={FREE_PERPS_INVITED_USD / 1000} prefix="$" suffix="k" />, word: 'free when invited', label: `Invited by a friend: your first ${FREE_INVITED_FULL} is free` },
  ];
  return (
    <section id="fees" className="ms-section ms-fees" aria-labelledby="ms-fees-title">
      <div className="ms-wrap">
        <Head id="ms-fees-title" kicker="Fees" title="Start free. Stay cheap."
          lead="One small fee per trade, on top of Hyperliquid’s own. Nothing to pay to deposit." />
        <div className="ms-fees-grid">
          <Reveal as="article" className="ms-card ms-fee-card" hue="positions">
            <ul className="ms-facts">
              {facts.map((fact) => (
                <li key={fact.word} title={fact.label}>
                  <GlassIcon icon={fact.glyph} variant="soft" />
                  <span className="ms-fact-value" aria-hidden="true">{fact.value}</span>
                  <span className="ms-fact-word" aria-hidden="true">{fact.word}</span>
                  <span className="ms-sr">{fact.label}</span>
                </li>
              ))}
            </ul>
            <table className="ms-tiers ms-fee-rows">
              <caption className="ms-sr">{BRAND.name} fee by kind of order, Standard tier</caption>
              <thead>
                <tr><th scope="col">Standard tier</th><th scope="col">{BRAND.name} fee</th></tr>
              </thead>
              <tbody>
                {FEE_ROWS.map((row) => (
                  <tr key={row.what} className={row.tag ? 'is-save' : undefined}>
                    <th scope="row">{row.what}{row.tag && <span className="ms-fee-tag">{row.tag}</span>}</th>
                    <td className="num">{row.tenths > 0 ? <Fee tenths={row.tenths} /> : 'Free'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="ms-fee-note">Pro and Elite pay less. Hyperliquid’s own fees apply on top, including <span className="num">$1</span> per withdrawal.</p>
            <a className="ms-card-link" href={`${docsUrl}/trading/fees`}>All fees<ArrowRight /></a>
          </Reveal>
          <Reveal as="article" className="ms-card ms-compare-card" delay={.08} hue="trade">
            <CardHead kicker="Compared" title="What other apps charge on Hyperliquid" glyph={Scales} />
            <FeeCompare points={[]} />
          </Reveal>
        </div>
      </div>
    </section>
  );
}

/* ---------- Questions ---------- */

function Faq({ docsUrl }: { docsUrl: string }) {
  const items: Array<{ q: string; a: ReactNode }> = [
    {
      q: 'Do I need a crypto wallet?',
      a: <>No. Sign in with email or Google and a wallet is made for you. Only you control it, and you can export its key anytime.</>,
    },
    {
      q: 'How do I add money?',
      a: <>From any wallet, with a token on any of {NETWORKS} networks. It arrives as USDC in your account on Hyperliquid.</>,
    },
    {
      q: 'Can I lose more than I put in?',
      a: <>No. Each trade is isolated: the most you can lose is the amount you put in.</>,
    },
    {
      q: 'Can I take my money out?',
      // Owner, 8 Dec 2026: say the money is always reachable (the wallet's key), not only the address wait.
      a: <>Yes, any time. The wallet is yours: <a href={`${docsUrl}/account/back-up`}>export its key</a> and you can reach your money directly on Hyperliquid, with or without {BRAND.name}. In the app, <b>Withdraw</b> sends USDC on Arbitrum to an address you saved: the first one you add when you sign up is ready at once, a new one after 24 hours. Hyperliquid charges <b className="num">$1</b>.</>,
    },
  ];
  return (
    <section className="ms-section ms-faq" aria-labelledby="ms-faq-title">
      <div className="ms-wrap ms-faq-grid">
        <Head id="ms-faq-title" kicker="Questions" title="Good to know." align="start" lead="The short answers. The docs have the long ones.">
          <a className="ms-card-link" href={docsUrl}>Read the docs<ArrowRight /></a>
        </Head>
        <Reveal className="ms-card ms-faq-list" delay={.06} hue="automate">
          {items.map((item) => (
            <details key={item.q}>
              <summary><span>{item.q}</span><PlusIcon /></summary>
              <p>{item.a}</p>
            </details>
          ))}
        </Reveal>
      </div>
    </section>
  );
}

/* ---------- The last call ---------- */

function FinalCta({ appUrl, docsUrl }: { appUrl: string; docsUrl: string }) {
  return (
    <section className="ms-section ms-final" aria-labelledby="ms-final-title">
      <Reveal className="ms-wrap ms-final-copy">
        <p className="ms-kicker"><i aria-hidden="true" />{BRAND.tagline}</p>
        <h2 id="ms-final-title">Your first trade,<br /><span className="ms-h1-soft">in about a minute.</span></h2>
        <p className="ms-head-lead">Sign in with email or Google, add money from any wallet, tap Up or Down.</p>
        <div className="ms-actions">
          <a className="ui-button ui-button-primary ui-button-lg ms-cta" href={appUrl}><span className="ui-button-label">Open app</span><ArrowRight /></a>
          <a className="ui-button ui-button-secondary ui-button-lg ms-cta-2" href={docsUrl}><span className="ui-button-label">Read the docs</span></a>
        </div>
      </Reveal>
    </section>
  );
}

export default function MainSite({
  appUrl = defaultAppUrl(),
  signInUrl,
  docsUrl = MAIN_SITE_PATHS.docs,
  liveModes = LIVE_MODE_IDS,
}: MainSiteProps) {
  const [theme, toggleTheme] = useTheme();
  const hub = useLiveHub();
  return (
    <MotionConfig reducedMotion="user">
      <div className="ms">
        <a className="ms-skip" href="#ms-main">Skip to content</a>
        <Sky />
        <AppHeader
          theme={theme}
          onToggleTheme={toggleTheme}
          nav={<LandingNav site="main" current="/" />}
          actions={<><a className="ms-signin ms-docs" href={docsUrl}>
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5Z" /><path d="M4 20.5A2.5 2.5 0 0 0 6.5 23H20v-5" /><path d="M8 7h8M8 11h6" /></svg>
            Docs</a><a className="wallet-button" href={appUrl}><span>Open app</span></a></>}
        />
        <main id="ms-main">
          <Hero appUrl={appUrl} hub={hub} />
          <Showcase hub={hub} liveModes={liveModes} />
          <HowItWorks />
          <Tiers docsUrl={docsUrl} />
          <Fees docsUrl={docsUrl} />
          <Faq docsUrl={docsUrl} />
          <FinalCta appUrl={appUrl} docsUrl={docsUrl} />
        </main>
        <AppFooter />
      </div>
    </MotionConfig>
  );
}
