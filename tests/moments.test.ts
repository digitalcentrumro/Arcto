import { describe, expect, it } from 'vitest';
import { MOMENT_WEIGHT, cancelMoment, cleanMoment, memoryMomentStore, momentCloseSize, momentShare, momentsEngine, scheduleMoment, type MomentDeps } from '../src/server/markets-moments';
import { CLAIM_WEIGHT } from '../src/server/auto-open';
import { WeightBudget, type EngineContext } from '../src/server/worker/core';

const U = '0x00000000000000000000000000000000000000aa';
const T0 = Date.UTC(2026, 11, 5, 12);
const EVENT = Date.UTC(2026, 11, 9, 19);
const base = { eventId: 'fomc-2026-12', coin: 'BTC', isLong: true, usd: 50, leverage: 5, openBeforeMin: 15, closeAfterMin: 60 };

function setup() {
  let now = T0; let n = 0;
  const opened: string[] = []; const closed: string[] = [];
  const deps: MomentDeps = {
    store: memoryMomentStore(), network: 'testnet', now: () => now, newId: () => `m${++n}`,
    open: async (m, mid) => { opened.push(`${m.coin}@${mid}`); return 0.001; },
    close: async (m) => { closed.push(m.coin); return 'closed'; },
  };
  const engine = momentsEngine(deps);
  const ctx = (t: number, canTrade = true): EngineContext => ({ network: 'testnet', now: t, mids: new Map([['BTC', 90_000]]), budget: new WeightBudget(600), canTrade, info: async () => ({}) as never });
  return { deps, engine, ctx, opened, closed, at: (t: number) => { now = t; } };
}

describe('moments', () => {
  it('validates choices and times', () => {
    expect(cleanMoment(base, T0)).toMatchObject({ ok: true, value: { label: 'Fed rate decision', at: EVENT } });
    expect(cleanMoment({ ...base, usd: 70 }, T0)).toMatchObject({ ok: false });
    expect(cleanMoment({ ...base, eventId: 'nope' }, T0)).toMatchObject({ ok: false });
    expect(cleanMoment({ ...base, eventId: undefined, at: T0 + 5 * 60_000 }, T0)).toMatchObject({ ok: false });
    expect(cleanMoment({ ...base, eventId: undefined, at: T0 + 40 * 86_400_000 }, T0)).toMatchObject({ ok: false });
    expect(cleanMoment({ ...base, eventId: undefined, at: T0 + 86_400_000, label: 'ETH unlock' }, T0)).toMatchObject({ ok: true, value: { label: 'ETH unlock' } });
  });

  it('opens before, closes after, once; skips when the kill switch is off', async () => {
    const { deps, engine, ctx, opened, closed } = setup();
    const m = await scheduleMoment(U, base, deps);
    await engine.tick(ctx(EVENT - 20 * 60_000));
    expect(opened).toEqual([]);
    await engine.tick(ctx(EVENT - 15 * 60_000, false));
    expect(opened).toEqual([]);
    await engine.tick(ctx(EVENT - 14 * 60_000));
    await engine.tick(ctx(EVENT - 13 * 60_000));
    expect(opened).toEqual(['BTC@90000']);
    expect((await deps.store.get(m.id))?.status).toBe('open');
    await engine.tick(ctx(EVENT + 59 * 60_000));
    expect(closed).toEqual([]);
    await engine.tick(ctx(EVENT + 60 * 60_000));
    expect(closed).toEqual(['BTC']);
    expect((await deps.store.get(m.id))?.status).toBe('done');
  });

  it('never opens late; failed opens are recorded; cancel only while scheduled; caps', async () => {
    const { deps, engine, ctx, opened } = setup();
    const m = await scheduleMoment(U, base, deps);
    await engine.tick(ctx(EVENT + 1));
    expect(opened).toEqual([]);
    expect((await deps.store.get(m.id))?.status).toBe('missed');

    const s2 = setup();
    s2.deps.open = async () => { throw new Error('BTC is in use in packs'); };
    const m2 = await scheduleMoment(U, base, s2.deps);
    await momentsEngine(s2.deps).tick(s2.ctx(EVENT - 10 * 60_000));
    expect(await s2.deps.store.get(m2.id)).toMatchObject({ status: 'failed', note: 'BTC is in use in packs' });

    const s3 = setup();
    const m3 = await scheduleMoment(U, base, s3.deps);
    await expect(scheduleMoment(U, base, s3.deps)).rejects.toMatchObject({ status: 409 });
    await cancelMoment(U, m3.id, s3.deps);
    expect((await s3.deps.store.get(m3.id))?.status).toBe('cancelled');
    await expect(cancelMoment('0x00000000000000000000000000000000000000bb', m3.id, s3.deps)).rejects.toMatchObject({ status: 404 });
  });

  it('stores the size it opened; after 5 failed closes it stops and says so', async () => {
    const { deps, engine, ctx } = setup();
    const m = await scheduleMoment(U, base, deps);
    await engine.tick(ctx(EVENT - 14 * 60_000));
    expect((await deps.store.get(m.id))?.openedSz).toBe(0.001);
    deps.close = async () => { throw new Error('rejected'); };
    for (let i = 0; i < 4; i += 1) await engine.tick(ctx(EVENT + 61 * 60_000 + i));
    expect(await deps.store.get(m.id)).toMatchObject({ status: 'open', closeAttempts: 4 });
    await engine.tick(ctx(EVENT + 70 * 60_000));
    expect(await deps.store.get(m.id)).toMatchObject({ status: 'failed', closeAttempts: 5, note: 'Couldn’t close. Close it in Positions.' });
  });

  it('leaves a position changed elsewhere alone, and waits when the weight budget is spent', async () => {
    const { deps, engine, ctx } = setup();
    const m = await scheduleMoment(U, base, deps);
    const spent = ctx(EVENT - 14 * 60_000);
    spent.budget.take(600);
    await engine.tick(spent);
    expect((await deps.store.get(m.id))?.status).toBe('scheduled');
    await engine.tick(ctx(EVENT - 13 * 60_000));
    deps.close = async () => 'not-ours';
    await engine.tick(ctx(EVENT + 61 * 60_000));
    expect(await deps.store.get(m.id)).toMatchObject({ status: 'done', note: 'Changed elsewhere. Left open.' });
  });
});

