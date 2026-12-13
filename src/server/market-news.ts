import { cached } from './redis';
import { marketIndex, matchAssets, perpsMarketNames } from './news-assets';

/**
 * Terminal Social → News. Owner, 29 Nov 2026: only news about markets you can trade on our Perps (no noise), opened in a
 * TradingView-style reader. Sources are public RSS/RDF feeds (crypto press + institutions), checked 29 Nov 2026. Each
 * headline is matched to our perps markets (see matchAssets); headlines that match none are dropped. The reader shows
 * the short summary and image the publisher puts in its own feed for syndication (capped), and links out for the rest.
 * A source that fails is skipped; the rest still show.
 */
type Source = { id: string; name: string; url: string; site: string; keep?: (item: NewsItem) => boolean };
export type NewsItem = {
  source: string; sourceId: string; title: string; link: string; at: string;
  /** The publisher's own feed summary (plain text, at most SUMMARY_MAX characters). */
  summary?: string; image?: string; site?: string;
  /** Perps markets the headline is about (Hyperliquid coin names, e.g. "BTC", "xyz:NVDA"), strongest first. */
  assets?: string[];
};
const SUMMARY_MAX = 420;

const notData = (item: NewsItem) => !/\.(xlsx?|csv|zip)$/i.test(item.link);

// Owner, 4 Dec 2026: only these sources (more may be added later).
export const NEWS_SOURCES: Source[] = [
  { id: 'cointelegraph', name: 'Cointelegraph', url: 'https://cointelegraph.com/rss', site: 'cointelegraph.com' },
  { id: 'decrypt', name: 'Decrypt', url: 'https://decrypt.co/feed', site: 'decrypt.co' },
  { id: 'glassnode', name: 'Glassnode', url: 'https://insights.glassnode.com/rss/', site: 'glassnode.com' },
  { id: 'ing', name: 'ING Think', url: 'https://think.ing.com/rss/', site: 'think.ing.com' },
  { id: 'amundi', name: 'Amundi', url: 'https://research-center.amundi.com/rss.xml', site: 'amundi.com' },
  { id: 'ecb', name: 'ECB', url: 'https://www.ecb.europa.eu/rss/press.html', site: 'ecb.europa.eu' },
  { id: 'ecb-blog', name: 'ECB', url: 'https://www.ecb.europa.eu/rss/blog.html', site: 'ecb.europa.eu' },
  { id: 'fed', name: 'Federal Reserve', url: 'https://www.federalreserve.gov/feeds/press_monetary.xml', site: 'federalreserve.gov' },
  { id: 'fed-speech', name: 'Federal Reserve', url: 'https://www.federalreserve.gov/feeds/speeches.xml', site: 'federalreserve.gov' },
  // Added 4 Dec 2026 (owner); every feed checked live that day.
  { id: 'cryptopotato', name: 'CryptoPotato', url: 'https://cryptopotato.com/feed/', site: 'cryptopotato.com' },
  { id: 'cryptonews', name: 'Crypto.news', url: 'https://crypto.news/feed/', site: 'crypto.news' },
  { id: 'coingape', name: 'CoinGape', url: 'https://coingape.com/feed/', site: 'coingape.com' },
  { id: 'bitcoinist', name: 'Bitcoinist', url: 'https://bitcoinist.com/feed/', site: 'bitcoinist.com' },
  { id: 'bitcoinmagazine', name: 'Bitcoin Magazine', url: 'https://bitcoinmagazine.com/feed', site: 'bitcoinmagazine.com' },
  { id: 'unchained', name: 'Unchained', url: 'https://unchainedcrypto.com/feed/', site: 'unchainedcrypto.com' },
  // ForexLive is now investingLive (forexlive.com redirects there).
  { id: 'investinglive', name: 'investingLive', url: 'https://investinglive.com/feed/news', site: 'investinglive.com' },
  { id: 'bi-markets', name: 'Business Insider Markets', url: 'https://markets.businessinsider.com/rss/news', site: 'markets.businessinsider.com' },
  { id: 'fxstreet', name: 'FXStreet', url: 'https://www.fxstreet.com/rss/news', site: 'fxstreet.com' },
  { id: 'oilprice', name: 'OilPrice', url: 'https://oilprice.com/rss/main', site: 'oilprice.com' },
  { id: 'eia', name: 'EIA Today in Energy', url: 'https://www.eia.gov/rss/todayinenergy.xml', site: 'eia.gov' },
];

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…' };
export function decodeText(raw: string) {
  return raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&([a-z]+);/gi, (match, name) => ENTITIES[name.toLowerCase()] ?? match)
    .replace(/\s+/g, ' ').trim();
}

const tag = (block: string, names: string[]) => {
  for (const name of names) {
    const match = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
    if (match) return decodeText(match[1]);
  }
  return '';
};

const httpsUrl = (value: string | undefined) => {
  const url = value?.replace(/&amp;/g, '&');
  return url && /^https:\/\/[^\s"'<>]+$/.test(url) ? url : undefined;
};
function summaryOf(block: string) {
  const text = tag(block, ['description', 'summary', 'content:encoded', 'content']);
  if (!text) return undefined;
  if (text.length <= SUMMARY_MAX) return text;
  const cut = text.slice(0, SUMMARY_MAX);
  return `${cut.slice(0, Math.max(cut.lastIndexOf('. ') + 1, cut.lastIndexOf(' '))).trim()}…`;
}
function imageOf(block: string) {
  return httpsUrl(block.match(/<media:(?:content|thumbnail)[^>]*url="([^"]+)"/i)?.[1])
    ?? httpsUrl(block.match(/<enclosure[^>]*url="([^"]+)"[^>]*type="image/i)?.[1])
    ?? httpsUrl(block.match(/<img[^>]*src="([^"]+)"/i)?.[1]);
}

