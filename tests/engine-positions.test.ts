import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FILLS_PER_UNIT, HL_UNITS_GLOBAL_HALF_MIN, HL_UNITS_GLOBAL_MIN, MAX_CLAIMS, POSITIONS_CACHE_SECONDS, sharedPositionsBudget, PositionsBusyError, RECORD_MAX_AGE_MS, cachedShares, claimCoins, modePositionsFor, recordFromCloid, releaseClaims, shareSlice,
  type WeightBudget,
  type InfoFn, type ModePositionsStore, type ModeRow, type PositionsDeps, type Side,
} from '../src/server/markets-positions';
import { ROW_GRACE_MS, cancelOrdersFirst, wrongSideMessage } from '../src/lib/markets/engine/ownership';
import { makeCloid } from '../src/lib/markets/engine/tags';
import type { ModeId } from '../src/lib/markets/registry';

/** arcto_mode_positions logic (src/server/markets-positions.ts) with an in-memory store and a mocked info API. */

const NOW = 1_765_000_000_000;
const USER = '0x00000000000000000000000000000000000000aa';
const OTHER_USER = '0x00000000000000000000000000000000000000bb';
let uniqueUser = 0x100;
/** A fresh address per cached test (the in-process cache is shared within the file). */
const freshUser = () => `0x${(uniqueUser++).toString(16).padStart(40, '0')}`;

type Row = ModeRow & { side?: Side };
/** Same rules as the pg store (shares): one open row per (coin, mode, group); same share = exists; a row with a side is
 *  refused against a FRESH row on the coin (under ROW_GRACE_MS) opening the other way. */
function memoryStore(initial: Row[] = []) {
  const rows: Row[] = [...initial];
  let next = 100;
  const closed: string[] = [];
  const store: ModePositionsStore = {
    async open(address, network) { return rows.filter((row) => row.address === address && row.network === network && !closed.includes(row.id)); },
    async insert(row) {
      const onCoin = rows.filter((r) => r.address === row.address && r.network === row.network && r.coin === row.coin && !closed.includes(r.id));
      const against = row.side ? onCoin.find((r) => r.side && r.side !== row.side && r.openedAt > row.openedAt - ROW_GRACE_MS) : undefined;
      if (against) return { result: 'conflict', reason: 'side', ownerMode: against.mode, ownerSide: against.side };
      const existing = onCoin.find((r) => r.mode === row.mode && (r.groupId ?? '') === (row.groupId ?? ''));
      if (existing) {
        if (existing.source === 'claim' && row.source !== 'claim') existing.source = row.source;
        return { result: 'exists', ownerMode: existing.mode };
      }
      rows.push({ id: String(next++), address: row.address, network: row.network, coin: row.coin, mode: row.mode, cloid: row.cloid, openedAt: row.openedAt, source: row.source, ...(row.groupId ? { groupId: row.groupId } : {}), ...(row.side ? { side: row.side } : {}) });
      return { result: 'saved' };
    },
    async close(ids) { closed.push(...ids); },
    async releaseClaims(address, network, cloids) {
      const hit = rows.filter((r) => r.address === address && r.network === network && r.source === 'claim' && r.cloid && cloids.includes(r.cloid) && !closed.includes(r.id));
      closed.push(...hit.map((r) => r.id));
      return hit.length;
    },
  };
  return { store, rows, closed, live: () => rows.filter((row) => !closed.includes(row.id)) };
}

function infoFor(state: { positions?: Array<{ coin: string; size: number }>; orderStatus?: unknown; fills?: unknown[]; orders?: unknown[]; perpDexs?: string[] }) {
  const asked: Array<Record<string, unknown>> = [];
  const info: InfoFn = async <T>(network: string, body: Record<string, unknown>) => {
    asked.push({ network, ...body });
    if (body.type === 'clearinghouseState') {
      const dex = String(body.dex ?? '');
      return { assetPositions: (state.positions ?? []).filter((p) => (p.coin.includes(':') ? p.coin.split(':')[0] : '') === dex).map((p) => ({ position: { coin: p.coin, szi: String(p.size), entryPx: '1' } })) } as T;
    }
    if (body.type === 'perpDexs') return [null, ...(state.perpDexs ?? ['xyz', 'io']).map((name) => ({ name }))] as T;
    if (body.type === 'orderStatus') return (state.orderStatus ?? { status: 'unknownOid' }) as T;
    if (body.type === 'userFillsByTime') return ((state.fills ?? []) as Array<{ time: number }>).filter((f) => f.time >= Number(body.startTime)) as T;
    if (body.type === 'frontendOpenOrders') return (state.orders ?? []) as T;
    throw new Error(`unexpected ${String(body.type)}`);
  };
  return { info, asked };
}

const status = (coin: string, value: string, extra: Record<string, unknown> = {}) => ({ status: 'order', order: { order: { coin, timestamp: NOW - 2_000, ...extra }, status: value, statusTimestamp: NOW } });
const row = (id: string, coin: string, mode: ModeId | 'other', openedAt = NOW - 3_600_000, groupId?: string, extra: Partial<Row> = {}): Row => ({ id, address: USER, network: 'testnet', coin, mode, cloid: null, openedAt, ...(groupId ? { groupId } : {}), ...extra });
/** No cache, no rate limit (each test sees fresh reads). */
const plain = (store: ModePositionsStore, info: InfoFn, extra: Partial<PositionsDeps> = {}): PositionsDeps => ({ store, info, now: () => NOW, cache: false, limit: false, budget: false, ...extra });

