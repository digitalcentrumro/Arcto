import { describe, expect, it } from 'vitest';
import {
  TWAP_DURATIONS, addTwapRecord, clampTwapMinutes, durationLabel, executedFromFills, parseTwapHistory, parseTwapRecords, pruneTwapRecords, runningTwaps,
  timeLeft, twapAllowed, twapCancelled, twapIdOf, twapLabel, twapOrderParams, twapRecordBody, twapRun, twapSize, type TwapRecord,
} from '../src/lib/markets/twap';

/** Trade v2 "Over time": Hyperliquid TWAP params, progress and attribution (lib/markets/twap.ts). */

const ADDRESS = '0x' + 'a'.repeat(40);
const record = (extra: Partial<TwapRecord> = {}): TwapRecord => ({
  twapId: 7, coin: 'BTC', isBuy: true, size: 0.01, minutes: 60, startedAt: 1_000_000, address: ADDRESS, network: 'testnet', ...extra,
});

describe('TWAP params', () => {
  it('builds Hyperliquid’s twapOrder action: asset, side, size rounded down, minutes, randomize on, never reduce-only', () => {
    const built = twapOrderParams({ asset: 3, isBuy: true, notionalUsd: 500, markPx: 60_000, szDecimals: 5, minutes: 60 });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.params).toEqual({ twap: { a: 3, b: true, s: '0.00833', r: false, m: 60, t: true } });
    expect(built.size).toBe(0.00833);
    const off = twapOrderParams({ asset: 0, isBuy: false, notionalUsd: 50, markPx: 2, szDecimals: 0, minutes: 5, randomize: false });
    expect(off.ok && off.params.twap).toEqual({ a: 0, b: false, s: '25', r: false, m: 5, t: false });
  });

  it('refuses what Hyperliquid would: under $10, outside 5 min–24 h, no price, a size that rounds to 0', () => {
    expect(twapOrderParams({ asset: 1, isBuy: true, notionalUsd: 9, markPx: 10, szDecimals: 2, minutes: 30 })).toEqual({ ok: false, problem: 'At least $10 in size' });
    expect(twapOrderParams({ asset: 1, isBuy: true, notionalUsd: 50, markPx: 10, szDecimals: 2, minutes: 4 })).toEqual({ ok: false, problem: 'From 5 min to 24 h' });
    expect(twapOrderParams({ asset: 1, isBuy: true, notionalUsd: 50, markPx: 10, szDecimals: 2, minutes: 1_441 })).toEqual({ ok: false, problem: 'From 5 min to 24 h' });
    expect(twapOrderParams({ asset: 1, isBuy: true, notionalUsd: 50, markPx: 0, szDecimals: 2, minutes: 30 }).ok).toBe(false);
    expect(twapOrderParams({ asset: -1, isBuy: true, notionalUsd: 50, markPx: 10, szDecimals: 2, minutes: 30 }).ok).toBe(false);
    expect(twapOrderParams({ asset: 1, isBuy: true, notionalUsd: 10, markPx: 100_000, szDecimals: 0, minutes: 30 })).toEqual({ ok: false, problem: 'Too small for this market' });
  });

  it('durations and labels', () => {
    expect(TWAP_DURATIONS.map((d) => d.minutes)).toEqual([5, 30, 60, 240, 1_440]);
    expect(clampTwapMinutes(1)).toBe(5);
    expect(clampTwapMinutes(5_000)).toBe(1_440);
    expect(clampTwapMinutes(Number.NaN)).toBe(5);
    expect(durationLabel(30)).toBe('30 min');
    expect(durationLabel(90)).toBe('1 h 30 min');
    expect(durationLabel(1_440)).toBe('24 h');
    expect(timeLeft(10 * 60_000, 0)).toBe('10 min left');
    expect(timeLeft(200 * 60_000, 0)).toBe('3 h 20 min left');
    expect(timeLeft(0, 5)).toBe('ending');
    expect(twapSize(0.123456, 3)).toBe('0.123');
    expect(twapSize(0.00113, 5)).toBe('0.00113');
  });

  it('testnet-first: only on testnet unless mainnet is allowed (the engine’s guard)', () => {
    expect(twapAllowed({ isTestnet: true }, false)).toBe(true);
    expect(twapAllowed({ isTestnet: false }, false)).toBe(false);
    expect(twapAllowed({ isTestnet: false }, true)).toBe(true);
  });

  it('reads Hyperliquid’s answers', () => {
    expect(twapIdOf({ status: 'ok', response: { type: 'twapOrder', data: { status: { running: { twapId: 77 } } } } })).toBe(77);
    expect(() => twapIdOf({ response: { data: { status: { error: 'Insufficient margin' } } } })).toThrow('Insufficient margin');
    expect(() => twapIdOf(null)).toThrow();
    expect(twapCancelled({ response: { data: { status: 'success' } } })).toBe(true);
    expect(() => twapCancelled({ response: { data: { status: { error: 'Twap was never placed' } } } })).toThrow('Twap was never placed');
  });

  it('attribution: the record call carries the claim’s cloid and the twapId', () => {
    expect(twapRecordBody('0x' + '1'.repeat(32), 42, 'BTC')).toEqual({ action: 'record', cloid: '0x' + '1'.repeat(32), twapId: 42, coin: 'BTC' });
  });
});

