import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  TICKET_MODES, TICKET_WHATS, TRADE_META, TRADE_PATH, coinTradeOf, effectiveMode, fallbackMarket, isTradePath, leverageCap, leverageChoices, limitProblem,
  modesFor, newListingNames, themeKindFrom, ticketModeFrom, ticketPath, ticketQuery, ticketWhatFrom, tradeHref, tradeMoved, tradeRelation,
} from '../src/lib/markets/trade-screen';
import { buildStepsPlan } from '../src/lib/markets/modes/steps';
import { resolveRoute } from '../src/lib/site';
import { readCallLink } from '../src/lib/perps-app/share';

/** Phase 2: one Trade screen (docs/phase2-trade-screen-design.md). Pure rules + how the page is wired. */

const read = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');

const market = (name: string, dex: string, extra: Record<string, unknown> = {}) => ({
  name, dex, markPx: 10, prevDayPx: 9, change24h: 1, maxLeverage: 5, volume24hUsd: 1000, openInterestUsd: 500, funding: 0, ...extra,
});

describe('trade screen rules (lib/markets/trade-screen.ts)', () => {
  it('address: /trade, ?market=, ?when= and the old ?at=prices / ?mode=prices (In steps)', () => {
    expect(TRADE_PATH).toBe('/trade');
    expect(isTradePath('/trade')).toBe(true);
    expect(isTradePath('/Trade/')).toBe(true);
    expect(isTradePath('/trades')).toBe(false);
    expect(isTradePath('/calls')).toBe(false);
    expect(tradeHref('xyz:GOLD')).toBe('/trade?market=xyz%3AGOLD');
    expect(readCallLink(tradeHref('xyz:GOLD').split('?')[1]).market).toBe('xyz:GOLD');
    expect(ticketModeFrom('')).toBe('now');
    expect(ticketModeFrom('?market=BTC&at=prices')).toBe('steps');
    expect(ticketModeFrom('?mode=prices')).toBe('steps');
    expect(ticketModeFrom('at=now')).toBe('now');
    expect(ticketModeFrom('?when=price')).toBe('price');
    expect(ticketModeFrom('?when=time&mode=prices')).toBe('time');
    expect(ticketModeFrom('?when=bogus')).toBe('now');
    expect(TICKET_MODES.map((m) => m.label)).toEqual(['Now', 'At a price', 'In steps', 'Over time']);
    expect(TICKET_WHATS.map((m) => m.label)).toEqual(['Coin', 'A vs B']);
    expect(ticketWhatFrom('?what=versus')).toBe('versus');
    expect(ticketWhatFrom('?what=x')).toBe('coin');
    expect(themeKindFrom('?theme=build')).toBe('build');
    expect(themeKindFrom('')).toBe('ready');
    expect(TRADE_META.title).toBe('Trade');
  });

  it('New listings = Debut’s markets (pre-IPO companies, minus the ones listed elsewhere)', () => {
    const list = [
      market('BTC', '', { category: 'crypto' }),
      market('xyz:TSLA', 'xyz', { category: 'stocks' }),
      market('io:OAI', 'io', { category: 'pre-ipo' }),
      market('io:ANTH', 'io', { category: 'pre-ipo' }), // listed on Nasdaq: never a new listing
      market('io:NOPX', 'io', { category: 'pre-ipo', markPx: 0 }), // no price: not shown
    ];
    expect([...newListingNames(list)]).toEqual(['io:OAI']);
    expect(newListingNames([]).size).toBe(0);
  });

  it('the coin’s whole trade, from any product', () => {
    const positions = [
      { coin: 'ETH', size: -2, leverage: 3, isolated: true },
      { coin: 'BTC', size: 0.5, leverage: 4.6, isolated: true },
      { coin: 'SOL', size: 0, leverage: 5, isolated: true },
    ];
    expect(coinTradeOf(positions, 'BTC')).toEqual({ isLong: true, leverage: 5, isolated: true });
    expect(coinTradeOf(positions, 'ETH')).toEqual({ isLong: false, leverage: 3, isolated: true });
    expect(coinTradeOf(positions, 'SOL')).toBeNull();
    expect(coinTradeOf(null, 'BTC')).toBeNull();
  });

  it('one leverage per coin: a new share never goes above an open trade’s', () => {
    expect(leverageCap(40, null)).toBe(40);
    expect(leverageCap(40.9, null)).toBe(40);
    expect(leverageCap(40, { leverage: 5 })).toBe(5);
    expect(leverageCap(3, { leverage: 10 })).toBe(3);
    expect(leverageCap(0, null)).toBe(1);
  });

  it('In steps: 1× first, then the paces, then the cap; never above it', () => {
    expect(leverageChoices(40)).toEqual([1, 2, 5, 10, 40]);
    expect(leverageChoices(10)).toEqual([1, 2, 5, 10]);
    expect(leverageChoices(3)).toEqual([1, 2, 3]);
    expect(leverageChoices(1)).toEqual([1]);
  });

  it('adds to your trade, or the wrong side', () => {
    expect(tradeRelation(null, true)).toBeNull();
    expect(tradeRelation({ isLong: true }, true)).toBe('adds');
    expect(tradeRelation({ isLong: true }, false)).toBe('against');
  });

  it('an unknown market falls back to BTC, else the busiest', () => {
    expect(fallbackMarket([{ name: 'ETH' }, { name: 'BTC' }], 'SOL')).toBe('BTC');
    expect(fallbackMarket([{ name: 'ETH' }, { name: 'BTC' }], 'ETH')).toBe('ETH');
    expect(fallbackMarket([{ name: 'ETH' }], null)).toBe('ETH');
    expect(fallbackMarket([], 'BTC')).toBeNull();
  });

  it('In steps at 1× is today’s Steps ladder: post-only Up buys, mode steps, leverage 1', () => {
    const built = buildStepsPlan({ kind: 'dip', coin: 'xyz:GOLD', price: 4000, szDecimals: 4, count: 4, depthPct: 10, spacing: 'even', minOrderUsd: 10, groupId: 'g1', amountUsd: 200, leverage: 1 });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.plan.mode).toBe('steps');
    expect(built.plan.legs.every((leg) => leg.side === 'up' && leg.leverage === 1 && leg.order.type === 'limit' && leg.order.postOnly)).toBe(true);
    expect(built.plan.legs.every((leg) => leg.order.type === 'limit' && leg.order.price < 4000)).toBe(true);
  });
});

