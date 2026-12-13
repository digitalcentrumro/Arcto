import { describe, expect, it } from 'vitest';
import {
  BUCKETS, BUCKET_CATEGORIES, bucketFees, bucketMinStake, bucketToday, coinsHeldAgainst, groupPositions, legMinStake, legTargets, liveLegs, planBucket, pruneRecords, stepSize,
  type BucketRecord, type LegMarket,
} from '../src/lib/perps-app/buckets';
import { coinsAgainst } from '../src/lib/markets/engine/ownership';
import { readFileSync } from 'node:fs';
import { feesFor } from '../src/lib/perps-app/sizing';

const m = (name: string, markPx: number, maxLeverage: number, szDecimals = 2, change24h = 0): LegMarket => ({ name, markPx, maxLeverage, szDecimals, change24h });
const ZEC = m('ZEC', 400, 10, 3, 4);
const XMR = m('XMR', 300, 5, 3, -1);
const DASH = m('DASH', 50, 5, 2, 3);
const markets = new Map([ZEC, XMR, DASH].map((x) => [x.name, x]));

describe('buckets · list', () => {
  it('has unique ids, 3 to 7 coins each, no coin twice in a bucket', () => {
    expect(new Set(BUCKETS.map((b) => b.id)).size).toBe(BUCKETS.length);
    for (const bucket of BUCKETS) {
      expect(bucket.coins.length, bucket.id).toBeGreaterThanOrEqual(3);
      expect(bucket.coins.length, bucket.id).toBeLessThanOrEqual(7);
      expect(new Set(bucket.coins).size, bucket.id).toBe(bucket.coins.length);
      expect(bucket.name.trim() && bucket.line.trim(), bucket.id).toBeTruthy();
    }
  });
  it('gives every bucket a known category, and every category a bucket', () => {
    const known = new Set(BUCKET_CATEGORIES.map(([id]) => id));
    for (const bucket of BUCKETS) expect(known.has(bucket.category), bucket.id).toBe(true);
    for (const [id] of BUCKET_CATEGORIES) expect(BUCKETS.some((b) => b.category === id), id).toBe(true);
  });
  it('names coins the way Hyperliquid does: main dex tickers, or xyz:/io: for the HIP-3 dexes the app shows', () => {
    for (const coin of BUCKETS.flatMap((b) => b.coins)) expect(coin).toMatch(/^(?:(?:xyz|io):[A-Z0-9]+|k?[A-Z0-9]+)$/);
    // Crypto buckets are main-dex coins only; the rest are HIP-3 markets.
    for (const bucket of BUCKETS) {
      const hip3 = bucket.coins.filter((coin) => coin.includes(':')).length;
      expect(hip3, bucket.id).toBe(bucket.category === 'crypto' ? 0 : bucket.coins.length);
    }
  });
  it('keeps every bucket’s Steady minimum under $40, even if every coin allowed only 3×', () => {
    // Worst case per coin at Steady on a market that allows 3× (the lowest Hyperliquid gives): ($10 + $1) ÷ 3.
    for (const bucket of BUCKETS) {
      const legs = bucket.coins.map((coin) => m(coin, 1, 3, 2));
      expect(bucketMinStake(legs, 'steady'), bucket.id).toBeLessThan(40);
    }
  });
  it('FX: the Weak dollar bucket only holds markets that rise when the dollar falls', () => {
    const fx = BUCKETS.filter((b) => b.category === 'forex').flatMap((b) => b.coins);
    expect(fx).not.toContain('xyz:JPY'); // yen per dollar: up = stronger dollar
    expect(fx).toContain('xyz:EUR');
  });
  it('drops unlisted coins and coins already open', () => {
    const privacy = BUCKETS.find((b) => b.id === 'privacy')!;
    const { legs, missing, skipped } = liveLegs(privacy, new Map([['ZEC', ZEC], ['XMR', XMR]]), ['XMR']);
    expect(legs.map((l) => l.name)).toEqual(['ZEC']);
    expect(skipped).toEqual(['XMR']);
    expect(missing).toEqual(['DASH']);
  });
  it('leaves out a coin held the other way whatever product opened it (the Space’s whole trade, not this product’s shares)', () => {
    const privacy = BUCKETS.find((b) => b.id === 'privacy')!;
    // XMR Down from Trade (no basket share at all), ZEC Up (same way: joins), DASH flat.
    const account = [{ coin: 'XMR', size: -2 }, { coin: 'ZEC', size: 1 }, { coin: 'BTC', size: -1 }];
    const held = coinsHeldAgainst(privacy.coins, true, account);
    expect(held).toEqual(['XMR']);
    const { legs, skipped } = liveLegs(privacy, markets, held);
    expect(legs.map((l) => l.name)).toEqual(['ZEC', 'DASH']);
    expect(skipped).toEqual(['XMR']);
    // What is left passes Confirm's check (use-buckets: data.wrongSide on every leg).
    expect(coinsAgainst(legs.map((l) => ({ coin: l.name, side: 'up' as const })), account)).toEqual([]);
    // Down: ZEC is the one against.
    expect(coinsHeldAgainst(privacy.coins, false, account)).toEqual(['ZEC']);
  });
  it('also leaves out a coin whose opening orders wait the other way; a flat or zero-size coin stays in', () => {
    const coins = ['ZEC', 'XMR', 'DASH'];
    const waiting = [{ coin: 'DASH', side: 'A' as const, reduceOnly: false }, { coin: 'ZEC', side: 'A' as const, reduceOnly: true }];
    expect(coinsHeldAgainst(coins, true, [{ coin: 'XMR', size: 0 }], waiting)).toEqual(['DASH']);
    expect(coinsHeldAgainst(coins, true, [])).toEqual([]);
  });
  it('the ticket reads the account’s live trades for it, not this product’s positions', () => {
    const ticket = readFileSync(new URL('../src/components/perps-app/buckets/BucketTicket.tsx', import.meta.url), 'utf8');
    expect(ticket).toMatch(/data\.heldAgainst\(bucket\.coins, isLong\)/);
    expect(ticket).not.toMatch(/data\.positions\.filter/);
  });
  it('averages today’s move', () => {
    expect(bucketToday([ZEC, XMR, DASH])).toBe(2);
    expect(bucketToday([])).toBe(0);
  });
});

