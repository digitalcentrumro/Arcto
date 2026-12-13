import { describe, expect, it } from 'vitest';
import {
  buildDebutPlan, debutButtonLabel, isListedElsewhere, debutLeverage, debutMinAmount, fmtBig, impliedValue, labelsLoaded, selectDebutMarkets,
  settlementLine, stageSteps, type DebutInput,
} from '../src/lib/markets/modes/debut';

const m = (name: string, dex: string, category: DebutInput['category'], extra: Partial<DebutInput> = {}): DebutInput => ({
  name, dex, category, markPx: 100, prevDayPx: 95, change24h: 5.26, maxLeverage: 10, volume24hUsd: 1_000_000, openInterestUsd: 500_000, funding: 0.00001, ...extra,
});

// A snapshot shaped like Hyperliquid on 5 Dec 2026 (prices mocked).
const LIVE: DebutInput[] = [
  m('BTC', '', 'crypto', { volume24hUsd: 9e9 }),
  m('xyz:NVDA', 'xyz', 'stocks'),
  m('xyz:SPCX', 'xyz', 'stocks', { volume24hUsd: 7e7 }),
  m('xyz:ANT', 'xyz', 'stocks', { markPx: 125.72, volume24hUsd: 7.7e8 }),
  m('xyz:GOLD', 'xyz', 'metals'),
  m('io:OAI', 'io', 'pre-ipo', { markPx: 1227, volume24hUsd: 4e6, maxLeverage: 6 }),
  m('io:ANTH', 'io', 'pre-ipo', { markPx: 2216, volume24hUsd: 3e7, maxLeverage: 15 }),
];

describe('Debut market selection', () => {
  it('companies: HIP-3 markets labelled pre-IPO, minus companies that listed elsewhere', () => {
    const { companies, tokens } = selectDebutMarkets(LIVE);
    // io:ANTH is still tagged pre-IPO, but Anthropic listed on Nasdaq on 19 Nov 2026; SpaceX (SPCX) on 12 Jun 2026.
    expect(companies.map((c) => c.coin)).toEqual(['io:OAI']);
    expect(companies.map((c) => c.name)).toEqual(['OpenAI']);
    expect(companies.every((c) => c.kind === 'company')).toBe(true);
    expect(isListedElsewhere('io:ANTH') && isListedElsewhere('xyz:SPCX') && isListedElsewhere('xyz:ANT')).toBe(true);
    expect(isListedElsewhere('io:OAI')).toBe(false);
    // No hyperps verified live: the Tokens tab is empty (its empty state).
    expect(tokens).toEqual([]);
  });

  it('falls back to the plan list only when no labels loaded', () => {
    const unlabelled = LIVE.map((x) => ({ ...x, category: x.dex ? 'stocks' as const : 'crypto' as const }));
    expect(labelsLoaded(LIVE)).toBe(true);
    expect(labelsLoaded(unlabelled)).toBe(false);
    expect(selectDebutMarkets(unlabelled).companies.map((c) => c.coin)).toEqual(['io:OAI']);
  });

  it('tokens are main-dex hyperps (by list or label); unpriced markets are left out', () => {
    const markets = [...LIVE, m('NEWT', '', undefined, { volume24hUsd: 5 }), m('ZERO', '', 'pre-ipo', { markPx: 0 }), m('PRE', '', 'pre-ipo')];
    const { tokens } = selectDebutMarkets(markets, { hyperps: new Set(['NEWT']) });
    expect(tokens.map((t) => t.coin)).toEqual(['PRE', 'NEWT']);
    expect(tokens.every((t) => t.kind === 'token')).toBe(true);
    expect(tokens[1].name).toBe('NEWT');
  });

  it('an unknown previous-day price marks the change unknown', () => {
    const { companies } = selectDebutMarkets([m('io:OAI', 'io', 'pre-ipo', { prevDayPx: 0, change24h: 0 })]);
    expect(companies[0].changeKnown).toBe(false);
  });
});