describe('Trade v2 ticket: [Coin | A vs B] × [Now | At a price | In steps | Over time]', () => {
  it('maps every pair to an existing order path and tag (no new order code; Over time = Hyperliquid TWAP on Calls)', () => {
    expect(ticketPath('coin', 'now')).toEqual({ path: 'calls', order: 'market', tag: 'calls' });
    expect(ticketPath('coin', 'price')).toEqual({ path: 'calls', order: 'limit', tag: 'calls' });
    expect(ticketPath('coin', 'steps')).toEqual({ path: 'engine', tag: 'steps' });
    expect(ticketPath('coin', 'time')).toEqual({ path: 'twap', tag: 'calls' });
    expect(ticketPath('versus', 'price')).toEqual({ path: 'engine', tag: 'rivals' });
  });

  it('a pair goes Now only; Over time only where the build may trade (testnet-first)', () => {
    const coinModes = modesFor('coin', true);
    expect(coinModes.filter((m) => m.disabled)).toEqual([]);
    expect(modesFor('coin', false).filter((m) => m.disabled).map((m) => m.id)).toEqual(['time']);
    expect(modesFor('versus', true).filter((m) => !m.disabled).map((m) => m.id)).toEqual(['now']);
    expect(effectiveMode('coin', 'time', true)).toBe('time');
    expect(effectiveMode('coin', 'time', false)).toBe('now');
    expect(effectiveMode('versus', 'steps', true)).toBe('now');
    expect(effectiveMode('coin', 'price', false)).toBe('price');
  });

  it('writes only what differs from the defaults to the address (old names dropped)', () => {
    expect(ticketQuery('coin', 'now')).toEqual({ what: null, when: null, theme: null, mode: null, at: null });
    expect(ticketQuery('coin', 'time')).toEqual({ what: null, when: 'time', theme: null, mode: null, at: null });
    expect(ticketQuery('versus', 'price')).toEqual({ what: 'versus', when: null, theme: null, mode: null, at: null });
  });

  it('round 3: themes live on Baskets; an old ?what=theme address moves there with every other param', () => {
    expect(TICKET_WHATS.map((entry) => entry.label)).toEqual(['Coin', 'A vs B']);
    expect(ticketWhatFrom('?what=theme')).toBe('coin');
    expect(ticketWhatFrom('?what=versus')).toBe('versus');
    expect(tradeMoved('?what=theme&pack=ai&tail=abc.def&ref=R')).toBe('/baskets?tab=ready&pack=ai&tail=abc.def&ref=R');
    expect(tradeMoved('?what=theme&theme=build&b=x')).toBe('/baskets?tab=build&b=x');
    expect(tradeMoved('?what=versus&market=BTC')).toBeNull();
    expect(tradeMoved('?market=BTC')).toBeNull();
  });

  it('At a price: a buy below the price for Up, a sell above it for Down', () => {
    expect(limitProblem(true, 0, 100)).toBe('Enter a price');
    expect(limitProblem(true, 95, 100)).toBeNull();
    expect(limitProblem(true, 100, 100)).toBe('Below the price for Up');
    expect(limitProblem(false, 105, 100)).toBeNull();
    expect(limitProblem(false, 99, 100)).toBe('Above the price for Down');
    expect(limitProblem(true, 95, 0)).toBeNull();
  });
});

