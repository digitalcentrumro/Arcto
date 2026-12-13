import { afterEach, describe, expect, it } from 'vitest';
import {
  FILLS_READ_MAX, HEAVY_MAX, NOTE_MAX, TRADE_ID_RE, buildTrades, heavyCache, withHeavySlot, cleanMood, cleanNote, isPerpCoin, logbookFor, memoryNotesStore, setLogbookReadersForTests, setNotesStoreForTests,
  type FillRow, type FundingRow,
} from '../src/server/markets-logbook';

const H = 3_600_000;
const T0 = Date.UTC(2026, 10, 2, 9);
let tid = 100;
const fill = (time: number, side: 'B' | 'A', sz: number, startPosition: number | null, extra: Partial<FillRow> = {}): FillRow => ({
  tid: String(tid++), coin: 'BTC', px: 100_000, sz, side, time, fee: 1, feeToken: 'USDC', closedPnl: 0, mode: null, dir: null, oid: null,
  liquidation: false, startPosition, ...extra,
});

describe('buildTrades', () => {
  it('one round trip: open, add, close → one trade with pnl − fees + funding', () => {
    const fills = [
      fill(T0, 'B', 0.1, 0, { mode: 'calls' }),
      fill(T0 + H, 'B', 0.1, 0.1),
      fill(T0 + 5 * H, 'A', 0.2, 0.2, { closedPnl: 40 }),
    ];
    const funding: FundingRow[] = [
      { coin: 'BTC', time: T0 + 2 * H, usdc: -1.5 }, { coin: 'BTC', time: T0 + 3 * H, usdc: 0.5 },
      { coin: 'BTC', time: T0 + 9 * H, usdc: -9 }, // after the close: not this trade's
      { coin: 'ETH', time: T0 + 2 * H, usdc: -9 },
    ];
    const { closed, open } = buildTrades(fills, funding);
    expect(open).toBe(0);
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({
      id: fills[0].tid, coin: 'BTC', side: 'long', mode: 'calls', openedAt: T0, closedAt: T0 + 5 * H, size: 0.2,
      pnl: 40, fees: 3, funding: -1, result: 36, fills: 3, liquidated: false,
    });
  });

  it('losses stay losses; shorts and partial closes add up', () => {
    const fills = [
      fill(T0, 'A', 1, 0, { coin: 'ETH' }),
      fill(T0 + H, 'B', 0.5, -1, { coin: 'ETH', closedPnl: -20 }),
      fill(T0 + 2 * H, 'B', 0.5, -0.5, { coin: 'ETH', closedPnl: -30, liquidation: true }),
    ];
    const [trade] = buildTrades(fills).closed;
    expect(trade).toMatchObject({ side: 'short', pnl: -50, fees: 3, result: -53, liquidated: true, size: 1 });
  });

  it('a flip closes one trade and opens the next in the same fill (fee split by size)', () => {
    const fills = [
      fill(T0, 'B', 1, 0),
      fill(T0 + H, 'A', 3, 1, { closedPnl: 10, fee: 3, dir: 'Long > Short' }),
      fill(T0 + 2 * H, 'B', 2, -2, { closedPnl: -4, fee: 2 }),
    ];
    const { closed } = buildTrades(fills);
    expect(closed).toHaveLength(2);
    expect(closed[0]).toMatchObject({ side: 'long', pnl: 10, fees: 2, result: 8, closedAt: T0 + H });
    expect(closed[1]).toMatchObject({ id: `${fills[1].tid}f`, side: 'short', openedAt: T0 + H, pnl: -4, fees: 4, result: -8 });
    expect(TRADE_ID_RE.test(closed[1].id)).toBe(true);
  });

  it('a trade opened before the archive has no open time (hold never guessed) and gets no funding', () => {
    const fills = [fill(T0, 'A', 0.5, 0.5, { closedPnl: 12 })];
    const { closed } = buildTrades(fills, [{ coin: 'BTC', time: T0 - H, usdc: 5 }]);
    expect(closed[0]).toMatchObject({ openedAt: null, side: 'long', pnl: 12, funding: 0, result: 11 });
  });

  it('a trade opened before the archive still gets funding paid after its first archived fill', () => {
    const fills = [fill(T0, 'B', 0.5, 0.5), fill(T0 + 4 * H, 'A', 1, 1, { closedPnl: 12 })];
    const funding: FundingRow[] = [{ coin: 'BTC', time: T0 - H, usdc: 5 }, { coin: 'BTC', time: T0 + 2 * H, usdc: -2 }];
    expect(buildTrades(fills, funding).closed[0]).toMatchObject({ openedAt: null, firstFillAt: T0, funding: -2, result: 8 });
  });

  it('fills at the same time sort by tid as numbers (shorter tid first)', () => {
    const close = fill(T0, 'A', 1, 1, { tid: '100', closedPnl: 3 });
    const open = fill(T0, 'B', 1, 0, { tid: '99' });
    const { closed, open: stillOpen } = buildTrades([close, open]);
    expect(stillOpen).toBe(0);
    expect(closed[0]).toMatchObject({ id: '99', openedAt: T0, pnl: 3 });
  });

  it('still-open trades are counted, not listed; spot fills are ignored', () => {
    const fills = [fill(T0, 'B', 1, 0), fill(T0, 'B', 5, 0, { coin: '@107' }), fill(T0, 'A', 5, 5, { coin: 'PURR/USDC', closedPnl: 3 })];
    expect(buildTrades(fills)).toEqual({ closed: [], open: 1 });
    expect(isPerpCoin('xyz:NVDA')).toBe(true);
    expect(isPerpCoin('@1')).toBe(false);
  });

  it('fees in other tokens are not counted as dollars', () => {
    const fills = [fill(T0, 'B', 1, 0, { feeToken: 'HYPE', fee: 0.2 }), fill(T0 + H, 'A', 1, 1, { closedPnl: 5 })];
    expect(buildTrades(fills).closed[0]).toMatchObject({ fees: 1, result: 4 });
  });
});