describe('positions table · record after a fill', () => {
  const cloid = makeCloid({ mode: 'packs', groupId: 'abababababab01', leg: 2, address: USER });

  it('records the mode from the cloid once Hyperliquid shows the filled order and the position for the session address', async () => {
    const { store, live } = memoryStore();
    const { info, asked } = infoFor({ orderStatus: status('BTC', 'filled'), positions: [{ coin: 'BTC', size: 0.01 }], fills: [{ coin: 'BTC', cloid, startPosition: '0', side: 'B', sz: '0.01', time: NOW - 2_000 }] });
    const result = await recordFromCloid(USER.toUpperCase().replace('0X', '0x'), 'testnet', cloid, plain(store, info));
    expect(result).toEqual({ ok: true, result: 'saved', coin: 'BTC', mode: 'packs' });
    expect(live()).toMatchObject([{ coin: 'BTC', mode: 'packs', groupId: 'abababababab01', network: 'testnet', address: USER }]);
    expect(asked[0]).toMatchObject({ type: 'orderStatus', user: USER, oid: cloid, network: 'testnet' });
    // M3: fills only from just before the order, never the full history.
    expect(asked.find((a) => a.type === 'userFillsByTime')).toMatchObject({ startTime: NOW - 3_000 });
    expect(asked.some((a) => a.type === 'userFills')).toBe(false);
  });

  it('S1 · refuses cloids that aren’t ours (other apps, other accounts), orders Hyperliquid doesn’t know, and closing orders', async () => {
    const { store, live } = memoryStore();
    const base = (state: Parameters<typeof infoFor>[0]) => plain(store, infoFor(state).info);
    expect(await recordFromCloid(USER, 'testnet', `0x${'12'.repeat(16)}`, base({}))).toEqual({ ok: false, error: 'not-ours' });
    const theirs = makeCloid({ mode: 'packs', groupId: 'abababababab01', leg: 2, address: OTHER_USER });
    expect(await recordFromCloid(USER, 'testnet', theirs, base({ orderStatus: status('BTC', 'filled'), positions: [{ coin: 'BTC', size: 1 }] }))).toEqual({ ok: false, error: 'not-ours' });
    expect(await recordFromCloid(USER, 'testnet', cloid, base({}))).toEqual({ ok: false, error: 'not-found' });
    expect(await recordFromCloid(USER, 'testnet', cloid, base({ orderStatus: status('BTC', 'filled', { reduceOnly: true }) }))).toMatchObject({ ok: false, error: 'not-opening' });
    expect(await recordFromCloid(USER, 'testnet', cloid, base({ orderStatus: status('BTC', 'canceled') }))).toEqual({ ok: false, error: 'not-found' });
    expect(live()).toHaveLength(0);
  });

  it('S6 · refuses a stale cloid (an order older than 10 minutes)', async () => {
    const { store, live } = memoryStore();
    const old = status('BTC', 'filled', { timestamp: NOW - RECORD_MAX_AGE_MS - 1 });
    expect(await recordFromCloid(USER, 'testnet', cloid, plain(store, infoFor({ orderStatus: old, positions: [{ coin: 'BTC', size: 1 }] }).info))).toEqual({ ok: false, error: 'too-old', coin: 'BTC' });
    expect(live()).toHaveLength(0);
  });

  it('falls back to the fills, and skips a fill whose position is already closed', async () => {
    const fills = [{ coin: 'ETH', cloid, startPosition: '0', side: 'A', sz: '0.5', time: NOW - 1_000 }];
    const closed = memoryStore();
    expect(await recordFromCloid(USER, 'mainnet', cloid, plain(closed.store, infoFor({ fills }).info))).toEqual({ ok: false, error: 'closed', coin: 'ETH' });
    const open = memoryStore();
    expect(await recordFromCloid(USER, 'mainnet', cloid, plain(open.store, infoFor({ fills, positions: [{ coin: 'ETH', size: -0.5 }] }).info))).toMatchObject({ ok: true, coin: 'ETH' });
    const shrink = [{ coin: 'ETH', cloid, startPosition: '-1', side: 'B', sz: '0.5', time: NOW - 1_000 }];
    expect(await recordFromCloid(USER, 'mainnet', cloid, plain(memoryStore().store, infoFor({ fills: shrink, positions: [{ coin: 'ETH', size: -0.5 }] }).info))).toMatchObject({ ok: false, error: 'not-opening' });
  });

  it('M1 · a filled order whose coin was reopened by someone else (untagged opening fill) is not recorded', async () => {
    const { store, live } = memoryStore();
    const fills = [{ coin: 'BTC', cloid, startPosition: '0', side: 'B', sz: '0.01', time: NOW - 2_000 }, { coin: 'BTC', cloid: null, startPosition: '0', side: 'B', sz: '0.02', time: NOW - 500 }];
    expect(await recordFromCloid(USER, 'testnet', cloid, plain(store, infoFor({ orderStatus: status('BTC', 'filled'), positions: [{ coin: 'BTC', size: 0.02 }], fills }).info))).toMatchObject({ ok: false, error: 'not-opening' });
    expect(live()).toHaveLength(0);
  });

  it('a resting order (Steps) claims its coin with no position yet', async () => {
    const { store, live } = memoryStore();
    const steps = makeCloid({ mode: 'steps', groupId: 'abababababab02', leg: 0, address: USER });
    expect(await recordFromCloid(USER, 'testnet', steps, plain(store, infoFor({ orderStatus: status('xyz:GOLD', 'open') }).info))).toMatchObject({ ok: true, coin: 'xyz:GOLD', mode: 'steps' });
    expect(live()[0]).toMatchObject({ coin: 'xyz:GOLD', mode: 'steps' });
  });

  it('shares · another product on the coin never conflicts: the order’s tag decides its share', async () => {
    // Packs opened today's trade while an old Calls row is still open: Packs gets its row (reconcile sorts out Calls).
    const fills = [{ coin: 'BTC', cloid, startPosition: '0', side: 'B', sz: '0.01', time: NOW - 1_000 }];
    const held = memoryStore([row('1', 'BTC', 'calls', NOW - 3_600_000, undefined, { cloid: 'x' })]);
    const state = { orderStatus: status('BTC', 'filled', { side: 'B' }), positions: [{ coin: 'BTC', size: 0.01 }], fills };
    expect(await recordFromCloid(USER, 'testnet', cloid, plain(held.store, infoFor(state).info))).toEqual({ ok: true, result: 'saved', coin: 'BTC', mode: 'packs' });
    expect(held.live().map((r) => r.mode).sort()).toEqual(['calls', 'packs']);
    // Packs added to a trade Calls opened earlier (its opening fill is older than the read): a Packs share next to Calls.
    const add = memoryStore([row('1', 'BTC', 'calls')]);
    const addState = { orderStatus: status('BTC', 'filled', { side: 'B' }), positions: [{ coin: 'BTC', size: 0.02 }] };
    expect(await recordFromCloid(USER, 'testnet', cloid, plain(add.store, infoFor(addState).info))).toEqual({ ok: true, result: 'saved', coin: 'BTC', mode: 'packs' });
    expect(add.live().map((r) => [r.mode, r.groupId ?? null])).toEqual([['calls', null], ['packs', 'abababababab01']]);
    // Calls opened the trade inside the read and Packs added after it: Packs joins the trade.
    const calls = makeCloid({ mode: 'calls', groupId: 'cdcdcdcdcdcd01', leg: 0, address: USER });
    const joined = [{ coin: 'BTC', cloid: calls, startPosition: '0', side: 'B', sz: '0.01', time: NOW - 1_900 }, { coin: 'BTC', cloid, startPosition: '0.01', side: 'B', sz: '0.01', time: NOW - 1_500 }];
    const join = memoryStore();
    expect(await recordFromCloid(USER, 'testnet', cloid, plain(join.store, infoFor({ orderStatus: status('BTC', 'filled', { side: 'B' }), positions: [{ coin: 'BTC', size: 0.02 }], fills: joined }).info))).toMatchObject({ ok: true, mode: 'packs' });
  });

  it('shares · an order that points against the coin’s trade is not an opening (it closed or flipped it)', async () => {
    const { store, live } = memoryStore();
    const state = { orderStatus: status('BTC', 'filled', { side: 'A' }), positions: [{ coin: 'BTC', size: 0.02 }] };
    expect(await recordFromCloid(USER, 'testnet', cloid, plain(store, infoFor(state).info))).toEqual({ ok: false, error: 'not-opening', coin: 'BTC' });
    // A resting Steps rung the other way is not an opening either; the same way it is (waits next to the trade).
    const steps = makeCloid({ mode: 'steps', groupId: 'abababababab02', leg: 0, address: USER });
    expect(await recordFromCloid(USER, 'testnet', steps, plain(store, infoFor({ orderStatus: status('BTC', 'open', { side: 'A' }), positions: [{ coin: 'BTC', size: 0.02 }] }).info))).toMatchObject({ ok: false, error: 'not-opening' });
    expect(await recordFromCloid(USER, 'testnet', steps, plain(store, infoFor({ orderStatus: status('BTC', 'open', { side: 'B' }), positions: [{ coin: 'BTC', size: 0.02 }] }).info))).toMatchObject({ ok: true, mode: 'steps' });
    expect(live().map((r) => [r.mode, r.source])).toEqual([['steps', 'resting']]);
  });
});

