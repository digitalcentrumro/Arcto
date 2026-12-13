import { describe, expect, it } from 'vitest';
import {
  basketHref, fmtPct, fmtPrice, fmtSignedUsd, fmtUsd, friendRows, marketHref, normalize, parseSnapshot, sharedBasketHref,
  approxRange, knownChange, searchHub, seriesLine, sharedRange, sparkPath, suggestMode, toneOf,
} from '../src/lib/markets/hub-ui';
import { basketTabFrom } from '../src/lib/markets/baskets';
import { MODES } from '../src/lib/markets/registry';

const ALL = MODES.map((mode) => mode.id);
const MARKETS = [
  { symbol: 'BTC', name: 'Bitcoin', category: 'crypto' },
  { symbol: 'ETH', name: 'Ethereum', category: 'crypto' },
  { symbol: 'xyz:GOLD', name: 'Gold', category: 'metals' },
  { symbol: 'xyz:NVDA', name: 'Nvidia', category: 'stocks' },
];

describe('hub search', () => {
  it('finds markets by symbol and name', () => {
    expect(searchHub('BTC', ALL, MARKETS).markets[0].symbol).toBe('BTC');
    expect(searchHub('bitc', ALL, MARKETS).markets[0].symbol).toBe('BTC');
    expect(searchHub('nvidia', ALL, MARKETS).markets.map((m) => m.symbol)).toEqual(['xyz:NVDA']);
  });

  it('finds modes by the words people use', () => {
    expect(searchHub('vault', ALL, MARKETS).modes[0].id).toBe('mirror');
    expect(searchHub('earn', ALL, MARKETS).modes[0].id).toBe('harvest');
    expect(searchHub('In steps', ALL, MARKETS).modes[0].id).toBe('steps');
    expect(searchHub('tax', ALL, MARKETS).modes[0].id).toBe('taxpack');
  });

  it('"gold" finds the market and the mode that holds it', () => {
    const result = searchHub('gold', ALL, MARKETS);
    expect(result.markets[0].symbol).toBe('xyz:GOLD');
    expect(result.modes.map((m) => m.id)).toContain('cruise');
  });

  it('only finds modes that are on, and nothing for an empty query', () => {
    expect(searchHub('vault', ['calls', 'packs'], MARKETS).modes).toEqual([]);
    expect(searchHub('   ', ALL, MARKETS)).toEqual({ places: [], modes: [], markets: [], baskets: [] });
  });

  it('needs every word to match', () => {
    expect(searchHub('bitcoin gold', ALL, MARKETS).markets).toEqual([]);
  });

  it('finds the six places by name and by the words people use', () => {
    expect(searchHub('earn', ALL, MARKETS).places[0].id).toBe('earn');
    expect(searchHub('portfolio', ALL, MARKETS).places[0].id).toBe('positions');
    expect(searchHub('friends', ALL, MARKETS).places[0].id).toBe('social');
    expect(searchHub('bask', ALL, MARKETS).places[0].id).toBe('baskets');
    expect(searchHub('bitcoin', ALL, MARKETS).places).toEqual([]);
  });

  it('finds ready-made baskets by name, line and coin', () => {
    expect(searchHub('AI', ALL, MARKETS).baskets[0].id).toBe('ai');
    expect(searchHub('majors', ALL, MARKETS).baskets[0].id).toBe('majors');
    expect(searchHub('TAO', ALL, MARKETS).baskets.map((b) => b.id)).toContain('ai');
    expect(searchHub('biggest', ALL, MARKETS).baskets.map((b) => b.id)).toContain('majors');
    // A basket opens on Baskets › Ready-made with that basket picked.
    expect(basketHref('ai')).toBe('/baskets?tab=ready&bucket=ai');
    expect(basketTabFrom('?tab=ready&bucket=ai')).toBe('ready');
  });

  it('normalises accents and curly quotes', () => {
    expect(normalize('  Today’s  Café ')).toBe('todays cafe');
  });

  it('opens a market on the Trade screen (Calls’ home, phase 5) only when Calls is on', () => {
    expect(marketHref('xyz:GOLD', ALL)).toBe('/trade?market=xyz%3AGOLD');
    expect(marketHref('BTC', ['packs'])).toBeNull();
  });
});

