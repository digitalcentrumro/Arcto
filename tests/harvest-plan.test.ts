import { describe, expect, it } from 'vitest';
import { prepareLeg, validatePlan } from '../src/lib/markets/engine/plan';
import { makeCloid } from '../src/lib/markets/engine/tags';
import { resolveSpotLinks } from '../src/lib/markets/hedge/coins';
import {
  HARVEST_MIN_USD, ORPHAN_WINDOW_MS, SPOT_LOOKBACK_MS, harvestCloseShortPlan, harvestFillsSince, harvestGroupId, harvestLegs, harvestNeedUsd,
  harvestFundsOk, harvestShortPlan, harvestSpotHeld, harvestSplit, harvestWillUnify, receivedCoins, UNIFY_NOTE, type SpotFill,
} from '../src/lib/markets/hedge/harvest';

/** Harvest's pure parts: the split, Harvest's own spot coins from tagged fills, the legs and their drift, the plans. */

const USER = '0x00000000000000000000000000000000000000aa';
const OTHER = '0x00000000000000000000000000000000000000bb';
const SPOT = {
  tokens: [{ name: 'USDC', index: 0, szDecimals: 8, fullName: null }, { name: 'UETH', index: 221, szDecimals: 4, fullName: 'Unit Ethereum' }],
  universe: [{ name: '@151', index: 151, tokens: [221, 0] }],
};
const PERPS = { universe: [{ name: 'BTC', szDecimals: 5, maxLeverage: 40 }, { name: 'ETH', szDecimals: 4, maxLeverage: 25 }] };
const LINK = resolveSpotLinks(SPOT, PERPS, ['UETH'])[0];
const tag = (address: string, leg = 0) => makeCloid({ mode: 'harvest', groupId: harvestGroupId('ETH'), leg, address });
const fill = (side: 'B' | 'A', sz: number, cloid: string | null, extra: Partial<SpotFill> = {}): SpotFill => ({ coin: '@151', side, sz: String(sz), time: 1, cloid, ...extra });

describe('Amount', () => {
  it('splits in two halves (cents); the short gets the odd cent', () => {
    expect(harvestSplit(100)).toEqual({ spotUsd: 50, marginUsd: 50 });
    expect(harvestSplit(100.01)).toEqual({ spotUsd: 50, marginUsd: 50.01 });
    expect(harvestSplit(-5)).toEqual({ spotUsd: 0, marginUsd: 0 });
  });
  it('needs both halves plus fee room; minimum $25', () => {
    expect(harvestNeedUsd(100)).toBeCloseTo(101.2);
    expect(HARVEST_MIN_USD).toBe(25);
  });
});

describe('Harvest’s own spot coins', () => {
  it('tagged buys (net of the fee taken in the coin) minus tagged sells', () => {
    const fills = [fill('B', 1, tag(USER), { fee: '0.0007', feeToken: 'UETH' }), fill('A', 0.3, tag(USER, 1), { fee: '0.6', feeToken: 'USDC' })];
    expect(harvestSpotHeld(fills, LINK, USER, 5)).toBeCloseTo(0.6993, 10);
  });
  it('untagged fills, other modes, other accounts and other pairs never count', () => {
    const packs = makeCloid({ mode: 'packs', groupId: 'x', leg: 0, address: USER });
    const fills = [fill('B', 2, null), fill('B', 2, packs), fill('B', 2, tag(OTHER)), { ...fill('B', 2, tag(USER)), coin: '@107' }];
    expect(harvestSpotHeld(fills, LINK, USER, 10)).toBe(0);
  });
  it('never more than the balance, never below zero', () => {
    expect(harvestSpotHeld([fill('B', 1, tag(USER))], LINK, USER, 0.4)).toBe(0.4);
    expect(harvestSpotHeld([fill('A', 1, tag(USER))], LINK, USER, 3)).toBe(0);
  });
  it('fills are read from 10 min before the oldest Harvest short, and at least 7 days back', () => {
    const now = 10 * 86_400_000;
    expect(harvestFillsSince([], now)).toBe(now - ORPHAN_WINDOW_MS);
    const rows = [{ address: USER, coin: 'ETH', mode: 'harvest' as const, openedAt: 1_000_000 }, { address: USER, coin: 'BTC', mode: 'packs' as const, openedAt: 5 }];
    expect(harvestFillsSince(rows, now)).toBe(1_000_000 - SPOT_LOOKBACK_MS);
  });
  it('coins received: the balance increase, capped at what filled; unreadable balance → filled less fee room', () => {
    expect(receivedCoins(1, 0.5, 1.4993)).toBeCloseTo(0.9993);
    expect(receivedCoins(1, 0.5, 2)).toBe(1);
    expect(receivedCoins(1, null, 2)).toBeCloseTo(0.999);
    // A stale read (the purchase not in the balance yet) never sizes the short to nothing.
    expect(receivedCoins(1, 0.5, 0.5)).toBeCloseTo(0.999);
    expect(receivedCoins(1, 0.5, 0.2)).toBeCloseTo(0.999);
  });
  it('funds: both legs before the purchase (unified → spot USDC covers all; split → each side its part)', () => {
    expect(harvestFundsOk({ mode: 'unifiedAccount', spotFreeUsd: 101.2, perpFreeUsd: null, totalUsd: 100, spotSlippage: 0.01 })).toBe(true);
    expect(harvestFundsOk({ mode: 'portfolioMargin', spotFreeUsd: 101, perpFreeUsd: null, totalUsd: 100, spotSlippage: 0.01 })).toBe(false);
    expect(harvestFundsOk({ mode: 'default', spotFreeUsd: 50.5, perpFreeUsd: 50.7, totalUsd: 100, spotSlippage: 0.01 })).toBe(true);
    expect(harvestFundsOk({ mode: 'default', spotFreeUsd: 50.4, perpFreeUsd: 500, totalUsd: 100, spotSlippage: 0.01 })).toBe(false);
    expect(harvestFundsOk({ mode: 'default', spotFreeUsd: 500, perpFreeUsd: 50, totalUsd: 100, spotSlippage: 0.01 })).toBe(false);
    expect(harvestFundsOk({ mode: 'default', spotFreeUsd: 500, perpFreeUsd: null, totalUsd: 100, spotSlippage: 0.01 })).toBe(false);
    expect(harvestFundsOk({ mode: 'unifiedAccount', spotFreeUsd: Number.NaN, perpFreeUsd: null, totalUsd: 100, spotSlippage: 0.01 })).toBe(false);
  });
});