describe('positions table · claim-first (S9)', () => {
  it('reserves each plan’s share as a pending claim row before any order; a coin another mode holds is shared', async () => {
    const { store, live } = memoryStore([row('1', 'BTC', 'calls')]);
    const { info } = infoFor({ positions: [{ coin: 'BTC', size: 1 }] });
    const eth = makeCloid({ mode: 'packs', groupId: 'abababababab03', leg: 0, address: USER });
    const btc = makeCloid({ mode: 'packs', groupId: 'abababababab03', leg: 1, address: USER });
    const result = await claimCoins(USER, 'testnet', [{ coin: 'ETH', cloid: eth, side: 'up' }, { coin: 'BTC', cloid: btc, side: 'up' }], plain(store, info));
    expect(result).toEqual({ claimed: ['ETH', 'BTC'], refused: [] });
    expect(live().find((r) => r.coin === 'ETH')).toMatchObject({ mode: 'packs', source: 'claim', cloid: eth, groupId: 'abababababab03', openedAt: NOW, side: 'up' });
    expect(live().filter((r) => r.coin === 'BTC').map((r) => r.mode)).toEqual(['calls', 'packs']);
  });

  it('shares · a claim against the coin’s trade is refused with one line; the same way is fine', async () => {
    const { store, live } = memoryStore([row('1', 'BTC', 'calls')]);
    const { info } = infoFor({ positions: [{ coin: 'BTC', size: 1 }] });
    const down = makeCloid({ mode: 'packs', groupId: 'abababababab03', leg: 0, address: USER });
    expect(await claimCoins(USER, 'testnet', [{ coin: 'BTC', cloid: down, side: 'down' }], plain(store, info))).toEqual({
      claimed: [], refused: [{ coin: 'BTC', ownerMode: 'other', reason: 'wrong-side', side: 'up', message: wrongSideMessage('BTC', 'up') }],
    });
    expect(wrongSideMessage('BTC', 'up')).toBe('You’re Up on BTC. Pick Up, or close it first.');
    expect(live()).toHaveLength(1);
    expect((await claimCoins(USER, 'testnet', [{ coin: 'BTC', cloid: down, side: 'up' }], plain(store, info))).claimed).toEqual(['BTC']);
  });

  it('shares · opening orders waiting the other way refuse a claim; reduce-only ones never; an unknown direction fails closed', async () => {
    const cloid = makeCloid({ mode: 'calls', groupId: 'abababababab30', leg: 0, address: USER });
    const run = (orders: unknown[], side: Side = 'up') => claimCoins(USER, 'testnet', [{ coin: 'ETH', cloid, side }], plain(memoryStore().store, infoFor({ orders }).info));
    expect((await run([{ coin: 'ETH', side: 'A', reduceOnly: false }])).refused).toEqual([{ coin: 'ETH', ownerMode: 'other', reason: 'wrong-side', side: 'down', message: wrongSideMessage('ETH', 'down') }]);
    expect((await run([{ coin: 'ETH', side: 'A', reduceOnly: true, isTrigger: true }])).claimed).toEqual(['ETH']);
    expect((await run([{ coin: 'ETH', side: 'B' }])).claimed).toEqual(['ETH']);
    expect((await run([{ coin: 'BTC', side: 'A' }])).claimed).toEqual(['ETH']);
    expect((await run([{ coin: 'ETH' }])).refused).toEqual([{ coin: 'ETH', ownerMode: 'other', reason: 'wrong-side', message: cancelOrdersFirst('ETH') }]);
  });

  it('shares · the direction check reads Hyperliquid once (budgeted) and fails closed; claims without a side read nothing', async () => {
    const cloid = makeCloid({ mode: 'calls', groupId: 'abababababab31', leg: 0, address: USER });
    const { store, live } = memoryStore();
    const broken: InfoFn = async <T>(_network: string, body: Record<string, unknown>) => {
      if (body.type === 'frontendOpenOrders') return { error: 'nope' } as T;
      return infoFor({}).info<T>('testnet', body);
    };
    await expect(claimCoins(USER, 'testnet', [{ coin: 'BTC', cloid, side: 'up' }], plain(store, broken))).rejects.toThrow();
    expect(live()).toHaveLength(0);
    // Budget: one unit for the positions, one per dex for the open orders. Used up (a busy minute, owner 6 Dec "Too many
    // requests" on Packs): the Hyperliquid double-check is skipped and the claim goes on with the database check.
    const taken: number[] = [];
    const budget: WeightBudget = { take: async (_user, units) => { taken.push(units); return false; } };
    expect((await claimCoins(USER, 'testnet', [{ coin: 'BTC', cloid, side: 'up' }], plain(store, infoFor({}).info, { budget }))).claimed).toEqual(['BTC']);
    expect(taken).toEqual([2]);
    expect(live()).toHaveLength(1);
    expect(PositionsBusyError).toBeTruthy();
    // Without a side (older clients): allowed, no Hyperliquid read.
    const { info, asked } = infoFor({ positions: [{ coin: 'BTC', size: -1 }] });
    expect((await claimCoins(USER, 'testnet', [{ coin: 'BTC', cloid }], plain(store, info))).claimed).toEqual(['BTC']);
    expect(asked).toEqual([]);
    // A side that isn't 'up' / 'down' is refused.
    expect((await claimCoins(USER, 'testnet', [{ coin: 'ETH', cloid, side: 'long' as Side }], plain(store, info))).refused).toEqual([{ coin: 'ETH', ownerMode: 'other' }]);
  });

  it('refuses cloids that aren’t ours, and too many claims at once', async () => {
    const { store, live } = memoryStore();
    const { info } = infoFor({});
    const theirs = makeCloid({ mode: 'packs', groupId: 'abababababab03', leg: 0, address: OTHER_USER });
    expect(await claimCoins(USER, 'testnet', [{ coin: 'ETH', cloid: theirs }], plain(store, info))).toEqual({ claimed: [], refused: [{ coin: 'ETH', ownerMode: 'other' }] });
    const many = Array.from({ length: MAX_CLAIMS + 1 }, (_, i) => ({ coin: `C${i}`, cloid: makeCloid({ mode: 'packs', groupId: 'abababababab03', leg: i, address: USER }) }));
    const result = await claimCoins(USER, 'testnet', many, plain(store, info));
    expect(result.claimed).toHaveLength(MAX_CLAIMS);
    expect(result.refused).toEqual([{ coin: `C${MAX_CLAIMS}`, ownerMode: 'other' }]);
    expect(live()).toHaveLength(MAX_CLAIMS);
  });

  it('M4 · shares: another group of a grouped mode on the coin is its own share; the same group is the same row', async () => {
    const { store, live } = memoryStore([row('1', 'ETH', 'packs', NOW - 1_000, 'abababababab04', { source: 'fill' })]);
    const { info } = infoFor({ positions: [{ coin: 'ETH', size: 1 }] });
    const other = makeCloid({ mode: 'packs', groupId: 'abababababab05', leg: 0, address: USER });
    const same = makeCloid({ mode: 'packs', groupId: 'abababababab04', leg: 0, address: USER });
    expect((await claimCoins(USER, 'testnet', [{ coin: 'ETH', cloid: other, side: 'up' }], plain(store, info))).claimed).toEqual(['ETH']);
    expect((await claimCoins(USER, 'testnet', [{ coin: 'ETH', cloid: same, side: 'up' }], plain(store, info))).claimed).toEqual(['ETH']);
    expect(live().map((r) => r.groupId)).toEqual(['abababababab04', 'abababababab05']);
  });

  it('MUST-3 · two tabs on one coin: the same way both claim (two shares); the other way is refused while the first is fresh', async () => {
    const { store, live } = memoryStore();
    const { info } = infoFor({});
    const tabA = makeCloid({ mode: 'calls', groupId: 'abababababab10', leg: 0, address: USER });
    const tabB = makeCloid({ mode: 'calls', groupId: 'abababababab11', leg: 0, address: USER });
    const tabC = makeCloid({ mode: 'packs', groupId: 'abababababab12', leg: 0, address: USER });
    expect(await claimCoins(USER, 'testnet', [{ coin: 'BTC', cloid: tabA, side: 'up' }], plain(store, info))).toEqual({ claimed: ['BTC'], refused: [] });
    expect(await claimCoins(USER, 'testnet', [{ coin: 'BTC', cloid: tabB, side: 'up' }], plain(store, info))).toEqual({ claimed: ['BTC'], refused: [] });
    // Another tab (any product) Down while tab A's Up claim is fresh, before its order shows on Hyperliquid → refused.
    expect(await claimCoins(USER, 'testnet', [{ coin: 'BTC', cloid: tabC, side: 'down' }], plain(store, info))).toEqual({
      claimed: [], refused: [{ coin: 'BTC', ownerMode: 'calls', reason: 'wrong-side', side: 'up', message: wrongSideMessage('BTC', 'up') }],
    });
    // Tab A retrying its own claim is fine.
    expect((await claimCoins(USER, 'testnet', [{ coin: 'BTC', cloid: tabA, side: 'up' }], plain(store, info))).claimed).toEqual(['BTC']);
    expect(live()).toHaveLength(2);
    // A minute later (no fill came) the claims are no longer fresh: Down may claim (Hyperliquid shows nothing either way).
    const later = plain(store, info, { now: () => NOW + 61_000 });
    expect((await claimCoins(USER, 'testnet', [{ coin: 'BTC', cloid: tabC, side: 'down' }], later)).claimed).toEqual(['BTC']);
  });

  it('NIT · only modes that trade may claim', async () => {
    const { store, live } = memoryStore();
    const ping = makeCloid({ mode: 'ping', groupId: 'abababababab12', leg: 0, address: USER });
    expect(await claimCoins(USER, 'testnet', [{ coin: 'ETH', cloid: ping }], plain(store, infoFor({}).info))).toEqual({ claimed: [], refused: [{ coin: 'ETH', ownerMode: 'other' }] });
    expect(live()).toHaveLength(0);
  });

  it('release frees only this account’s claim rows (never confirmed rows)', async () => {
    const mine = makeCloid({ mode: 'packs', groupId: 'abababababab06', leg: 0, address: USER });
    const filled = makeCloid({ mode: 'packs', groupId: 'abababababab06', leg: 1, address: USER });
    const { store, live } = memoryStore([
      row('1', 'ETH', 'packs', NOW, 'abababababab06', { source: 'claim', cloid: mine }),
      row('2', 'BTC', 'packs', NOW, 'abababababab06', { source: 'fill', cloid: filled }),
    ]);
    expect(await releaseClaims(USER, 'testnet', [mine, filled, `0x${'12'.repeat(16)}`], plain(store, infoFor({}).info))).toBe(1);
    expect(live().map((r) => r.coin)).toEqual(['BTC']);
  });

  it('a claim row that never filled is dropped by reconcile after a minute', async () => {
    const claim = makeCloid({ mode: 'calls', groupId: 'abababababab07', leg: 0, address: USER });
    const fresh = memoryStore([row('1', 'ETH', 'calls', NOW - 5_000, 'abababababab07', { source: 'claim', cloid: claim })]);
    expect(await modePositionsFor(USER, 'testnet', plain(fresh.store, infoFor({}).info))).toMatchObject([{ coin: 'ETH', mode: 'calls', resting: true }]);
    expect(fresh.closed).toEqual([]);
    const old = memoryStore([row('1', 'ETH', 'calls', NOW - 61_000, 'abababababab07', { source: 'claim', cloid: claim })]);
    expect(await modePositionsFor(USER, 'testnet', plain(old.store, infoFor({}).info))).toEqual([]);
    expect(old.closed).toEqual(['1']);
  });
});

