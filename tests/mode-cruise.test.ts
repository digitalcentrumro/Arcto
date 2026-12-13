import { describe, expect, it } from 'vitest';
import {
  buildCruisePlan, buildCruiseSellPlan, changeSince, closeAt, cruiseButtonLabel, cruiseHoldings, holdingCostPerDay, holdingCostYearPct, holdingsTotal,
  nyOffsetHours, popularCruise, referenceClose, selectCruiseMarkets, splitAmount, type CruiseInput,
} from '../src/lib/markets/modes/cruise';

const m = (name: string, dex: string, category: CruiseInput['category'], volume: number, extra: Partial<CruiseInput> = {}): CruiseInput => ({
  name, dex, category, markPx: 100, prevDayPx: 99, change24h: 1, maxLeverage: 20, volume24hUsd: volume, funding: 0.00001, ...extra,
});

const MARKETS: CruiseInput[] = [
  m('BTC', '', 'crypto', 9e9),
  m('xyz:NVDA', 'xyz', 'stocks', 5e8),
  m('io:NVDA', 'io', 'stocks', 3e7),
  m('xyz:SP500', 'xyz', 'indices', 5.5e8),
  m('xyz:GOLD', 'xyz', 'metals', 1.5e8),
  m('xyz:CL', 'xyz', 'energy', 2e8),
  m('xyz:SOXL', 'xyz', 'etfs', 1e8),
  m('xyz:VIX', 'xyz', 'indices', 1e8),
  m('xyz:QQQ', 'xyz', 'etfs', 9e7),
  m('io:OAI', 'io', 'pre-ipo', 4e6),
  m('xyz:ANT', 'xyz', 'stocks', 7.7e8),
  m('io:ANTH', 'io', 'pre-ipo', 3e7, { markPx: 2216 }),
  m('xyz:DEAD', 'xyz', 'stocks', 1, { markPx: 0 }),
];

describe('Cruise markets', () => {
  it('HIP-3 stocks, indices (and index funds), metals only; no crypto, energy, pre-IPO, leveraged or volatility', () => {
    const coins = selectCruiseMarkets(MARKETS).map((x) => x.coin);
    expect(coins).toEqual(['xyz:ANT', 'xyz:SP500', 'xyz:NVDA', 'xyz:GOLD', 'xyz:QQQ', 'io:NVDA']);
    // xyz:ANT is the listed share. io:ANTH is left out: its price is the deployer's own pre-IPO scale, not the share's.
    expect(selectCruiseMarkets(MARKETS).find((x) => x.coin === 'xyz:ANT')).toMatchObject({ kind: 'stock', name: 'Anthropic' });
    expect(coins).not.toContain('io:ANTH');
    expect(coins).not.toContain('io:OAI');
    const qqq = selectCruiseMarkets(MARKETS).find((x) => x.coin === 'xyz:QQQ');
    expect(qqq?.kind).toBe('index');
    expect(selectCruiseMarkets(MARKETS).find((x) => x.coin === 'xyz:SP500')?.name).toBe('S&P 500');
  });

  it('popular list: one per company (more traded venue), filter, limit', () => {
    const all = selectCruiseMarkets(MARKETS);
    expect(popularCruise(all).map((x) => x.coin)).toEqual(['xyz:ANT', 'xyz:SP500', 'xyz:NVDA', 'xyz:GOLD', 'xyz:QQQ']);
    expect(popularCruise(all, 'stock').map((x) => x.coin)).toEqual(['xyz:ANT', 'xyz:NVDA']);
    expect(popularCruise(all, 'metal').map((x) => x.name)).toEqual(['Gold']);
    expect(popularCruise(all, 'all', 2)).toHaveLength(2);
  });
});

