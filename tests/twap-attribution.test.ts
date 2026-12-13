import { describe, expect, it } from 'vitest';
import { computeShares, twapTags } from '../src/lib/markets/engine/shares';
import { reconcile, type HlFill } from '../src/lib/markets/engine/ownership';
import { makeCloid } from '../src/lib/markets/engine/tags';
import type { ModePosition } from '../src/lib/markets/engine/types';
import {
  RECORD_MAX_AGE_MS, recordTwap, twapFromHistory,
  type InfoFn, type ModePositionsStore, type ModeRow, type PositionsDeps, type Side,
} from '../src/server/markets-positions';

/** Trade v2 "Over time": a TWAP's slice fills (no cloid) count as the share that recorded its twapId. */

const A = '0x00000000000000000000000000000000000000aa';
const B = '0x00000000000000000000000000000000000000bb';
const G1 = '11111111111111';
const G2 = '22222222222222';
const NOW = 1_765_000_000_000;
const cloidOf = (groupId = G1, mode: 'calls' | 'packs' = 'calls', address = A) => makeCloid({ mode, groupId, leg: 0, address });
let tid = 0;
const slice = (start: number, side: 'B' | 'A', sz: number, time: number, twapId: number | null, coin = 'BTC'): HlFill => ({ coin, startPosition: String(start), side, sz: String(sz), time, cloid: null, twapId, tid: ++tid, px: '100' });
const row = (extra: Partial<ModePosition> = {}): ModePosition => ({ address: A, coin: 'BTC', mode: 'calls', groupId: G1, openedAt: 1, source: 'fill', ...extra });

describe('engine · TWAP slices tagged through their share row', () => {
  it('slices with a recorded twapId grow that share; others stay "other"', () => {
    const fills = [slice(0, 'B', 1, 10, 7), slice(1, 'B', 1, 40, 7), slice(2, 'B', 1, 70, 9)];
    const shares = computeShares({ address: A, positions: [{ coin: 'BTC', size: 3 }], fills, rows: [row({ twapIds: [7] })] }).get('BTC')!;
    expect(shares.map((s) => [s.mode, s.groupId, s.size])).toEqual([['calls', G1, 2], ['other', null, 1]]);
  });

  it('a cloid fill and a TWAP of the same share add up; the twapId is per coin', () => {
    const fills = [
      { ...slice(0, 'B', 1, 10, null), cloid: cloidOf() },
      slice(1, 'B', 2, 40, 7),
      slice(0, 'A', 1, 50, 7, 'ETH'),
    ];
    const all = computeShares({ address: A, positions: [{ coin: 'BTC', size: 3 }, { coin: 'ETH', size: -1 }], fills, twapRows: [row({ twapIds: [7] })] });
    expect(all.get('BTC')!.map((s) => [s.mode, s.size])).toEqual([['calls', 3]]);
    expect(all.get('ETH')!.map((s) => s.mode)).toEqual(['other']);
  });

  it('"other" rows and invalid ids never tag; the first row of a twapId wins', () => {
    const tags = twapTags([
      row({ mode: 'other', groupId: undefined, twapIds: [1] }),
      row({ twapIds: [-1, 2.5] as number[] }),
      row({ groupId: G2, mode: 'packs', twapIds: [3] }),
      row({ twapIds: [3] }),
    ]);
    expect([...tags.entries()]).toEqual([['BTC|3', { mode: 'packs', groupId: G2 }]]);
  });

  it('twapRows only tag: an unattributed position stays "other"', () => {
    const shares = computeShares({ address: A, positions: [{ coin: 'BTC', size: 1 }], fills: [], twapRows: [row({ twapIds: [7] })] }).get('BTC')!;
    expect(shares[0]).toMatchObject({ mode: 'other', unattributed: true });
  });

  it('the server reconcile keeps the TWAP share row and shows its twapIds', () => {
    const rows = [row({ openedAt: 5, twapIds: [7] })];
    const result = reconcile({ address: A, rows, positions: [{ coin: 'BTC', size: 2 }], fills: [slice(0, 'B', 1, 10, 7), slice(1, 'B', 1, 40, 7)], now: NOW });
    expect(result.stale).toEqual([]);
    expect(result.view).toEqual([expect.objectContaining({ coin: 'BTC', mode: 'calls', groupId: G1, size: 2, twapIds: [7] })]);
  });
});

/* ---------- server: recordTwap ---------- */