describe('positions table · reconcile on read', () => {
  it('closes rows whose position is gone, adopts tagged positions and names the rest "other"', async () => {
    const rivals = makeCloid({ mode: 'rivals', groupId: 'efefefefefefef', leg: 0, address: USER });
    const { store, closed, live } = memoryStore([row('1', 'BTC', 'packs'), row('2', 'ETH', 'calls')]);
    const { info, asked } = infoFor({
      positions: [{ coin: 'BTC', size: 0.01 }, { coin: 'SOL', size: 3 }, { coin: 'xyz:GOLD', size: -1 }],
      fills: [{ coin: 'SOL', cloid: rivals, startPosition: '0', side: 'B', sz: '3', time: NOW - 5_000 }],
    });
    const view = await modePositionsFor(USER, 'testnet', plain(store, info));
    expect(closed).toEqual(['2']);
    expect(Object.fromEntries(view.map((v) => [v.coin, v.mode]))).toEqual({ BTC: 'packs', SOL: 'rivals', 'xyz:GOLD': 'other' });
    // "other" positions get a row too (from now), so later reads need fills only from then (M3).
    expect(live().map((r) => [r.coin, r.mode]).sort()).toEqual([['BTC', 'packs'], ['SOL', 'rivals'], ['xyz:GOLD', 'other']]);
    // S8: clearinghouseState for the main dex and each HIP-3 dex the app shows.
    expect(asked.filter((a) => a.type === 'clearinghouseState').map((a) => a.dex ?? '')).toEqual(['', 'xyz', 'io']);
    // M3: one fills read, 30 days back only because SOL and GOLD had no row.
    expect(asked.filter((a) => a.type === 'userFillsByTime')).toHaveLength(1);
  });

  it('M3 · reads nothing heavy when every position has a row and nothing changed', async () => {
    const user = freshUser();
    const { store } = memoryStore([{ ...row('1', 'BTC', 'packs'), address: user }]);
    const { info, asked } = infoFor({ positions: [{ coin: 'BTC', size: 0.01 }] });
    await modePositionsFor(user, 'testnet', plain(store, info));
    asked.length = 0;
    await modePositionsFor(user, 'testnet', plain(store, info));
    expect(asked.map((a) => a.type)).toEqual(['clearinghouseState', 'clearinghouseState', 'clearinghouseState']);
  });

  it(`M3 · caches the view ${POSITIONS_CACHE_SECONDS} s per address + network`, async () => {
    const user = freshUser();
    const { store } = memoryStore();
    const { info, asked } = infoFor({ positions: [] });
    const deps: PositionsDeps = { store, info, now: () => NOW, limit: false, budget: false };
    await modePositionsFor(user, 'testnet', deps);
    const reads = asked.length;
    await modePositionsFor(user, 'testnet', deps);
    expect(asked.length).toBe(reads);
    await modePositionsFor(user, 'mainnet', deps);
    expect(asked.length).toBeGreaterThan(reads);
    expect(POSITIONS_CACHE_SECONDS).toBeGreaterThanOrEqual(15);
    expect(POSITIONS_CACHE_SECONDS).toBeLessThanOrEqual(30);
  });

  it('M3 · past the per-account reconcile limit the last view is served; with none, a busy error', async () => {
    const user = freshUser();
    const { store } = memoryStore();
    const { info, asked } = infoFor({ positions: [] });
    let over = false;
    const deps: PositionsDeps = { store, info, now: () => NOW, limit: async () => over, budget: false };
    const first = await modePositionsFor(user, 'testnet', deps);
    over = true;
    const reads = asked.length;
    expect(await modePositionsFor(user, 'testnet', deps, { refresh: true })).toEqual(first);
    expect(asked.length).toBe(reads);
    await expect(modePositionsFor(freshUser(), 'testnet', deps)).rejects.toBeInstanceOf(PositionsBusyError);
  });
});