describe('Cruise plan', () => {
  it('splits cents exactly', () => {
    expect(splitAmount(100, [1, 1, 1])).toEqual([33.34, 33.33, 33.33]);
    expect(splitAmount(100, [1, 1, 1]).reduce((a, b) => a + b, 0)).toBeCloseTo(100, 10);
    expect(splitAmount(50, [3, 1])).toEqual([37.5, 12.5]);
    expect(splitAmount(0, [1, 1])).toEqual([0, 0]);
  });

  it('1× isolated long legs, split across the picks', () => {
    const result = buildCruisePlan({ coins: ['xyz:NVDA', 'xyz:SP500', 'xyz:GOLD'], amountUsd: 150 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.mode).toBe('cruise');
    expect(result.plan.legs).toEqual([
      { coin: 'xyz:NVDA', side: 'up', marginUsd: 50, leverage: 1, order: { type: 'market' } },
      { coin: 'xyz:SP500', side: 'up', marginUsd: 50, leverage: 1, order: { type: 'market' } },
      { coin: 'xyz:GOLD', side: 'up', marginUsd: 50, leverage: 1, order: { type: 'market' } },
    ]);
    expect(result.legs.map((l) => l.share)).toEqual([1 / 3, 1 / 3, 1 / 3]);
    expect(result.plan.legs.every((l) => l.leverage === 1 && l.side === 'up' && !l.reduceOnly)).toBe(true);
  });

  it('weights and duplicates', () => {
    const result = buildCruisePlan({ coins: ['xyz:NVDA', 'xyz:NVDA', 'xyz:GOLD'], amountUsd: 44, weights: [3, 1] });
    expect(result.ok && result.plan.legs.map((l) => [l.coin, l.marginUsd])).toEqual([['xyz:NVDA', 33], ['xyz:GOLD', 11]]);
  });

  it('every leg must clear the minimum (with 2% drift room); says the smallest total', () => {
    expect(buildCruisePlan({ coins: ['a', 'b', 'c'], amountUsd: 25 })).toEqual({ ok: false, reason: 'below-minimum', minAmountUsd: 30.6 });
    expect(buildCruisePlan({ coins: ['a', 'b', 'c'], amountUsd: 30.6 }).ok).toBe(true);
    expect(buildCruisePlan({ coins: [], amountUsd: 25 })).toEqual({ ok: false, reason: 'no-picks' });
    expect(buildCruisePlan({ coins: ['a', 'b', 'c', 'd', 'e', 'f'], amountUsd: 600 })).toEqual({ ok: false, reason: 'too-many' });
    expect(buildCruisePlan({ coins: ['a'], amountUsd: -1 })).toEqual({ ok: false, reason: 'no-amount' });
  });

  it('minimum is checked on the rounded size: a small xyz:ANT leg', () => {
    const specs = { 'xyz:ANT': { price: 125.72, szDecimals: 2 }, 'xyz:GOLD': { price: 3791.9, szDecimals: 4 } };
    // $10 → 0.07 × 125.72 = $8.80 after rounding: below. With the $10.20 drift floor ANT needs 0.09 lot → $11.32.
    expect(buildCruisePlan({ coins: ['xyz:ANT'], amountUsd: 10, specs })).toEqual({ ok: false, reason: 'below-minimum', minAmountUsd: 11.32 });
    expect(buildCruisePlan({ coins: ['xyz:ANT'], amountUsd: 11.32, specs }).ok).toBe(true);
    // Split: $23 → $11.50 each; ANT rounds to 0.09 and GOLD to 0.003: both clear at ±2%.
    expect(buildCruisePlan({ coins: ['xyz:ANT', 'xyz:GOLD'], amountUsd: 23, specs }).ok).toBe(true);
    // $21 → $10.50 each: ANT rounds to 0.08 ($10.06) → under the drift floor; the answer is the total that clears both.
    const short = buildCruisePlan({ coins: ['xyz:ANT', 'xyz:GOLD'], amountUsd: 21, specs });
    expect(short).toMatchObject({ ok: false, reason: 'below-minimum' });
    const min = short.ok ? 0 : short.minAmountUsd!;
    expect(buildCruisePlan({ coins: ['xyz:ANT', 'xyz:GOLD'], amountUsd: min, specs }).ok).toBe(true);
    expect(buildCruisePlan({ coins: ['xyz:ANT', 'xyz:GOLD'], amountUsd: min - 0.01, specs }).ok).toBe(false);
  });

  it('sell = one reduce-only leg on the holding', () => {
    expect(buildCruiseSellPlan({ coin: 'xyz:GOLD', size: 0.025 })).toEqual({ mode: 'cruise', legs: [{ coin: 'xyz:GOLD', side: 'down', size: 0.025, reduceOnly: true, order: { type: 'market' } }] });
    expect(buildCruiseSellPlan({ coin: 'xyz:GOLD', size: 0 })).toBeNull();
  });

  it('button label and holding cost', () => {
    expect(cruiseButtonLabel(['Apple'])).toBe('Buy Apple');
    expect(cruiseButtonLabel(['Apple', 'Gold', 'S&P 500'])).toBe('Buy all 3');
    expect(holdingCostPerDay(100, 0.0000125)).toBeCloseTo(0.03, 10);
    expect(holdingCostYearPct(0.0000125)).toBeCloseTo(10.95, 6);
  });
});

describe('Since Friday’s close', () => {
  it('New York offset follows US daylight saving', () => {
    expect(nyOffsetHours(Date.UTC(2026, 11, 5, 12))).toBe(-5); // December: EST
    expect(nyOffsetHours(Date.UTC(2026, 6, 1, 12))).toBe(-4); // July: EDT
    expect(nyOffsetHours(Date.UTC(2026, 2, 8, 6, 59))).toBe(-5); // 8 Mar 2026, just before 2 am EST
    expect(nyOffsetHours(Date.UTC(2026, 2, 8, 7))).toBe(-4);
    expect(nyOffsetHours(Date.UTC(2026, 10, 1, 5, 59))).toBe(-4); // 1 Nov 2026, just before 2 am EDT
    expect(nyOffsetHours(Date.UTC(2026, 10, 1, 6))).toBe(-5);
  });

  it('weekend → Friday 4 pm New York', () => {
    const saturday = Date.UTC(2026, 11, 5, 15); // Sat 5 Dec 2026
    expect(referenceClose(saturday)).toEqual({ at: Date.UTC(2026, 11, 4, 21), label: 'since Friday’s close', weekday: 'Friday' });
    const mondayMorning = Date.UTC(2026, 11, 7, 14); // Mon 9 am New York
    expect(referenceClose(mondayMorning).label).toBe('since Friday’s close');
  });

  it('weekdays: today after 4 pm, else yesterday; summer close is 20:00 UTC', () => {
    expect(referenceClose(Date.UTC(2026, 11, 8, 22)).label).toBe('since today’s close'); // Tue 5 pm New York
    expect(referenceClose(Date.UTC(2026, 11, 8, 15)).label).toBe('since yesterday’s close'); // Tue 10 am
    expect(referenceClose(Date.UTC(2026, 6, 4, 12)).at).toBe(Date.UTC(2026, 6, 3, 20)); // Sat 4 Jul → Fri 3 Jul, EDT
    // Friday night (New York) is Saturday in UTC: still Friday's close.
    expect(referenceClose(Date.UTC(2026, 11, 5, 2))).toMatchObject({ at: Date.UTC(2026, 11, 4, 21), weekday: 'Friday' });
  });

  it('close from hourly candles, change since it', () => {
    const at = Date.UTC(2026, 11, 4, 21);
    const H = 3_600_000;
    const candles = [{ t: at - 2 * H, c: 98 }, { t: at - H, c: 100 }, { t: at, c: 103 }];
    expect(closeAt(candles, at)).toBe(100);
    expect(closeAt([], at)).toBeNull();
    expect(changeSince(102, 100)).toBeCloseTo(2, 10);
    expect(changeSince(102, null)).toBeNull();
  });
});

describe('Cruise holdings', () => {
  const ref = { at: Date.UTC(2026, 11, 4, 21) };
  const positions = [
    { coin: 'xyz:NVDA', size: 2, entryPx: 120, pnlUsd: 26 },
    { coin: 'xyz:GOLD', size: 0.1, entryPx: 3700, pnlUsd: 9 },
    { coin: 'BTC', size: 0.01, entryPx: 90000, pnlUsd: 5 },
    { coin: 'xyz:SP500', size: 0.02, entryPx: 7300, pnlUsd: -1 },
  ];
  const owned = [
    { address: '0x1', coin: 'xyz:NVDA', mode: 'cruise' as const, openedAt: ref.at - 1000 },
    { address: '0x1', coin: 'xyz:GOLD', mode: 'cruise' as const, openedAt: ref.at + 1000 },
    { address: '0x1', coin: 'BTC', mode: 'calls' as const, openedAt: 1 },
  ];
  const prices = new Map([['xyz:NVDA', 133], ['xyz:GOLD', 3790], ['BTC', 91000], ['xyz:SP500', 7240]]);
  const closes = new Map([['xyz:NVDA', 130], ['xyz:GOLD', 3750]]);

  it('only Cruise-owned longs; since close, or since entry when bought after it; shares sum to 1', () => {
    const rows = cruiseHoldings(positions, owned, prices, closes, ref);
    expect(rows.map((r) => r.coin)).toEqual(['xyz:GOLD', 'xyz:NVDA']);
    const nvda = rows.find((r) => r.coin === 'xyz:NVDA')!;
    expect(nvda).toMatchObject({ name: 'Nvidia', valueUsd: 266, sinceCloseUsd: 6 });
    const gold = rows.find((r) => r.coin === 'xyz:GOLD')!;
    expect(gold.sinceCloseUsd).toBe(9); // bought after the close: 0.1 × (3790 − 3700)
    expect(rows.reduce((a, r) => a + r.share, 0)).toBeCloseTo(1, 10);
    expect(cruiseHoldings(positions, undefined, prices)).toEqual([]);
  });

  it('totals', () => {
    const rows = cruiseHoldings(positions, owned, prices, closes, ref);
    const total = holdingsTotal(rows);
    expect(total.valueUsd).toBe(645);
    expect(total.sinceCloseUsd).toBe(15);
    expect(total.sinceClosePct).toBeCloseTo((15 / 630) * 100, 8);
    expect(holdingsTotal(cruiseHoldings(positions, owned, prices, new Map(), null))).toMatchObject({ sinceCloseUsd: null });
  });
});

describe('Cruise holdings: shares', () => {
  it('Cruise’s own share of a coin Calls also holds Up; its sell is sized to the share and names its group', () => {
    const rows = cruiseHoldings(
      [{ coin: 'xyz:GOLD', size: 0.3, entryPx: 3800, pnlUsd: -3 }],
      [
        { address: '0x1', coin: 'xyz:GOLD', mode: 'calls', groupId: 'aaaaaaaaaaaaaa', openedAt: 1, size: 0.2, entryPx: 3850 },
        { address: '0x1', coin: 'xyz:GOLD', mode: 'cruise', groupId: 'bbbbbbbbbbbbbb', openedAt: 2, size: 0.1, entryPx: 3700 },
      ],
      new Map([['xyz:GOLD', 3790]]),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ coin: 'xyz:GOLD', size: 0.1, valueUsd: 379, groupId: 'bbbbbbbbbbbbbb', share: 1 });
    // Mark from the position: 3,800 − 3 ÷ 0.3 = 3,790; the share's own result (3,790 − 3,700) × 0.1 = 9.
    expect(rows[0].pnlUsd).toBeCloseTo(9);
    expect(buildCruiseSellPlan(rows[0])).toEqual({ mode: 'cruise', groupId: 'bbbbbbbbbbbbbb', legs: [{ coin: 'xyz:GOLD', side: 'down', size: 0.1, reduceOnly: true, order: { type: 'market' } }] });
  });
  it('a coin whose trade is Down (another product) is never a Cruise holding', () => {
    expect(cruiseHoldings([{ coin: 'xyz:GOLD', size: -0.3, entryPx: 3800, pnlUsd: 0 }], [{ address: '0x1', coin: 'xyz:GOLD', mode: 'cruise', openedAt: 1 }], new Map())).toEqual([]);
  });
});

