import { describe, expect, it } from 'vitest';
import { prepareLeg, validatePlan } from '../src/lib/markets/engine/plan';
import {
  SHIELD_FEE_ROOM, buildResizePlan, buildShieldPlan, buildUnshieldPlan, inferElsewhere, parseElsewhere, shieldCover, shieldDrifts, shieldHoldings,
  shieldMinUsd, shieldPositions, shieldResize, spotHoldings,
} from '../src/lib/markets/hedge/shield';

/** Shield's pure parts: holdings (Hyperliquid spot + elsewhere), the 1× short plan, resize and unshield. */

const TOKENS = [
  { name: 'USDC', index: 0, szDecimals: 8, fullName: null },
  { name: 'UETH', index: 221, szDecimals: 4, fullName: 'Unit Ethereum' },
  { name: 'UBTC', index: 197, szDecimals: 5, fullName: 'Unit Bitcoin' },
  { name: 'PURR', index: 1, szDecimals: 0, fullName: null },
  { name: 'UZEC', index: 419, szDecimals: 4, fullName: 'Unit Zcash' },
];
const LISTED = new Set(['BTC', 'ETH', 'SOL']);
const ETH = { coin: 'ETH', asset: 1, dex: '', szDecimals: 4, maxLeverage: 25, markPx: 3000 };

describe('Holdings', () => {
  it('Hyperliquid spot coins that have a listed perp (USDC, unmapped and unlisted ones left out)', () => {
    const balances = [
      { coin: 'USDC', token: 0, total: '500' }, { coin: 'UETH', token: 221, total: '0.52' }, { coin: 'PURR', token: 1, total: '1000' },
      { coin: 'UZEC', token: 419, total: '3' }, { coin: 'UBTC', token: 197, total: '0' }, { coin: 'UETH', token: 999, total: '9' },
    ];
    expect([...spotHoldings(balances, TOKENS, LISTED)]).toEqual([['ETH', { token: 'UETH', amount: 0.52 }]]);
    expect(spotHoldings(null, TOKENS, LISTED).size).toBe(0);
  });
  it('spot + held elsewhere per coin, priced, biggest first', () => {
    const rows = shieldHoldings(new Map([['ETH', { token: 'UETH', amount: 0.5 }]]), { ETH: 0.3, BTC: 0.01, SOL: 0 }, new Map([['ETH', 3000], ['BTC', 100_000]]));
    expect(rows).toEqual([
      { coin: 'ETH', token: 'UETH', onHyperliquid: 0.5, elsewhere: 0.3, total: 0.8, price: 3000, valueUsd: 2400 },
      { coin: 'BTC', token: null, onHyperliquid: 0, elsewhere: 0.01, total: 0.01, price: 100_000, valueUsd: 1000 },
    ]);
  });
  it('stored "elsewhere" notes are cleaned; a shield with no note infers it', () => {
    expect(parseElsewhere({ ETH: '0.3', BTC: -1, 'x y': 2, SOL: 'NaN', DOGE: 1e13 })).toEqual({ ETH: 0.3 });
    // 0 = the user said "none elsewhere" (kept, so an open protection doesn't fill it back in).
    expect(parseElsewhere({ ETH: 0, BTC: '0.2' })).toEqual({ ETH: 0, BTC: 0.2 });
    expect(parseElsewhere('[]')).toEqual({});
    expect(inferElsewhere(0.8, 0.5)).toBeCloseTo(0.3);
    expect(inferElsewhere(0.4, 0.5)).toBe(0);
  });
  it('Shield’s shorts: only rows of mode "shield", shorts only, kept value = size × entry', () => {
    const rows = [{ address: '0x', coin: 'ETH', mode: 'shield' as const, openedAt: 9 }, { address: '0x', coin: 'BTC', mode: 'packs' as const, openedAt: 1 }];
    const list = shieldPositions([{ coin: 'ETH', size: -0.8, entryPx: 3000, pnlUsd: -12, liquidationPx: 5880 }, { coin: 'BTC', size: -0.01, entryPx: 1e5, pnlUsd: 0 }], rows);
    expect(list).toEqual([{ coin: 'ETH', size: 0.8, entryPx: 3000, keptUsd: 2400, pnlUsd: -12, liquidationPx: 5880, openedAt: 9 }]);
  });
  it('shares: Shield’s short is its own share of a coin another product also holds Down; an Up trade is never Shield’s', () => {
    const rows = [
      { address: '0x', coin: 'ETH', mode: 'shield' as const, groupId: 'aaaaaaaaaaaaaa', openedAt: 9, size: -0.3, entryPx: 2900 },
      { address: '0x', coin: 'ETH', mode: 'calls' as const, groupId: 'bbbbbbbbbbbbbb', openedAt: 5, size: -0.5, entryPx: 3100 },
      { address: '0x', coin: 'BTC', mode: 'shield' as const, openedAt: 3 },
    ];
    // ETH trade −0.8 at 3,025 (weighted), mark 3,000; BTC is Up: not a shield.
    const list = shieldPositions([{ coin: 'ETH', size: -0.8, entryPx: 3025, pnlUsd: 20, liquidationPx: 5880 }, { coin: 'BTC', size: 0.01, entryPx: 1e5, pnlUsd: 0 }], rows);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ coin: 'ETH', size: 0.3, entryPx: 2900, keptUsd: 870, liquidationPx: 5880, openedAt: 9 });
    expect(list[0].pnlUsd).toBeCloseTo(-30); // (3,000 − 2,900) × −0.3
    // Unshield closes the share only (reduce-only, its own group).
    expect(buildUnshieldPlan({ coin: 'ETH', size: list[0].size }, 'aaaaaaaaaaaaaa')).toMatchObject({ mode: 'shield', groupId: 'aaaaaaaaaaaaaa', legs: [{ coin: 'ETH', side: 'up', size: 0.3, reduceOnly: true }] });
  });
});

