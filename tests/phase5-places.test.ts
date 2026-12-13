import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isPerpsAppPath, moreWaysFor, packFromSearch, perpsSitePage } from '../src/components/markets/modes';
import { vaultFromSearch } from '../src/components/markets/modes/mirror/data';
import { joinPath } from '../src/components/markets/modes/onair/model';
import { positionButtons, tradeButtons } from '../src/components/markets/modes/ping/rules';
import { automateTabFrom } from '../src/lib/markets/automate-path';
import { basketTabFrom } from '../src/lib/markets/baskets';
import { EARN_TABS, earnTabFrom } from '../src/lib/markets/earn-path';
import { marketHref } from '../src/lib/markets/hub-ui';
import { PLACES, modeAt, modesIn, placeOf } from '../src/lib/markets/places';
import { LIVE_MODE_IDS, LIVE_MODES, MODES, modeById, modeHome, modeHref, sitemapModePaths, withQuery } from '../src/lib/markets/registry';
import { SOCIAL_TABS, socialOpensLive, socialTabFrom } from '../src/lib/markets/social-path';
import { listFromSearch, startLeverageFrom, ticketModeFrom, ticketWhatFrom } from '../src/lib/markets/trade-screen';
import { callPath, readCallLink } from '../src/lib/perps-app/share';
import { arctoSiteFromHost, publicUrl, resolveRoute, siteRedirect } from '../src/lib/site';
import { readTreatLink, treatLink } from '../src/lib/treat/link';
import { testPush } from '../src/server/markets-ping';
import { callShareLink, modeShareLink, ogImageForPage, packShareLink } from '../src/server/share-links';

/**
 * Phase 5 (docs/phase5-nav-design.md): six places in the nav, every old address 301s (server) / moves (client) to its
 * new one in one hop with every query param kept, and each tab reads the params its old page read.
 */

const read = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');
const KEY = `0x${'ab'.repeat(32)}`;
const VAULT = '0x1111111111111111111111111111111111111111';

/** The redirect table: old path + query → new path + query (as the design's table, with representative queries). */
const TABLE: ReadonlyArray<[string, string, string]> = [
  // Trade
  ['/calls', '', '/trade'],
  ['/calls', '?market=BTC&call=up&ref=ARCTO-AB12', '/trade?market=BTC&call=up&ref=ARCTO-AB12'],
  ['/calls', '?market=xyz:GOLD&side=down', '/trade?market=xyz%3AGOLD&side=down'],
  ['/Calls/BTC', '', '/trade'],
  ['/debut', '', '/trade?list=new'],
  ['/debut', '?market=vntl:OPENAI', '/trade?list=new&market=vntl%3AOPENAI'],
  ['/cruise', '?market=xyz:GOLD', '/trade?lev=1&market=xyz%3AGOLD'],
  ['/steps', '', '/trade?mode=prices'],
  ['/steps', '?market=ETH&ref=ARCTO-AB12', '/trade?mode=prices&market=ETH&ref=ARCTO-AB12'],
  // Baskets
  ['/packs', '', '/baskets?tab=ready'],
  ['/packs', '?bucket=ai&ref=ARCTO-AB12', '/baskets?tab=ready&bucket=ai&ref=ARCTO-AB12'],
  ['/packs', '?pack=majors', '/baskets?tab=ready&pack=majors'],
  ['/blend', '?b=abc123', '/baskets?tab=build&b=abc123'],
  ['/rivals', '?market=BTC', '/trade?what=versus&market=BTC'],
  // Automate
  ['/autopilot', '', '/automate?tab=autopilot'],
  ['/moments', '?market=ETH', '/automate?tab=moments&market=ETH'],
  ['/shield', '?market=HYPE', '/automate?tab=shield&market=HYPE'],
  ['/ping', '', '/automate?tab=alerts'],
  ['/ping', '?tg=CODE123456', '/automate?tab=alerts&tg=CODE123456'],
  ['/lifeline', '', '/automate?tab=lifeline'],
  // Earn
  ['/harvest', '?market=HYPE', '/earn?tab=harvest&market=HYPE'],
  ['/mirror', '', '/earn?tab=mirror'],
  ['/mirror', `?vault=${VAULT}&ref=ARCTO-AB12`, `/earn?tab=mirror&vault=${VAULT}&ref=ARCTO-AB12`],
  // A param the new address sets itself (?tab=) is the new address's.
  ['/mirror', '?tab=harvest&vault=x', '/earn?tab=mirror&vault=x'],
  // Social
  ['/crews', '?join=AB12CD', '/social?tab=crews&join=AB12CD'],
  ['/showdown', '?id=sd_123', '/social?tab=showdown&id=sd_123'],
  ['/climb', '', '/social?tab=climb'],
  ['/treat', '?gift=7', '/social?tab=treat&gift=7'],
  ['/on-air', '', '/social?tab=onair'],
  ['/on-air', '?ref=ARCTO-AB12', '/social?tab=onair&ref=ARCTO-AB12'],
  ['/clips', '', '/social?tab=clips'],
  // Old Markets and Perps addresses: the new place in one hop.
  ['/markets/calls', '?market=SOL', '/trade?market=SOL'],
  ['/markets/mirror', `?vault=${VAULT}`, `/earn?tab=mirror&vault=${VAULT}`],
  ['/markets/on-air', '', '/social?tab=onair'],
  ['/markets/logbook', '', '/history'],
  // v2: Logbook and Tax pack merged into History.
  ['/logbook', '', '/history'],
  ['/logbook', '?ref=ARCTO-AB12', '/history?ref=ARCTO-AB12'],
  ['/tax-pack', '', '/history?tab=tax'],
  ['/Tax-Pack', '?year=2025&ref=ARCTO-AB12', '/history?tab=tax&year=2025&ref=ARCTO-AB12'],
  ['/markets/tax-pack', '', '/history?tab=tax'],
  ['/markets', '?x=1', '/?x=1'],
];