describe('moments · shares (phase 1)', () => {
  it('a close takes only the moment’s own share, capped at the position; no dust left behind', () => {
    // Another product holds 0.02 of the 0.03 BTC: the moment closes its 0.01 only.
    expect(momentCloseSize(0.01, 0.03, 4)).toBe(0.01);
    expect(momentCloseSize(-0.01, -0.03, 4)).toBe(0.01);
    // The whole trade is the moment's (or what would stay is under one size step): all of it.
    expect(momentCloseSize(0.03, 0.03, 4)).toBe(0.03);
    expect(momentCloseSize(0.02996, 0.03, 4)).toBe(0.03);
    // Never more than the position.
    expect(momentCloseSize(0.05, 0.03, 4)).toBe(0.03);
    expect(momentCloseSize(0, 0.03, 4)).toBe(0);
  });
  it('a due moment’s weight covers the coin check before an open and the fills read of a close', () => {
    expect(MOMENT_WEIGHT).toBeGreaterThanOrEqual(CLAIM_WEIGHT + 2);
    expect(MOMENT_WEIGHT).toBeGreaterThanOrEqual(2 + 20 + 2);
  });
});

describe('moments · close of a trade nobody can attribute (review 6 Dec, finding 8)', () => {
  const G = 'abababababab01';
  const m = { coin: 'BTC', groupId: G, isLong: true };
  const share = (mode: 'moments' | 'calls' | 'other', size: number, groupId: string | null = G, unattributed = false) => ({ coin: 'BTC', mode, groupId, size, entryPx: 100, openedAt: 1, lastFillAt: 1, ...(unattributed ? { unattributed: true as const } : {}) });

  it('throws (retried, then "Couldn’t close. Close it in Positions.") instead of "Already closed"', () => {
    const shares = new Map([['BTC', [share('other', 1, null, true)]]]);
    expect(() => momentShare(m, shares, new Set(['BTC']))).toThrow(/Couldn’t check/);
  });

  it('its own share when attributed; null (already closed) when the coin holds only other shares', () => {
    expect(momentShare(m, new Map([['BTC', [share('moments', 0.5), share('calls', 0.5, 'cdcdcdcdcdcd01')]]]), new Set())?.size).toBe(0.5);
    expect(momentShare(m, new Map([['BTC', [share('calls', 1, 'cdcdcdcdcdcd01')]]]), new Set())).toBeNull();
  });

  it('the engine keeps a throwing close open and counts it', async () => {
    const { deps, engine, ctx } = setup();
    const one = await scheduleMoment(U, base, deps);
    await engine.tick(ctx(EVENT - 14 * 60_000));
    deps.close = async () => momentShare(m, new Map(), new Set(['BTC'])) ? 'closed' : 'none';
    await engine.tick(ctx(EVENT + 61 * 60_000));
    expect(await deps.store.get(one.id)).toMatchObject({ status: 'open', closeAttempts: 1 });
  });
});
