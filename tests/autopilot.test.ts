import { describe, expect, it } from 'vitest';
import { addRule, updateRule, autopilotEngine, cleanSpec, exitPrices, memoryAutopilotStore, replay, sentence, triggered, type Candle, type RuleSpec } from '../src/server/markets-autopilot';
import { WeightBudget, type EngineContext } from '../src/server/worker/core';
import { CLAIM_WEIGHT, claimFresh, filledSize, joinMarginUsd, skippedAgainst } from '../src/server/auto-open';
import type { InsertRow, ModePositionsStore } from '../src/server/markets-positions';
import { makeCloid } from '../src/lib/markets/engine/tags';

const U = '0x00000000000000000000000000000000000000aa';
const SPEC: RuleSpec = { coin: 'BTC', when: 'drops', movePct: 5, isLong: true, usd: 50, leverage: 5, takePct: 10, stopPct: 5 };
const H4 = 4 * 3_600_000;
const series = (closes: number[], wick = 0): Candle[] => closes.map((c, i) => ({ t: i * H4, o: c, h: c * (1 + wick), l: c * (1 - wick), c }));

describe('autopilot rules', () => {
  it('cleans choices and reads as a sentence', () => {
    expect(cleanSpec({ ...SPEC })).toEqual(SPEC);
    expect(cleanSpec({ ...SPEC, coin: 'DOGE' })).toBeNull();
    expect(cleanSpec({ ...SPEC, movePct: 4 })).toBeNull();
    expect(cleanSpec({ ...SPEC, when: 'falls' })).toBeNull();
    expect(sentence(SPEC)).toBe('When BTC drops 5% in a day, go Up $50 at 5×, take +10%, stop −5%');
  });
  it('triggers and exit prices (stake % over leverage)', () => {
    expect(triggered(SPEC, -0.05)).toBe(true);
    expect(triggered(SPEC, -0.049)).toBe(false);
    expect(triggered({ when: 'rises', movePct: 3 }, 0.031)).toBe(true);
    expect(exitPrices(SPEC, 100)).toEqual({ take: 102, stop: 99 });
    expect(exitPrices({ ...SPEC, isLong: false }, 100)).toEqual({ take: 98, stop: 101 });
  });
  it('replay: a win, then a loss, fees included, one at a time', () => {
    // 6 flat, then −6% → enter 94; rises to take 95.88 → win. Wait a day, drop again → stop.
    const closes = [100, 100, 100, 100, 100, 100, 94, 96, 96, 96, 96, 96, 96, 96, 90, 89, 89];
    const r = replay(SPEC, series(closes));
    expect(r.trades.map((t) => t.outcome)).toEqual(['take', 'stop']);
    expect(r.wins).toBe(1); expect(r.losses).toBe(1);
    expect(r.trades[0].pnlUsd).toBeCloseTo(250 * 0.02 - 250 * 0.0009, 2);
    expect(r.worstUsd).toBeLessThan(0);
  });
  it('replay: a candle that touches both counts as the stop', () => {
    const closes = [100, 100, 100, 100, 100, 100, 94, 94];
    const candles = series(closes);
    candles[7] = { t: 7 * H4, o: 94, h: 99, l: 90, c: 94 };
    expect(replay(SPEC, candles).trades[0].outcome).toBe('stop');
  });
});

describe('autopilot engine', () => {
  const ctx = (now: number, mid: number, canTrade = true): EngineContext => ({ network: 'testnet', now, mids: new Map([['BTC', mid]]), budget: new WeightBudget(600, () => now), canTrade, info: async () => ({}) as never });
  it('fires once a day when triggered, logs, honours the kill switch and caps', async () => {
    const store = memoryAutopilotStore();
    const opened: number[] = [];
    const engine = autopilotEngine({ store, network: 'testnet', prevDay: async () => new Map([['BTC', 100]]), open: async (_r, mid) => { opened.push(mid); } });
    await addRule(U, { ...SPEC }, { store, network: 'testnet', now: 0, newId: () => 'r1' });
    await expect(addRule(U, { ...SPEC }, { store, network: 'testnet', now: 0 })).rejects.toMatchObject({ status: 409 });
    await engine.tick(ctx(1e6, 96));
    await engine.tick(ctx(1e6, 94, false));
    expect(opened).toEqual([]);
    await engine.tick(ctx(1e6 + 60_000, 94));
    await engine.tick(ctx(1e6 + 120_000, 93));
    expect(opened).toEqual([94]);
    await engine.tick(ctx(1e6 + 60_000 + 86_400_000, 93));
    expect(opened).toEqual([94, 93]);
    expect((await store.events('testnet', U, 10))[0]).toMatchObject({ ok: true, coin: 'BTC' });
  });
});