describe('positions table · strict review fixes', () => {
  it('MUST-1 · reconcile pages the fills; an incomplete read changes nothing and keeps the previous view', async () => {
    const user = freshUser();
    const { store, closed, live } = memoryStore([{ ...row('1', 'BTC', 'packs'), address: user }]);
    const asked: number[] = [];
    let full = false;
    const base = infoFor({ positions: [{ coin: 'BTC', size: 0.01 }, { coin: 'SOL', size: 3 }] }).info;
    const info: InfoFn = async <T>(network: string, body: Record<string, unknown>) => {
      if (body.type !== 'userFillsByTime') return base<T>(network as never, body);
      const from = Number(body.startTime);
      asked.push(from);
      const count = full ? 2_000 : asked.length < 2 ? 2_000 : 3;
      return Array.from({ length: count }, (_, i) => ({ coin: 'ETH', cloid: null, startPosition: '0', side: 'B', sz: '1', time: from + i, tid: `${from}-${i}` })) as T;
    };
    const deps: PositionsDeps = { store, info, now: () => NOW, limit: false, budget: false };
    const first = await modePositionsFor(user, 'testnet', deps, { readFills: true });
    expect(asked).toHaveLength(2);
    expect(asked[1]).toBe(asked[0] + 1_999);
    expect(first.map((v) => v.coin).sort()).toEqual(['BTC', 'SOL']);
    // Now every page is full: the read can't complete → nothing written, the previous view is served.
    full = true;
    const rowsBefore = live().length;
    const closedBefore = closed.length;
    expect(await modePositionsFor(user, 'testnet', deps, { readFills: true })).toEqual(first);
    expect(live().length).toBe(rowsBefore);
    expect(closed.length).toBe(closedBefore);
    // Without a previous view (no cache): the error goes up.
    await expect(modePositionsFor(freshUser(), 'testnet', { ...deps, cache: false, store: memoryStore().store }, { readFills: true })).rejects.toThrow(/Too many fills/);
  });

  it('S5 · record and reconciles take from the Hyperliquid weight budget; refused = busy', async () => {
    const taken: Array<[string, number]> = [];
    let open = true;
    const budget: WeightBudget = { take: async (user, units) => { taken.push([user, units]); return open; } };
    const cloid = makeCloid({ mode: 'packs', groupId: 'abababababab01', leg: 2, address: USER });
    const { store } = memoryStore();
    const { info } = infoFor({ orderStatus: status('BTC', 'filled'), positions: [{ coin: 'BTC', size: 0.01 }], fills: [{ coin: 'BTC', cloid, startPosition: '0', side: 'B', sz: '0.01', time: NOW - 2_000 }] });
    expect(await recordFromCloid(USER, 'testnet', cloid, plain(store, info, { budget }))).toMatchObject({ ok: true });
    expect(taken.length).toBeGreaterThan(0);
    open = false;
    await expect(recordFromCloid(USER, 'testnet', cloid, plain(store, info, { budget }))).rejects.toBeInstanceOf(PositionsBusyError);
    await expect(modePositionsFor(USER, 'testnet', plain(store, info, { budget }))).rejects.toBeInstanceOf(PositionsBusyError);
  });
});