/** Items of an RSS 2.0, RSS 1.0 (RDF) or Atom feed. Only https/http links; SNB's "2026-11-26 - " title prefix dropped. */
export function parseFeed(xml: string, source: Pick<Source, 'id' | 'name'> & { site?: string }): NewsItem[] {
  const blocks = xml.match(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi) ?? [];
  return blocks.flatMap((block) => {
    const title = tag(block, ['title']).replace(/^\d{4}-\d{2}-\d{2}\s*-\s*/, '').replace(/\s+-\s+/g, ' · ');
    let link = tag(block, ['link']);
    if (!link) link = block.match(/<link[^>]*href="([^"]+)"/i)?.[1] ?? '';
    if (!link) link = block.match(/rdf:about="([^"]+)"/i)?.[1] ?? '';
    link = link.replace(/^http:\/\//i, 'https://');
    const when = Date.parse(tag(block, ['pubDate', 'dc:date', 'updated', 'published']));
    if (!title || !/^https:\/\/[^\s"'<>]+$/.test(link) || !Number.isFinite(when)) return [];
    const summary = summaryOf(block);
    const image = imageOf(block);
    return [{ source: source.name, sourceId: source.id, title: title.slice(0, 220), link, at: new Date(when).toISOString(),
      ...(summary && summary !== title ? { summary } : {}), ...(image ? { image } : {}), ...(source.site ? { site: source.site } : {}) }];
  });
}

async function loadSource(source: Source): Promise<NewsItem[]> {
  const response = await fetch(source.url, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; news reader)', accept: 'application/rss+xml, application/xml, text/xml' }, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`${source.id} ${response.status}`);
  const text = (await response.text()).slice(0, 3_000_000);
  return parseFeed(text, source).filter((item) => (source.keep ?? notData)(item));
}

const MAX_AGE_MS = 14 * 86_400_000;

/**
 * Whether a story's image really loads (owner, 4 Dec 2026: "never show the news when they have no image working"): an
 * image content type from a HEAD, or from the first bytes of a GET when the server refuses HEAD. Cached 6 hours per URL.
 */
async function imageWorks(url: string): Promise<boolean> {
  return cached(`news-image:v1:${url}`, 6 * 3600, async () => {
    const isImage = (response: Response) => response.ok && /^image\//i.test(response.headers.get('content-type') ?? '');
    const headers = { 'user-agent': 'Mozilla/5.0 (compatible; news reader)', accept: 'image/*' };
    try {
      const head = await fetch(url, { method: 'HEAD', headers, redirect: 'follow', signal: AbortSignal.timeout(5_000) });
      if (isImage(head)) return true;
      if (head.ok && head.headers.get('content-type')) return false;
    } catch { /* try GET */ }
    try {
      const get = await fetch(url, { headers: { ...headers, range: 'bytes=0-2047' }, redirect: 'follow', signal: AbortSignal.timeout(6_000) });
      const works = isImage(get) || (get.status === 206 && /^image\//i.test(get.headers.get('content-type') ?? ''));
      await get.body?.cancel().catch(() => undefined);
      return works;
    } catch { return false; }
  });
}
// Owner, 4 Dec 2026: only the latest 3 stories from each source.
const PER_SOURCE = 3;

/**
 * Newest first, only headlines about one of our perps markets, at most PER_SOURCE per feed and nothing older than two
 * weeks; cached 20 minutes (stale up to a day).
 */
export async function marketNews(): Promise<NewsItem[]> {
  return cached('market-news:v7', 20 * 60, async () => {
    const [results, coins] = await Promise.all([
      Promise.allSettled(NEWS_SOURCES.map((source) => cached(`market-news:src2:${source.id}`, 20 * 60, () => loadSource(source), { staleSeconds: 86_400 }))),
      perpsMarketNames(),
    ]);
    const index = marketIndex(coins);
    const cutoff = Date.now() - MAX_AGE_MS;
    const seen = new Set<string>();
    const items = results.flatMap((result) => (result.status === 'fulfilled' ? result.value.slice(0, PER_SOURCE * 3) : []))
      .filter((item) => Date.parse(item.at) >= cutoff && Date.parse(item.at) <= Date.now() + 86_400_000)
      .sort((a, b) => b.at.localeCompare(a.at))
      .filter((item) => (seen.has(item.link) ? false : (seen.add(item.link), true)))
      .map((item) => ({ ...item, assets: matchAssets(item.title, index) }))
      .filter((item) => item.assets.length > 0 && Boolean(item.image));
    // Only stories whose image really loads; a source's slots go to its newest stories with a working image.
    const working = await Promise.all(items.map((item) => imageWorks(item.image!)));
    const withImage = items.filter((_, i) => working[i]);
    const perSource = new Map<string, number>();
    const kept = withImage.filter((item) => {
      const n = perSource.get(item.sourceId) ?? 0;
      perSource.set(item.sourceId, n + 1);
      return n < PER_SOURCE;
    });
    if (!kept.length) throw new Error('No news right now.');
    return kept.slice(0, 100);
  }, { staleSeconds: 86_400 });
}
