import { describe, expect, it } from 'vitest';
import { decodeText, parseFeed } from '../src/server/market-news';

describe('News feeds (server/market-news.ts)', () => {
  const source = { id: 't', name: 'Test' };
  it('reads RSS 2.0 with CDATA and entities', () => {
    const xml = `<rss><channel><item><title><![CDATA[Rates &amp; gold]]></title><link>https://ex.com/a</link><pubDate>Fri, 27 Nov 2026 15:00:00 +0100</pubDate></item></channel></rss>`;
    expect(parseFeed(xml, source)).toEqual([{ source: 'Test', sourceId: 't', title: 'Rates & gold', link: 'https://ex.com/a', at: '2026-11-27T14:00:00.000Z' }]);
  });
  it('reads RDF items (dc:date, rdf:about) and drops the SNB date prefix', () => {
    const xml = `<rdf:RDF><item rdf:about="http://snb.ch/x"><title>2026-11-26 - Press release - Ledger</title><dc:date>2026-11-26T08:00:00Z</dc:date></item></rdf:RDF>`;
    const [item] = parseFeed(xml, source);
    expect(item.title).toBe('Press release · Ledger');
    expect(item.link).toBe('https://snb.ch/x');
  });
  it('skips items without a date or with unsafe links', () => {
    const xml = `<rss><item><title>A</title><link>javascript:alert(1)</link><pubDate>Fri, 27 Nov 2026 15:00:00 GMT</pubDate></item><item><title>B</title><link>https://ok.com</link></item></rss>`;
    expect(parseFeed(xml, source)).toEqual([]);
  });
  it('decodes numeric entities and removes tags', () => {
    expect(decodeText('<b>ECB&#8217;s</b> &#x2014; view')).toBe('ECB’s — view');
  });
});