describe('positions table · pre-mainnet SHOULDs (S1 budget, cheaper record, join key)', () => {
  afterEach(() => { vi.useRealTimers(); });
  /** A budget that records every take and charge (never refuses). */
  const recording = () => {
    const log: string[] = [];
    const budget: WeightBudget = { take: async (_user, units) => { log.push(`take ${units}`); return true; }, charge: async (_user, units) => { log.push(`charge ${units}`); } };
    return { log, budget };
  };

  it('S1/S2 · global budget: no 10 s slices — a burst up to the 30 s cap (13 units) goes through at once; past it, refused', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(1_900_000_020_000 - (1_900_000_020_000 % 60_000)));
    expect(HL_UNITS_GLOBAL_MIN).toBeGreaterThan(24);
    expect(HL_UNITS_GLOBAL_HALF_MIN).toBeLessThan(HL_UNITS_GLOBAL_MIN);
    // Per account 12 a minute: spread over accounts so only the global caps bite.
    expect(HL_UNITS_GLOBAL_HALF_MIN).toBe(13);
    for (let i = 0; i < HL_UNITS_GLOBAL_HALF_MIN; i += 1) expect(await sharedPositionsBudget.take(freshUser(), 1)).toBe(true);
    expect(await sharedPositionsBudget.take(freshUser(), 1)).toBe(false);
    // The next 30 s: more is allowed up to the minute cap.
    vi.setSystemTime(Date.now() + 30_000);
    for (let i = 0; i < HL_UNITS_GLOBAL_HALF_MIN; i += 1) expect(await sharedPositionsBudget.take(freshUser(), 1)).toBe(true);
    expect(await sharedPositionsBudget.take(freshUser(), 1)).toBe(false);
    expect(HL_UNITS_GLOBAL_MIN).toBe(30);
  });

  it('S1 · fills pages: one unit before each page, then the fills it returned (1 weight per 20 fills)', async () => {
    const user = freshUser();
    const { store } = memoryStore([{ ...row('1', 'BTC', 'packs'), address: user }]);
    let page = 0;
    const base = infoFor({ positions: [{ coin: 'BTC', size: 0.01 }] }).info;
    const info: InfoFn = async <T>(network: string, body: Record<string, unknown>) => {
      if (body.type !== 'userFillsByTime') return base<T>(network as never, body);
      page += 1;
      const from = Number(body.startTime);
      const count = page === 1 ? 2_000 : 3;
      return Array.from({ length: count }, (_, i) => ({ coin: 'ETH', cloid: null, startPosition: '0', side: 'B', sz: '1', time: from + i, tid: `${from}-${i}` })) as T;
    };
    const { log, budget } = recording();
    await modePositionsFor(user, 'testnet', plain(store, info, { budget }), { readFills: true });
    // positions (1) · perpDexs (1, first read for this info API) · page 1: 1 + 2,000/400 · page 2: 1 + 1
    expect(log).toEqual(['take 1', 'take 1', 'take 1', `charge ${2_000 / FILLS_PER_UNIT}`, 'take 1', 'charge 1']);
  });

  it('S1 · cheaper record: one unit for orderStatus + the order’s own dex, then the fills page; positions read on one dex only', async () => {
    const cloid = makeCloid({ mode: 'packs', groupId: 'abababababab01', leg: 2, address: USER });
    const { store } = memoryStore();
    const { info, asked } = infoFor({ orderStatus: status('BTC', 'filled'), positions: [{ coin: 'BTC', size: 0.01 }], fills: [{ coin: 'BTC', cloid, startPosition: '0', side: 'B', sz: '0.01', time: NOW - 2_000 }] });
    const { log, budget } = recording();
    expect(await recordFromCloid(USER, 'testnet', cloid, plain(store, info, { budget }))).toMatchObject({ ok: true });
    expect(log).toEqual(['take 1', 'take 1', 'charge 1']);
    expect(asked.filter((a) => a.type === 'clearinghouseState')).toHaveLength(1);
  });

  it('NIT · cached join key: a fills reconcile never joins a plain one in flight (it reads the fills itself)', async () => {
    const user = freshUser();
    const { store } = memoryStore([{ ...row('1', 'BTC', 'packs'), address: user }]);
    const { info: base } = infoFor({ positions: [{ coin: 'BTC', size: 0.01 }], fills: [] });
    let gate: Promise<void> | null = null;
    let fillsReads = 0;
    const info: InfoFn = async <T>(network: string, body: Record<string, unknown>) => {
      if (body.type === 'userFillsByTime') fillsReads += 1;
      if (body.type === 'clearinghouseState' && gate) await gate;
      return base<T>(network as never, body);
    };
    const deps: PositionsDeps = { store, info, now: () => NOW, limit: false, budget: false };
    // Warm up: the positions snapshot is known, so a plain reconcile reads no fills.
    await modePositionsFor(user, 'testnet', deps, { refresh: true });
    fillsReads = 0;
    let open!: () => void;
    gate = new Promise<void>((resolve) => { open = resolve; });
    const plainRead = modePositionsFor(user, 'testnet', deps, { refresh: true });
    const fillsRead = modePositionsFor(user, 'testnet', deps, { readFills: true });
    open();
    await Promise.all([plainRead, fillsRead]);
    expect(fillsReads).toBe(1);
  });
});