describe('trade screen wiring', () => {
  it('the server serves /trade on the app site with its own meta', () => {
    expect(resolveRoute('/trade', '?market=BTC')).toEqual({ site: 'app', path: '/trade', search: '?market=BTC' });
    expect(resolveRoute('/trade/x', '')).toEqual({ site: 'app', path: '/trade', search: '' });
    const astro = read('src/pages/[...page].astro');
    expect(astro).toMatch(/app: new Set\(\['', 'account', 'positions', 'history', 'trade', 'baskets', 'automate', 'earn', 'social', \.\.\.LIVE_MODES/);
    expect(astro).toMatch(/trade: TRADE_META,/);
    expect(astro).toMatch(/const mode = arctoSite === 'app' && page && !\(page in pages\) \? modeBySlug\(page\)/);
  });

  it('the app opens it without a reload (AppShell links, PerpsSite branch with a lazy page)', () => {
    expect(read('src/components/AppShell.tsx')).toMatch(/target === TRADE_PATH \|\| target === EARN_PATH \|\| target === SOCIAL_PATH \|\| isPerpsAppPath/);
    const site = read('src/components/markets/modes/PerpsSite.tsx');
    expect(site).toMatch(/const TradePage = lazy\(\(\) => import\('\.\.\/\.\.\/trade\/TradePage'\)\);/);
    expect(site).toMatch(/const trade = isTradePath\(location\.path\);/);
    expect(site).toMatch(/const place = account \|\| positions \|\| history \|\| trade \|\| baskets \|\| automate \|\| earn \|\| social;/);
    expect(site).toMatch(/if \(trade\) \{/);
  });

  it('no new order code: Now / At a price = Calls (openCall, mode calls), In steps = the Steps engine, Over time = twap-client', () => {
    const page = read('src/components/trade/TradePage.tsx');
    expect(page).toMatch(/usePerpsData\(coin, \{ mode: 'calls' \}\)/);
    expect(page).toMatch(/useModeEngine\('steps'/);
    expect(page).toMatch(/<CallBuilder /);
    const steps = read('src/components/trade/StepsTicket.tsx');
    expect(steps).toMatch(/buildStepsPlan\(\{ \.\.\.input, groupId: newGroupId\(\) \}\)/);
    expect(steps).toMatch(/engine\.submit\(plan\.plan\)/);
    const builder = read('src/components/perps-app/CallBuilder.tsx');
    expect(builder).toMatch(/data\.openCall\(market, \{/);
    expect(builder).toMatch(/limit: \{ px: limitPx, postOnly \}/);
    expect(builder).toMatch(/await openTwap\(data, market, \{ isLong, amountUsd: stake, leverage, minutes \}\)/);
    const twap = read('src/lib/markets/twap-client.ts');
    expect(twap).toMatch(/claimTaggedOpen\('calls'/);
    expect(twap).toMatch(/twapRecordBody\(claim\.cloids\[0\], twapId, market\.name\)/);
    expect(twap).toMatch(/twapAllowed\(hlNetwork\(\), ENGINE_MAINNET_ALLOWED\)/);
    for (const file of ['src/components/trade/TradePage.tsx', 'src/components/trade/StepsTicket.tsx', 'src/components/trade/BasketHost.tsx', 'src/components/perps-app/CallBuilder.tsx']) {
      expect(read(file), file).not.toMatch(/placeOrder|closeShare|closePosition|setShareTpsl|cancelOrders|updateLeverage|ExchangeClient/);
    }
    const host = read('src/components/trade/BasketHost.tsx');
    // Round 3: Trade hosts A vs B only (themes are Baskets').
    expect(host).toMatch(/useModeEngine\('rivals'\)/);
    expect(host).not.toMatch(/usePerpsData\(null, \{ mode: 'packs' \}\)|useModeEngine\('blend'\)/);
  });

  it('“Your BTC trade” uses the Positions page’s rows and actions (one copy)', () => {
    expect(read('src/components/trade/TradePage.tsx')).toMatch(/<WiredCoinBlock /);
    const positions = read('src/components/positions/PositionsCenter.tsx');
    expect(positions).toMatch(/from '\.\/coin-trade'/);
    expect(positions).not.toMatch(/closeShare|closePosition|setShareTpsl|updateIsolatedMargin/);
  });
});