describe('Debut texts', () => {
  it('each market type has a one-line settlement rule', () => {
    expect(settlementLine('company', 'Entropy')).toBe('Entropy sets the price and can close it at its last price.');
    expect(settlementLine('company')).toBe('Its operator sets the price and can close it at its last price.');
    expect(settlementLine('company', 'Entropy')).not.toMatch(/until it lists/);
    expect(settlementLine('token')).toBe('Price from an 8-hour average until it lists, then a normal market.');
    for (const line of [settlementLine('company', 'trade.xyz'), settlementLine('token')]) expect(line).not.toMatch(/\n/);
  });

  it('stage steps never claim more than "trading here"', () => {
    expect(stageSteps('company')).toEqual({ steps: ['Private', 'Trading here', 'Listed'], current: 1 });
    expect(stageSteps('token').current).toBe(1);
  });

  it('implied value only where units are defined and verified', () => {
    expect(impliedValue({ coin: 'io:OAI', price: 1227 })).toBeNull();
    expect(impliedValue({ coin: 'xyz:NVDA', price: 133 })).toBeNull();
    const units = { 'io:OAI': { usdPerPoint: 1e9, verified: true } };
    expect(impliedValue({ coin: 'io:OAI', price: 1227 }, units)).toEqual({ usd: 1.227e12, label: '$1.2T' });
    expect(fmtBig(410e9)).toBe('$410B');
    expect(fmtBig(8.5e8)).toBe('$850M');
  });
});