const split = (href: string) => {
  const [path, query = ''] = href.split('?');
  return { path, search: query ? `?${query}` : '' };
};

describe('redirect table (server: lib/site.ts resolveRoute + siteRedirect)', () => {
  it('every old address → its new address, every query param kept', () => {
    for (const [path, search, target] of TABLE) {
      expect(resolveRoute(path, search), `${path}${search}`).toEqual({ site: 'app', ...split(target) });
    }
  });

  it('301 in one hop on the app host (302 locally), and the new address is served as is', () => {
    for (const [path, search, target] of TABLE) {
      const first = siteRedirect(new URL(`https://app.arcto.markets${path}${search}`), 'app', 'GET');
      expect(first, `${path}${search}`).toEqual({ location: `https://app.arcto.markets${target}`, status: 301 });
      const next = new URL(first!.location);
      expect(siteRedirect(next, arctoSiteFromHost(next.host), 'GET'), target).toBeNull();
    }
    // From the main site too: straight to the app's new address.
    expect(siteRedirect(new URL('https://arcto.markets/mirror?vault=x'), 'main', 'GET')).toEqual({ location: 'https://app.arcto.markets/earn?tab=mirror&vault=x', status: 301 });
    expect(siteRedirect(new URL('http://localhost:4321/steps?market=BTC'), 'app', 'GET')).toEqual({ location: 'http://localhost:4321/trade?mode=prices&market=BTC', status: 302 });
  });

  it('unchanged: the places, History, profiles, invites and the hub', () => {
    for (const href of ['/trade?market=BTC', '/baskets?tab=build', '/automate?tab=alerts', '/earn?tab=mirror', '/social?tab=treat&gift=7', '/positions', '/history', '/history?tab=tax', '/p/frost', '/?ref=ARCTO-AB12', '/account']) {
      expect(siteRedirect(new URL(`https://app.arcto.markets${href}`), 'app', 'GET'), href).toBeNull();
    }
    expect(resolveRoute('/p/frost', '?ref=ARCTO-AB12')).toEqual({ site: 'app', path: '/p/frost', search: '?ref=ARCTO-AB12' });
    expect(resolveRoute('/earn/x', '?tab=mirror')).toEqual({ site: 'app', path: '/earn', search: '?tab=mirror' });
    expect(resolveRoute('/social', '')).toEqual({ site: 'app', path: '/social', search: '' });
  });

  it('public links resolve to the new address', () => {
    expect(publicUrl('/calls?market=BTC&call=up')).toBe('https://app.arcto.markets/trade?market=BTC&call=up');
    expect(publicUrl('/ping')).toBe('https://app.arcto.markets/automate?tab=alerts');
  });
});

