import { describe, expect, it } from 'vitest';
import { WeightBudget, workerTick, type Heartbeat, type WorkerDeps, type WorkerEngine } from '../src/server/worker/core';

const fresh = (budget = 600) => ({ ticks: 0, last: new Map<string, number>(), budget: new WeightBudget(budget, () => 0), beat: { at: 0, ticks: 0, weight: 0, engines: {}, feedOk: true } as Heartbeat });

function deps(over: Partial<WorkerDeps> = {}) {
  const calls: Array<Record<string, unknown>> = [];
  const beats: Heartbeat[] = [];
  const d: WorkerDeps = {
    network: 'testnet', now: () => 10_000, lease: async () => true, canTrade: () => true, backoff: async () => false,
    info: async <T>(body: Record<string, unknown>) => { calls.push(body); return (body.dex === 'xyz' ? { 'xyz:TSLA': '300' } : { BTC: '100000', ETH: '3000' }) as T; },
    beat: async (s) => { beats.push(s); },
    ...over,
  };
  return { d, calls, beats };
}

describe('worker core', () => {
  it('budget: a fixed weight per minute window', () => {
    let t = 0;
    const b = new WeightBudget(5, () => t);
    expect(b.take(2)).toBe(true); expect(b.take(2)).toBe(true); expect(b.take(2)).toBe(false);
    t = 60_000;
    expect(b.take(5)).toBe(true);
  });

  it('one allMids per needed dex, shared by engines; errors are kept per engine', async () => {
    const seen: string[] = [];
    const engines: WorkerEngine[] = [
      { id: 'a', dexes: async () => [''], tick: async (c) => { seen.push(`a:${c.mids.get('BTC')}:${c.canTrade}`); return { acted: 1, checked: 2 }; } },
      { id: 'b', dexes: async () => ['', 'xyz'], tick: async (c) => { seen.push(`b:${c.mids.get('xyz:TSLA')}`); throw new Error('boom'); } },
    ];
    const { d, calls, beats } = deps();
    const state = fresh();
    await workerTick(engines, d, state);
    expect(calls).toEqual([{ type: 'allMids' }, { type: 'allMids', dex: 'xyz' }]);
    expect(seen).toEqual(['a:100000:true', 'b:300']);
    expect(beats[0].engines.a).toMatchObject({ acted: 1, error: null });
    expect(beats[0].engines.b.error).toBe('boom');
  });

  it('no lease → nothing runs; backoff → no feed, no engines; kill switch passes canTrade=false', async () => {
    const tick = { n: 0 };
    const engine: WorkerEngine = { id: 'a', dexes: async () => [''], tick: async (c) => { tick.n += c.canTrade ? 10 : 1; return { acted: 0, checked: 0 }; } };
    expect(await workerTick([engine], deps({ lease: async () => false }).d, fresh())).toEqual({ leader: false });
    await workerTick([engine], deps({ backoff: async () => true }).d, fresh());
    expect(tick.n).toBe(0);
    await workerTick([engine], deps({ canTrade: () => false }).d, fresh());
    expect(tick.n).toBe(1);
  });

  it('engines tick at their own pace', async () => {
    let now = 0; let n = 0;
    const engine: WorkerEngine = { id: 'slow', everyMs: 60_000, dexes: async () => [], tick: async () => { n += 1; return { acted: 0, checked: 0 }; } };
    const state = fresh();
    for (const t of [60_000, 63_000, 119_000, 120_000]) { now = t; await workerTick([engine], deps({ now: () => now }).d, state); }
    expect(n).toBe(2);
  });
});
