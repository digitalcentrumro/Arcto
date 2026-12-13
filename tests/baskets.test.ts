import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildBlendPlan, type BlendMarket } from '../src/components/markets/modes/blend/logic';
import type { Position } from '../src/lib/hyperliquid';
import {
  BASKETS_META, BASKETS_PATH, BASKET_TABS, alsoLine, basketRows, basketTabFrom, basketsHref, basketsMoved, capLeverage, heldLeverages, isBasketsPath,
  joinCapLine, pairHeldCap,
} from '../src/lib/markets/baskets';
import type { Share } from '../src/lib/markets/engine/shares';
import { buildCenter } from '../src/lib/markets/positions-center';
import { planBucket, type LegMarket } from '../src/lib/perps-app/buckets';
import { resolveRoute } from '../src/lib/site';

/** Phase 3: Baskets (docs/phase3-baskets-design.md). Pure rules + how the page is wired. */

const read = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');

const ME = '0x1111111111111111111111111111111111111111';
const G1 = '11111111111111';
const G2 = '22222222222222';
const G3 = '33333333333333';
const pos = (coin: string, size: number, extra: Partial<Position> = {}): Position => ({
  coin, size, entryPx: 100, valueUsd: Math.abs(size) * 110, pnlUsd: 0, roe: 0, leverage: 2, liquidationPx: 60, marginUsd: Math.abs(size) * 50, isolated: true, ...extra,
});
const share = (coin: string, mode: Share['mode'], size: number, groupId: string | null, extra: Partial<Share> = {}): Share => ({
  coin, mode, groupId, size, entryPx: 100, openedAt: 1_000, lastFillAt: 1_000, ...extra,
});

describe('baskets page rules (lib/markets/baskets.ts)', () => {
  it('address: /baskets and ?tab=ready|build; old ?tab=versus moves to Trade’s A vs B (round 3)', () => {
    expect(BASKETS_PATH).toBe('/baskets');
    expect(isBasketsPath('/baskets')).toBe(true);
    expect(isBasketsPath('/Baskets/')).toBe(true);
    expect(isBasketsPath('/basket')).toBe(false);
    expect(basketTabFrom('')).toBe('ready');
    expect(basketTabFrom('?tab=build')).toBe('build');
    expect(basketTabFrom('tab=versus&bucket=ai')).toBe('ready');
    expect(basketTabFrom('?tab=nope')).toBe('ready');
    expect(basketsHref()).toBe('/baskets');
    expect(basketsHref('build')).toBe('/baskets?tab=build');
    expect(BASKET_TABS.map((tab) => [tab.label, tab.mode])).toEqual([['Ready-made', 'packs'], ['Build your own', 'blend']]);
    expect(basketsMoved('?tab=versus&market=BTC&tail=abc.def&ref=R')).toBe('/trade?what=versus&market=BTC&tail=abc.def&ref=R');
    expect(basketsMoved('?tab=versus')).toBe('/trade?what=versus');
    expect(basketsMoved('?tab=build&b=x')).toBeNull();
    expect(basketsMoved('')).toBeNull();
    expect(BASKETS_META.title).toBe('Baskets');
  });

  it('held coins’ leverage: one per coin, any product; flat coins have none', () => {
    const held = heldLeverages([pos('BTC', 0.5, { leverage: 2 }), pos('ETH', -1, { leverage: 4.6 }), pos('SOL', 0, { leverage: 5 })]);
    expect([...held]).toEqual([['BTC', 2], ['ETH', 5]]);
    expect(heldLeverages(null).size).toBe(0);
  });

  it('a leg never goes above its held coin’s leverage', () => {
    expect(capLeverage(5, 2)).toBe(2);
    expect(capLeverage(2, 5)).toBe(2);
    expect(capLeverage(10, null)).toBe(10);
    expect(capLeverage(10, undefined)).toBe(10);
    expect(capLeverage(0, 3)).toBe(1);
  });

  it('one short line for the legs held down', () => {
    expect(joinCapLine([])).toBeNull();
    expect(joinCapLine([{ coin: 'BTC', leverage: 2 }])).toBe('BTC joins at 2×');
    expect(joinCapLine([{ coin: 'BTC', leverage: 2 }, { coin: 'xyz:GOLD', leverage: 2 }])).toBe('BTC, GOLD join at 2×');
    expect(joinCapLine([{ coin: 'BTC', leverage: 2 }, { coin: 'ETH', leverage: 3 }])).toBe('BTC joins at 2× · ETH at 3×');
  });

  it('A vs B: the pair takes its lower held leg (both sides stay the same size)', () => {
    const held = new Map([['BTC', 3], ['ETH', 2]]);
    expect(pairHeldCap(held, 'BTC', 'ETH')).toEqual({ coin: 'ETH', leverage: 2 });
    expect(pairHeldCap(held, 'BTC', 'SOL')).toEqual({ coin: 'BTC', leverage: 3 });
    expect(pairHeldCap(held, 'SOL', 'DOGE')).toBeNull();
  });
});