describe('redirect table (client: the same mapping in perpsSitePage)', () => {
  it('every old app address moves to the same new address the server sends it to', () => {
    for (const [path, search, target] of TABLE) {
      if (path.startsWith('/markets')) continue; // server-only (never in-app links)
      if (path.split('/').length > 2) continue; // deep paths: the server's
      expect(perpsSitePage(path, search), `${path}${search}`).toEqual({ kind: 'moved', to: target });
      expect(isPerpsAppPath(path), path).toBe(true);
    }
  });
  it('"/" with a shared call or pack moves to its place; plain "/" and invites stay the hub; profiles stay', () => {
    expect(perpsSitePage('/', '?market=BTC&call=up&ref=ARCTO-AB12')).toEqual({ kind: 'moved', to: '/trade?market=BTC&call=up&ref=ARCTO-AB12' });
    expect(perpsSitePage('/', '?bucket=ai')).toEqual({ kind: 'moved', to: '/baskets?tab=ready&bucket=ai' });
    expect(perpsSitePage('/', '?ref=ARCTO-AB12')).toEqual({ kind: 'hub' });
    expect(perpsSitePage('/p/frost', '')).toEqual({ kind: 'profile', name: 'frost' });
    expect(perpsSitePage('/logbook', '')).toEqual({ kind: 'moved', to: '/history' });
    expect(isPerpsAppPath('/history')).toBe(true);
  });
  it('PerpsSite keeps the #hash (Treat’s claim key) when it moves an address, and mounts the new pages', () => {
    const site = read('src/components/markets/modes/PerpsSite.tsx');
    expect(site).toMatch(/const moved = place \|\| page\.kind !== 'moved' \? undefined : `\$\{page\.to\}\$\{window\.location\.hash\}`;/);
    expect(site).toMatch(/navigatePerps\(moved, \{ replace: true \}\)/);
    expect(site).toMatch(/const EarnPage = lazy\(\(\) => import\('\.\.\/\.\.\/earn\/EarnPage'\)\);/);
    expect(site).toMatch(/const SocialPage = lazy\(\(\) => import\('\.\.\/\.\.\/social\/SocialPage'\)\);/);
    expect(site).toMatch(/const HistoryPage = lazy\(\(\) => import\('\.\.\/\.\.\/history\/HistoryPage'\)\);/);
    expect(site).toMatch(/const earn = isEarnPath\(location\.path\);/);
    expect(site).toMatch(/const social = isSocialPath\(location\.path\);/);
    expect(site).toMatch(/if \(page\.kind === 'moved'\) return <ModeFallback \/>;/);
  });
});

