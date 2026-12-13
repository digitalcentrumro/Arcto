import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, ChevronLeft, ChevronRight, Link2, Newspaper, Sparkles } from 'lucide-react';
import { BRAND } from '../../lib/brand';
import { coinLabel } from '../../lib/hyperliquid';
import { CoinIcon } from '../PerpsMarketPicker';
import { Button, Empty, Icon, IconButton, Pagination, Sheet, Skeleton, toast, usePaged } from '../ui';
import '../../styles/news.css';

/**
 * News (owner, 7 Dec 2026: "bring news back on Markets and Trade"). The last 24 hours of headlines about markets you can
 * trade here (GET /api/social?view=news, server/market-news.ts: public RSS feeds, each story matched to our markets),
 * drawn three ways:
 *  - NewsGrid: the Markets hub's row of story cards, five in view, with arrows to slide;
 *  - NewsList: compact rows for the Trade screen's panel, the open coin's stories first;
 *  - NewsReader: a story in a sheet: source, headline, the coins it's about (each one opens Trade), the publisher's
 *    image, the AI brief (written once on the server for everyone, from the public article: GET /api/news/brief), then
 *    "Trade" and the link to the full article.
 */
export type NewsItem = {
  source: string; sourceId: string; title: string; link: string; at: string;
  summary?: string; image?: string; site?: string; assets?: string[];
};
/** A coin's move for a story's chips, when the page knows it. */
export type NewsMove = { change24h: number };

const DAY_MS = 86_400_000;
const TRADE_PATH = '/trade';

export function useNews() {
  const query = useQuery({
    queryKey: ['arcto', 'market-news'],
    queryFn: async () => {
      const response = await fetch('/api/social?view=news');
      if (!response.ok) throw new Error('News isn’t available right now.');
      return ((await response.json()).items ?? []) as NewsItem[];
    },
    staleTime: 10 * 60_000,
    refetchInterval: 20 * 60_000,
  });
  // A story whose picture doesn't load in this browser is dropped rather than shown with an empty box.
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
  const items = (query.data ?? []).filter((item) => item.image && !broken.has(item.link) && Date.now() - Date.parse(item.at) < DAY_MS);
  const drop = (link: string) => setBroken((set) => (set.has(link) ? set : new Set(set).add(link)));
  return { items, loading: query.isPending, failed: query.isError, drop };
}