describe('leverage on held coins, per ticket', () => {
  const legMarket = (name: string, maxLeverage: number): LegMarket => ({ name, markPx: 100, maxLeverage, szDecimals: 3 });

  it('Ready-made (Packs plan): a held coin’s leg stays at its leverage; the others keep the pace; no caps = today', () => {
    const legs = [legMarket('BTC', 40), legMarket('ETH', 25), legMarket('SOL', 3)];
    const input = { legs, isLong: true, stake: 300, pace: 'steady' as const, targetPct: 0, stopPct: 0 };
    const today = planBucket(input);
    expect(today.legs.map((leg) => leg.leverage)).toEqual([5, 5, 3]);
    const capped = planBucket({ ...input, caps: new Map([['BTC', 2], ['SOL', 10]]) });
    expect(capped.legs.map((leg) => leg.leverage)).toEqual([2, 5, 3]);
    // The money put in stays the stake: the held leg is smaller (notional = its share × 2×), never more margin.
    expect(capped.legs[0].notional).toBeCloseTo(100 * 2);
    // A chosen leverage (Pace → More) is held down too.
    expect(planBucket({ ...input, leverage: 20, caps: new Map([['ETH', 4]]) }).legs.map((leg) => leg.leverage)).toEqual([20, 4, 3]);
    // The minimum follows the lower leverage.
    expect(capped.min).toBeGreaterThanOrEqual(today.min);
  });

  it('Build your own (Blend plan): a held coin’s leg joins at its leverage and says so; no caps = today', () => {
    const markets = new Map<string, BlendMarket>([
      ['BTC', { name: 'BTC', markPx: 100_000, szDecimals: 5, maxLeverage: 40, index: 0, dex: '' }],
      ['ETH', { name: 'ETH', markPx: 4_000, szDecimals: 4, maxLeverage: 25, index: 1, dex: '' }],
    ]);
    const base = { legs: [{ coin: 'BTC', side: 'up' as const, weight: 50 }, { coin: 'ETH', side: 'up' as const, weight: 50 }], amountUsd: 200, pace: 'bold' as const, markets, groupId: 'g', minOrderUsd: 10 };
    const today = buildBlendPlan(base);
    expect(today.legs.map((leg) => [leg.leverage, leg.joinsAt])).toEqual([[10, undefined], [10, undefined]]);
    const capped = buildBlendPlan({ ...base, caps: new Map([['BTC', 3]]) });
    expect(capped.legs.map((leg) => [leg.leverage, leg.joinsAt])).toEqual([[3, 3], [10, undefined]]);
    expect(capped.ok && capped.plan.legs.map((leg) => leg.leverage)).toEqual([3, 10]);
    // Margin per leg is unchanged (the most you can lose stays the amount).
    expect(capped.ok && capped.plan.legs.map((leg) => leg.marginUsd)).toEqual([100, 100]);
    // A held coin at or above the pace changes nothing.
    const above = buildBlendPlan({ ...base, caps: new Map([['BTC', 20]]) }).legs[0];
    expect(above.leverage).toBe(10);
    expect(above.joinsAt).toBeUndefined();
  });
});

describe('Your baskets: one row per group, from the phase 1 shares', () => {
  const center = buildCenter({
    address: ME,
    positions: [pos('BTC', 0.3), pos('ETH', -2), pos('SOL', 4), pos('xyz:GOLD', 1)],
    shares: new Map([
      ['BTC', [share('BTC', 'packs', 0.1, G1, { openedAt: 3_000 }), share('BTC', 'calls', 0.1, G3), share('BTC', 'rivals', 0.1, G2, { openedAt: 2_000 })]],
      ['ETH', [share('ETH', 'rivals', -2, G2, { openedAt: 2_000 })]],
      ['SOL', [share('SOL', 'packs', 4, G1, { openedAt: 3_000 })]],
      ['xyz:GOLD', [share('xyz:GOLD', 'blend', 1, G3, { openedAt: 1_000, marginUsd: 100, leverage: 1 } as Partial<Share>)]],
    ]),
    orders: [],
  });

  it('packs and blends; Calls and A vs B (Trade’s since round 3) are not baskets; names from the products’ records', () => {
    const rows = basketRows(center.coins, { packs: new Map([[G1, 'Majors']]), blend: new Map([[G3, 'Gold bet']]) });
    expect(rows.map((row) => [row.owner, row.groupId, row.name, row.coins])).toEqual([
      ['packs', G1, 'Majors', ['BTC', 'SOL']],
      ['blend', G3, 'Gold bet', ['xyz:GOLD']],
    ]);
    expect(rows.every((row) => row.closable)).toBe(true);
  });

  it('money put in and P&L add up the group’s shares; a shared coin says where else it is', () => {
    const rows = basketRows(center.coins);
    const pack = rows.find((row) => row.owner === 'packs')!;
    const btc = center.coins.find((coin) => coin.coin === 'BTC')!;
    const sol = center.coins.find((coin) => coin.coin === 'SOL')!;
    const own = [btc.shares.find((s) => s.owner === 'packs')!, sol.shares[0]];
    expect(pack.putInUsd).toBeCloseTo(own[0].putInUsd + own[1].putInUsd);
    expect(pack.pnlUsd).toBeCloseTo(own[0].pnlUsd + own[1].pnlUsd);
    expect(pack.also.map((entry) => entry.coin)).toEqual(['BTC']);
    expect(alsoLine([{ coin: 'BTC', owners: ['Basket', 'Trade'] }])).toBe('BTC also in Basket, Trade');
    expect(alsoLine([])).toBeNull();
    // A blend that stored its own money shows it.
    expect(rows.find((row) => row.owner === 'blend')!.putInUsd).toBe(100);
    // Without a name: the coins.
    expect(rows.find((row) => row.owner === 'packs')!.name).toBe('BTC · SOL');
  });

  it('shares without a group close only from Positions; unattributed trades are never baskets', () => {
    const solo = buildCenter({
      address: ME,
      positions: [pos('DOGE', 10), pos('ADA', 5)],
      shares: new Map([['DOGE', [share('DOGE', 'blend', 10, null)]]]),
      orders: [],
    });
    const rows = basketRows(solo.coins);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ owner: 'blend', groupId: null, closable: false });
  });
});

