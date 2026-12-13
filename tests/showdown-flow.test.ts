import { describe, expect, it } from 'vitest';
import {
  ACCEPT_WINDOW_MS, actOnShowdown, createShowdown, decide, isShowdownId, MAX_OPEN, memoryShowdownStore, myShowdowns, settleDueShowdowns, SETTLE_GRACE_MS,
  showdownView, type ShowdownDeps,
} from '../src/server/markets-showdown';
import type { PublicProfile } from '../src/server/public-identity';
import { makeFill, memoryScoresStore, roundTrip, scoresDepsFor } from './fixtures/scores-memory';

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 1, 10);
const A = '0x00000000000000000000000000000000000000aa';
const B = '0x00000000000000000000000000000000000000bb';
const C = '0x00000000000000000000000000000000000000cc';

function setup() {
  const store = memoryShowdownStore();
  const scores = memoryScoresStore();
  let now = T0;
  let n = 0;
  const nudged: string[] = [];
  const named: Record<string, PublicProfile> = { bea: { address: B, name: 'bea', avatar: 'moon', path: '/p/bea' } };
  const deps: ShowdownDeps = {
    store, scores: scoresDepsFor(scores, () => now), network: 'testnet', now: () => now,
    profiles: async (list) => new Map(list.filter((a) => a === B).map((a) => [a, named.bea])),
    profileByName: async (name) => named[name.toLowerCase()] ?? null,
    nudge: async (address) => { nudged.push(address); },
    newId: () => `id${String(n++).padStart(20, '0')}`,
  };
  return { store, scores, deps, nudged, setNow: (t: number) => { now = t; }, now: () => now };
}

describe('create', () => {
  it('validates duration, start, opponent and the open cap', async () => {
    const { deps } = setup();
    await expect(createShowdown(A, { durationMs: H - 1 }, deps)).rejects.toThrow(/1 hour/);
    await expect(createShowdown(A, { durationMs: 8 * 24 * H }, deps)).rejects.toThrow(/1 week/);
    await expect(createShowdown(A, { durationMs: H, startAt: T0 - 1 }, deps)).rejects.toThrow(/7 days/);
    await expect(createShowdown(A, { durationMs: H, startAt: T0 + 8 * 24 * H }, deps)).rejects.toThrow(/7 days/);
    await expect(createShowdown(A, { durationMs: H, opponent: 'nobody' }, deps)).rejects.toMatchObject({ status: 404 });
    await expect(createShowdown(B, { durationMs: H, opponent: '@bea' }, deps)).rejects.toThrow(/someone else/);
    const named = await createShowdown(A, { durationMs: 2 * H, opponent: '@Bea' }, deps);
    expect(named).toMatchObject({ opponent: B, openInvite: false, status: 'pending', acceptBy: T0 + ACCEPT_WINDOW_MS });
    const later = await createShowdown(A, { durationMs: H, startAt: T0 + 5 * H }, deps);
    expect(later).toMatchObject({ opponent: null, openInvite: true, acceptBy: T0 + 5 * H });
    for (let i = 2; i < MAX_OPEN; i += 1) await createShowdown(A, { durationMs: H }, deps);
    await expect(createShowdown(A, { durationMs: H }, deps)).rejects.toMatchObject({ status: 429 });
  });
  it('bots cannot create', async () => {
    const { scores, deps } = setup();
    scores.addFills(A, Array.from({ length: 2_000 }, (_, i) => makeFill('BTC', T0 - H + i * 10, i % 2 === 0, 0.001, 100_000, 0)));
    await expect(createShowdown(A, { durationMs: H }, deps)).rejects.toMatchObject({ status: 403 });
  });
});

describe('accept / decline / cancel', () => {
  it('named: only the opponent accepts or declines; only the creator cancels', async () => {
    const { deps } = setup();
    const row = await createShowdown(A, { durationMs: 2 * H, opponent: 'bea' }, deps);
    await expect(actOnShowdown(row.id, C, 'accept', deps)).rejects.toMatchObject({ status: 403 });
    await expect(actOnShowdown(row.id, A, 'accept', deps)).rejects.toMatchObject({ status: 403 });
    await expect(actOnShowdown(row.id, B, 'cancel', deps)).rejects.toMatchObject({ status: 403 });
    const accepted = await actOnShowdown(row.id, B, 'accept', deps);
    expect(accepted).toMatchObject({ status: 'accepted', from: T0, to: T0 + 2 * H });
    await expect(actOnShowdown(row.id, A, 'cancel', deps)).rejects.toMatchObject({ status: 409 });
    const second = await createShowdown(A, { durationMs: H, opponent: 'bea' }, deps);
    expect((await actOnShowdown(second.id, B, 'decline', deps)).status).toBe('declined');
    const third = await createShowdown(A, { durationMs: H }, deps);
    await expect(actOnShowdown(third.id, C, 'decline', deps)).rejects.toMatchObject({ status: 403 });
    expect((await actOnShowdown(third.id, A, 'cancel', deps)).status).toBe('cancelled');
  });
  it('open invite: any other signed-in account; a fixed start keeps its window', async () => {
    const { deps } = setup();
    const row = await createShowdown(A, { durationMs: H, startAt: T0 + 3 * H }, deps);
    const accepted = await actOnShowdown(row.id, C, 'accept', deps);
    expect(accepted).toMatchObject({ opponent: C, from: T0 + 3 * H, to: T0 + 4 * H });
    await expect(actOnShowdown(row.id, B, 'accept', deps)).rejects.toMatchObject({ status: 409 });
  });
  it('past acceptBy → expired', async () => {
    const { deps, setNow } = setup();
    const row = await createShowdown(A, { durationMs: H }, deps);
    setNow(T0 + ACCEPT_WINDOW_MS);
    await expect(actOnShowdown(row.id, C, 'accept', deps)).rejects.toThrow(/expired/);
    expect((await showdownView(row.id, A, deps))?.status).toBe('expired');
  });
});

