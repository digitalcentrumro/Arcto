import { describe, expect, it } from 'vitest';
import {
  DAY_MS, PagedReadError, dailyFunding, fmtRate, fundingPaidUsd, latestRate, negativeDays, readTimePaged, userFundingKey, type UserFundingEntry,
} from '../src/lib/markets/hedge/funding';
import {
  buildFundingHistory, FUNDING_CALLS_PER_MIN, FUNDING_SPAN_HOURS, FUNDING_WORST_WEIGHT_PER_MIN, fundingCallWeight, fundingRows, isFundingCoin, isNetworkName, type FundingRowsState,
} from '../src/server/markets-funding';
import { ARCHIVE_UNITS_PER_MIN } from '../src/server/markets-archive';
import { HL_UNITS_GLOBAL_HALF_MIN } from '../src/server/markets-positions';

/** Harvest's funding: 90-day history per day (server, paged 500 at a time), and funding actually paid (userFunding). */

const NOW = Date.UTC(2026, 11, 5, 12, 30);
const hourly = (from: number, hours: number, rate: (i: number) => number) => Array.from({ length: hours }, (_, i) => ({ coin: 'ETH', fundingRate: String(rate(i)), time: from + i * 3_600_000 }));

describe('Per-day funding', () => {
  it('sums each UTC day’s hourly rates; keeps negative days and partial days', () => {
    const today = Math.floor(NOW / DAY_MS) * DAY_MS;
    const rows = [...hourly(today - DAY_MS, 24, () => 0.00001), ...hourly(today, 12, (i) => (i < 6 ? -0.00002 : 0.00001))];
    const days = dailyFunding(rows, NOW);
    expect(days).toHaveLength(2);
    expect(days[0]).toMatchObject({ day: '2026-12-04', hours: 24 });
    expect(days[0].rate).toBeCloseTo(0.00024);
    expect(days[1]).toMatchObject({ day: '2026-12-05', hours: 12 });
    expect(days[1].rate).toBeCloseTo(-0.00006);
    expect(negativeDays(days)).toBe(1);
  });
  it('only the last 90 days, nothing from the future, bad rows skipped', () => {
    const today = Math.floor(NOW / DAY_MS) * DAY_MS;
    const rows = [{ fundingRate: '0.1', time: today - 90 * DAY_MS }, { fundingRate: 'x', time: today }, { fundingRate: '0.1', time: NOW + 3_600_000 }, { fundingRate: '0.00001', time: today - 89 * DAY_MS }];
    expect(dailyFunding(rows, NOW).map((d) => d.day)).toEqual(['2026-09-07']);
  });
  it('latest hourly rate; rate text', () => {
    expect(latestRate([{ fundingRate: '0.1', time: 1 }, { fundingRate: '0.0000125', time: 5 }])).toBe(0.0000125);
    expect(latestRate([])).toBeNull();
    expect(fmtRate(0.0000125)).toBe('+0.0013%');
    expect(fmtRate(-0.0001)).toBe('−0.0100%');
    expect(fmtRate(null)).toBe('–');
  });
});

describe('Paged reads (500 rows a call)', () => {
  it('pages from 1 ms after the last row until a short page', async () => {
    const all = hourly(0, 1_234, () => 0.00001);
    const starts: number[] = [];
    const rows = await readTimePaged((start) => { starts.push(start); return Promise.resolve(all.filter((r) => r.time >= start).slice(0, 500)); }, 0, { key: (r) => String(r.time) });
    expect(rows).toHaveLength(1_234);
    expect(starts).toEqual([0, 499 * 3_600_000 + 1, 999 * 3_600_000 + 1]);
  });
  it('fails closed: an answer that is not a list, or too many pages', async () => {
    await expect(readTimePaged(() => Promise.resolve({ error: 1 }), 0)).rejects.toBeInstanceOf(PagedReadError);
    const full = hourly(0, 500, () => 0);
    let n = 0;
    await expect(readTimePaged(() => Promise.resolve(full.map((r) => ({ ...r, time: r.time + (n++) * 1e12 }))), 0, { maxPages: 2 })).rejects.toBeInstanceOf(PagedReadError);
  });
});