describe('each new address reads the params its old page read', () => {
  const at = (path: string, search: string) => resolveRoute(path, search)!.search;
  it('Trade: ?market &call (Calls), ?mode=prices (Steps), ?list=new (Debut), ?lev=1 (Cruise)', () => {
    expect(readCallLink(at('/calls', '?market=BTC&call=up'))).toEqual({ market: 'BTC', isLong: true });
    expect(readCallLink(at('/calls', '?market=xyz:GOLD&side=down'))).toEqual({ market: 'xyz:GOLD', isLong: false });
    expect(ticketModeFrom(at('/steps', '?market=ETH'))).toBe('steps');
    expect(ticketModeFrom('?at=prices')).toBe('steps');
    expect(ticketModeFrom(at('/calls', ''))).toBe('now');
    expect(listFromSearch(at('/debut', ''))).toBe('new');
    expect(listFromSearch('?list=old')).toBeNull();
    expect(startLeverageFrom(at('/cruise', ''))).toBe(1);
    expect(startLeverageFrom('?lev=5')).toBeNull();
    expect(readCallLink(at('/steps', '?market=ETH')).market).toBe('ETH');
  });
  it('Baskets: the tab, and ?bucket= / ?pack= (Packs), ?b= (Blend)', () => {
    expect(basketTabFrom(at('/packs', '?bucket=ai'))).toBe('ready');
    expect(packFromSearch(at('/packs', '?bucket=ai'))).toBe('ai');
    expect(basketTabFrom(at('/blend', '?b=abc'))).toBe('build');
    expect(new URLSearchParams(at('/blend', '?b=abc')).get('b')).toBe('abc');
    expect(ticketWhatFrom(at('/rivals', ''))).toBe('versus');
  });
  it('Automate: the tab, ?tg= (Telegram link), ?market=', () => {
    expect(automateTabFrom(at('/ping', '?tg=CODE'))).toBe('alerts');
    expect(new URLSearchParams(at('/ping', '?tg=CODE')).get('tg')).toBe('CODE');
    for (const [path, tab] of [['/autopilot', 'autopilot'], ['/moments', 'moments'], ['/shield', 'shield'], ['/lifeline', 'lifeline']] as const) {
      expect(automateTabFrom(at(path, '')), path).toBe(tab);
    }
  });
  it('Earn: the tab, ?vault= (Mirror), ?market= (Harvest)', () => {
    expect(earnTabFrom(at('/mirror', `?vault=${VAULT}`))).toBe('mirror');
    expect(vaultFromSearch(at('/mirror', `?vault=${VAULT}`))).toBe(VAULT);
    expect(earnTabFrom(at('/harvest', '?market=HYPE'))).toBe('harvest');
    expect(new URLSearchParams(at('/harvest', '?market=HYPE')).get('market')).toBe('HYPE');
    expect(earnTabFrom('')).toBe('harvest');
    expect(earnTabFrom('?tab=nope')).toBe('harvest');
  });
  it('Social: the tab, Crews ?join=, Showdown ?id=, Treat ?gift= with its #key (kept by the browser over a 301)', () => {
    expect(socialTabFrom(at('/crews', '?join=AB12'))).toBe('crews');
    expect(new URLSearchParams(at('/crews', '?join=AB12')).get('join')).toBe('AB12');
    expect(socialTabFrom(at('/showdown', '?id=sd1'))).toBe('showdown');
    expect(new URLSearchParams(at('/showdown', '?id=sd1')).get('id')).toBe('sd1');
    expect(socialTabFrom(at('/treat', '?gift=7'))).toBe('treat');
    expect(readTreatLink(at('/treat', '?gift=7'), `#${KEY}`)).toEqual({ id: '7', key: KEY });
    // Social v2: On air opens "Go live" over Crews; Clips became the Share sheet (lands on Crews).
    expect(socialTabFrom(at('/on-air', ''))).toBe('crews');
    expect(socialOpensLive(at('/on-air', ''))).toBe(true);
    expect(socialTabFrom(at('/clips', ''))).toBe('crews');
    expect(socialTabFrom(at('/climb', ''))).toBe('climb');
    expect(socialTabFrom('')).toBe('crews');
  });
});