describe('numbers', () => {
  it('formats percentages with a real minus sign', () => {
    expect(fmtPct(2.44)).toBe('+2.4%');
    expect(fmtPct(-1.25)).toBe('−1.3%');
    expect(fmtPct(-0.01)).toBe('0.0%');
    expect(fmtPct(Number.NaN)).toBe('–');
  });

  it('formats dollars', () => {
    expect(fmtUsd(1240.4)).toBe('$1,240');
    expect(fmtUsd(12.4)).toBe('$12.40');
    expect(fmtUsd(0.00421)).toBe('$0.0042');
    expect(fmtSignedUsd(12.4)).toBe('+$12.40');
    expect(fmtSignedUsd(-3.1)).toBe('−$3.10');
    expect(fmtSignedUsd(0.001)).toBe('$0.00');
  });

  it('formats prices by size', () => {
    expect(fmtPrice(97120.4)).toBe('97,120');
    expect(fmtPrice(3366.44)).toBe('3,366.4');
    expect(fmtPrice(139.2)).toBe('139.20');
    expect(fmtPrice(0.04213)).toBe('0.0421');
  });

  it('gives a rounded zero no direction', () => {
    expect(toneOf(0.001)).toBe('none');
    expect(toneOf(0.5)).toBe('up');
    expect(toneOf(-0.5)).toBe('down');
  });
});

describe('line geometry', () => {
  it('draws a sparkline inside the box, top = highest', () => {
    const spark = sparkPath([1, 3, 2], 100, 40, 2)!;
    expect(spark.first).toEqual({ x: 0, y: 38 });
    expect(spark.last).toEqual({ x: 100, y: 20 });
    expect(spark.line).toBe('M0 38 L50 2 L100 20');
    expect(spark.area.endsWith('L100 40 L0 40 Z')).toBe(true);
  });

  it('draws a flat series across the middle and refuses one point', () => {
    expect(sparkPath([5, 5, 5], 100, 40, 0)!.line).toBe('M0 20 L50 20 L100 20');
    expect(sparkPath([5], 100, 40)).toBeNull();
  });

  it('shares one range across series', () => {
    expect(sharedRange([[1, 2], [-3, 0.5]])).toEqual([-3, 2]);
    expect(sharedRange([])).toEqual([0, 1]);
  });

});

describe('honest lines', () => {
  const base = { price: 100, change24h: 2 };
  it('draws detail only from 2+ real closes', () => {
    expect(seriesLine({ ...base, points: [90, 95, 100] })).toEqual({ points: [90, 95, 100], approx: false });
  });
  it('draws a straight line for an approximate series, flat for one value', () => {
    expect(seriesLine({ ...base, points: [90, 95, 100], approx: true })).toEqual({ points: [90, 100], approx: true });
    expect(seriesLine({ ...base, points: [98] })).toEqual({ points: [98, 100], approx: true });
    expect(seriesLine({ ...base, price: 0, points: [98] })).toEqual({ points: [98, 98], approx: true });
    expect(seriesLine({ ...base, points: [] })).toEqual({ points: [100, 100], approx: true });
    expect(seriesLine({ ...base, price: 0, points: [] })).toBeNull();
  });
  it('keeps an approximate line gentle', () => {
    expect(approxRange([100, 100])).toEqual([97, 103]);
    const [lo, hi] = approxRange([512, 520]);
    expect(hi - lo).toBeCloseTo(516 * 0.06);
  });
  it('hides an unknown change instead of showing 0%', () => {
    expect(knownChange({ change24h: 0, changeKnown: false })).toBeNull();
    expect(knownChange({ change24h: Number.NaN })).toBeNull();
    expect(knownChange({ change24h: 1.5 })).toBe(1.5);
  });
});