describe('baskets wiring', () => {
  it('the server serves /baskets on the app site with its own meta', () => {
    expect(resolveRoute('/baskets', '?tab=build')).toEqual({ site: 'app', path: '/baskets', search: '?tab=build' });
    expect(resolveRoute('/baskets/x', '')).toEqual({ site: 'app', path: '/baskets', search: '' });
    const astro = read('src/pages/[...page].astro');
    expect(astro).toMatch(/baskets: BASKETS_META,/);
    expect(astro).toMatch(/'trade', 'baskets', 'automate', 'earn', 'social', \.\.\.LIVE_MODES/);
    expect(astro).toMatch(/const mode = arctoSite === 'app' && page && !\(page in pages\) \? modeBySlug\(page\)/);
  });

  it('the app opens it without a reload (AppShell links, PerpsSite branch with a lazy page)', () => {
    expect(read('src/components/AppShell.tsx')).toMatch(/target === BASKETS_PATH \|\| target === TRADE_PATH/);
    const site = read('src/components/markets/modes/PerpsSite.tsx');
    expect(site).toMatch(/const BasketsPage = lazy\(\(\) => import\('\.\.\/\.\.\/baskets\/BasketsPage'\)\);/);
    expect(site).toMatch(/const baskets = isBasketsPath\(location\.path\);/);
    expect(site).toMatch(/const place = account \|\| positions \|\| history \|\| trade \|\| baskets \|\| automate \|\| earn \|\| social;/);
    expect(site).toMatch(/if \(baskets\) \{/);
  });

  it('no new order code: each tab is its product’s ticket and order path, with its own tag', () => {
    const page = read('src/components/baskets/BasketsPage.tsx');
    expect(page).toMatch(/usePerpsData\(null, \{ mode: 'packs' \}\)/);
    expect(page).toMatch(/useModeEngine\('blend'\)/);
    // Round 3: A vs B is Trade's (BasketHost), not a Baskets tab.
    expect(page).not.toMatch(/useModeEngine\('rivals'\)|<RivalsMode /);
    expect(page).toMatch(/<BlendMode onSubmit=\{blend\.submit\} onCloseGroup=\{blend\.closeGroup\}/);
    expect(page).toMatch(/packActions\.cashOutBucket\(/);
    expect(read('src/components/baskets/ReadyTab.tsx')).toMatch(/<BucketTicket bucketId=\{bucketId\} data=\{data\} onConnectWallet=\{onSignIn\} onDeposit=\{onDeposit\} capHeld\s/);
    for (const file of ['src/components/baskets/BasketsPage.tsx', 'src/components/baskets/ReadyTab.tsx', 'src/lib/markets/baskets.ts']) {
      expect(read(file), file).not.toMatch(/placeOrder|closeShare|closePosition|setShareTpsl|cancelOrders|updateLeverage|updateIsolatedMargin|ExchangeClient|executePlan/);
    }
  });

  it('the old pages are unchanged: no caps, their own shell', () => {
    for (const file of ['src/components/markets/modes/packs/PacksPage.tsx', 'src/components/markets/modes/pages/BlendPage.tsx', 'src/components/markets/modes/pages/RivalsPage.tsx']) {
      expect(read(file), file).not.toMatch(/capHeld|frame=/);
    }
    expect(read('src/components/markets/modes/pages/EnginePage.tsx')).toMatch(/<EngineSetupRow engine=\{engine\} \/>/);
  });
});