describe('Wall Street hours', () => {
  it('weekdays 9:30–16:00 New York only', async () => {
    const { wallStreetOpen } = await import('../src/lib/markets/modes/cruise');
    expect(wallStreetOpen(Date.UTC(2026, 11, 5, 16))).toBe(false); // Saturday
    expect(wallStreetOpen(Date.UTC(2026, 11, 7, 14, 29))).toBe(false); // Mon 9:29 EST
    expect(wallStreetOpen(Date.UTC(2026, 11, 7, 14, 30))).toBe(true);
    expect(wallStreetOpen(Date.UTC(2026, 11, 7, 21))).toBe(false); // 4 pm
    expect(wallStreetOpen(Date.UTC(2026, 6, 6, 13, 30))).toBe(true); // Mon 6 Jul, EDT
  });
});

describe('Cruise holding without a live price', () => {
  it('price is null (shown as "–"), value from Hyperliquid, no since-close figure', async () => {
    const { cruiseHoldings } = await import('../src/lib/markets/modes/cruise');
    const rows = cruiseHoldings(
      [{ coin: 'xyz:NVDA', size: 2, entryPx: 120, pnlUsd: 5, valueUsd: 250 }],
      [{ address: '0x1', coin: 'xyz:NVDA', mode: 'cruise', openedAt: 1 }],
      new Map(),
      new Map([['xyz:NVDA', 130]]),
      { at: 10 },
    );
    expect(rows[0]).toMatchObject({ price: null, valueUsd: 250, sinceCloseUsd: null, sinceClosePct: null, share: 1 });
  });
});