describe('TWAP progress', () => {
  it('executed size from the slices’ fills (twapId), progress whole percent, “Over time · 37% done”', () => {
    const fills = [
      { coin: 'BTC', sz: '0.002', twapId: 7 },
      { coin: 'BTC', sz: '0.0017', twapId: 7 },
      { coin: 'BTC', sz: '0.5', twapId: null },
      { coin: 'BTC', sz: '0.1', twapId: 8 },
    ];
    expect(executedFromFills(fills, 7)).toBeCloseTo(0.0037, 10);
    const run = twapRun(record(), { executed: executedFromFills(fills, 7), now: 1_000_000 + 60_000 });
    expect(run.pct).toBe(37);
    expect(run.running).toBe(true);
    expect(run.endsAt).toBe(1_000_000 + 3_600_000);
    expect(twapLabel(run.pct)).toBe('Over time · 37% done');
  });

  it('done at the full size, stopped by its status, or past its end', () => {
    expect(twapRun(record(), { executed: 0.01, now: 1_000_100 })).toMatchObject({ pct: 100, running: false });
    expect(twapRun(record(), { executed: 0.005, status: 'terminated', now: 1_000_100 }).running).toBe(false);
    expect(twapRun(record(), { executed: 0.005, status: 'activated', now: 1_000_100 }).running).toBe(true);
    expect(twapRun(record(), { executed: 0.005, now: 1_000_000 + 3_600_000 + 3 * 60_000 }).running).toBe(false);
    expect(twapRun(record(), { executed: 0.02, now: 1_000_100 }).executed).toBe(0.01);
  });

  it('history: latest row per twapId; merged with this browser’s records; newest first; one coin', () => {
    const history = parseTwapHistory([
      { time: 1_000, twapId: 7, state: { coin: 'BTC', side: 'B', sz: '0.01', executedSz: '0.001', minutes: 60, timestamp: 1_000_000 }, status: { status: 'activated' } },
      { time: 1_500, twapId: 7, state: { coin: 'BTC', side: 'B', sz: '0.01', executedSz: '0.004', minutes: 60, timestamp: 1_000_000 }, status: { status: 'activated' } },
      { time: 1_200, twapId: 9, state: { coin: 'ETH', side: 'A', sz: '1', executedSz: '0.5', minutes: 30, timestamp: 1_100_000 }, status: { status: 'activated' } },
      { time: 1_300, twapId: 3, state: { coin: 'SOL', side: 'B', sz: '10', executedSz: '10', minutes: 5, timestamp: 900_000 }, status: { status: 'finished' } },
      { time: 1, state: { coin: 'BTC' } },
      null,
    ]);
    expect(history.map((row) => row.twapId).sort()).toEqual([3, 7, 9]);
    expect(history.find((row) => row.twapId === 7)?.executed).toBe(0.004);
    expect(history.find((row) => row.twapId === 9)?.isBuy).toBe(false);
    const runs = runningTwaps([record()], history, [{ coin: 'BTC', sz: '0.005', twapId: 7 }], 1_200_000);
    expect(runs.map((run) => run.twapId)).toEqual([9, 7]);
    expect(runs.find((run) => run.twapId === 7)?.pct).toBe(50);
    expect(runningTwaps([record()], history, [], 1_200_000, 'BTC').map((run) => run.twapId)).toEqual([7]);
    expect(parseTwapHistory('nope')).toEqual([]);
  });

  it('this browser’s records: valid ones only, per address and network, newest first, pruned a day after the end', () => {
    const list = addTwapRecord(addTwapRecord([], record()), record({ twapId: 8, address: ADDRESS.toUpperCase().replace('0X', '0x') }));
    expect(list.map((r) => r.twapId)).toEqual([8, 7]);
    expect(list[0].address).toBe(ADDRESS);
    expect(addTwapRecord(list, record({ twapId: 7, size: 1 })).filter((r) => r.twapId === 7)).toHaveLength(1);
    expect(parseTwapRecords([...list, { twapId: 'x' }, null, record({ minutes: 2 })], { address: ADDRESS, network: 'testnet' })).toHaveLength(2);
    expect(parseTwapRecords(list, { address: ADDRESS, network: 'mainnet' })).toEqual([]);
    expect(parseTwapRecords(list, { address: null, network: 'testnet' })).toEqual([]);
    expect(pruneTwapRecords(list, 1_000_000 + 3_600_000 + 86_400_001)).toEqual([]);
    expect(pruneTwapRecords(list, 1_000_000)).toHaveLength(2);
  });
});