describe('for you suggestion', () => {
  it('follows the plan order and skips modes that are off or used', () => {
    expect(suggestMode({ walletCoinsUsd: 500, tradesLast30d: 40, hasShared: false }, ALL)?.mode).toBe('shield');
    expect(suggestMode({ walletCoinsUsd: 500, tradesLast30d: 40, usedModes: ['shield'] }, ALL)?.mode).toBe('steps');
    expect(suggestMode({ tradesLast30d: 2, hasShared: false }, ALL)?.mode).toBe('clips');
    expect(suggestMode({ hasShared: false }, ['calls'])).toBeNull();
    expect(suggestMode({}, ALL)).toBeNull();
  });
});

describe('friends & creators', () => {
  const share = (id: string, name: string | null, move: number | null = 1.5) => ({ id, name: `Mix ${id}`, move, by: name ? { name, avatar: 'fox', path: `/p/${name}` } : null });

  it('your crews first, then one row per public creator (ranked, then new); anonymous shares left out', () => {
    const rows = friendRows({
      crews: [{ id: 'c1', name: 'Night owls', size: 4 }],
      ranked: [share('a', 'frost'), share('b', null), share('c', 'Frost'), share('d', 'orca', null)],
      fresh: [share('e', 'kai')],
    });
    expect(rows.map((row) => row.key)).toEqual(['crew-c1', 'share-a', 'share-d', 'share-e']);
    expect(rows[1]).toMatchObject({ kind: 'creator', person: 'frost', basket: 'Mix a', shareId: 'a', move: 1.5 });
    expect(rows[2]).toMatchObject({ kind: 'creator', move: null });
  });

  it('nothing to show: empty (the section hides); at most four rows', () => {
    expect(friendRows({})).toEqual([]);
    expect(friendRows({ ranked: [share('a', null)] })).toEqual([]);
    const many = friendRows({ ranked: ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => share(id, `p${id}`)) });
    expect(many).toHaveLength(4);
  });

  it('a shared basket opens in Build your own', () => {
    expect(sharedBasketHref('abc')).toBe('/baskets?tab=build&b=abc');
  });
});

describe('snapshot parsing', () => {
  it('keeps good coins, baskets and markets; drops malformed rows', () => {
    const parsed = parseSnapshot({
      at: 5,
      popular: [
        { symbol: 'BTC', price: 97_120, change24h: 1.2, volume24hUsd: 5e9, points: [1, 2] },
        { symbol: 'ETH', price: 3_400, change24h: 0, volume24hUsd: 3e9, points: [3_400, 3_400], approx: true, changeKnown: false },
        { symbol: 'SOL', price: null, change24h: 1, points: [1, 2] },
        { symbol: 'XRP', price: 2, change24h: 1, points: [1, 'x'] },
        'junk',
      ],
      baskets: [
        { id: 'ai', name: 'AI', change24h: 2.5, coins: [{ symbol: 'TAO', change24h: 3 }, null] },
        { id: 'memes', name: 'Memes', change24h: 'up', coins: [] },
      ],
      markets: [{ symbol: 'BTC', name: 'Bitcoin', category: 'crypto' }, { symbol: 1 }],
    })!;
    expect(parsed.at).toBe(5);
    expect(parsed.popular.map((c) => c.symbol)).toEqual(['BTC', 'ETH']);
    expect(parsed.popular[1]).toMatchObject({ approx: true, changeKnown: false });
    expect(parsed.popular[0]).not.toHaveProperty('approx');
    expect(parsed.baskets).toEqual([{ id: 'ai', name: 'AI', change24h: 2.5, coins: [{ symbol: 'TAO', change24h: 3 }] }]);
    expect(parsed.markets).toEqual([{ symbol: 'BTC', name: 'Bitcoin', category: 'crypto' }]);
  });

  it('an older snapshot (v2 cards, no sections) reads as empty sections, never breaks', () => {
    const old = parseSnapshot({ at: 1, cards: [{ mode: 'calls' }], markets: [] })!;
    expect(old).toEqual({ at: 1, popular: [], baskets: [], markets: [] });
  });

  it('refuses things that are not a snapshot', () => {
    expect(parseSnapshot(null)).toBeNull();
    expect(parseSnapshot({ popular: [] })).toBeNull();
    expect(parseSnapshot({ at: 'soon' })).toBeNull();
    expect(parseSnapshot([])).toBeNull();
  });
});