describe('buckets · split and pace', () => {
  it('splits the amount equally and caps each coin by its own market', () => {
    const plan = planBucket({ legs: [ZEC, XMR, DASH], isLong: true, stake: 90, pace: 'bold', targetPct: 25, stopPct: 0 });
    expect(plan.perLeg).toBe(30);
    expect(plan.legs.map((l) => l.leverage)).toEqual([10, 5, 5]);
    expect(plan.legs.map((l) => l.notional)).toEqual([300, 150, 150]);
    expect(plan.notional).toBe(600);
    expect(plan.legs[0].size).toBeCloseTo(0.75);
    expect(plan.goalUsd).toBeCloseTo(22.5);
    expect(plan.tooSmall).toBe(false);
  });
  it('rounds an uneven split down to the cent', () => {
    expect(planBucket({ legs: [ZEC, XMR, DASH], isLong: true, stake: 100, pace: 'easy', targetPct: 10, stopPct: 0 }).perLeg).toBe(33.33);
  });
  it('signs sizes negative for Down', () => {
    const plan = planBucket({ legs: [ZEC], isLong: false, stake: 20, pace: 'easy', targetPct: 10, stopPct: 0 });
    expect(plan.legs[0].size).toBeLessThan(0);
  });
});

describe('buckets · minimum', () => {
  it('needs $10 (+$1) per coin after leverage', () => {
    expect(legMinStake(ZEC, 10)).toBe(1.1);
    expect(legMinStake(XMR, 5)).toBe(2.2);
  });
  it('adds a size step when a step is worth more than $1', () => {
    // 1 coin step on a $3,000 coin: $10 + $3,000 at 2×.
    expect(legMinStake(m('BIG', 3000, 10, 0), 2)).toBe(1505);
  });
  it('sets the bucket minimum by its most demanding coin', () => {
    // Steady: ZEC 5×, XMR 5×, DASH 5× → 2.20 each → 6.60 → $7.
    expect(bucketMinStake([ZEC, XMR, DASH], 'steady')).toBe(7);
    // Easy 2× → 5.50 each → 16.50 → $17.
    expect(bucketMinStake([ZEC, XMR, DASH], 'easy')).toBe(17);
  });
  it('blocks a bucket under its minimum', () => {
    const plan = planBucket({ legs: [ZEC, XMR, DASH], isLong: true, stake: 10, pace: 'easy', targetPct: 25, stopPct: 0 });
    expect(plan.min).toBe(17);
    expect(plan.tooSmall).toBe(true);
    expect(planBucket({ legs: [ZEC, XMR, DASH], isLong: true, stake: 17, pace: 'easy', targetPct: 25, stopPct: 0 }).tooSmall).toBe(false);
  });
  it('rounds sizes down to the market step', () => {
    expect(stepSize(25, 3, 1)).toBe(8.3);
    expect(stepSize(10, 0, 2)).toBe(0);
  });
});

