import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isPerpsAppPath, perpsSitePage } from '../src/components/markets/modes';
import { HISTORY_PATH, HISTORY_TAB_IDS, HISTORY_TABS, historyHref, historyTabFrom, historyTabMode, isHistoryPath } from '../src/lib/markets/history-path';
import { modeAt } from '../src/lib/markets/places';
import { modeById, modeHome } from '../src/lib/markets/registry';
import { resolveRoute, siteRedirect } from '../src/lib/site';

/**
 * v2 step 2: Logbook and Tax pack are one page, History (/history?tab=trades|calendar|insights|tax). The old addresses
 * 301 there (server) and move there (client), every param kept.
 */
const read = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');

describe('History address', () => {
  it('path, tabs and the product each tab shows', () => {
    expect(HISTORY_PATH).toBe('/history');
    expect(isHistoryPath('/History/')).toBe(true);
    expect(isHistoryPath('/historyx')).toBe(false);
    expect(HISTORY_TABS.map((tab) => tab.id)).toEqual([...HISTORY_TAB_IDS]);
    expect(HISTORY_TABS.map((tab) => tab.label)).toEqual(['Trades', 'Calendar', 'Insights', 'Tax']);
    expect(historyTabFrom('')).toBe('trades');
    expect(historyTabFrom('?tab=tax')).toBe('tax');
    expect(historyTabFrom('tab=calendar&ref=x')).toBe('calendar');
    expect(historyTabFrom('?tab=nope')).toBe('trades');
    expect(historyTabMode('tax')).toBe('taxpack');
    expect(historyTabMode('insights')).toBe('logbook');
    expect(historyHref()).toBe('/history');
    expect(historyHref('tax')).toBe('/history?tab=tax');
  });

  it('the registry homes and modeAt agree', () => {
    expect(modeHome(modeById('logbook')!)).toBe('/history');
    expect(modeHome(modeById('taxpack')!)).toBe('/history?tab=tax');
    expect(modeAt('/history')?.id).toBe('logbook');
    expect(modeAt('/history', '?tab=insights')?.id).toBe('logbook');
    expect(modeAt('/history', '?tab=tax')?.id).toBe('taxpack');
  });
});

describe('old addresses → History (server 301, client move), every param kept', () => {
  const cases: Array<[string, string, string]> = [
    ['/logbook', '', '/history'],
    ['/logbook/', '?ref=ARCTO-AB12', '/history?ref=ARCTO-AB12'],
    ['/logbook/x', '', '/history'],
    ['/tax-pack', '', '/history?tab=tax'],
    ['/tax-pack', '?year=2025', '/history?tab=tax&year=2025'],
    ['/markets/logbook', '?a=1', '/history?a=1'],
  ];
  it('server', () => {
    for (const [path, search, target] of cases) {
      const [to, query = ''] = target.split('?');
      expect(resolveRoute(path, search), `${path}${search}`).toEqual({ site: 'app', path: to, search: query ? `?${query}` : '' });
      expect(siteRedirect(new URL(`https://app.arcto.markets${path}${search}`), 'app', 'GET')).toEqual({ location: `https://app.arcto.markets${target}`, status: 301 });
    }
    expect(siteRedirect(new URL('https://app.arcto.markets/history?tab=tax'), 'app', 'GET')).toBeNull();
    expect(siteRedirect(new URL('https://arcto.markets/history'), 'main', 'GET')).toEqual({ location: 'https://app.arcto.markets/history', status: 301 });
  });
  it('client', () => {
    expect(perpsSitePage('/logbook', '?ref=ARCTO-AB12')).toEqual({ kind: 'moved', to: '/history?ref=ARCTO-AB12' });
    expect(perpsSitePage('/tax-pack', '')).toEqual({ kind: 'moved', to: '/history?tab=tax' });
    expect(isPerpsAppPath('/history')).toBe(true);
    expect(isPerpsAppPath('/logbook')).toBe(true);
  });
});

describe('History page wiring', () => {
  it('PerpsSite mounts History; the server page serves /history', () => {
    const site = read('src/components/markets/modes/PerpsSite.tsx');
    expect(site).toMatch(/const history = isHistoryPath\(location\.path\);/);
    expect(site).toMatch(/<HistoryPage key=\{`history\$\{location\.search\}`\}/);
    const page = read('src/pages/[...page].astro');
    expect(page).toMatch(/app: new Set\(\['', 'account', 'positions', 'history',/);
    expect(page).toMatch(/history: HISTORY_META/);
  });
  it('the Tax tab keeps the same statement and CSV endpoints, and Save as PDF prints the statement', () => {
    const tax = read('src/components/history/TaxTab.tsx');
    expect(tax).toMatch(/href=\{csvHref\(year, currency\)\} download/);
    expect(tax).toMatch(/window\.print\(\)/);
    expect(tax).toMatch(/<StatementDoc statement=\{s\} \/>/);
    const data = read('src/components/history/use-history.ts');
    expect(data).toMatch(/fetch\(statementHref\(year, currency\)/);
    expect(data).toMatch(/fetch\('\/api\/markets\/logbook'/);
    expect(data).toMatch(/fetch\('\/api\/markets\/logbook\/note'/);
    expect(read('src/styles/history.css')).toMatch(/html\.tx-printing \.tx-print-root \{ display: block; \}/);
  });
});