describe('automatic opens · shares (claimFresh, phase 1 decision 7)', () => {
  type Insert = Awaited<ReturnType<ModePositionsStore['insert']>>;
  const fakeStore = (answer: Insert = { result: 'saved' }) => {
    const inserted: InsertRow[] = [];
    const released: string[][] = [];
    const store: ModePositionsStore = {
      open: async () => [], close: async () => undefined,
      insert: async (row) => { inserted.push(row); return answer; },
      releaseClaims: async (_a, _n, cloids) => { released.push([...cloids]); return 1; },
    };
    return { store, inserted, released };
  };
  type HlState = { positions?: Array<{ coin: string; szi: string; leverage?: unknown }>; orders?: unknown; active?: unknown; broken?: boolean };
  const hl = (state: HlState) => async <T,>(body: Record<string, unknown>): Promise<T> => {
    if (body.type === 'clearinghouseState') return (state.broken ? null : { assetPositions: (state.positions ?? []).map((position) => ({ position })) }) as T;
    if (body.type === 'frontendOpenOrders') return (state.orders ?? []) as T;
    if (body.type === 'activeAssetData') return state.active as T;
    throw new Error(`unexpected ${String(body.type)}`);
  };
  const cloid = makeCloid({ mode: 'autopilot', groupId: 'abababababab01', leg: 0, address: U });
  const up = { address: U, network: 'testnet' as const, coin: 'BTC', mode: 'autopilot' as const, groupId: 'abababababab01', cloid, side: 'up' as const };
  const isolated = (value: number) => ({ type: 'isolated', value });

  it('a held coin with a legacy whole-position target/stop: refused before any claim (review 6 Dec, finding 5)', async () => {
    const { store, inserted } = fakeStore();
    const state = { positions: [{ coin: 'BTC', szi: '0.5', leverage: isolated(5) }], orders: [{ coin: 'BTC', reduceOnly: true, side: 'A', isPositionTpsl: true }] };
    await expect(claimFresh(hl(state), up, { store })).rejects.toThrow('Remove the old target/stop on BTC first.');
    expect(inserted).toHaveLength(0);
    // A free coin's leftover positionTpsl (nothing to join) doesn't refuse.
    expect((await claimFresh(hl({ orders: state.orders }), up, { store })).joined).toBeNull();
  });

  it('a free coin: a new claim with its side, nothing joined', async () => {
    const { store, inserted } = fakeStore();
    expect((await claimFresh(hl({}), up, { store })).joined).toBeNull();
    expect(inserted[0]).toMatchObject({ coin: 'BTC', mode: 'autopilot', groupId: 'abababababab01', source: 'claim', side: 'up' });
  });

  it('a trade the same way is joined at the coin’s leverage; the other way is skipped with one line', async () => {
    const { store, inserted } = fakeStore();
    expect((await claimFresh(hl({ positions: [{ coin: 'BTC', szi: '0.5', leverage: isolated(10) }] }), up, { store })).joined).toEqual({ leverage: 10, size: 0.5 });
    await expect(claimFresh(hl({ positions: [{ coin: 'BTC', szi: '-0.5', leverage: isolated(10) }] }), up, { store })).rejects.toThrow('You’re Down on BTC. Skipped.');
    expect(skippedAgainst('xyz:GOLD', 'up')).toBe('You’re Up on GOLD. Skipped.');
    // Cross margin can't hold an isolated share: refused.
    await expect(claimFresh(hl({ positions: [{ coin: 'BTC', szi: '0.5', leverage: { type: 'cross', value: 10 } }] }), up, { store })).rejects.toThrow(/cross margin/);
    expect(inserted).toHaveLength(1);
  });

  it('waiting opening orders: the other way (or unreadable) refuse; the same way joins at the coin’s leverage; reduce-only never count', async () => {
    const { store } = fakeStore();
    await expect(claimFresh(hl({ orders: [{ coin: 'BTC', side: 'A', reduceOnly: false }] }), up, { store })).rejects.toThrow('You’re Down on BTC. Skipped.');
    await expect(claimFresh(hl({ orders: [{ coin: 'BTC', reduceOnly: false }] }), up, { store })).rejects.toThrow('Cancel the open orders on BTC first.');
    expect((await claimFresh(hl({ orders: [{ coin: 'BTC', side: 'A', reduceOnly: true }] }), up, { store })).joined).toBeNull();
    expect((await claimFresh(hl({ orders: [{ coin: 'BTC', side: 'B' }], active: { leverage: isolated(3) } }), up, { store })).joined).toEqual({ leverage: 3, size: 0 });
  });

  it('fails closed: unreadable positions or orders open nothing', async () => {
    const { store, inserted } = fakeStore();
    await expect(claimFresh(hl({ broken: true }), up, { store })).rejects.toThrow(/Nothing was opened/);
    await expect(claimFresh(hl({ orders: { error: 'x' } }), up, { store })).rejects.toThrow(/Nothing was opened/);
    await expect(claimFresh(hl({ positions: [{ coin: 'BTC', szi: '0.5' }] }), up, { store })).rejects.toThrow(/leverage/);
    expect(inserted).toHaveLength(0);
  });

  it('the same share twice is refused unless the caller adds to it (Mirror); a fresh claim the other way is skipped', async () => {
    await expect(claimFresh(hl({}), up, { store: fakeStore({ result: 'exists' }).store })).rejects.toThrow('BTC is already open here. Nothing was opened.');
    expect((await claimFresh(hl({}), up, { store: fakeStore({ result: 'exists' }).store, allowExisting: true })).joined).toBeNull();
    await expect(claimFresh(hl({}), up, { store: fakeStore({ result: 'conflict', reason: 'side', ownerSide: 'down', ownerMode: 'calls' }).store })).rejects.toThrow('You’re Down on BTC. Skipped.');
    const { store, released, inserted } = fakeStore();
    const claim = await claimFresh(hl({}), up, { store });
    await claim.release();
    expect(released).toEqual([[cloid]]);
    // After a fill the claim row is confirmed (a 'fill' row of the same share); nothing filled → nothing written.
    await claim.confirm(0);
    await claim.confirm(0.01);
    expect(inserted.map((r) => r.source)).toEqual(['claim', 'fill']);
    expect(inserted[1]).toMatchObject({ coin: 'BTC', mode: 'autopilot', groupId: 'abababababab01', cloid });
  });

  it('margin added after joining a higher leverage; exits sized to what filled', () => {
    expect(joinMarginUsd(500, 2, { leverage: 5, size: 1 })).toBe(150);
    expect(joinMarginUsd(500, 5, { leverage: 2, size: 1 })).toBe(0);
    expect(joinMarginUsd(500, 2, null)).toBe(0);
    expect(filledSize({ status: 'ok', response: { type: 'order', data: { statuses: [{ filled: { totalSz: '0.0042', avgPx: '1', oid: 1 } }] } } })).toBe(0.0042);
    expect(filledSize({ status: 'ok', response: { type: 'order', data: { statuses: [{ resting: { oid: 1 } }] } } })).toBeNull();
    expect(CLAIM_WEIGHT).toBeGreaterThanOrEqual(22);
  });
});