describe('positions table · final strict review (M1, S4, N1)', () => {
  it('M1 · a HIP-3 dex the network doesn’t have (io on testnet) is never read; perpDexs is read once per info API', async () => {
    const user = freshUser();
    const { store } = memoryStore([{ ...row('1', 'BTC', 'packs'), address: user }, { ...row('2', 'io:OAI', 'calls'), address: user }]);
    const { info: base, asked } = infoFor({ positions: [{ coin: 'BTC', size: 0.01 }], perpDexs: ['xyz'] });
    const info: InfoFn = async <T>(network: string, body: Record<string, unknown>) => {
      if (body.dex === 'io') throw new Error('hyperliquid 500');
      return base<T>(network as never, body);
    };
    const deps = plain(store, info);
    await modePositionsFor(user, 'testnet', deps);
    await modePositionsFor(user, 'testnet', deps);
    expect(asked.some((a) => a.dex === 'io')).toBe(false);
    expect(asked.filter((a) => a.type === 'clearinghouseState').map((a) => a.dex ?? '')).toEqual(['', 'xyz', '', 'xyz']);
    expect(asked.filter((a) => a.type === 'perpDexs')).toHaveLength(1);
  });

  it('S4 · a held coin with no row reads the fills even when the snapshot is unchanged; the snapshot includes the entry price', async () => {
    const user = freshUser();
    const { store } = memoryStore();
    let entry = '1';
    const fills: unknown[] = [];
    let fillsReads = 0;
    const info: InfoFn = async <T>(_network: string, body: Record<string, unknown>) => {
      if (body.type === 'perpDexs') return [null, { name: 'xyz' }, { name: 'io' }] as T;
      if (body.type === 'clearinghouseState') return { assetPositions: body.dex ? [] : [{ position: { coin: 'BTC', szi: '0.01', entryPx: entry } }] } as T;
      if (body.type === 'userFillsByTime') { fillsReads += 1; return fills as T; }
      throw new Error(`unexpected ${String(body.type)}`);
    };
    // A store that never keeps adopted rows (an insert that keeps failing): the coin stays without a row.
    const noAdopt: ModePositionsStore = { ...store, insert: async () => ({ result: 'conflict' }) };
    const deps = plain(noAdopt, info);
    await modePositionsFor(user, 'testnet', deps);
    await modePositionsFor(user, 'testnet', deps);
    expect(fillsReads).toBe(2);
    // With a row and the same snapshot: no fills. A reopen at the same size (new entry price) reads them again.
    const withRow = memoryStore([{ ...row('1', 'BTC', 'other', NOW - 3_600_000), address: user }]);
    const rowDeps = plain(withRow.store, info);
    fillsReads = 0;
    await modePositionsFor(user, 'testnet', rowDeps);
    await modePositionsFor(user, 'testnet', rowDeps);
    expect(fillsReads).toBe(0);
    entry = '2';
    await modePositionsFor(user, 'testnet', rowDeps);
    expect(fillsReads).toBe(1);
  });

  it('N1 · shares: a fresh row of another group of the same mode no longer refuses a claim the same way, whatever its source', async () => {
    for (const source of ['fill', 'resting', 'reconcile'] as const) {
      const { store } = memoryStore([row('1', 'BTC', 'calls', NOW - 5_000, 'abababababab20', { source, side: 'up' })]);
      const { info } = infoFor({ positions: [{ coin: 'BTC', size: 1 }] });
      const tabB = makeCloid({ mode: 'calls', groupId: 'abababababab21', leg: 0, address: USER });
      expect(await claimCoins(USER, 'testnet', [{ coin: 'BTC', cloid: tabB, side: 'up' }], plain(store, info))).toEqual({ claimed: ['BTC'], refused: [] });
      // The same group may too (its own share).
      const same = makeCloid({ mode: 'calls', groupId: 'abababababab20', leg: 0, address: USER });
      expect((await claimCoins(USER, 'testnet', [{ coin: 'BTC', cloid: same, side: 'up' }], plain(store, info))).claimed).toEqual(['BTC']);
    }
  });
});