describe('The 1× short', () => {
  it('sized to the holding (rounded down to the lot), 1× isolated, needs its value + fee room, ends ~96% up on ETH', () => {
    const built = buildShieldPlan({ coin: 'ETH', amount: 0.81234, price: 3000, perpSzDecimals: 4, maxLeverage: 25, minOrderUsd: 10, groupId: 'g' });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.plan).toEqual({ mode: 'shield', groupId: 'g', legs: [{ coin: 'ETH', side: 'down', size: 0.8123, leverage: 1, order: { type: 'market' } }] });
    expect(validatePlan(built.plan)).toEqual([]);
    expect(built.valueUsd).toBeCloseTo(2436.9);
    expect(built.needUsd).toBeCloseTo(2436.9 * (1 + SHIELD_FEE_ROOM));
    expect(Math.floor(built.rise! * 100)).toBe(96);
    expect(prepareLeg(built.plan.legs[0], ETH, { minOrderUsd: 10 })).toMatchObject({ ok: true, isBuy: false, size: 0.8123, leverage: 1, opening: true });
  });
  it('below the $10 minimum on the sale’s own price, or nothing to shield, is refused', () => {
    expect(shieldMinUsd(10)).toBe(10.11);
    expect(buildShieldPlan({ coin: 'ETH', amount: 0.0033, price: 3000, perpSzDecimals: 4, maxLeverage: 25, minOrderUsd: 10 })).toEqual({ ok: false, reason: 'below-minimum', minUsd: 10.11 });
    expect(buildShieldPlan({ coin: 'ETH', amount: 0.00001, price: 3000, perpSzDecimals: 4, maxLeverage: 25, minOrderUsd: 10 })).toEqual({ ok: false, reason: 'no-size' });
    expect(buildShieldPlan({ coin: 'ETH', amount: 1, price: 0, perpSzDecimals: 4, maxLeverage: 25, minOrderUsd: 10 })).toEqual({ ok: false, reason: 'no-price' });
  });
  it('what the engine would send at its own minimum check agrees with shieldMinUsd', () => {
    const size = 0.0034; // $10.20 at the mark, $10.10 at the sale's limit (mark − 1%)
    expect(prepareLeg({ coin: 'ETH', side: 'down', size, leverage: 1, order: { type: 'market' } }, ETH, { minOrderUsd: 10 })).toMatchObject({ ok: true });
    expect(prepareLeg({ coin: 'ETH', side: 'down', size: 0.0033, leverage: 1, order: { type: 'market' } }, ETH, { minOrderUsd: 10 })).toMatchObject({ ok: false, reason: 'below-minimum' });
  });
});

describe('Resize and unshield', () => {
  it('holding grew > 5%: add to the short (opening, 1×); shrank: reduce-only; within 5%: nothing', () => {
    const grow = shieldResize({ holding: 1, short: 0.8, price: 3000, perpSzDecimals: 4, minOrderUsd: 10 });
    expect(grow).toEqual({ kind: 'add', size: 0.2 });
    const add = buildResizePlan('shield', 'ETH', grow, 'g')!;
    expect(validatePlan(add)).toEqual([]);
    expect(add.legs[0]).toMatchObject({ side: 'down', size: 0.2, leverage: 1 });
    const shrink = shieldResize({ holding: 0.5, short: 0.8, price: 3000, perpSzDecimals: 4, minOrderUsd: 10 });
    const cut = buildResizePlan('shield', 'ETH', shrink)!;
    expect(validatePlan(cut)).toEqual([]);
    expect(cut.legs[0]).toMatchObject({ side: 'up', size: 0.3, reduceOnly: true });
    expect(buildResizePlan('shield', 'ETH', shieldResize({ holding: 0.82, short: 0.8, price: 3000, perpSzDecimals: 4, minOrderUsd: 10 }))).toBeNull();
    expect(shieldDrifts(1, 0.9)).toBe(true);
    expect(shieldCover(1, 0.5)).toBe(0.5);
    expect(shieldCover(0, 0.5)).toBeNull();
  });
  it('holding gone: the whole short is closed (no minimum)', () => {
    expect(shieldResize({ holding: 0, short: 0.002, price: 3000, perpSzDecimals: 4, minOrderUsd: 10 })).toEqual({ kind: 'reduce', size: 0.002 });
  });
  it('unshield closes the whole short, reduce-only, mode "shield"', () => {
    const plan = buildUnshieldPlan({ coin: 'ETH', size: 0.8 })!;
    expect(validatePlan(plan)).toEqual([]);
    expect(plan).toMatchObject({ mode: 'shield', legs: [{ coin: 'ETH', side: 'up', size: 0.8, reduceOnly: true }] });
    expect(buildUnshieldPlan({ coin: 'ETH', size: 0 })).toBeNull();
  });
});

describe('Shield page: fee room', () => {
  it('a resize that adds uses SHIELD_FEE_ROOM, never a hardcoded figure', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('../src/components/markets/modes/shield/index.tsx', import.meta.url), 'utf8');
    expect(source).toContain('(1 + SHIELD_FEE_ROOM)');
    expect(source).not.toMatch(/\*\s*1\.00\d/);
  });
});
