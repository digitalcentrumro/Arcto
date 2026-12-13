import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Position } from '../src/lib/hyperliquid';
import type { Share } from '../src/lib/markets/engine/shares';
import { makeCloid } from '../src/lib/markets/engine/tags';
import type { LiveOpenOrder } from '../src/lib/markets/live-account-state';
import {
  buildCenter, groupNamesFrom, legOf, liqTone, PLAIN_OWNERS, shareTitle, STOP_IN_PAGE, TPSL_OWNERS, tpslProblem, triggersByCoin,
} from '../src/lib/markets/positions-center';

const ME = '0x1111111111111111111111111111111111111111';
const G1 = '11111111111111';
const G2 = '22222222222222';
const pos = (coin: string, size: number, extra: Partial<Position> = {}): Position => ({
  coin, size, entryPx: 100, valueUsd: Math.abs(size) * 110, pnlUsd: size * 10, roe: 20, leverage: 5, liquidationPx: size > 0 ? 82.5 : 137.5,
  marginUsd: Math.abs(size) * 22, isolated: true, ...extra,
});
const share = (coin: string, mode: Share['mode'], size: number, extra: Partial<Share> = {}): Share => ({
  coin, mode, groupId: mode === 'other' ? null : G1, size, entryPx: 100, openedAt: 1_000, lastFillAt: 1_000, ...extra,
});
const sharesOf = (...list: Share[]) => {
  const map = new Map<string, Share[]>();
  for (const one of list) map.set(one.coin, [...(map.get(one.coin) ?? []), one]);
  return map;
};
const order = (o: Partial<LiveOpenOrder> & { coin: string; oid: number }): LiveOpenOrder => ({
  side: 'B', limitPx: '100', sz: '1', timestamp: 1, origSz: '1', reduceOnly: false, isTrigger: false, orderType: 'Limit', triggerPx: '0',
  triggerCondition: 'N/A', isPositionTpsl: false, tif: 'Gtc', children: [], cloid: null, ...o,
} as unknown as LiveOpenOrder);
const tag = (mode: Parameters<typeof makeCloid>[0]['mode'], groupId = G1, address = ME) => makeCloid({ mode, groupId, leg: 0, address });

