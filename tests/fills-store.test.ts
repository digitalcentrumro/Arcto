import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type Raw = { coin: string; px: string; sz: string; side: 'A' | 'B'; time: number; startPosition: string; dir: string; closedPnl: string; hash: string; oid: number; crossed: boolean; fee: string; tid: number; feeToken: string; twapId: number | null };
const calls: Array<{ type: string; args: Record<string, unknown> }> = [];
let history: Raw[] = [];

vi.mock('../src/lib/hyperliquid', () => ({
  hlInfo: {
    async userFills() { calls.push({ type: 'userFills', args: {} }); return [...history].sort((a, b) => b.time - a.time).slice(0, 2000); },
    async userFillsByTime(args: { startTime: number; endTime?: number; reversed?: boolean }) {
      calls.push({ type: 'userFillsByTime', args });
      const inRange = history.filter((f) => f.time >= args.startTime && (args.endTime == null || f.time <= args.endTime));
      return inRange.sort((a, b) => (args.reversed ? b.time - a.time : a.time - b.time)).slice(0, 2000);
    },
  },
}));

const { refreshFills, ensureFillsSince, mergeFills, toStoreFill, resetFillsStores } = await import('../src/lib/fills-store');
const { orderIds } = await import('../src/lib/order-meta');

const fill = (tid: number, time: number, coin = 'BTC'): Raw => ({ coin, px: '100', sz: '1', side: 'B', time, startPosition: '0', dir: 'Open Long', closedPnl: '0', hash: `0x${'0'.repeat(64)}`, oid: tid, crossed: true, fee: '0.05', tid, feeToken: 'USDC', twapId: null });
const USER = '0x0000000000000000000000000000000000000abc' as const;

beforeEach(() => { resetFillsStores(); calls.length = 0; history = []; });

describe('fills store', () => {
  it('keeps one copy per tid, newest first', () => {
    const a = toStoreFill(fill(1, 10) as never);
    const b = toStoreFill(fill(2, 20) as never);
    const a2 = { ...a, px: 101 };
    expect(mergeFills([a, b], [a2]).map((f) => [f.tid, f.px])).toEqual([[2, 100], [1, 101]]);
  });

  it('leaves spot out and reads only what is new after the first load', async () => {
    history = [fill(1, 1000), fill(2, 2000, '@107'), fill(3, 3000)];
    expect((await refreshFills(USER)).map((f) => f.tid)).toEqual([3, 1]);
    history.push(fill(4, 3000), fill(5, 4000));
    expect((await refreshFills(USER)).map((f) => f.tid)).toEqual([5, 4, 3, 1]);
    const incremental = calls.filter((c) => c.type === 'userFillsByTime');
    expect(incremental[0].args.startTime).toBe(3000);
  });

  it('pages back with reversed reads until it reaches the asked time', async () => {
    history = Array.from({ length: 4500 }, (_, i) => fill(i + 1, (i + 1) * 10));
    const first = await refreshFills(USER);
    expect(first.length).toBe(2000);
    const { fills, reaches } = await ensureFillsSince(USER, 100);
    expect(reaches).toBe(true);
    expect(fills.at(-1)!.time).toBe(100);
    // Besides the forward refresh (startTime = newest), every older page is read newest-first.
    expect(calls.filter((c) => c.type === 'userFillsByTime' && c.args.endTime != null).every((c) => c.args.reversed)).toBe(true);
    expect(calls.filter((c) => c.args.reversed).length).toBeGreaterThan(0);
  });

  it('does not page when the first load already had everything', async () => {
    history = [fill(1, 1000), fill(2, 2000)];
    await refreshFills(USER);
    const { reaches } = await ensureFillsSince(USER, 0);
    expect(reaches).toBe(true);
    expect(calls.filter((c) => c.args.reversed)).toHaveLength(0);
  });

  it('reads recorded Hyperliquid fills with their position fields', () => {
    const raw = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'hl', 'fills-0.json'), 'utf8')) as Raw[];
    const mapped = raw.map((f) => toStoreFill(f as never));
    expect(mapped.every((f) => Number.isFinite(f.startPosition) && typeof f.oid === 'number')).toBe(true);
  });
});

describe('order notes', () => {
  it('finds order ids in resting and filled statuses', () => {
    expect(orderIds({ response: { data: { statuses: [{ resting: { oid: 7 } }, { filled: { oid: 9, totalSz: '1', avgPx: '2' } }, { error: 'x' }] } } })).toEqual([7, 9]);
  });
});