describe('Funding actually paid', () => {
  const entry = (coin: string, usdc: number, szi: number, time: number): UserFundingEntry => ({ time, hash: `0x${time}`, delta: { type: 'funding', coin, usdc: String(usdc), szi: String(szi), fundingRate: '0.00001' } });
  it('sums what the SHORT on the coin received or paid since it opened (losses included)', () => {
    const rows = [entry('ETH', 0.5, -1, 100), entry('ETH', -0.2, -1, 200), entry('ETH', 9, 1, 300), entry('BTC', 4, -1, 300), entry('ETH', 7, -1, 50)];
    expect(fundingPaidUsd(rows, 'ETH', 100)).toEqual({ usd: 0.3, payments: 2 });
    expect(fundingPaidUsd([], 'ETH', 0)).toEqual({ usd: 0, payments: 0 });
  });
  it('a payment is identified by time, hash and coin', () => {
    expect(userFundingKey(entry('ETH', 1, -1, 5))).toBe('5|0x5|ETH');
  });
});

describe('Server: 90-day history (server/markets-funding.ts)', () => {
  it('reads fundingHistory from 89 days before today on the asked network in 300-hour spans, per day', async () => {
    const calls: Array<{ network: string; body: Record<string, unknown> }> = [];
    const start = Math.floor(NOW / DAY_MS) * DAY_MS - 89 * DAY_MS;
    const all = hourly(start, 89 * 24 + 12, (i) => (i % 48 < 24 ? 0.00001 : -0.000005));
    const history = await buildFundingHistory('ETH', 'testnet', {
      now: () => NOW,
      fetchInfo: async (network, body) => { calls.push({ network, body }); return all.filter((r) => r.time >= Number(body.startTime) && r.time <= Number(body.endTime)).slice(0, 500); },
    });
    expect(calls[0]).toEqual({ network: 'testnet', body: { type: 'fundingHistory', coin: 'ETH', startTime: start, endTime: start + 300 * 3_600_000 - 1 } });
    expect(calls).toHaveLength(8);
    expect(calls.at(-1)?.body.endTime).toBe(NOW);
    expect(history).toMatchObject({ coin: 'ETH', network: 'testnet', hours: all.length, negativeDays: 45 });
    expect(history.days).toHaveLength(90);
    expect(history.nowRate).toBeCloseTo(-0.000005); // today (odd day, partial) is a negative one
  });
  it('only Harvest’s coins and the two networks', async () => {
    expect(isFundingCoin('ETH')).toBe(true);
    expect(isFundingCoin('DOGE')).toBe(false);
    expect(isFundingCoin('eth')).toBe(false);
    expect(isNetworkName('testnet')).toBe(true);
    expect(isNetworkName('devnet')).toBe(false);
    await expect(buildFundingHistory('DOGE', 'mainnet', { fetchInfo: async () => [] })).rejects.toThrow();
  });
  it('a refresh reads only the hours after the newest known row; rows outside the window are dropped', async () => {
    const start = Math.floor(NOW / DAY_MS) * DAY_MS - 89 * DAY_MS;
    const hour = Math.floor(NOW / 3_600_000) * 3_600_000;
    const known: Array<[number, number]> = [[start - 3_600_000, 0.5], [hour - 3_600_000, 0.00001], [hour - 2 * 3_600_000, 0.00002]];
    const starts: number[] = [];
    const rows = await fundingRows('ETH', 'mainnet', {
      now: () => NOW,
      fetchInfo: async (_network, body) => { starts.push(Number(body.startTime)); return [{ coin: 'ETH', fundingRate: '0.00003', time: hour }]; },
    }, known);
    expect(starts).toEqual([hour - 3_600_000 + 1]);
    expect(rows).toEqual([[hour - 2 * 3_600_000, 0.00002], [hour - 3_600_000, 0.00001], [hour, 0.00003]]);
  });

  it('a cold start that runs out of budget keeps what it read: the next request goes on from there', async () => {
    const start = Math.floor(NOW / DAY_MS) * DAY_MS - 89 * DAY_MS;
    const all = hourly(start, 89 * 24 + 12, () => 0.00001);
    const answer = (body: Record<string, unknown>) => all.filter((r) => r.time >= Number(body.startTime) && r.time <= Number(body.endTime));
    let saved: FundingRowsState | null = null;
    const save = (state: FundingRowsState) => { saved = state; };
    let calls = 0;
    // Tick 1: the budget allows two calls, the third fails (429 / budget wait).
    await expect(fundingRows('ETH', 'mainnet', { now: () => NOW, save, fetchInfo: async (_n, body) => { calls += 1; if (calls > 2) throw new Error('Hyperliquid budget: wait 40s'); return answer(body); } }))
      .rejects.toThrow(/budget/);
    expect(saved!.rows).toHaveLength(600);
    expect(saved!.through).toBe(start + 600 * 3_600_000 - 1);
    // Tick 2: starts right after what was saved (no span read twice) and finishes the window.
    const starts: number[] = [];
    const rows = await fundingRows('ETH', 'mainnet', { now: () => NOW, save, fetchInfo: async (_n, body) => { starts.push(Number(body.startTime)); return answer(body); } }, saved!);
    expect(starts[0]).toBe(start + 600 * 3_600_000);
    expect(starts).toHaveLength(6);
    expect(rows).toHaveLength(all.length);
    expect(saved!.rows).toHaveLength(all.length);
  });

  it('a span with no rows still counts as read (a gap never makes warm-up repeat itself)', async () => {
    const start = Math.floor(NOW / DAY_MS) * DAY_MS - 89 * DAY_MS;
    let saved: FundingRowsState | null = null;
    let calls = 0;
    await expect(fundingRows('ETH', 'mainnet', { now: () => NOW, save: (s) => { saved = s; }, fetchInfo: async () => { calls += 1; if (calls > 1) throw new Error('429'); return []; } }))
      .rejects.toThrow('429');
    expect(saved).toEqual({ rows: [], through: start + 300 * 3_600_000 - 1 });
    // The newest stretch counts only up to its newest row (late rows are read again next time).
    const fresh = await fundingRows('ETH', 'mainnet', { now: () => NOW, save: (s) => { saved = s; }, fetchInfo: async (_n, body) => hourly(Number(body.startTime), 1, () => 0.00001).filter((r) => r.time <= Number(body.endTime)) }, { rows: [], through: NOW - 2 * 3_600_000 });
    expect(fresh).toHaveLength(1);
    expect(saved!.through).toBe(NOW - 2 * 3_600_000 + 1);
  });

  it('weight: funding stays small enough that the server is under ~1,100 a minute with positions and the archive', () => {
    expect(FUNDING_CALLS_PER_MIN).toBe(1);
    // A span of 300 hours answers at most 300 hourly rows: 20 + 15 weight.
    expect(fundingCallWeight(FUNDING_SPAN_HOURS)).toBe(35);
    expect(fundingCallWeight(500)).toBe(45);
    expect(FUNDING_WORST_WEIGHT_PER_MIN).toBe(70);
    const positionsWorst = 3 * HL_UNITS_GLOBAL_HALF_MIN * 20; // three 30 s windows in any minute
    const archive = ARCHIVE_UNITS_PER_MIN * 20;
    expect(positionsWorst).toBe(780);
    expect(archive).toBe(240);
    expect(positionsWorst + archive + FUNDING_WORST_WEIGHT_PER_MIN).toBeLessThan(1_100);
  });
});