type Row = ModeRow & { side?: Side; addCloid?: string };
function memoryStore(initial: Row[]) {
  const rows = [...initial];
  const store: ModePositionsStore = {
    async open(address, network) { return rows.filter((r) => r.address === address && r.network === network); },
    async insert() { return { result: 'saved' }; },
    async close() {},
    async releaseClaims() { return 0; },
    async recordTwap({ address, network, coin, cloid, side, twapId }) {
      const target = rows.find((r) => r.address === address && r.network === network && r.coin === coin && r.mode !== 'other'
        && (r.cloid === cloid || r.addCloid === cloid) && (!r.side || r.side === side));
      if (!target) return false;
      if (rows.some((r) => r !== target && r.address === address && r.network === network && r.twapIds?.includes(twapId))) return false;
      target.twapIds = [...new Set([...(target.twapIds ?? []), twapId])];
      if (target.source === 'claim') target.source = 'fill';
      return true;
    },
  };
  return { store, rows };
}
const history = (twapId: number, extra: Record<string, unknown> = {}) => [{
  time: Math.floor((NOW - 5_000) / 1000), twapId,
  state: { coin: 'BTC', side: 'B', sz: '1', executedSz: '0', executedNtl: '0', minutes: 30, randomize: true, reduceOnly: false, timestamp: NOW - 5_000, user: A, ...extra },
  status: { status: 'activated' },
}];
function deps(store: ModePositionsStore, answer: unknown) {
  const asked: Array<Record<string, unknown>> = [];
  const info: InfoFn = async <T>(_network: string, body: Record<string, unknown>) => { asked.push(body); return answer as T; };
  return { deps: { store, info, now: () => NOW, cache: false, limit: false, budget: false } satisfies PositionsDeps, asked };
}
const CLAIM = cloidOf().toLowerCase();
const claimRow = (extra: Partial<Row> = {}): Row => ({ id: '1', address: A, network: 'testnet', coin: 'BTC', mode: 'calls', groupId: G1, cloid: CLAIM, openedAt: NOW - 6_000, source: 'claim', side: 'up', ...extra });

describe('server · recordTwap (verified on twapHistory)', () => {
  it('stores the twapId on the claimed row and confirms it', async () => {
    const { store, rows } = memoryStore([claimRow()]);
    const { deps: d, asked } = deps(store, history(42));
    expect(await recordTwap(A, 'testnet', CLAIM, 42, d, 'BTC')).toEqual({ ok: true, result: 'saved', coin: 'BTC', mode: 'calls', twapId: 42 });
    expect(asked).toEqual([{ type: 'twapHistory', user: A }]);
    expect(rows[0]).toMatchObject({ twapIds: [42], source: 'fill' });
  });

  it('an add claim (add cloid) records on the existing share', async () => {
    const add = makeCloid({ mode: 'calls', groupId: G1, leg: 1, address: A }).toLowerCase();
    const { store, rows } = memoryStore([claimRow({ source: 'fill', cloid: 'x', addCloid: add, twapIds: [3] })]);
    expect(await recordTwap(A, 'testnet', add, 42, deps(store, history(42)).deps)).toMatchObject({ ok: true });
    expect(rows[0].twapIds).toEqual([3, 42]);
  });

  it('refuses what it cannot prove', async () => {
    const run = (answer: unknown, extra: { cloid?: string; twapId?: number; coin?: string; rows?: Row[] } = {}) => {
      const { store } = memoryStore(extra.rows ?? [claimRow()]);
      return recordTwap(A, 'testnet', extra.cloid ?? CLAIM, extra.twapId ?? 42, deps(store, answer).deps, extra.coin);
    };
    expect(await run(history(42), { cloid: cloidOf(G1, 'calls', B) })).toEqual({ ok: false, error: 'not-ours' });
    expect(await run(history(41))).toEqual({ ok: false, error: 'not-found' });
    expect(await run(history(42, { user: B }))).toEqual({ ok: false, error: 'not-found' });
    expect(await run(history(42), { coin: 'ETH' })).toMatchObject({ ok: false, error: 'not-found' });
    expect(await run(history(42, { reduceOnly: true }))).toMatchObject({ ok: false, error: 'not-opening' });
    expect(await run(history(42, { timestamp: NOW - RECORD_MAX_AGE_MS - 1 }))).toMatchObject({ ok: false, error: 'too-old' });
    // The claim says Up; a selling TWAP doesn't fit it. Another coin's claim doesn't either.
    expect(await run(history(42, { side: 'A' }))).toMatchObject({ ok: false, error: 'not-found' });
    expect(await run(history(42, { coin: 'ETH' }))).toMatchObject({ ok: false, error: 'not-found' });
    // A TWAP already recorded on another share.
    expect(await run(history(42), { rows: [claimRow(), claimRow({ id: '2', coin: 'BTC', groupId: G2, cloid: 'y', twapIds: [42] })] })).toMatchObject({ ok: false, error: 'not-found' });
    expect(await run(null)).toEqual({ ok: false, error: 'not-found' });
  });

  it('twapFromHistory takes the latest status row', () => {
    const raw = [...history(5), { ...history(5)[0], time: history(5)[0].time + 60, state: { ...history(5)[0].state, coin: 'ETH' } }, { twapId: 5 }, 'x'];
    expect(twapFromHistory(raw, 5)).toMatchObject({ twapId: 5, coin: 'ETH', isBuy: true, reduceOnly: false, user: A });
    expect(twapFromHistory(raw, 6)).toBeNull();
  });
});