describe('Debut plan', () => {
  const oai = { coin: 'io:OAI', maxLeverage: 6 };

  it('one isolated leg at the pace, tagged with the mode', () => {
    const result = buildDebutPlan({ market: oai, side: 'up', amountUsd: 50, pace: 'easy' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan).toEqual({ mode: 'debut', legs: [{ coin: 'io:OAI', side: 'up', marginUsd: 50, leverage: 2, order: { type: 'market' } }] });
    expect(result.ticket).toMatchObject({ notionalUsd: 100, maxLossUsd: 50, ifRightUsd: 10 });
  });

  it('Down is the short side; groupId is passed through', () => {
    const result = buildDebutPlan({ market: oai, side: 'down', amountUsd: 20, pace: 'steady', groupId: 'g1' });
    expect(result.ok && result.plan.groupId).toBe('g1');
    expect(result.ok && result.plan.legs[0]).toMatchObject({ side: 'down', leverage: 3, marginUsd: 20 });
  });

  it('pace is capped at 3× and at the market maximum', () => {
    expect(debutLeverage('steady', 50)).toBe(3);
    expect(debutLeverage('steady', 2)).toBe(2);
    expect(debutLeverage('easy', 0)).toBe(1);
  });

  it('refuses below the per-leg minimum and says the smallest amount', () => {
    // Above keeps 2% drift room too: $10 × 1.02 ÷ 2 = $5.10.
    expect(buildDebutPlan({ market: oai, side: 'up', amountUsd: 4, pace: 'easy' })).toEqual({ ok: false, reason: 'below-minimum', minAmountUsd: 5.1 });
    expect(debutMinAmount(3, 10)).toBe(3.34);
    expect(buildDebutPlan({ market: oai, side: 'up', amountUsd: 0, pace: 'calm' })).toEqual({ ok: false, reason: 'no-amount' });
    expect(buildDebutPlan({ market: null, side: 'up', amountUsd: 10, pace: 'calm' })).toEqual({ ok: false, reason: 'no-market' });
  });

  it('shares: a close is sized to Debut’s own share and names its group', async () => {
    const { buildDebutClosePlan } = await import('../src/lib/markets/modes/debut');
    expect(buildDebutClosePlan({ coin: 'io:OAI', size: -0.4, groupId: 'aabbccddeeff00' })).toEqual({
      mode: 'debut', groupId: 'aabbccddeeff00', legs: [{ coin: 'io:OAI', side: 'up', size: 0.4, reduceOnly: true, order: { type: 'market' } }],
    });
    expect(buildDebutClosePlan({ coin: 'io:OAI', size: 0.4 })).toEqual({ mode: 'debut', legs: [{ coin: 'io:OAI', side: 'down', size: 0.4, reduceOnly: true, order: { type: 'market' } }] });
  });

  it('button label', () => {
    expect(debutButtonLabel('OpenAI', 'up', 50)).toBe('Up on OpenAI · $50');
    expect(debutButtonLabel('OpenAI', 'down', 12.5)).toBe('Down on OpenAI · $12.50');
  });
});

describe('Debut minimum after size rounding', () => {
  it('io:OAI $10 at Calm rounds to 0.008 × 1,227 = $9.82: below the minimum, from $11.27 (9 lots at +2%)', async () => {
    const { roundedNotional, minMarginForLeg } = await import('../src/lib/markets/modes/debut');
    const oai = { coin: 'io:OAI', maxLeverage: 6, price: 1227, szDecimals: 3 };
    expect(roundedNotional(10, 1, oai)).toBeCloseTo(9.816, 9);
    // Floor $10.20 (drift): 0.009 lot at 1,227 × 1.02 = 1,251.54 → $11.264 → $11.27.
    expect(buildDebutPlan({ market: oai, side: 'up', amountUsd: 10, pace: 'calm' })).toEqual({ ok: false, reason: 'below-minimum', minAmountUsd: 11.27 });
    expect(minMarginForLeg(10, 1, oai)).toBe(11.27);
    expect(buildDebutPlan({ market: oai, side: 'up', amountUsd: 11.27, pace: 'calm' }).ok).toBe(true);
    expect(buildDebutPlan({ market: oai, side: 'up', amountUsd: 11.26, pace: 'calm' }).ok).toBe(false);
    // At 2×: 11.264 ÷ 2 → $5.64.
    expect(minMarginForLeg(10, 2, oai)).toBe(5.64);
    expect(buildDebutPlan({ market: oai, side: 'up', amountUsd: 5.63, pace: 'easy' })).toMatchObject({ ok: false, minAmountUsd: 5.64 });
  });

  it('without a size spec, margin × pace is the position value (Above needs the $10.20 drift floor)', async () => {
    const { roundedNotional } = await import('../src/lib/markets/modes/debut');
    expect(roundedNotional(10, 2)).toBe(20);
    expect(buildDebutPlan({ market: { coin: 'io:OAI', maxLeverage: 6 }, side: 'up', amountUsd: 10, pace: 'calm' })).toEqual({ ok: false, reason: 'below-minimum', minAmountUsd: 10.2 });
    expect(buildDebutPlan({ market: { coin: 'io:OAI', maxLeverage: 6 }, side: 'up', amountUsd: 10.2, pace: 'calm' }).ok).toBe(true);
  });
});

describe('Debut close', () => {
  it('reduce-only, the other way', async () => {
    const { buildDebutClosePlan } = await import('../src/lib/markets/modes/debut');
    expect(buildDebutClosePlan({ coin: 'io:OAI', size: 0.5 })).toEqual({ mode: 'debut', legs: [{ coin: 'io:OAI', side: 'down', size: 0.5, reduceOnly: true, order: { type: 'market' } }] });
    expect(buildDebutClosePlan({ coin: 'io:OAI', size: -0.5 })?.legs[0]).toMatchObject({ side: 'up', size: 0.5, reduceOnly: true });
    expect(buildDebutClosePlan({ coin: 'io:OAI', size: 0 })).toBeNull();
  });
});

describe('Region fails closed (Debut and Cruise pages)', () => {
  it('ready only after a yes; no, error or bad answer → blocked; still checking → loading', async () => {
    const { modeStatus } = await import('../src/components/markets/modes/debut/live');
    const markets = { data: [], error: false, reload: () => undefined };
    expect(modeStatus(markets, { data: { perpsAllowed: true }, error: false })).toEqual({ kind: 'ready' });
    expect(modeStatus(markets, { data: { perpsAllowed: false }, error: false })).toEqual({ kind: 'region-blocked' });
    expect(modeStatus(markets, { data: null, error: true })).toEqual({ kind: 'region-blocked' });
    expect(modeStatus(markets, { data: null, error: false })).toEqual({ kind: 'loading' });
    expect(modeStatus({ data: null, error: false, reload: () => undefined }, { data: { perpsAllowed: true }, error: false })).toEqual({ kind: 'loading' });
    expect(modeStatus({ data: null, error: true, reload: () => undefined }, { data: { perpsAllowed: true }, error: false })).toMatchObject({ kind: 'error' });
  });

  it('loadGeo: network error, HTTP error or a non-true answer → not allowed (mocked fetch)', async () => {
    const { loadGeo } = await import('../src/components/markets/modes/debut/live');
    const { vi } = await import('vitest');
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('network'); }));
    expect(await loadGeo()).toEqual({ perpsAllowed: false, failed: true });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })));
    expect(await loadGeo()).toEqual({ perpsAllowed: false, failed: true });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ perpsAllowed: 'yes' })));
    expect(await loadGeo()).toEqual({ perpsAllowed: false, failed: true });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ perpsAllowed: true })));
    expect(await loadGeo()).toEqual({ perpsAllowed: true });
    vi.unstubAllGlobals();
  });
});