describe('autopilot: owners edit their rules (owner, 7 Dec 2026)', () => {
  it('changes a rule in place, only theirs, one rule per market', async () => {
    const store = memoryAutopilotStore();
    await addRule(U, { ...SPEC }, { store, network: 'testnet', now: 0, newId: () => 'r1' });
    await addRule(U, { ...SPEC, coin: 'ETH' }, { store, network: 'testnet', now: 0, newId: () => 'r2' });
    const edited = await updateRule(U, 'r1', { ...SPEC, movePct: 10, usd: 100 }, { store, network: 'testnet' });
    expect(edited).toMatchObject({ id: 'r1', movePct: 10, usd: 100 });
    expect((await store.mine('testnet', U)).find((r) => r.id === 'r1')).toMatchObject({ movePct: 10, usd: 100, enabled: true });
    await expect(updateRule(U, 'r1', { ...SPEC, coin: 'ETH' }, { store, network: 'testnet' })).rejects.toMatchObject({ status: 409 });
    await expect(updateRule('0x' + 'b'.repeat(40), 'r1', { ...SPEC }, { store, network: 'testnet' })).rejects.toMatchObject({ status: 404 });
  });
});

describe('a failed open, in plain words (8 Dec 2026: "500 Internal Server Error - null" reached the bell)', () => {
  it('transport errors become one sentence; our own reasons stay as they are', async () => {
    const { failureNote } = await import('../src/server/markets-autopilot');
    expect(failureNote(new Error('500 Internal Server Error - null'))).toBe('Hyperliquid didn’t answer in time. Nothing was traded.');
    expect(failureNote(new Error('fetch failed'))).toBe('Hyperliquid didn’t answer in time. Nothing was traded.');
    expect(failureNote(new Error('order 0: Order could not immediately match against any resting orders. asset=135'))).toBe('Not enough buyers or sellers near the price. Nothing was traded.');
    expect(failureNote(new Error('Below the $10 minimum'))).toBe('Below the $10 minimum');
    expect(failureNote('x')).toBe('Couldn’t open. Nothing was traded.');
  });
});
