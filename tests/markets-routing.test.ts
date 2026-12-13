import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  hasModePage, isPerpsAppPath, MODE_PAGES, moreWaysFor, packFromSearch, perpsSitePage, pushRecentMode,
} from '../src/components/markets/modes';
import { COMING_MODES, LIVE_MODE_IDS, LIVE_MODES, modeById, modePath, withQuery } from '../src/lib/markets/registry';
import { modeAt } from '../src/lib/markets/places';
import { readCallLink } from '../src/lib/perps-app/share';
import { resolveRoute } from '../src/lib/site';

/**
 * P0a-2 (docs/markets-plan-2026-12-05.md §3, §5, §7, §17): the app site's pages. No feature switches (owner, 5 Dec 2026):
 * the hub is always "/", and every built mode (a page in MODE_PAGES = registry `live`) is routable.
 */

const page = (path: string, search: string) => perpsSitePage(path, search);
const read = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');

describe('no feature switches: every built mode is live', () => {
  it('the modes with a page are exactly the registry’s live modes (one source of truth)', () => {
    expect(Object.keys(MODE_PAGES).sort()).toEqual([...LIVE_MODE_IDS].sort());
  });
  it('every mode with a page is routable: its own page, or (phase 5) its old address moves to its home in one hop', () => {
    for (const id of Object.keys(MODE_PAGES)) {
      const mode = modeById(id)!;
      const path = modePath(mode);
      expect(isPerpsAppPath(path), path).toBe(true);
      if (mode.home === path) {
        expect(resolveRoute(path, ''), path).toEqual({ site: 'app', path, search: '' });
        expect(page(path, ''), path).toEqual({ kind: 'mode', mode: mode.id });
      } else {
        expect(resolveRoute(path, ''), path).toEqual({ site: 'app', ...withQuery(mode.home) });
        expect(page(path, ''), path).toEqual({ kind: 'moved', to: mode.home });
        // The new address shows that mode (its place's tab, or the Trade screen's ticket).
        expect(modeAt(...(mode.home.split('?') as [string, string])), path).toMatchObject({ id: mode.id });
      }
    }
  });
  it('modes not built yet never route: the hub at "/"', () => {
    for (const mode of COMING_MODES) {
      expect(resolveRoute(modePath(mode), '')?.path, mode.id).toBe('/');
      expect(page(modePath(mode), ''), mode.id).toEqual({ kind: 'hub', replace: '/' });
      expect(isPerpsAppPath(modePath(mode)), mode.id).toBe(false);
    }
  });
  it('the server serves every live mode page (no switch env is read)', () => {
    const astro = read('src/pages/[...page].astro');
    expect(astro).toMatch(/app: new Set\(\['', 'account', 'positions', 'history', 'trade', 'baskets', 'automate', 'earn', 'social', \.\.\.LIVE_MODES\.map\(\(mode\) => mode\.slug\)\]\)/);
    for (const file of ['src/pages/[...page].astro', 'src/layouts/AppLayout.astro', 'src/lib/site.ts', 'src/lib/markets/registry.ts', 'src/pages/api/markets/hub.ts', 'src/pages/sitemap.xml.ts']) {
      expect(read(file), file).not.toMatch(/PUBLIC_MARKETS_HUB|PUBLIC_MODE_|DEV_MODES_ALL|runtimeSwitchEnv|data-modes/);
    }
    expect(LIVE_MODES.length).toBeGreaterThan(0);
  });
  it('the app shell mounts PerpsSite: /account, the hub, or a mode page', () => {
    const shell = read('src/components/AppShell.tsx');
    expect(shell).toMatch(/<PerpsSite onDeposit=\{openDeposit\} onWithdraw=\{openWithdraw\} accountAlerts=\{alerts\} \/>/);
    expect(shell).not.toMatch(/fundPerps|Web3Providers'/);
    const perpsSite = read('src/components/markets/modes/PerpsSite.tsx');
    expect(perpsSite).toMatch(/if \(account\) \{/);
    expect(perpsSite).toMatch(/if \(page\.kind === 'hub'\) return <HubPage/);
    expect(perpsSite).not.toMatch(/kind === 'today'/);
    expect(read('src/pages/[...page].astro')).toMatch(/<AppShell client:only="react">/);
  });
  it('the hub snapshot is embedded on every app page', () => {
    const astro = read('src/pages/[...page].astro');
    expect(astro).toMatch(/metadata && arctoSite === 'app' \? await marketsHubForPage\(\)/);
    expect(astro).toMatch(/hubSnapshot && <script is:inline type="application\/json" id=\{HUB_SCRIPT_ID\} set:html=\{scriptJson\(hubSnapshot\)\} \/>/);
  });
});

describe('app pages', () => {
  it('"/" is the hub', () => {
    expect(page('/', '')).toEqual({ kind: 'hub' });
    expect(page('/', '?ref=ARCTO-AB12')).toEqual({ kind: 'hub' });
  });
  it('mode pages: every mode moves to its place or History (phase 5, v2), every param kept', () => {
    expect(hasModePage('calls')).toBe(true);
    expect(hasModePage('packs')).toBe(true);
    expect(page('/logbook', '')).toEqual({ kind: 'moved', to: '/history' });
    expect(page('/logbook', '?ref=ARCTO-AB12')).toEqual({ kind: 'moved', to: '/history?ref=ARCTO-AB12' });
    expect(page('/Tax-Pack/', '')).toEqual({ kind: 'moved', to: '/history?tab=tax' });
    expect(page('/tax-pack', '?tab=trades&x=1')).toEqual({ kind: 'moved', to: '/history?tab=tax&x=1' });
    expect(page('/calls', '')).toEqual({ kind: 'moved', to: '/trade' });
    expect(page('/packs', '?bucket=ai')).toEqual({ kind: 'moved', to: '/baskets?tab=ready&bucket=ai' });
    expect(page('/Calls/', '')).toEqual({ kind: 'moved', to: '/trade' });
    expect(page('/rivals', '')).toEqual({ kind: 'moved', to: '/trade?what=versus' });
    expect(page('/cruise', '')).toEqual({ kind: 'moved', to: '/trade?lev=1' });
  });
  it('a mode with no page yet, or an unknown path, shows the hub at "/" (keeping only ?ref)', () => {
    expect(page('/jars', '')).toEqual({ kind: 'hub', replace: '/' }); // removed mode (5 Dec 2026)
    expect(page('/nope', '?ref=ARCTO-AB12&x=1')).toEqual({ kind: 'hub', replace: '/?ref=ARCTO-AB12' });
    expect(page('/calls/btc', '')).toEqual({ kind: 'hub', replace: '/' });
  });
  it('a shared call or pack that lands on "/" opens its place with the whole query', () => {
    expect(page('/', '?market=BTC&call=up&ref=ARCTO-AB12')).toEqual({ kind: 'moved', to: '/trade?market=BTC&call=up&ref=ARCTO-AB12' });
    expect(page('/', 'side=down')).toEqual({ kind: 'moved', to: '/trade?side=down' });
    expect(page('/', '?bucket=ai')).toEqual({ kind: 'moved', to: '/baskets?tab=ready&bucket=ai' });
  });
  it('in-app paths: the hub, the places and modes with a page (old addresses too: they move in the app)', () => {
    expect(isPerpsAppPath('/')).toBe(true);
    for (const path of ['/positions', '/trade', '/baskets', '/automate', '/earn', '/social/']) expect(isPerpsAppPath(path), path).toBe(true);
    expect(isPerpsAppPath('/calls')).toBe(true);
    expect(isPerpsAppPath('/packs/')).toBe(true);
    expect(isPerpsAppPath('/rivals')).toBe(true);
    expect(isPerpsAppPath('/jars')).toBe(false);
    expect(isPerpsAppPath('/not-a-mode')).toBe(false);
    expect(isPerpsAppPath('/docs')).toBe(false);
    expect(isPerpsAppPath('/calls/x')).toBe(false);
  });
  it('the lazy page map only names real modes', () => {
    for (const id of Object.keys(MODE_PAGES)) expect(modeById(id)).not.toBeNull();
  });
});

describe('old links (plan §7) open the right market or pack on the new pages', () => {
  const follow = (path: string, search: string) => {
    const target = resolveRoute(path, search);
    expect(target?.site).toBe('app');
    return { target: target!, page: page(target!.path, target!.search) };
  };
  it('/calls?market=…&side=…&ref=… → the Trade screen on that market and side, invite kept', () => {
    const { target } = follow('/calls', '?market=ETH&side=down&ref=ARCTO-AB12');
    expect(target.path).toBe('/trade');
    expect(modeAt(target.path, target.search)?.id).toBe('calls');
    expect(readCallLink(target.search)).toEqual({ market: 'ETH', isLong: false });
    expect(new URLSearchParams(target.search).get('ref')).toBe('ARCTO-AB12');
  });
  it('/calls?market=xyz:GOLD&call=up (stocks and metals) keeps the dex prefix', () => {
    const { target } = follow('/calls', '?market=xyz:GOLD&call=up');
    expect(readCallLink(target.search)).toEqual({ market: 'xyz:GOLD', isLong: true });
  });
  it('bucket links → Baskets, Ready-made, ?bucket= kept', () => {
    const { target } = follow('/packs', '?bucket=ai');
    expect(target.path).toBe('/baskets');
    expect(target.search).toBe('?tab=ready&bucket=ai');
    expect(modeAt(target.path, target.search)?.id).toBe('packs');
    expect(packFromSearch(target.search)).toBe('ai');
  });
  it('/markets/calls → /trade (one hop)', () => {
    const { target } = follow('/markets/calls', '?market=SOL');
    expect(target).toEqual({ site: 'app', path: '/trade', search: '?market=SOL' });
  });
});

describe('“More ways to trade BTC” (plan §3)', () => {
  it('lists the MORE_WAYS modes that have a page, never the one you’re in', () => {
    expect(moreWaysFor('BTC', 'calls').map((way) => way.mode.id)).toEqual(['rivals', 'steps', 'shield', 'moments']);
    const ways = moreWaysFor('xyz:GOLD', 'packs');
    expect(ways.map((way) => way.mode.id)).toEqual(['calls', 'rivals', 'steps', 'shield', 'moments']);
    expect(ways[0].href).toBe('/trade?market=xyz%3AGOLD');
    // Phase 5: each way opens its mode's home on the coin.
    expect(moreWaysFor('BTC', 'calls').map((way) => way.href)).toEqual([
      '/trade?what=versus&market=BTC', '/trade?mode=prices&market=BTC', '/automate?tab=shield&market=BTC', '/automate?tab=moments&market=BTC',
    ]);
    expect(readCallLink(ways[0].href.split('?')[1]).market).toBe('xyz:GOLD');
  });
  it('nothing without a coin', () => {
    expect(moreWaysFor('', 'packs')).toEqual([]);
  });
});

describe('helpers', () => {
  it('recent modes: newest first, no repeats, unknown dropped, at most 6', () => {
    expect(pushRecentMode(['packs', 'calls', 'bogus'], 'calls')).toEqual(['calls', 'packs']);
    expect(pushRecentMode(['calls', 'packs', 'rivals', 'steps', 'debut', 'blend', 'moments'], 'cruise')).toHaveLength(6);
  });
  it('pack links: ?bucket= or ?pack=, safe ids only', () => {
    expect(packFromSearch('?bucket=AI')).toBe('ai');
    expect(packFromSearch('pack=memes')).toBe('memes');
    expect(packFromSearch('?bucket=<script>')).toBeNull();
    expect(packFromSearch('')).toBeNull();
  });
});