describe('Legs', () => {
  const rows = [{ address: USER, coin: 'ETH', mode: 'harvest' as const, openedAt: 77 }];
  it('spot vs Harvest’s short, drift and the fix', () => {
    const [leg] = harvestLegs({ links: [LINK], spotHeld: new Map([['UETH', 1]]), positions: [{ coin: 'ETH', size: -0.9, entryPx: 3000, liquidationPx: 5800 }], rows, prices: new Map([['ETH', 3000]]), minOrderUsd: 10 });
    expect(leg).toMatchObject({ perp: 'ETH', token: 'UETH', spot: 1, short: 0.9, spotUsd: 3000, shortUsd: 2700, openedAt: 77, liquidationPx: 5800, fix: { kind: 'add', size: 0.1 } });
    expect(leg.drift).toBeCloseTo(0.1);
  });
  it('a short that is not Harvest’s (no row) is not a leg; a spot leg without a short still shows (open the short)', () => {
    const legs = harvestLegs({ links: [LINK], spotHeld: new Map([['UETH', 0.5]]), positions: [{ coin: 'ETH', size: -0.5, entryPx: 3000 }], rows: [], prices: new Map([['ETH', 3000]]), minOrderUsd: 10 });
    expect(legs[0]).toMatchObject({ spot: 0.5, short: 0, fix: { kind: 'add', size: 0.5 } });
  });
  it('shares: Harvest’s short is its own share when another product holds the coin Down too', () => {
    const shared = [
      { address: USER, coin: 'ETH', mode: 'harvest' as const, openedAt: 77, size: -0.4, entryPx: 3000 },
      { address: USER, coin: 'ETH', mode: 'shield' as const, openedAt: 70, size: -0.6, entryPx: 2950 },
    ];
    const [leg] = harvestLegs({ links: [LINK], spotHeld: new Map([['UETH', 0.4]]), positions: [{ coin: 'ETH', size: -1, entryPx: 2970, liquidationPx: 5800 }], rows: shared, prices: new Map([['ETH', 3000]]), minOrderUsd: 10 });
    expect(leg).toMatchObject({ short: 0.4, spot: 0.4, entryPx: 3000, openedAt: 77, fix: { kind: 'none' } });
  });
  it('nothing held, nothing shown', () => {
    expect(harvestLegs({ links: [LINK], spotHeld: new Map(), positions: [], rows, prices: new Map(), minOrderUsd: 10 })).toEqual([]);
  });
});

describe('Plans (F3 engine)', () => {
  it('the short: one 1× isolated market leg, sized to the coins (rounded down), valid for the engine', () => {
    const plan = harvestShortPlan('ETH', 0.019986, 4)!;
    expect(plan).toEqual({ mode: 'harvest', groupId: harvestGroupId('ETH'), legs: [{ coin: 'ETH', side: 'down', size: 0.0199, leverage: 1, order: { type: 'market' } }] });
    expect(validatePlan(plan)).toEqual([]);
    const prepared = prepareLeg(plan.legs[0], { coin: 'ETH', asset: 1, dex: '', szDecimals: 4, maxLeverage: 25, markPx: 3000 }, { minOrderUsd: 10 });
    expect(prepared).toMatchObject({ ok: true, isBuy: false, size: 0.0199, leverage: 1, opening: true, wire: { r: false, t: { limit: { tif: 'Ioc' } } } });
    expect(harvestShortPlan('ETH', 0.00001, 4)).toBeNull();
  });
  it('stop: the whole short, reduce-only', () => {
    const plan = harvestCloseShortPlan('ETH', 0.5)!;
    expect(validatePlan(plan)).toEqual([]);
    expect(plan.legs[0]).toMatchObject({ coin: 'ETH', side: 'up', size: 0.5, reduceOnly: true });
    expect(harvestCloseShortPlan('ETH', 0)).toBeNull();
  });
});

describe('Harvest: the one-time unified-account line', () => {
  it('shown only when starting would switch the account to one balance', () => {
    expect(harvestWillUnify('default', false)).toBe(true);
    expect(harvestWillUnify('disabled', null)).toBe(true);
    expect(harvestWillUnify('unifiedAccount', false)).toBe(false);
    expect(harvestWillUnify('portfolioMargin', false)).toBe(false);
    // Dex abstraction on: ensureDexAbstraction stops there, nothing is switched.
    expect(harvestWillUnify('default', true)).toBe(false);
    // Unreadable mode: say it (never switch unannounced).
    expect(harvestWillUnify(null, true)).toBe(true);
  });
  it('one short plain line (≤ 12 words)', () => {
    expect(UNIFY_NOTE).toBe('Uses one balance for spot and trades.');
    expect(UNIFY_NOTE.split(/\s+/).length).toBeLessThanOrEqual(12);
  });
});