export function ago(iso: string) {
  const minutes = Math.max(1, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  return minutes < 60 ? `${minutes}m ago` : `${Math.round(minutes / 60)}h ago`;
}
const tradeHref = (coin: string) => `${TRADE_PATH}?market=${encodeURIComponent(coin)}`;
const pct = (value: number) => `${value >= 0 ? '+' : '−'}${Math.abs(value).toFixed(1)}%`;

/** A coin a story is about: its logo, ticker and (when known) today's move; opens Trade on it. */
function CoinChip({ coin, move, onTrade }: { coin: string; move?: NewsMove; onTrade: (coin: string) => void }) {
  return (
    <a className="nw-chip" href={tradeHref(coin)} title={`Trade ${coinLabel(coin)}`}
      onClick={(event) => { if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return; event.preventDefault(); event.stopPropagation(); onTrade(coin); }}>
      <CoinIcon coin={coin} size={16} />
      <b>{coinLabel(coin)}</b>
      {move && <span className={`num ${move.change24h >= 0 ? 'is-up' : 'is-down'}`}>{pct(move.change24h)}</span>}
    </a>
  );
}

/**
 * The Markets hub's News (owner, 8 Dec 2026: "improve it … up to 5 news per page, remove pagination, add left/right
 * navigation icons on the carousel"): one row of story cards, five in view on wide screens, that slides sideways.
 * Round arrow buttons sit on its left and right edges (each moves one view; hidden at either end); the row also
 * scrolls by swipe or trackpad and snaps to a card. Each card: the publisher's picture, the source and time over it, the
 * headline, and the coins it's about (each opens Trade). A card opens the reader. Nothing while there's no news.
 */
export function NewsGrid({ moves, onTrade }: { moves?: ReadonlyMap<string, NewsMove>; onTrade: (coin: string) => void }) {
  const news = useNews();
  const [reading, setReading] = useState<number | null>(null);
  const track = useRef<HTMLUListElement>(null);
  const [edges, setEdges] = useState({ start: true, end: false });
  const measure = useCallback(() => {
    const element = track.current;
    if (!element) return;
    setEdges({ start: element.scrollLeft < 4, end: element.scrollLeft + element.clientWidth >= element.scrollWidth - 4 });
  }, []);
  useEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure, news.items.length]);
  const slide = (direction: 1 | -1) => {
    const element = track.current;
    if (!element) return;
    element.scrollBy({ left: direction * element.clientWidth, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };
  if (!news.loading && !news.items.length) return null;
  return (
    <section className="mk-section nw-section" aria-labelledby="nw-h">
      <header className="mk-section-head">
        <div className="mk-section-titles">
          <h2 id="nw-h">News</h2>
          <p className="mk-section-sub">The last 24 hours, about markets you can trade here</p>
        </div>
      </header>
      <div className="nw-carousel">
        {news.loading ? (
          <div className="nw-track" aria-busy="true">{[0, 1, 2, 3, 4].map((key) => <Skeleton key={key} height={330} />)}</div>
        ) : (
          <ul ref={track} className="nw-track" onScroll={measure} aria-label="Stories">
            {news.items.map((item, index) => (
              <li key={item.link} className="nw-card">
                <button type="button" className="nw-card-open" onClick={() => setReading(index)} aria-label={`Read: ${item.title}`}>
                  <span className="nw-card-image">
                    <img src={item.image} alt="" loading="lazy" referrerPolicy="no-referrer"
                      onLoad={(event) => { if (!event.currentTarget.naturalWidth) news.drop(item.link); }} onError={() => news.drop(item.link)} />
                    <span className="nw-card-source"><b>{item.source}</b><time dateTime={item.at}>{ago(item.at)}</time></span>
                  </span>
                  <span className="nw-title">{item.title}</span>
                </button>
                {(item.assets ?? []).length > 0 && (
                  <span className="nw-chips">
                    {(item.assets ?? []).slice(0, 3).map((coin) => <CoinChip key={coin} coin={coin} move={moves?.get(coin)} onTrade={onTrade} />)}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        {!news.loading && !edges.start && (
          <button type="button" className="nw-nav is-prev" onClick={() => slide(-1)} aria-label="Earlier stories"><Icon icon={ChevronLeft} size="md" /></button>
        )}
        {!news.loading && !edges.end && (
          <button type="button" className="nw-nav is-next" onClick={() => slide(1)} aria-label="More stories"><Icon icon={ChevronRight} size="md" /></button>
        )}
      </div>
      {reading != null && <NewsReader items={news.items} index={reading} moves={moves} onIndex={setReading} onClose={() => setReading(null)} onTrade={onTrade} />}
    </section>
  );
}

/**
 * The Trade screen's News: compact rows, the open coin's stories first (then the rest of today's), ten a page.
 * `coin` = the market on screen.
 */
export function NewsList({ coin, moves, onTrade }: { coin: string; moves?: ReadonlyMap<string, NewsMove>; onTrade: (coin: string) => void }) {
  const news = useNews();
  const mine = news.items.filter((item) => item.assets?.includes(coin));
  const others = news.items.filter((item) => !item.assets?.includes(coin));
  const ordered = [...mine, ...others];
  const paged = usePaged(ordered, { resetKey: coin });
  const [reading, setReading] = useState<number | null>(null);
  if (news.loading) return <div className="nw-list" aria-busy="true">{[0, 1, 2].map((key) => <Skeleton key={key} height={64} />)}</div>;
  if (!ordered.length) return <Empty size="sm" icon={Newspaper} title={news.failed ? 'News isn’t available right now' : 'No news in the last 24 hours'} />;
  return (
    <>
      {!mine.length && <p className="nw-note">No {coinLabel(coin)} stories today · the latest from all markets</p>}
      <ul className="nw-list">
        {paged.items.map((item, index) => (
          <li key={item.link} className="nw-row">
            <button type="button" className="nw-row-open" onClick={() => setReading(paged.page * 10 + index)} aria-label={`Read: ${item.title}`}>
              <span className="nw-row-image">
                <img src={item.image} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => news.drop(item.link)} />
              </span>
              <span className="nw-row-text">
                <span className="nw-title">{item.title}</span>
                <span className="nw-meta"><b>{item.source}</b><time dateTime={item.at}>{ago(item.at)}</time></span>
              </span>
            </button>
            {(item.assets ?? []).length > 0 && (
              <span className="nw-chips">
                {(item.assets ?? []).slice(0, 2).map((asset) => <CoinChip key={asset} coin={asset} move={moves?.get(asset)} onTrade={onTrade} />)}
              </span>
            )}
          </li>
        ))}
      </ul>
      <Pagination {...paged.control} label="News pages" />
      {reading != null && <NewsReader items={ordered} index={reading} moves={moves} onIndex={setReading} onClose={() => setReading(null)} onTrade={onTrade} />}
    </>
  );
}

type Brief = { overview: string; points: string[]; impact: string };
type BriefReply = { brief: Brief | null; pending?: boolean };
async function loadBrief(link: string): Promise<BriefReply> {
  const response = await fetch(`/api/news/brief?link=${encodeURIComponent(link)}`);
  return response.ok ? (await response.json()) as BriefReply : { brief: null };
}
const when = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** One story in a sheet, with ‹ › to move through the list (and the arrow keys). */
export function NewsReader({ items, index, moves, onIndex, onClose, onTrade }: {
  items: NewsItem[]; index: number; moves?: ReadonlyMap<string, NewsMove>;
  onIndex: (next: number) => void; onClose: () => void; onTrade: (coin: string) => void;
}) {
  const item = items[index];
  const [imageOk, setImageOk] = useState(true);
  const [shownFor, setShownFor] = useState(index);
  if (shownFor !== index) { setShownFor(index); setImageOk(true); }
  // Briefs are stored on the server; only a story that just arrived can still be "writing" for a few seconds.
  const brief = useQuery({
    queryKey: ['arcto', 'news-brief', item?.link], queryFn: () => loadBrief(item!.link), enabled: Boolean(item),
    staleTime: Infinity, retry: 0, refetchInterval: (query) => (query.state.data?.pending ? 4_000 : false),
  });
  if (!item) return null;
  const ready = brief.data?.brief ?? null;
  const writing = brief.isLoading || Boolean(brief.data?.pending);
  const coins = item.assets ?? [];
  const main = coins[0];
  const copy = () => { void navigator.clipboard.writeText(item.link).then(() => toast('Link copied', 'success')).catch(() => toast('Couldn’t copy', 'error')); };
  const trade = (coin: string) => { onClose(); onTrade(coin); };
  const onKey = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowRight' && index < items.length - 1) onIndex(index + 1);
    if (event.key === 'ArrowLeft' && index > 0) onIndex(index - 1);
  };

  return (
    <Sheet open onOpenChange={(open) => { if (!open) onClose(); }} size="lg" align="start" className="nw-reader" title={item.title}
      description={<span className="nw-reader-source"><b>{item.source}</b> · <time dateTime={item.at}>{when(item.at)}</time></span>}
      footer={(
        <div className="nw-reader-foot">
          <span className="nw-reader-steps">
            <IconButton icon={ChevronLeft} label="Previous story" size="sm" disabled={index === 0} onClick={() => onIndex(index - 1)} />
            <span className="num">{index + 1} / {items.length}</span>
            <IconButton icon={ChevronRight} label="Next story" size="sm" disabled={index >= items.length - 1} onClick={() => onIndex(index + 1)} />
          </span>
          <span className="nw-reader-actions">
            <IconButton icon={Link2} label="Copy link" size="sm" tooltip onClick={copy} />
            <a className="ui-button ui-button-secondary ui-button-sm" href={item.link} target="_blank" rel="noopener noreferrer nofollow">
              <span className="ui-button-label">Read on {item.source}</span><Icon icon={ArrowUpRight} size="sm" className="ui-button-end" />
            </a>
            {main && <Button variant="primary" size="sm" className="nw-reader-trade" onClick={() => trade(main)}>Trade <span className="nw-reader-asset"><CoinIcon coin={main} size={16} />{coinLabel(main)}</span></Button>}
          </span>
        </div>
      )}>
      <div className="nw-reader-body" onKeyDown={onKey}>
        {coins.length > 0 && <div className="nw-chips">{coins.map((coin) => <CoinChip key={coin} coin={coin} move={moves?.get(coin)} onTrade={trade} />)}</div>}
        {item.image && imageOk && <img className="nw-reader-image" src={item.image} alt="" referrerPolicy="no-referrer" onError={() => setImageOk(false)} />}
        {ready ? (
          <section className="nw-brief" aria-label={`${BRAND.name} AI Brief`}>
            <p className="nw-brief-label"><Icon icon={Sparkles} size="sm" />{BRAND.name} AI Brief</p>
            <p className="nw-body">{ready.overview}</p>
            {ready.points.length > 0 && <ul className="nw-points">{ready.points.map((point) => <li key={point}>{point}</li>)}</ul>}
            {ready.impact && <p className="nw-impact"><b>Why it matters</b>{ready.impact}</p>}
          </section>
        ) : writing ? (
          <section className="nw-brief" aria-label={`${BRAND.name} AI Brief`} aria-busy="true">
            <p className="nw-brief-label"><Icon icon={Sparkles} size="sm" />{BRAND.name} AI Brief</p>
            <Skeleton height={14} /><Skeleton height={14} /><Skeleton height={14} width="60%" />
          </section>
        ) : item.summary ? <p className="nw-body">{item.summary}</p> : null}
      </div>
    </Sheet>
  );
}