describe('Cruise drift room and the engine (review fix)', () => {
  it('the smallest total still clears after a +0.2% move (and ±2%), at the engine', async () => {
    const { prepareLeg, validatePlan } = await import('../src/lib/markets/engine/plan');
    const specs = {
      'xyz:ANT': { price: 125.72, szDecimals: 2 }, 'xyz:GOLD': { price: 3791.9, szDecimals: 4 }, 'xyz:SP500': { price: 6850.5, szDecimals: 3 }, 'xyz:X': { price: 100, szDecimals: 2 },
    };
    for (const coins of [['xyz:ANT'], ['xyz:X'], ['xyz:ANT', 'xyz:GOLD'], ['xyz:SP500', 'xyz:X', 'xyz:ANT']]) {
      const refused = buildCruisePlan({ coins, amountUsd: 1, specs });
      const min = refused.ok ? 1 : refused.minAmountUsd!;
      const built = buildCruisePlan({ coins, amountUsd: min, specs });
      expect(built.ok).toBe(true);
      if (!built.ok) continue;
      expect(validatePlan(built.plan)).toEqual([]);
      for (const leg of built.plan.legs) {
        const spec = specs[leg.coin as keyof typeof specs];
        for (const drift of [0.98, 1, 1.002, 1.02]) {
          const engine = { coin: leg.coin, asset: 110000, dex: 'xyz', szDecimals: spec.szDecimals, maxLeverage: 10, markPx: spec.price * drift };
          expect(prepareLeg(leg, engine, { minOrderUsd: 10 })).toMatchObject({ ok: true, leverage: 1, isBuy: true });
        }
      }
    }
  });

  it('exactly $10 a leg at the ticket price is refused (a +0.2% move would drop a lot); sell plans pass the validator', async () => {
    const { validatePlan } = await import('../src/lib/markets/engine/plan');
    expect(buildCruisePlan({ coins: ['xyz:X'], amountUsd: 10, specs: { 'xyz:X': { price: 100, szDecimals: 2 } } })).toMatchObject({ ok: false, minAmountUsd: 11 });
    expect(validatePlan(buildCruiseSellPlan({ coin: 'xyz:GOLD', size: 0.025 })!)).toEqual([]);
  });
});