describe('Debut Below: minimum at the price after slippage, plus drift', () => {
  it('slippage matches the engine default', async () => {
    const { DEBUT_SLIPPAGE_BPS } = await import('../src/lib/markets/modes/debut');
    const { DEFAULT_SLIPPAGE_BPS } = await import('../src/lib/markets/engine/plan');
    expect(DEBUT_SLIPPAGE_BPS).toBe(DEFAULT_SLIPPAGE_BPS);
  });

  it('floor: Above = minimum × 1.02; Below = minimum × 1.02 ÷ 0.99', async () => {
    const { legFloorUsd } = await import('../src/lib/markets/modes/debut');
    expect(legFloorUsd(10, 'up')).toBeCloseTo(10.2, 9);
    expect(legFloorUsd(10, 'down')).toBeCloseTo(10.2 / 0.99, 9);
  });

  it('without a size spec: Above from $10.20, Below from $10.31', async () => {
    const { minMarginForLeg } = await import('../src/lib/markets/modes/debut');
    const bare = { coin: 'io:OAI', maxLeverage: 6 };
    expect(buildDebutPlan({ market: bare, side: 'up', amountUsd: 10.2, pace: 'calm' }).ok).toBe(true);
    expect(minMarginForLeg(10, 1, null, 'up')).toBe(10.2);
    expect(buildDebutPlan({ market: bare, side: 'down', amountUsd: 10, pace: 'calm' })).toEqual({ ok: false, reason: 'below-minimum', minAmountUsd: 10.31 });
    expect(minMarginForLeg(10, 1, null, 'down')).toBe(10.31);
    expect(buildDebutPlan({ market: bare, side: 'down', amountUsd: 10.31, pace: 'calm' }).ok).toBe(true);
    expect(minMarginForLeg(10, 2, null, 'down')).toBe(5.16);
  });

  it('with lots ($1 a lot): Above from $11 (11 lots for the $10.20 floor); Below needs 11 lots even at +2% → $11.22', async () => {
    const { minMarginForLeg } = await import('../src/lib/markets/modes/debut');
    const lot = { coin: 'xyz:X', maxLeverage: 3, price: 100, szDecimals: 2 };
    expect(minMarginForLeg(10, 1, lot, 'up')).toBe(11);
    expect(minMarginForLeg(10, 1, lot, 'down')).toBe(11.22);
    expect(buildDebutPlan({ market: lot, side: 'down', amountUsd: 11, pace: 'calm' })).toEqual({ ok: false, reason: 'below-minimum', minAmountUsd: 11.22 });
    expect(buildDebutPlan({ market: lot, side: 'up', amountUsd: 11, pace: 'calm' }).ok).toBe(true);
  });

  it('every Below amount the ticket accepts passes the engine check, even after a 2% move either way', async () => {
    const { prepareLeg } = await import('../src/lib/markets/engine/plan');
    const markets = [
      { price: 1227, szDecimals: 3 }, { price: 100, szDecimals: 2 }, { price: 0.5123, szDecimals: 0 }, { price: 43.21, szDecimals: 1 },
    ];
    for (const spec of markets) {
      for (const pace of ['calm', 'easy', 'steady'] as const) {
        const market = { coin: 'xyz:T', maxLeverage: 3, ...spec };
        const refused = buildDebutPlan({ market, side: 'down', amountUsd: 1, pace });
        const min = refused.ok ? 1 : refused.minAmountUsd!;
        const built = buildDebutPlan({ market, side: 'down', amountUsd: min, pace });
        expect(built.ok).toBe(true);
        if (!built.ok) continue;
        for (const drift of [0.98, 1, 1.02]) {
          const engine = { coin: 'xyz:T', asset: 1, dex: 'xyz', szDecimals: spec.szDecimals, maxLeverage: 3, markPx: spec.price * drift };
          expect(prepareLeg(built.plan.legs[0], engine, { minOrderUsd: 10 })).toMatchObject({ ok: true });
        }
      }
    }
  });
});