describe('notes', () => {
  it('cleans notes and moods', () => {
    expect(cleanNote('  calm entry\r\nheld\u0007 ')).toBe('calm entry\nheld');
    expect(cleanNote(undefined)).toBe('');
    expect(cleanNote(5)).toBeNull();
    expect(cleanNote('x'.repeat(NOTE_MAX + 50))).toHaveLength(NOTE_MAX);
    expect(cleanMood(3)).toBe(3);
    expect(cleanMood(null)).toBeNull();
    expect(cleanMood(0)).toBeNull();
    expect(cleanMood(6)).toBeUndefined();
    expect(cleanMood('3')).toBeUndefined();
    expect(TRADE_ID_RE.test('123; drop')).toBe(false);
  });

  it('memory store saves, lists per address and network, deletes when empty', async () => {
    const store = memoryNotesStore();
    await store.save('testnet', '0xa', '1', 'note', 4);
    await store.save('mainnet', '0xa', '2', '', 2);
    expect(Object.keys(await store.list('testnet', '0xa'))).toEqual(['1']);
    expect((await store.list('mainnet', '0xa'))['2'].mood).toBe(2);
    expect(await store.list('testnet', '0xb')).toEqual({});
    await store.save('testnet', '0xa', '1', '', null);
    expect(await store.count('testnet', '0xa')).toBe(0);
  });
});