describe('registry: every mode keeps its entry and gains a home', () => {
  it('homes per the design', () => {
    const homes = Object.fromEntries(MODES.map((mode) => [mode.id, mode.home]));
    expect(homes).toEqual({
      calls: '/trade', packs: '/baskets?tab=ready', rivals: '/trade?what=versus', steps: '/trade?mode=prices', debut: '/trade?list=new',
      blend: '/baskets?tab=build', moments: '/automate?tab=moments', cruise: '/trade?lev=1', harvest: '/earn?tab=harvest', mirror: '/earn?tab=mirror',
      autopilot: '/automate?tab=autopilot', shield: '/automate?tab=shield', lifeline: '/automate?tab=lifeline', ping: '/automate?tab=alerts',
      crews: '/social?tab=crews', showdown: '/social?tab=showdown', climb: '/social?tab=climb', treat: '/social?tab=treat', onair: '/social?tab=onair',
      clips: '/social?tab=clips', logbook: '/history', taxpack: '/history?tab=tax',
    });
    for (const mode of MODES) {
      expect(mode.analytics, mode.id).toBe(mode.id);
      expect(mode.docs, mode.id).toBe(`markets/${mode.slug}`);
      // The home shows that mode.
      expect(modeAt(...(mode.home.split('?') as [string, string]))?.id, mode.id).toBe(mode.id);
    }
  });
  it('every tab of Earn and Social is a live mode in that place', () => {
    expect(EARN_TABS.map((tab) => tab.mode)).toEqual(modesIn('earn').map((mode) => mode.id));
    // Social v2: Crews · Duels · League · Following (trader copy, Mirror's engine) · Gifts; On air and Clips merged away.
    expect(SOCIAL_TABS.map((tab) => tab.mode)).toEqual(['crews', 'showdown', 'climb', 'mirror', 'treat']);
    expect(modesIn('social').map((mode) => mode.id).filter((id) => !SOCIAL_TABS.some((tab) => tab.mode === id))).toEqual(['onair', 'clips']);
    for (const tab of [...EARN_TABS, ...SOCIAL_TABS]) expect(LIVE_MODE_IDS, tab.id).toContain(tab.mode);
    expect(placeOf(modeById('logbook')!)).toBeNull();
    expect(placeOf(modeById('mirror')!)?.id).toBe('earn');
  });
  it('withQuery / modeHref merge params after the home’s own', () => {
    expect(withQuery('/earn?tab=mirror', '?vault=x&tab=y')).toEqual({ path: '/earn', search: '?tab=mirror&vault=x' });
    expect(withQuery('/trade', '')).toEqual({ path: '/trade', search: '' });
    expect(modeHref(modeById('steps')!, { market: 'BTC' })).toBe('/trade?mode=prices&market=BTC');
    expect(modeHome(modeById('ping')!)).toBe('/automate?tab=alerts');
  });
});

