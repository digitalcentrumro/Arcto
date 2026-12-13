import { describe, expect, it, vi } from 'vitest';
import { BRAND } from '../src/lib/brand';
import {
  BUILDER_APPROVAL_TENTHS, builderTenths, effectiveTier, feeLine, freeAdjustedTenths, freePerpsLimitUsd, invitePerkDaysLeft, invitePerkEnd, nextTier,
  PERPS_TIERS, tierForVolume, tierProgress,
} from '../src/lib/fee-rules';

vi.mock('../src/server/db', () => ({ database: () => null }));
const DAY = 86_400_000;
const T0 = Date.parse('2026-12-10T00:00:00Z');

describe('perps fee tiers (Arcto model, 4 Dec 2026)', () => {
  it('tier by 30-day volume: Standard < $5M ≤ Pro < $25M ≤ Elite', () => {
    expect(tierForVolume(0)).toBe('standard');
    expect(tierForVolume(4_999_999)).toBe('standard');
    expect(tierForVolume(5_000_000)).toBe('pro');
    expect(tierForVolume(24_999_999)).toBe('pro');
    expect(tierForVolume(25_000_000)).toBe('elite');
    expect(tierForVolume(Number.NaN)).toBe('standard');
    expect(nextTier('elite')).toBeNull();
  });

  it('rates in tenths of a bp: normal / post-only per tier, HIP-3, growth, Spot sells, TWAP', () => {
    expect(PERPS_TIERS.map((t) => [t.id, t.tenths, t.aloTenths])).toEqual([['standard', 15, 12], ['pro', 12, 10], ['elite', 10, 7]]);
    expect(builderTenths()).toBe(15);
    expect(builderTenths({ tier: 'pro', postOnly: true })).toBe(10);
    expect(builderTenths({ tier: 'elite', postOnly: true })).toBe(7);
    expect(builderTenths({ tier: 'elite', kind: 'hip3' })).toBe(15);
    expect(builderTenths({ kind: 'hip3', growthMode: true })).toBe(5);
    expect(builderTenths({ kind: 'spot' })).toBe(50);
    expect(builderTenths({ kind: 'spot', isBuy: true })).toBe(0);
    expect(builderTenths({ kind: 'twap' })).toBe(0);
    // The one approval covers every rate.
    for (const kind of ['perp', 'hip3', 'spot'] as const) expect(builderTenths({ kind })).toBeLessThanOrEqual(BUILDER_APPROVAL_TENTHS);
  });

  it('progress to the next tier', () => {
    expect(tierProgress(1_800_000)).toMatchObject({ next: 'pro', needUsd: 5_000_000, leftUsd: 3_200_000 });
    expect(tierProgress(1_800_000)!.progress).toBeCloseTo(0.36, 6);
    expect(tierProgress(30_000_000)).toBeNull();
  });

  it('the fee line on the order ticket', () => {
    expect(feeLine()).toBe(`Fee: HL 0.045% + ${BRAND.name} 0.015% (Standard)`);
    expect(feeLine({ tier: 'pro', postOnly: true })).toBe(`Fee: HL 0.015% + ${BRAND.name} 0.01% (Pro)`);
    expect(feeLine({ tier: 'elite', kind: 'hip3', growthMode: true, hlRate: 0.0001 })).toBe(`Fee: HL 0.01% + ${BRAND.name} 0.005%`);
    expect(feeLine({ notionalUsd: 2_000, freeLeftUsd: 10_000 })).toBe(`Fee: HL 0.045% + ${BRAND.name} free (Standard)`);
    expect(feeLine({ kind: 'spot', isBuy: true })).toBe(`Fee: HL 0.07% + ${BRAND.name} 0%`);
  });
});

describe('free start', () => {
  it('$10K for everyone, $25K when invited', () => {
    expect(freePerpsLimitUsd(false)).toBe(10_000);
    expect(freePerpsLimitUsd(true)).toBe(25_000);
  });

  it('an order inside the free volume pays nothing; a bigger one only on the part above (tenths rounded down)', () => {
    expect(freeAdjustedTenths(15, 5_000, 10_000)).toBe(0);
    expect(freeAdjustedTenths(15, 10_000, 10_000)).toBe(0);
    expect(freeAdjustedTenths(15, 20_000, 10_000)).toBe(7); // 7.5 → 7
    expect(freeAdjustedTenths(15, 20_000, 0)).toBe(15);
    expect(freeAdjustedTenths(0, 20_000, 1_000)).toBe(0);
  });
});

describe('invite perk days', () => {
  it('each qualifying friend adds 30 days, banked up to 90', () => {
    expect(invitePerkEnd([])).toBeNull();
    expect(invitePerkEnd([T0])).toBe(T0 + 30 * DAY);
    expect(invitePerkEnd([T0, T0, T0])).toBe(T0 + 90 * DAY);
    expect(invitePerkEnd([T0, T0, T0, T0])).toBe(T0 + 90 * DAY); // capped
    // 10 days after the first, a second friend: 20 left + 30 = 50 from then.
    expect(invitePerkEnd([T0 + 10 * DAY, T0])).toBe(T0 + 60 * DAY);
    // After the perk ran out, a new friend starts a fresh 30 days.
    expect(invitePerkEnd([T0, T0 + 45 * DAY])).toBe(T0 + 75 * DAY);
  });

  it('days left, and at most one tier up (Elite gets nothing extra)', () => {
    const end = invitePerkEnd([T0])!;
    expect(invitePerkDaysLeft(end, T0 + DAY / 2)).toBe(30);
    expect(invitePerkDaysLeft(end, T0 + 29.5 * DAY)).toBe(1);
    expect(invitePerkDaysLeft(end, T0 + 30 * DAY)).toBe(0);
    expect(invitePerkDaysLeft(null, T0)).toBe(0);
    expect(effectiveTier('standard', true)).toBe('pro');
    expect(effectiveTier('pro', true)).toBe('elite');
    expect(effectiveTier('elite', true)).toBe('elite');
    expect(effectiveTier('standard', false)).toBe('standard');
  });

  it('a friend qualifies at the end of the day their fee-paying volume passes $25K', async () => {
    const { qualifiedAt } = await import('../src/server/fee-tier');
    expect(qualifiedAt([])).toBeNull();
    expect(qualifiedAt([{ day: '2026-12-02', volumeUsd: 20_000 }, { day: '2026-12-01', volumeUsd: 4_999 }])).toBeNull();
    expect(qualifiedAt([{ day: '2026-12-01', volumeUsd: 10_000 }, { day: '2026-12-03', volumeUsd: 15_000 }])).toBe(Date.parse('2026-12-04T00:00:00Z'));
  });
});