describe('buckets · target and stop per coin', () => {
  it('Up: target above, stop below, by percent ÷ leverage', () => {
    const t = legTargets(100, true, 5, 25, 10);
    expect(t.goalPx).toBeCloseTo(105);
    expect(t.floorPx).toBeCloseTo(98);
  });
  it('Down: target below, stop above', () => {
    const t = legTargets(100, false, 5, 25, 10);
    expect(t.goalPx).toBeCloseTo(95);
    expect(t.floorPx).toBeCloseTo(102);
  });
  it('off when zero; a Down target past zero is refused', () => {
    expect(legTargets(100, true, 5, 25, 0).floorPx).toBeNull();
    expect(legTargets(100, false, 1, 100, 0).goalPx).toBeNull();
    const plan = planBucket({ legs: [ZEC], isLong: false, stake: 20, pace: 'easy', targetPct: 300, stopPct: 0 });
    expect(plan.targetTooFar).toBe(true);
  });
  it('the target in dollars matches the price move on each coin', () => {
    const plan = planBucket({ legs: [ZEC, XMR], isLong: true, stake: 40, pace: 'bold', targetPct: 50, stopPct: 20 });
    for (const leg of plan.legs) {
      const profit = (leg.notional / leg.entry) * (leg.goalPx! - leg.entry);
      expect(profit).toBeCloseTo(leg.goalUsd, 6);
      const loss = (leg.notional / leg.entry) * (leg.entry - leg.floorPx!);
      expect(loss).toBeCloseTo(leg.floorUsd, 6);
    }
    expect(plan.goalUsd).toBeCloseTo(20);
    expect(plan.floorUsd).toBeCloseTo(8);
  });
  it('keeps a stop before the trade ends on its own', () => {
    // 10× on a 10× market ends about 5% away: a −90% stop is pulled in.
    const plan = planBucket({ legs: [ZEC], isLong: true, stake: 20, pace: 'bold', targetPct: 25, stopPct: 90 });
    const leg = plan.legs[0];
    expect(plan.floorClamped).toBe(true);
    expect(leg.stopPct).toBeLessThan(90);
    expect(leg.floorPx!).toBeGreaterThan(leg.outPx);
  });
});

describe('buckets · fees', () => {
  it('adds each coin’s fees and uses the free start coin by coin', () => {
    const legs = [{ notional: 300, builderRate: 0.00015 }, { notional: 150, builderRate: 0.00015 }];
    const none = bucketFees(legs);
    expect(none.total).toBeCloseTo(feesFor(300, 0.00015).total + feesFor(150, 0.00015).total);
    const free = bucketFees(legs, 350);
    expect(free.arcto).toBeCloseTo(100 * 0.00015);
  });
});

describe('buckets · grouping open trades', () => {
  const now = 1_000_000;
  const record = (id: string, coins: string[], isLong = true, openedAt = now - 120_000): BucketRecord => ({ id, bucketId: 'privacy', isLong, openedAt, targetPct: 25, stopPct: 0, legs: coins.map((coin) => ({ coin })) });
  const pos = (coin: string, size: number) => ({ coin, size, pnlUsd: 0 });

  it('groups a bucket’s coins and leaves other trades single', () => {
    const { groups, loose } = groupPositions([record('a', ['ZEC', 'XMR'])], [pos('ZEC', 1), pos('XMR', 2), pos('BTC', 0.1)]);
    expect(groups).toHaveLength(1);
    expect(groups[0].legs.map((p) => p.coin)).toEqual(['ZEC', 'XMR']);
    expect(loose.map((p) => p.coin)).toEqual(['BTC']);
  });
  it('ignores a coin now open the other way', () => {
    const { groups, loose } = groupPositions([record('a', ['ZEC', 'XMR'])], [pos('ZEC', -1), pos('XMR', 2)]);
    expect(groups[0].legs.map((p) => p.coin)).toEqual(['XMR']);
    expect(loose.map((p) => p.coin)).toEqual(['ZEC']);
  });
  it('marks closed coins, drops empty buckets, waits for fresh ones', () => {
    const records = [record('a', ['ZEC', 'XMR']), record('b', ['DASH']), record('c', ['ETH'], true, now - 5_000)];
    const next = pruneRecords(records, [pos('ZEC', 1)], now);
    expect(next.map((r) => r.id)).toEqual(['a', 'c']);
    expect(next[0].legs).toEqual([{ coin: 'ZEC' }, { coin: 'XMR', closed: true }]);
    expect(pruneRecords(next, [pos('ZEC', 1)], now)).toBe(next);
    // A later single trade on XMR isn't pulled into the bucket.
    expect(groupPositions(next, [pos('ZEC', 1), pos('XMR', 1)]).loose.map((p) => p.coin)).toEqual(['XMR']);
  });
});