describe('positions table · shares (phase 1)', () => {
  const calls = makeCloid({ mode: 'calls', groupId: 'cdcdcdcdcdcd01', leg: 0, address: USER });
  const packs = makeCloid({ mode: 'packs', groupId: 'abababababab01', leg: 0, address: USER });

  it('GET: one view item per share with sizes and entries from the fills; sizes are kept while the positions don’t change', async () => {
    const user = freshUser();
    const callsU = makeCloid({ mode: 'calls', groupId: 'cdcdcdcdcdcd01', leg: 0, address: user });
    const packsU = makeCloid({ mode: 'packs', groupId: 'abababababab01', leg: 0, address: user });
    const { store, live } = memoryStore([
      { ...row('1', 'BTC', 'calls', NOW - 3_600_000, 'cdcdcdcdcdcd01'), address: user },
      { ...row('2', 'BTC', 'packs', NOW - 1_800_000, 'abababababab01'), address: user },
    ]);
    const fills = [
      { coin: 'BTC', cloid: callsU, startPosition: '0', side: 'B', sz: '0.01', px: '100000', time: NOW - 3_500_000 },
      { coin: 'BTC', cloid: packsU, startPosition: '0.01', side: 'B', sz: '0.02', px: '103000', time: NOW - 1_700_000 },
    ];
    const { info, asked } = infoFor({ positions: [{ coin: 'BTC', size: 0.03 }], fills });
    const deps = plain(store, info);
    const first = await modePositionsFor(user, 'testnet', deps, { readFills: true });
    expect(first.map((v) => [v.mode, v.groupId, v.size, v.entryPx])).toEqual([['packs', 'abababababab01', 0.02, 103_000], ['calls', 'cdcdcdcdcdcd01', 0.01, 100_000]]);
    expect(live()).toHaveLength(2);
    // Same positions: no fills read, the sizes come from the last read.
    asked.length = 0;
    const second = await modePositionsFor(user, 'testnet', deps);
    expect(asked.some((a) => a.type === 'userFillsByTime')).toBe(false);
    expect(second.map((v) => v.size)).toEqual([0.02, 0.01]);
    expect((await cachedShares(user, 'testnet'))?.map((s) => [s.mode, s.size])).toEqual([['packs', 0.02], ['calls', 0.01]]);
  });

  it('a share of a closed product goes stale while the others stay', async () => {
    const user = freshUser();
    const callsU = makeCloid({ mode: 'calls', groupId: 'cdcdcdcdcdcd01', leg: 0, address: user });
    const packsU = makeCloid({ mode: 'packs', groupId: 'abababababab01', leg: 0, address: user });
    const { store, closed } = memoryStore([
      { ...row('1', 'BTC', 'calls', NOW - 3_600_000, 'cdcdcdcdcdcd01'), address: user },
      { ...row('2', 'BTC', 'packs', NOW - 1_800_000, 'abababababab01'), address: user },
    ]);
    const fills = [
      { coin: 'BTC', cloid: callsU, startPosition: '0', side: 'B', sz: '0.01', time: NOW - 3_500_000 },
      { coin: 'BTC', cloid: packsU, startPosition: '0.01', side: 'B', sz: '0.02', time: NOW - 1_700_000 },
      // Calls closed its share (tagged, reduce-only).
      { coin: 'BTC', cloid: makeCloid({ mode: 'calls', groupId: 'cdcdcdcdcdcd01', leg: 1, address: user }), startPosition: '0.03', side: 'A', sz: '0.01', time: NOW - 600_000 },
    ];
    const view = await modePositionsFor(user, 'testnet', plain(store, infoFor({ positions: [{ coin: 'BTC', size: 0.02 }], fills }).info), { readFills: true });
    expect(view.map((v) => [v.mode, v.size])).toEqual([['packs', 0.02]]);
    expect(closed).toEqual(['1']);
  });

  it('shareSlice: cached sizes when they add up to the position; else the only row holds it all, several split it', () => {
    const position = { coin: 'BTC', size: 0.03, entryPx: 102_000 };
    const shares = [{ coin: 'BTC', mode: 'calls' as const, groupId: 'cdcdcdcdcdcd01', size: 0.01, entryPx: 100_000 }, { coin: 'BTC', mode: 'packs' as const, groupId: 'abababababab01', size: 0.02, entryPx: 103_000 }];
    expect(shareSlice({ coin: 'BTC', mode: 'packs', groupId: 'abababababab01' }, position, 2, shares)).toEqual({ size: 0.02, entryPx: 103_000 });
    // A row the sizes don't list (a claim that never filled) holds nothing.
    expect(shareSlice({ coin: 'BTC', mode: 'ping', groupId: 'efefefefefef01' }, position, 3, shares)).toBeNull();
    // Sizes from another snapshot (they don't add up): the only row → whole position; two rows → half each.
    const old = [{ ...shares[0], size: 0.005 }];
    expect(shareSlice({ coin: 'BTC', mode: 'calls', groupId: 'cdcdcdcdcdcd01' }, position, 1, old)).toEqual({ size: 0.03, entryPx: 102_000 });
    expect(shareSlice({ coin: 'BTC', mode: 'calls', groupId: 'cdcdcdcdcdcd01' }, position, 2, null)).toEqual({ size: 0.015, entryPx: 102_000 });
  });

  it('record + claim keep two products on one coin as two rows (Calls, then Packs adds the same way)', async () => {
    const { store, live } = memoryStore();
    const { info } = infoFor({ positions: [{ coin: 'BTC', size: 0.01 }] });
    expect((await claimCoins(USER, 'testnet', [{ coin: 'BTC', cloid: calls, side: 'up' }], plain(store, info))).claimed).toEqual(['BTC']);
    expect((await claimCoins(USER, 'testnet', [{ coin: 'BTC', cloid: packs, side: 'up' }], plain(store, info))).claimed).toEqual(['BTC']);
    expect(live().map((r) => [r.mode, r.source, r.side])).toEqual([['calls', 'claim', 'up'], ['packs', 'claim', 'up']]);
    const recorded = await recordFromCloid(USER, 'testnet', packs, plain(store, infoFor({ orderStatus: status('BTC', 'filled', { side: 'B' }), positions: [{ coin: 'BTC', size: 0.02 }] }).info));
    expect(recorded).toEqual({ ok: true, result: 'exists', coin: 'BTC', mode: 'packs' });
    expect(live().map((r) => [r.mode, r.source])).toEqual([['calls', 'claim'], ['packs', 'fill']]);
  });
});