describe('internal links and generated URLs point to the new addresses', () => {
  it('share links, call links and the Treat link', () => {
    expect(callShareLink('BTC', 'up')).toBe('/trade?market=BTC&call=up');
    expect(packShareLink('ai')).toBe('/baskets?tab=ready&pack=ai');
    expect(modeShareLink('mirror')).toBe('/earn?tab=mirror');
    expect(modeShareLink('on-air')).toBe('/social?tab=onair');
    expect(callPath('BTC', false)).toBe('/trade?market=BTC&call=down');
    expect(treatLink('https://arcto.markets', 7n, KEY as `0x${string}`)).toBe(`https://arcto.markets/g/7#${KEY}`);
  });
  it('OG cards follow the new addresses', () => {
    expect(ogImageForPage('trade', '?market=BTC&call=up&ref=ARCTO-AB12')).toBe('call/BTC-up');
    expect(ogImageForPage('trade', '?market=BTC')).toBe('default');
    expect(ogImageForPage('baskets', '?tab=ready&pack=majors')).toBe('pack/majors');
    expect(ogImageForPage('baskets', '?bucket=ai')).toBe('pack/ai');
    expect(ogImageForPage('baskets', '?tab=build')).toBe('default');
    expect(ogImageForPage('earn', '?tab=mirror')).toBe('mode/mirror');
    expect(ogImageForPage('earn', '')).toBe('mode/harvest');
    expect(ogImageForPage('social', '?tab=onair')).toBe('mode/on-air');
    expect(ogImageForPage('automate', '?tab=alerts')).toBe('mode/ping');
    expect(ogImageForPage('logbook', '')).toBe('mode/logbook');
    expect(ogImageForPage('history', '')).toBe('mode/logbook');
    expect(ogImageForPage('history', '?tab=calendar')).toBe('mode/logbook');
    expect(ogImageForPage('history', '?tab=tax')).toBe('mode/tax-pack');
    expect(ogImageForPage('trade', '?market=BTC&ref=ARCTO-0123456789')).toMatch(/^ref\/ARCTO-/);
  });
  it('sitemap: the places and History, no old addresses', () => {
    expect(sitemapModePaths()).toEqual(['/trade', '/baskets', '/automate', '/earn', '/social', '/history']);
    for (const mode of LIVE_MODES) if (mode.home !== `/${mode.slug}`) expect(sitemapModePaths()).not.toContain(`/${mode.slug}`);
  });
  it('Ping buttons, push and Telegram links, On air join, More ways, hub search', () => {
    expect(tradeButtons('BTC').url).toBe('/trade?market=BTC');
    expect(positionButtons('BTC', 'packs').buttons).toEqual([{ label: 'Open Baskets', href: '/baskets?tab=ready&market=BTC' }]);
    expect(positionButtons('BTC', 'shield').buttons).toEqual([{ label: 'Open Automate', href: '/automate?tab=shield&market=BTC' }]);
    expect(positionButtons('BTC', 'harvest').buttons).toEqual([{ label: 'Open Earn', href: '/earn?tab=harvest&market=BTC' }]);
    expect(testPush().url).toBe('/automate?tab=alerts');
    const telegram = read('src/server/markets-telegram.ts');
    expect(telegram).toMatch(/\$\{deps\.appUrl\}\/automate\?tab=alerts&tg=\$\{encodeURIComponent\(code\)\}/);
    expect(telegram).not.toMatch(/appUrl\}\/ping/);
    expect(joinPath({ coin: 'BTC', side: 'up' }, null)).toBe('/trade?market=BTC&call=up');
    expect(moreWaysFor('ETH', 'calls').every((way) => !way.href.startsWith(`/${way.mode.slug}`))).toBe(true);
    expect(marketHref('ETH', ['calls'])).toBe('/trade?market=ETH');
  });
  it('no app source builds an old mode address any more', () => {
    const files = [
      'src/components/markets/modes/blend/board.tsx', 'src/components/markets/modes/clips/index.tsx', 'src/components/markets/modes/crews/index.tsx',
      'src/components/history/HistoryPage.tsx', 'src/components/history/TradesTab.tsx', 'src/components/markets/modes/showdown/index.tsx', 'src/components/markets/modes/treat/index.tsx',
      'src/components/markets/modes/ping/rules.ts', 'src/components/markets/ModeShell.tsx', 'src/components/positions/PositionsCenter.tsx',
      'src/components/trade/TradePage.tsx', 'src/components/markets/MarketsHub.tsx', 'src/components/markets/HubSearch.tsx',
      'src/lib/markets/hub-ui.ts', 'src/server/share-links.ts', 'src/server/markets-ping.ts', 'src/server/markets-telegram.ts', 'src/lib/treat/link.ts',
    ];
    for (const file of files) {
      const source = read(file);
      expect(source, file).not.toMatch(/modePath\(/);
      expect(source, file).not.toMatch(/['"`]\/(calls|packs|rivals|steps|debut|blend|moments|cruise|harvest|mirror|autopilot|shield|lifeline|ping|crews|showdown|climb|treat|on-air|clips)[?'"`]/);
    }
  });
});

describe('Markets hub: six place cards on top, mode cards open the new addresses', () => {
  it('the six places, each with one line of what’s inside', () => {
    expect(PLACES.map((place) => [place.name, place.path])).toEqual([
      ['Positions', '/positions'], ['Trade', '/trade'], ['Baskets', '/baskets'], ['Automate', '/automate'], ['Earn', '/earn'], ['Social', '/social'],
    ]);
    for (const place of PLACES) {
      expect(place.inside.trim(), place.id).not.toBe('');
      expect(place.inside.includes('\n'), place.id).toBe(false);
    }
    // Each place lists the tabs it holds.
    expect(PLACES.find((place) => place.id === 'earn')!.inside).toBe('Harvest · Mirror');
    expect(PLACES.find((place) => place.id === 'social')!.inside).toBe(SOCIAL_TABS.map((tab) => tab.label).join(' · '));
  });
  it('the hub draws the places above For you and its sections; rows and search use each mode’s home', () => {
    const hub = read('src/components/markets/MarketsHub.tsx');
    // Explore Arcto (owner, 9 Dec 2026) is the places' only design: the bento of place cards is gone.
    expect(hub.indexOf('<Explorer recent={forYou?.recent} onNavigate={navigate} />')).toBeGreaterThan(0);
    expect(hub.indexOf('<Explorer recent={forYou?.recent} onNavigate={navigate} />')).toBeLessThan(hub.indexOf('<ForYou '));
    expect(hub).not.toMatch(/PlaceCards|renderPlaces/);
    expect(hub.indexOf('<ForYou ')).toBeLessThan(hub.indexOf('<PopularNow '));
    // v2 polish: the legacy "All ways to trade" (group tabs, one card per product) is gone; three newcomer sections.
    for (const title of ['"Popular now"', '"Ready-made baskets"', '"Friends & creators"']) expect(hub, title).toContain(title);
    expect(hub).not.toMatch(/All ways to trade|mk-jump|mk-group|groupCards|ModeCard/);
    expect(hub).toMatch(/basketHref\(basket\.id\)/);
    expect(hub).toMatch(/marketHref\(coin\.symbol, HUB_MODE_IDS\)/);
    expect(hub).toMatch(/const href = modeHome\(mode\);/);
    expect(read('src/components/markets/HubSearch.tsx')).toMatch(/href: modeHome\(mode\)/);
    // Hub analytics name the mode a new address shows.
    expect(read('src/components/markets/modes/PerpsSite.tsx')).toMatch(/const mode = modeAt\(url\.pathname, url\.search\);/);
  });
});

describe('Earn and Social pages (built like /automate)', () => {
  it('only the open tab is mounted; each product framed by the page', () => {
    const earn = read('src/components/earn/EarnPage.tsx');
    expect(earn).toMatch(/\{tab === 'harvest' && <HarvestTab/);
    expect(earn).toMatch(/\{tab === 'mirror' && <MirrorTab/);
    expect(earn).toMatch(/<HarvestMode runner=\{runner\}[^>]*frame=\{frame\} \/>/);
    expect(earn).toMatch(/<MirrorMode money=\{money\}[^>]*frame=\{frame\} \/>/);
    const social = read('src/components/social/SocialPage.tsx');
    for (const [tab, component] of [['crews', 'CrewsMode'], ['showdown', 'ShowdownMode'], ['climb', 'ClimbMode']]) {
      expect(social, tab).toMatch(new RegExp(`\\{tab === '${tab}' && <${component} onNavigate=\\{onNavigate\\} frame=\\{frame\\('${tab}'\\)\\} />\\}`));
    }
    // Social v2: Following is its own tab; On air is "Go live" (a sheet); Clips became the Share sheet.
    expect(social).toMatch(/\{tab === 'following' && <FollowingMode /);
    expect(social).toMatch(/<GoLiveSheet open=\{live\}/);
    expect(social).not.toMatch(/ClipsMode|OnairMode/);
    expect(social).toMatch(/\{tab === 'treat' && <TreatTab onNavigate=\{onNavigate\} frame=\{frame\('treat'\)\} \/>\}/);
  });
  it('the products take an optional frame; without it they draw their own page, unchanged', () => {
    for (const mode of ['harvest', 'crews', 'showdown', 'climb', 'treat', 'onair', 'clips']) {
      const source = read(`src/components/markets/modes/${mode}/index.tsx`);
      expect(source, mode).toMatch(/frame\?: \(parts: ShellParts\) => ReactNode;/);
      expect(source, mode).toMatch(/if \(frame\) return <>.*frame\(\{/);
      expect(source, mode).toMatch(/<ModeShell mode=\{MODE\}/);
    }
    const mirror = read('src/components/markets/modes/mirror/MirrorView.tsx');
    expect(mirror).toMatch(/if \(props\.frame\) return <>\{props\.frame\(\{ status, stage, ticket, tabs, risk: MIRROR_RISK \}\)\}<\/>;/);
    // The old page wrappers never pass a frame.
    for (const file of ['HarvestPage', 'MirrorPage', 'CrewsPage', 'ShowdownPage', 'ClimbPage', 'TreatPage', 'OnairPage', 'ClipsPage']) {
      expect(read(`src/components/markets/modes/pages/${file}.tsx`), file).not.toMatch(/frame=/);
    }
  });
  it('no order code in the new pages', () => {
    for (const file of ['src/components/earn/EarnPage.tsx', 'src/components/social/SocialPage.tsx', 'src/components/markets/PlaceTabs.tsx', 'src/lib/markets/places.ts']) {
      expect(read(file), file).not.toMatch(/placeOrder|closeShare|closePosition|setShareTpsl|cancelOrders|updateLeverage|updateIsolatedMargin|ExchangeClient|executePlan|serverAddMargin/);
    }
  });
  it('the server serves /earn and /social with their own meta', () => {
    const astro = read('src/pages/[...page].astro');
    expect(astro).toMatch(/earn: EARN_META,/);
    expect(astro).toMatch(/social: SOCIAL_META,/);
  });
});