describe('positions center · one row per coin, its shares under it', () => {
  it('one trade per coin; each product’s share with its own size, entry and result at the trade’s mark', () => {
    const center = buildCenter({
      address: ME,
      positions: [pos('BTC', 3, { entryPx: 102 }), pos('ETH', -2)],
      shares: sharesOf(share('BTC', 'calls', 2, { entryPx: 100 }), share('BTC', 'packs', 1, { groupId: G2, entryPx: 106, openedAt: 2_000 }), share('ETH', 'rivals', -2)),
      orders: [],
    });
    expect(center.coins.map((c) => [c.coin, c.trade?.size, c.shares.map((s) => [s.owner, s.size])])).toEqual([
      ['BTC', 3, [['calls', 2], ['packs', 1]]],
      ['ETH', -2, [['rivals', -2]]],
    ]);
    const [calls, packs] = center.coins[0].shares;
    // Mark = 330 / 3 = 110.
    expect(calls.pnlUsd).toBeCloseTo(2 * (110 - 100));
    expect(packs.pnlUsd).toBeCloseTo(1 * (110 - 106));
    expect(calls.valueUsd).toBeCloseTo(220);
    expect(center.totals.positions).toBe(2);
    expect(center.totals.pnlUsd).toBe(30 - 20);
    // "Close BTC" closes the whole trade in one order; each share also closes on its own.
    expect(center.coins[0].close.whole).toBe(true);
    expect(center.coins[0].shares.every((s) => s.closable)).toBe(true);
  });

  it('a held coin with no shares yet is one unattributed "Opened elsewhere" share: only "Close BTC" closes it', () => {
    const center = buildCenter({ address: ME, positions: [pos('BTC', 1)], shares: null, orders: [] });
    const [only] = center.coins[0].shares;
    expect(only).toMatchObject({ owner: 'other', unattributed: true, size: 1, closable: false, tpsl: true });
    expect(center.coins[0].close.whole).toBe(true);
  });

  it('elsewhere next to our shares: closes and gets a target/stop only with the whole trade (untagged fills shrink every share)', () => {
    const center = buildCenter({ address: ME, positions: [pos('BTC', 3)], shares: sharesOf(share('BTC', 'calls', 2), share('BTC', 'other', 1)), orders: [] });
    const other = center.coins[0].shares.find((s) => s.owner === 'other')!;
    expect(other).toMatchObject({ closable: false, tpsl: false });
    expect(center.coins[0].shares.find((s) => s.owner === 'calls')).toMatchObject({ closable: true, tpsl: true });
  });

  it('Harvest stops in its page: "Close BTC" closes the other shares one by one and Harvest stays', () => {
    const center = buildCenter({ address: ME, positions: [pos('BTC', -3)], shares: sharesOf(share('BTC', 'harvest', -2), share('BTC', 'calls', -1, { groupId: G2 })), orders: [] });
    const coin = center.coins[0];
    expect(coin.close.whole).toBe(false);
    expect(coin.close.shares.map((s) => s.owner)).toEqual(['calls']);
    expect(coin.close.kept).toEqual(['harvest']);
    expect(coin.shares.find((s) => s.owner === 'harvest')).toMatchObject({ stopInPage: true, closable: false, tpsl: false });
  });

  it('targets and stops belong to the share whose tag they carry; untagged ones to the coin’s only share', () => {
    const orders = [
      order({ coin: 'BTC', oid: 1, isTrigger: true, reduceOnly: true, orderType: 'Take Profit Market', triggerPx: '120', cloid: tag('calls') }),
      order({ coin: 'BTC', oid: 2, isTrigger: true, reduceOnly: true, orderType: 'Stop Market', triggerPx: '90', cloid: tag('packs', G2) }),
      order({ coin: 'ETH', oid: 3, isTrigger: true, reduceOnly: true, orderType: 'Stop Market', triggerPx: '95' }),
    ];
    expect(triggersByCoin(orders).get('BTC')).toEqual({ tp: { oid: 1, px: 120 }, sl: { oid: 2, px: 90 } });
    const center = buildCenter({
      address: ME, positions: [pos('BTC', 3), pos('ETH', 1)],
      shares: sharesOf(share('BTC', 'calls', 2), share('BTC', 'packs', 1, { groupId: G2 }), share('ETH', 'calls', 1)), orders,
    });
    const [calls, packs] = center.coins.find((c) => c.coin === 'BTC')!.shares;
    expect([calls.tp?.oid, calls.sl]).toEqual([1, null]);
    expect([packs.tp, packs.sl?.oid]).toEqual([null, 2]);
    expect(center.coins.find((c) => c.coin === 'ETH')!.shares[0].sl).toEqual({ oid: 3, px: 95 });
    // Our tagged triggers on the coin are cleared after a whole close; triggers are never "waiting orders".
    expect(center.coins.find((c) => c.coin === 'BTC')!.triggerOids.sort()).toEqual([1, 2]);
    expect(center.totals.orders).toBe(0);
  });

  it('waiting orders sit under their coin: our tag names the product, the rest is elsewhere; a coin with only orders shows too', () => {
    const steps = makeCloid({ mode: 'steps', groupId: 'abcdef01234567', leg: 0, address: ME });
    const center = buildCenter({
      address: ME, positions: [pos('SOL', 1)], shares: sharesOf(share('SOL', 'calls', 1)),
      orders: [
        order({ coin: 'BTC', oid: 1, cloid: steps, limitPx: '90000', sz: '0.001' }),
        order({ coin: 'BTC', oid: 2, cloid: steps, limitPx: '88000', sz: '0.001' }),
        order({ coin: 'SOL', oid: 3, limitPx: '120', sz: '1' }),
        order({ coin: 'DOGE', oid: 4, side: 'A', limitPx: '0.2', sz: '100' }),
      ],
    });
    expect(center.coins.map((c) => c.coin)).toEqual(['SOL', 'BTC', 'DOGE']);
    const btc = center.coins.find((c) => c.coin === 'BTC')!;
    expect(btc.trade).toBeNull();
    expect(btc.waiting.map((w) => [w.owner, w.orders.map((o) => o.oid)])).toEqual([['steps', [1, 2]]]);
    expect(btc.waiting[0].orders[0].sizeUsd).toBeCloseTo(90);
    expect(center.coins[0].waiting.map((w) => w.owner)).toEqual(['other']);
    expect(center.coins.find((c) => c.coin === 'DOGE')!.waiting[0].orders[0]).toMatchObject({ oid: 4, side: 'down' });
    expect(center.totals).toMatchObject({ orders: 4, positions: 1 });
  });

  it('a tag made for another account is not trusted', () => {
    const foreign = makeCloid({ mode: 'steps', groupId: '00112233445566', leg: 0, address: '0x2222222222222222222222222222222222222222' });
    const center = buildCenter({ address: ME, positions: [], shares: null, orders: [order({ coin: 'BTC', oid: 9, cloid: foreign })] });
    expect(center.coins[0].waiting[0].owner).toBe('other');
  });

  it('nothing open: no coins, zero totals', () => {
    const center = buildCenter({ address: ME, positions: null, shares: null, orders: null });
    expect(center.coins).toEqual([]);
    expect(center.totals).toEqual({ pnlUsd: 0, marginUsd: 0, valueUsd: 0, positions: 0, orders: 0 });
  });

  it('liquidation distance: long below the price, short above', () => {
    const long = legOf(pos('BTC', 1, { valueUsd: 100, liquidationPx: 80 }));
    expect(long.markPx).toBe(100);
    expect(long.liqDistance).toBeCloseTo(0.2);
    const short = legOf(pos('ETH', -1, { valueUsd: 100, liquidationPx: 105 }));
    expect(short.liqDistance).toBeCloseTo(0.05);
    expect(legOf(pos('X', 1, { liquidationPx: null })).liqDistance).toBeNull();
    expect(liqTone(0.05)).toBe('danger');
    expect(liqTone(0.2)).toBe('watch');
    expect(liqTone(0.5)).toBe('calm');
    expect(liqTone(null)).toBe('none');
  });

  it('who closes how: target/stop where its page sets them the same way; Harvest in its page; engine products keep the testnet guard', () => {
    expect([...PLAIN_OWNERS].sort()).toEqual(['calls', 'other', 'packs']);
    expect([...TPSL_OWNERS].sort()).toEqual(['calls', 'other']);
    expect([...STOP_IN_PAGE]).toEqual(['harvest']);
  });

  it('target / stop checks', () => {
    const long = { side: 'up' as const, markPx: 100, liquidationPx: 80 };
    expect(tpslProblem(long, 120, 90)).toBeNull();
    expect(tpslProblem(long, null, null)).toBeNull();
    expect(tpslProblem(long, 95, null)).toBe('Target must be above the price.');
    expect(tpslProblem(long, null, 105)).toBe('Stop must be below the price.');
    expect(tpslProblem(long, null, 75)).toBe('Stop is past liquidation.');
    const short = { side: 'down' as const, markPx: 100, liquidationPx: 120 };
    expect(tpslProblem(short, 90, 110)).toBeNull();
    expect(tpslProblem(short, 105, null)).toBe('Target must be below the price.');
    expect(tpslProblem(short, null, 125)).toBe('Stop is past liquidation.');
  });
});

