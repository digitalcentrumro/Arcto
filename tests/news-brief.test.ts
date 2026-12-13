import { describe, expect, it } from 'vitest';
import { articleText, asBrief } from '../src/server/news-brief';
import { NEWS_SOURCES } from '../src/server/market-news';

describe('news brief', () => {
  it('keeps only a well-formed brief from model output, trimmed', () => {
    expect(asBrief({ overview: '  BTC fell.  ', points: ['a', '', 'b', 'c', 'd', 'e', 'f'], impact: ' x ' })).toEqual({ overview: 'BTC fell.', points: ['a', 'b', 'c', 'd', 'e'], impact: 'x' });
    expect(asBrief({ points: ['a'] })).toBeNull();
    expect(asBrief(null)).toBeNull();
    expect(asBrief({ overview: 'ok', points: 'nope' })).toEqual({ overview: 'ok', points: [], impact: '' });
  });

  it('reads article paragraphs and drops scripts, navigation and boilerplate', () => {
    const long = 'Bitcoin moved sharply after the central bank said it would keep interest rates unchanged for now.';
    const html = `<nav><p>${long} nav</p></nav><script>var x = 1;</script><p>${long}</p><p>Short.</p><p>Subscribe to our newsletter for more stories like this one every day.</p><footer><p>${long} foot</p></footer>`;
    expect(articleText(html)).toBe(long);
  });

  it('uses only the owner’s news sources', () => {
    expect([...new Set(NEWS_SOURCES.map((source) => source.name))]).toEqual(['Cointelegraph', 'Decrypt', 'Glassnode', 'ING Think', 'Amundi', 'ECB', 'Federal Reserve', 'CryptoPotato', 'Crypto.news', 'CoinGape', 'Bitcoinist', 'Bitcoin Magazine', 'Unchained', 'investingLive', 'Business Insider Markets', 'FXStreet', 'OilPrice', 'EIA Today in Energy']);
  });
});