describe('views never carry addresses', () => {
  it('names only through public profiles; viewer can accept an open invite', async () => {
    const { deps } = setup();
    const open = await createShowdown(A, { durationMs: H }, deps);
    const forC = await showdownView(open.id, C, deps);
    expect(forC).toMatchObject({ role: 'viewer', open: true, creator: null, can: ['accept'] });
    expect((await showdownView(open.id, null, deps))?.can).toEqual([]);
    const named = await createShowdown(A, { durationMs: H, opponent: 'bea' }, deps);
    const forB = await showdownView(named.id, B, deps);
    expect(forB).toMatchObject({ role: 'opponent', opponent: { name: 'bea', avatar: 'moon', path: '/p/bea' }, can: ['accept', 'decline'] });
    const all = JSON.stringify([forC, forB, await myShowdowns(A, deps)]);
    for (const address of [A, B, C]) expect(all).not.toContain(address);
    expect(isShowdownId(open.id)).toBe(true);
    expect(isShowdownId('short')).toBe(false);
  });
});

describe('settling', () => {
  it('decide: higher % wins, equal at 2 decimals ties, bots lose, two bots void', () => {
    expect(decide(1.234, 1.231, { creator: false, opponent: false })).toBe('tie');
    expect(decide(2, -1, { creator: false, opponent: false })).toBe('creator');
    expect(decide(2, -1, { creator: true, opponent: false })).toBe('opponent');
    expect(decide(2, -1, { creator: true, opponent: true })).toBe('void');
  });

  it('waits for both archives (nudging the late one), then scores calls inside the window', async () => {
    const { scores, deps, setNow, nudged } = setup();
    const row = await createShowdown(A, { durationMs: 4 * H, opponent: 'bea' }, deps);
    await actOnShowdown(row.id, B, 'accept', deps);
    scores.addFills(A, roundTrip('BTC', T0 + H, T0 + 2 * H, 0.01, 100_000, 102_000)); // +2%
    scores.addFills(A, roundTrip('ETH', T0 - H, T0 + H, 1, 3_000, 2_000)); // opened before: not counted
    scores.addFills(B, roundTrip('ETH', T0 + H, T0 + 2 * H, 1, 3_000, 3_030)); // +1%
    setNow(T0 + 4 * H + 1);
    scores.setSynced(A, T0 + 5 * H);
    expect(await settleDueShowdowns(deps)).toEqual({ expired: 0, settled: 0, waiting: 1 });
    expect(nudged).toEqual([B]);
    scores.setSynced(B, T0 + 5 * H);
    expect(await settleDueShowdowns(deps)).toMatchObject({ settled: 1 });
    const view = await showdownView(row.id, A, deps);
    expect(view).toMatchObject({ status: 'settled', result: { creatorPct: 2, opponentPct: 1, winner: 'creator', creatorCalls: 1, opponentCalls: 1 } });
  });

  it('settles after the grace even if an archive lags; no calls = 0%; expires stale invites', async () => {
    const { deps, setNow } = setup();
    const row = await createShowdown(A, { durationMs: H }, deps);
    await actOnShowdown(row.id, C, 'accept', deps);
    const stale = await createShowdown(A, { durationMs: H }, deps);
    setNow(T0 + H + SETTLE_GRACE_MS);
    expect(await settleDueShowdowns(deps)).toEqual({ expired: 0, settled: 1, waiting: 0 });
    expect((await showdownView(row.id, A, deps))?.result).toMatchObject({ creatorPct: 0, opponentPct: 0, winner: 'tie' });
    setNow(T0 + ACCEPT_WINDOW_MS);
    expect(await settleDueShowdowns(deps)).toMatchObject({ expired: 1 });
    expect((await showdownView(stale.id, A, deps))?.status).toBe('expired');
  });
});