describe('positions center · each basket share carries the basket’s own name', () => {
  const G3 = '33333333333333';
  const names = groupNamesFrom({
    // Pack records (use-buckets): group + bucket id → the bucket's name; ids normalized (a 0x / upper-case id still matches).
    packs: [{ groupId: `0x${G1.toUpperCase()}`, bucketId: 'majors' }, { groupId: G3, bucketId: 'nope' }],
    // Saved blend trades (blend/logic.ts BlendTrade).
    blend: [{ groupId: G2, name: 'My AI mix' }],
  });

  it('Basket · Majors, Own basket · My AI mix, A vs B · BTC vs ETH (Up first); others keep the product name', () => {
    const center = buildCenter({
      address: ME,
      positions: [pos('BTC', 3), pos('ETH', -1), pos('TAO', 2)],
      shares: sharesOf(
        share('BTC', 'packs', 1, { groupId: G1 }),
        share('BTC', 'rivals', 1, { groupId: G3 }),
        share('BTC', 'calls', 1, { groupId: G2 }),
        share('ETH', 'rivals', -1, { groupId: G3 }),
        share('TAO', 'blend', 2, { groupId: G2 }),
      ),
      orders: [],
      names,
    });
    const titles = center.coins.flatMap((coin) => coin.shares.map((s) => `${coin.coin}: ${shareTitle(s)}`));
    expect(titles).toEqual([
      'BTC: Basket · Majors', 'BTC: A vs B · BTC vs ETH', 'BTC: Trade',
      'TAO: Own basket · My AI mix',
      'ETH: A vs B · BTC vs ETH',
    ]);
  });

  it('no record in this browser, an unknown bucket or a lopsided pair: the product name alone', () => {
    const center = buildCenter({
      address: ME,
      positions: [pos('BTC', 2), pos('ETH', 1)],
      shares: sharesOf(share('BTC', 'packs', 1, { groupId: G3 }), share('BTC', 'blend', 1, { groupId: G1 }), share('ETH', 'rivals', 1, { groupId: G3 })),
      orders: [],
      names,
    });
    expect(center.coins.flatMap((coin) => coin.shares.map((s) => [s.owner, s.groupName, shareTitle(s)]))).toEqual([
      ['packs', null, 'Basket'], ['blend', null, 'Own basket'], ['rivals', null, 'A vs B'],
    ]);
    // Without names at all: nothing breaks.
    expect(buildCenter({ address: ME, positions: [pos('BTC', 1)], shares: sharesOf(share('BTC', 'packs', 1)), orders: [] }).coins[0].shares[0].groupName).toBeNull();
    expect(shareTitle({ owner: 'other', groupName: null })).toBe('Opened elsewhere');
  });

  it('the rows read the names from the records (coin-trade useCenter → buildCenter names; Baskets uses the same)', () => {
    const read = (file: string) => readFileSync(join(process.cwd(), file), 'utf8');
    const trade = read('src/components/positions/coin-trade.tsx');
    expect(trade).toMatch(/groupNamesFrom\(\{ packs: packRecords, blend:/);
    expect(trade).toMatch(/buildCenter\(\{[^}]*names \}\)/);
    expect(trade).toContain('{shareTitle(share)}');
    expect(read('src/components/baskets/BasketsPage.tsx')).toMatch(/basketRows\(center\.coins, groupNamesFrom\(/);
  });
});