describe('logbookFor', () => {
  afterEach(() => { setLogbookReadersForTests(null); setNotesStoreForTests(null); });

  it('reads funding only from the first fill read; reuses rebuilt trades for one archive version; notes stay fresh', async () => {
    const A = '0x' + 'c'.repeat(40);
    const rows = [fill(T0, 'B', 1, 0), fill(T0 + H, 'A', 1, 1, { closedPnl: 7 })];
    let reads = 0; const fundingFrom: Array<number | undefined> = [];
    setLogbookReadersForTests({
      fills: async () => { reads += 1; return rows; },
      funding: async (_db, _n, _a, range = {}) => { fundingFrom.push(range.from); return []; },
    });
    const notes = memoryNotesStore();
    setNotesStoreForTests(notes);
    const first = await logbookFor('testnet', A, 'v1');
    await notes.save('testnet', A, first.trades[0].id, 'later note', 3);
    const second = await logbookFor('testnet', A, 'v1');
    expect(reads).toBe(1);
    expect(fundingFrom).toEqual([T0]);
    expect(second.notes[first.trades[0].id]).toMatchObject({ note: 'later note', mood: 3 });
    expect(second).toMatchObject({ fillsCapped: false, from: null, truncated: false });
    await logbookFor('testnet', A, 'v2');
    expect(reads).toBe(2);
  });

  it('says so when the archive holds more fills than one read', async () => {
    const A = '0x' + 'd'.repeat(40);
    const many = Array.from({ length: FILLS_READ_MAX }, (_, i) => fill(T0 + i, i % 2 ? 'A' : 'B', 1, i % 2 ? 1 : 0));
    setLogbookReadersForTests({ fills: async () => many, funding: async () => [] });
    setNotesStoreForTests(memoryNotesStore());
    const data = await logbookFor('testnet', A);
    expect(data.fillsCapped).toBe(true);
    expect(data.from).toBe(T0);
    expect(data.truncated).toBe(true);
    expect(data.trades.length).toBeLessThanOrEqual(20_000);
  });

  it('reads only the given address and network, and joins notes', async () => {
    const asked: string[] = [];
    const A = '0x' + 'a'.repeat(40);
    const rows = [fill(T0, 'B', 1, 0), fill(T0 + H, 'A', 1, 1, { closedPnl: 7 })];
    setLogbookReadersForTests({
      fills: async (_db, network, address) => { asked.push(`${network}:${address}`); return rows; },
      funding: async () => [],
    });
    const notes = memoryNotesStore();
    setNotesStoreForTests(notes);
    const first = await logbookFor('testnet', A.toUpperCase().replace('0X', '0x'));
    await notes.save('testnet', A, first.trades[0].id, 'took profit', 5);
    const data = await logbookFor('testnet', A);
    expect(asked).toEqual([`testnet:${A}`, `testnet:${A}`]);
    expect(data.trades).toHaveLength(1);
    expect(data.trades[0].result).toBe(5);
    expect(data.notes[data.trades[0].id]).toMatchObject({ note: 'took profit', mood: 5 });
  });
});

describe('heavy reads', () => {
  it('one load per key at a time, kept for its TTL, oldest dropped past max', async () => {
    let clock = 0; let loads = 0;
    const cache = heavyCache<number>(2, 1_000, () => clock);
    const load = async () => { loads += 1; return loads; };
    const [a, b] = await Promise.all([cache.get('k', load), cache.get('k', load)]);
    expect([a, b, loads]).toEqual([1, 1, 1]);
    expect(await cache.get('k', load)).toBe(1);
    clock = 1_001;
    expect(await cache.get('k', load)).toBe(2);
    await cache.get('x', load); await cache.get('y', load);
    expect(await cache.get('k', load)).toBe(5); // dropped: oldest past max
    expect(await cache.get('z', load, () => false)).toBe(6);
    expect(await cache.get('z', load)).toBe(7); // not kept
  });

  it('at most HEAVY_MAX loads run at once', async () => {
    let running = 0; let peak = 0;
    const job = () => withHeavySlot(async () => {
      running += 1; peak = Math.max(peak, running);
      await new Promise((resolve) => { setTimeout(resolve, 5); });
      running -= 1;
    });
    await Promise.all(Array.from({ length: 6 }, job));
    expect(peak).toBe(HEAVY_MAX);
  });
});