describe('Debut Above: drift room (review fix)', () => {
  it('the smallest Above amount still clears after the price moves +0.2% (and ±2%)', async () => {
    const { prepareLeg } = await import('../src/lib/markets/engine/plan');
    const markets = [
      { price: 1227, szDecimals: 3 }, { price: 100, szDecimals: 2 }, { price: 0.5123, szDecimals: 0 }, { price: 43.21, szDecimals: 1 }, { price: 99.95, szDecimals: 2 },
    ];
    for (const spec of markets) {
      for (const pace of ['calm', 'easy', 'steady'] as const) {
        const market = { coin: 'xyz:T', maxLeverage: 3, ...spec };
        const refused = buildDebutPlan({ market, side: 'up', amountUsd: 1, pace });
        const min = refused.ok ? 1 : refused.minAmountUsd!;
        const built = buildDebutPlan({ market, side: 'up', amountUsd: min, pace });
        expect(built.ok).toBe(true);
        if (!built.ok) continue;
        for (const drift of [0.98, 0.998, 1, 1.002, 1.02]) {
          const engine = { coin: 'xyz:T', asset: 1, dex: 'xyz', szDecimals: spec.szDecimals, maxLeverage: 3, markPx: spec.price * drift };
          expect(prepareLeg(built.plan.legs[0], engine, { minOrderUsd: 10 })).toMatchObject({ ok: true });
        }
      }
    }
  });

  it('an amount that is exactly $10 at the ticket price is refused: +0.2% would drop a lot', async () => {
    const { prepareLeg } = await import('../src/lib/markets/engine/plan');
    // $1 a lot at 100: $10 = 10 lots; at 100.2 the engine sizes 9 lots ($9.02) and refuses. The ticket asks for more.
    const market = { coin: 'xyz:X', maxLeverage: 3, price: 100, szDecimals: 2 };
    const exact = { coin: 'xyz:X', side: 'up' as const, marginUsd: 10, leverage: 1, order: { type: 'market' as const } };
    expect(prepareLeg(exact, { coin: 'xyz:X', asset: 1, dex: 'xyz', szDecimals: 2, maxLeverage: 3, markPx: 100.2 }, { minOrderUsd: 10 })).toMatchObject({ ok: false, reason: 'below-minimum' });
    expect(buildDebutPlan({ market, side: 'up', amountUsd: 10, pace: 'calm' })).toMatchObject({ ok: false, minAmountUsd: 11 });
  });
});

describe('Debut pace locked to an open call', () => {
  it('lockedLeverage overrides the pace; above the market max it is kept (never sent lower, the engine caps)', () => {
    const market = { coin: 'io:OAI', maxLeverage: 6 };
    const built = buildDebutPlan({ market, side: 'up', amountUsd: 20, pace: 'calm', lockedLeverage: 3 });
    expect(built).toMatchObject({ ok: true, ticket: { leverage: 3, notionalUsd: 60 } });
    expect(built.ok && built.plan.legs[0].leverage).toBe(3);
    const lower = buildDebutPlan({ market: { coin: 'io:OAI', maxLeverage: 2 }, side: 'up', amountUsd: 20, pace: 'calm', lockedLeverage: 3 });
    expect(lower).toMatchObject({ ok: true, ticket: { leverage: 3 } });
    expect(lower.ok && lower.plan.legs[0].leverage).toBe(3);
  });
});

