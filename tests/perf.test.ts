import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { dateFormat, formatDate, formatNumber, numberFormat } from '../src/lib/intl-cache';

// Performance audit (owner, 9 Dec 2026): live charts and rows formatted every label with a new Intl formatter on every
// frame; Trade reloaded every market every 5 s and redrew on every price tick; the movers bar re-measured each tick.
const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');

describe('Reused formatters (lib/intl-cache.ts)', () => {
  it('give exactly what toLocaleString gives', () => {
    const cases: Array<[number, string, Intl.NumberFormatOptions]> = [
      [97120.44, 'en-US', { maximumFractionDigits: 1 }],
      [0.000123456, 'en-US', { maximumSignificantDigits: 5 }],
      [1234.5, 'en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }],
      [-3.1, 'en-US', { style: 'currency', currency: 'USD' }],
    ];
    for (const [value, locale, options] of cases) expect(formatNumber(value, locale, options)).toBe(value.toLocaleString(locale, options));
    const at = Date.UTC(2026, 11, 9, 19, 5);
    for (const options of [{ hour: 'numeric', minute: '2-digit' }, { month: 'short', day: 'numeric' }, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }] as Intl.DateTimeFormatOptions[]) {
      expect(formatDate(at, 'en-US', options)).toBe(new Date(at).toLocaleString('en-US', options));
    }
    expect(formatDate(at, 'en-GB', { day: 'numeric', month: 'short' })).toBe(new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }));
  });

  it('build each formatter once', () => {
    expect(numberFormat('en-US', { maximumFractionDigits: 1 })).toBe(numberFormat('en-US', { maximumFractionDigits: 1 }));
    expect(dateFormat('en-GB', { timeZone: 'UTC', hour: '2-digit' })).toBe(dateFormat('en-GB', { timeZone: 'UTC', hour: '2-digit' }));
  });

  it('the hot paths use them: chart labels, prices, rows, Figure, time', () => {
    for (const path of ['components/perps-app/HeroChart.tsx', 'components/perps-app/buckets/BucketChart.tsx', 'lib/perps-app/words.ts', 'lib/markets/hub-ui.ts',
      'components/positions/coin-trade.tsx', 'components/ui/Figure.tsx', 'components/markets/explore/previews/common.tsx', 'components/perps-app/TicketParts.tsx']) {
      expect(read(path), path).not.toMatch(/\.toLocale(String|DateString|TimeString)\(/);
      // Built once at the top of a file is fine; inside a function it is a new formatter per call.
      const inside = read(path).split(/\r?\n/).filter((line) => /new Intl\.(NumberFormat|DateTimeFormat)\(/.test(line) && !/^const \w+ = new Intl\./.test(line));
      expect(inside, path).toEqual([]);
    }
    expect(read('lib/time.ts').match(/new Intl\.DateTimeFormat\(/g) ?? []).toHaveLength(1); // the 12/24-hour clock, read once per page
  });
});

describe('Trade: fewer full redraws', () => {
  it('reloads the market list every 15 s (the coin in view has its live price over the websocket)', () => {
    const hook = read('components/perps-app/use-perps-data.ts');
    expect(hook).toMatch(/queryKey: \['arcto', 'hl-markets', ''\][^\n]*refetchInterval: 15_000/);
    expect(hook).toContain('startTransition(() => setLive(');
  });

  it('the movers bar redraws a side only when its words change, and re-measures only when the line appears', () => {
    const bar = read('components/MoversBar.tsx');
    expect(bar).toMatch(/const Side = memo\(SideView/);
    expect(bar).toContain('}, [items.length > 0]);');
    expect(bar).toContain('onPick={onPickStable}');
  });
});

describe('Open trades: only what changed redraws', () => {
  it('mode pages read only the parts of the live account they use', () => {
    for (const path of ['components/markets/modes/autopilot/index.tsx', 'components/markets/modes/lifeline/index.tsx', 'components/markets/modes/moments/index.tsx', 'components/markets/modes/mirror/index.tsx', 'components/trade/use-twaps.ts']) {
      expect(read(path), path).not.toContain('useLiveAccount(');
    }
    expect(read('lib/markets/engine-client.ts')).toMatch(/useLiveSelect\(address, \(feed\) => \(\{/);
    expect(read('components/positions/guards.tsx')).toContain("useLiveActivity(address, ['fills', 'positions']");
  });

  it('a position line redraws only when its numbers change; closed sheets are not built', () => {
    const rows = read('components/positions/coin-trade.tsx');
    expect(rows).toMatch(/const CoinLine = memo\(function CoinLine/);
    expect(rows).toContain('<FreeMoney.Provider value={free}>');
    expect(rows).toContain('{opened.margin && <MarginSheet');
    expect(rows).toContain('{opened.tpsl && <TpslSheet');
  });

  it('the sliding pill of tabs and segmented controls redraws only when the choice moves', () => {
    for (const path of ['components/ui/Segmented.tsx', 'components/ui/Tabs.tsx']) {
      expect(read(path), path).toMatch(/const SlideLine = memo\(/);
      expect(read(path).match(/layoutId=/g) ?? [], path).toHaveLength(1);
    }
  });
});

describe('No redraws for unchanged answers; no app-wide re-reads', () => {
  it('Alerts, the shared markets hook and Debut keep their state when the answer is the same', () => {
    expect(read('components/markets/modes/ping/index.tsx')).toContain("sameData(prev.data, data) ? prev :");
    expect(read('components/markets/modes/rivals/market-data.ts')).toContain('sameData(prev.markets, markets) ? prev :');
    expect(read('components/markets/modes/debut/live.ts')).toContain('sameData(prev, value) ? prev : value');
  });
  it('Auto trading changes and the live "auto" event re-read account queries, not every market list and chart', () => {
    expect(read('components/AppShell.tsx')).not.toContain('invalidateQueries(); }');
    expect(read('components/AppShell.tsx')).toContain('predicate: (query) => isAccountQuery(query.queryKey)');
    expect(read('lib/live-events.ts')).not.toMatch(/invalidateQueries\(\);/);
  });
});

describe('Glass over the moving sky: one light blur', () => {
  const blurs = (css: string) => [...css.matchAll(/(?<!-webkit-)backdrop-filter: blur\((\d+)px\)/g)].map((m) => Number(m[1]));
  it('the scrolled header has one blur of at most 12px; the pills inside it have none of their own', () => {
    const polar = read('styles/polar.css');
    expect(polar).toMatch(/\.site-header\[data-scrolled='true'\] \.lp-nav \{ -webkit-backdrop-filter: none; backdrop-filter: none; \}/);
    expect(polar).toMatch(/\.site-header\[data-scrolled='true'\] \.app-account-button\.wallet-button\.is-connected \{\s*-webkit-backdrop-filter: none; backdrop-filter: none;/);
    // Everything that sits on the page over the sky (header, nav pill, account button): 12px or less. Open menus may blur more.
    const header = polar.slice(0, polar.indexOf('.app-nav-menu'));
    for (const px of blurs(header)) expect(px).toBeLessThanOrEqual(12);
  });
  it('the movers bar and the Markets search bar blur lightly', () => {
    expect(Math.max(...blurs(read('styles/movers.css')))).toBeLessThanOrEqual(12);
    const search = read('styles/markets.css').match(/\.mk-search-field \{[^}]*\}/)?.[0] ?? '';
    expect(Math.max(...blurs(search))).toBeLessThanOrEqual(12);
  });
});

describe('Rolling figures: only on screen; previews static', () => {
  it('a Figure animates only while on or near the screen (one shared IntersectionObserver)', () => {
    const figure = read('components/ui/Figure.tsx');
    expect(figure).toContain('animated={!reduced && onScreen}');
    expect(figure).toContain('willChange={onScreen}');
    expect(figure.match(/new IntersectionObserver\(/g) ?? []).toHaveLength(1);
  });
  it('Explore previews keep their first market list (no redraw on the hub reloads)', () => {
    const common = read('components/markets/explore/previews/common.tsx');
    expect(common.match(/notifyOnChangeProps: useKeptOnce\(loaded\)/g) ?? []).toHaveLength(2);
  });
});