describe('Debut result line', () => {
  const base = { mode: 'debut' as const, network: 'mainnet' as const };
  it('wrong-side → the engine’s own line; other errors as short lines, never raw Hyperliquid text', async () => {
    const { resultLine } = await import('../src/components/markets/modes/debut/result-line');
    const { wrongSideMessage } = await import('../src/lib/markets/engine/ownership');
    const wrong = { ...base, legs: [{ status: 'error' as const, coin: 'io:OAI', message: wrongSideMessage('io:OAI', 'down') }] };
    expect(resultLine(wrong, 'Call open')).toEqual({ tone: 'down', text: 'You’re Down on OAI. Pick Down, or close it first' });
    const other = { ...base, legs: [{ status: 'error' as const, coin: 'io:OAI', message: 'Insufficient margin to place order. asset=110000' }] };
    expect(resultLine(other, 'Call open')).toEqual({ tone: 'down', text: 'Not enough money' });
    // A reservation the server refused: no "in use in Packs" any more (shares).
    const refused = { ...base, legs: [{ status: 'skipped' as const, coin: 'io:OAI', reason: 'in-use' as const, ownerMode: 'packs' as const }] };
    expect(resultLine(refused, 'Call open')).toEqual({ tone: 'down', text: 'OAI couldn’t be reserved. Try again' });
    expect(resultLine({ ...base, legs: [{ status: 'error' as const, coin: 'io:OAI', message: '' }] }, 'Call open')).toEqual({ tone: 'down', text: 'Didn’t go through' });
    // Several legs (Cruise): the ticker leads.
    const two = { ...base, legs: [{ status: 'filled' as const, coin: 'xyz:NVDA', cloid: '0x1' }, { status: 'error' as const, coin: 'xyz:GOLD', message: 'Order could not immediately match against any resting orders. asset=110003' }] };
    expect(resultLine(two, 'Bought')).toEqual({ tone: 'none', text: 'Bought · 1 of 2 · GOLD · No match near this price. Nothing traded' });
  });

  it('an engine warning shows as the one line, down tone (security review)', async () => {
    const { resultLine } = await import('../src/components/markets/modes/debut/result-line');
    const filled = { status: 'filled' as const, coin: 'io:OAI', cloid: '0x1', leg: 0 };
    expect(resultLine({ ...base, legs: [filled], warnings: ['Open AI unprotected: stop not set', 'Other'] }, 'Call open')).toEqual({ tone: 'down', text: 'Open AI unprotected: stop not set' });
    expect(resultLine({ ...base, legs: [filled], warnings: [] }, 'Call open')).toEqual({ tone: 'up', text: 'Call open' });
    const closed = { ...base, legs: [{ ...filled, size: 1 }], warnings: ['Open AI unprotected: not fully closed.'] };
    expect(resultLine(closed, 'Closed')).toEqual({ tone: 'down', text: 'Open AI unprotected: not fully closed' });
  });
});

describe('Region check: no stale "allowed" after a failure', () => {
  it('allowed, then a failed check → blocked and marked failed (retried soon)', async () => {
    const { loadGeo, GEO_POLL, cached } = await import('../src/components/markets/modes/debut/live');
    const { vi } = await import('vitest');
    vi.useFakeTimers();
    try {
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ perpsAllowed: true })));
      expect(await loadGeo()).toEqual({ perpsAllowed: true });
      vi.setSystemTime(Date.now() + 11 * 60_000); // past the 10-minute cache
      vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('network'); }));
      const failed = await loadGeo();
      expect(failed).toEqual({ perpsAllowed: false, failed: true });
      expect(GEO_POLL.retryIf(failed)).toBe(true);
      expect(GEO_POLL.retryMs).toBe(30_000);
      expect(GEO_POLL.retryIf({ perpsAllowed: false })).toBe(false);
      // Other reads still serve their last good value when a refresh fails.
      expect(await cached('t:m2:stale', 1, async () => 'good')).toBe('good');
      vi.setSystemTime(Date.now() + 10);
      expect(await cached('t:m2:stale', 1, async () => { throw new Error('busy'); })).toBe('good');
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
