import { describe, expect, it } from 'vitest';
import {
  actOnCrew, CREW_MAX_MEMBERS, createCrew, crewNameProblem, crewView, invitePreview, joinCrew, memoryCrewStore, myCrews, type CrewDeps,
} from '../src/server/markets-crews';
import { memoryScoresStore, roundTrip } from './fixtures/scores-memory';

const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;
const A = addr(0xa1);
const B = addr(0xb2);
const C = addr(0xc3);

function setup(extra: Partial<CrewDeps> = {}) {
  let n = 0;
  const scores = memoryScoresStore();
  const deps: CrewDeps = {
    store: memoryCrewStore(), network: 'testnet', now: () => Date.UTC(2026, 11, 9, 12), // a Wednesday
    scores: { store: scores, network: 'testnet', now: () => Date.UTC(2026, 11, 9, 12) },
    usernames: async (list) => new Map(list.filter((a) => a !== C).map((a) => [a, a === A ? 'alice' : 'bob'])),
    openCalls: async (address) => (address === B ? [{ coin: 'BTC', side: 'down', leverage: 5, pct: 3.2, openedAt: Date.UTC(2026, 11, 9, 10) }] : []),
    random: (bytes) => `id${String(++n).padStart(bytes === 12 ? 14 : 6, '0')}`,
    ...extra,
  };
  return { deps, scores };
}

describe('crews', () => {
  it('names: 3–24 letters, numbers, spaces', () => {
    expect(crewNameProblem('Night owls')).toBeNull();
    expect(crewNameProblem('ab')).not.toBeNull();
    expect(crewNameProblem('<script>')).not.toBeNull();
    expect(crewNameProblem(42)).not.toBeNull();
  });

  it('create → invite → join; members only; owner powers; owner leaving closes it', async () => {
    const { deps } = setup();
    const crew = await createCrew(A, 'Night owls', deps);
    expect(await invitePreview(crew.invite, deps)).toEqual({ name: 'Night owls', size: 1, max: CREW_MAX_MEMBERS });
    await expect(crewView(B, crew.id, deps)).rejects.toMatchObject({ status: 404 });
    await joinCrew(B, crew.invite, deps);
    await joinCrew(B, crew.invite, deps); // twice is fine
    expect(await myCrews(B, deps)).toEqual([{ id: crew.id, name: 'Night owls', size: 2, owner: false }]);
    await expect(actOnCrew(B, crew.id, 'rotate', undefined, deps)).rejects.toMatchObject({ status: 403 });
    // Rename (owner only, the new-crew name rules).
    await expect(actOnCrew(B, crew.id, 'rename', undefined, deps, 'Early birds')).rejects.toMatchObject({ status: 403 });
    await expect(actOnCrew(A, crew.id, 'rename', undefined, deps, 'x')).rejects.toMatchObject({ status: 400 });
    expect(await actOnCrew(A, crew.id, 'rename', undefined, deps, '  Early   birds ')).toEqual({ closed: false, name: 'Early birds' });
    expect((await myCrews(B, deps))[0].name).toBe('Early birds');
    const old = crew.invite;
    await actOnCrew(A, crew.id, 'rotate', undefined, deps);
    await expect(joinCrew(C, old, deps)).rejects.toMatchObject({ status: 404 });
    const view = await crewView(A, crew.id, deps);
    const bob = view.members.find((m) => m.name === 'bob')!;
    await actOnCrew(A, crew.id, 'remove', bob.id, deps);
    expect(await myCrews(B, deps)).toEqual([]);
    expect(await actOnCrew(A, crew.id, 'leave', undefined, deps)).toEqual({ closed: true });
    expect(await myCrews(A, deps)).toEqual([]);
  });

  it('caps: 20 members, 3 started', async () => {
    const { deps } = setup();
    const crew = await createCrew(A, 'Big', deps);
    for (let i = 1; i < CREW_MAX_MEMBERS; i += 1) await joinCrew(addr(0x1000 + i), crew.invite, deps);
    await expect(joinCrew(B, crew.invite, deps)).rejects.toMatchObject({ status: 409 });
    await createCrew(A, 'Two', deps);
    await createCrew(A, 'Three', deps);
    await expect(createCrew(A, 'Four', deps)).rejects.toMatchObject({ status: 409 });
  });

  it('the view: no addresses, % only, feed newest first, board ranks this week', async () => {
    const { deps, scores } = setup();
    const crew = await createCrew(A, 'Night owls', deps);
    await joinCrew(B, crew.invite, deps);
    await joinCrew(C, crew.invite, deps);
    // Alice: one closed Up call this week, +10% on $100.
    scores.addFills(A, roundTrip('ETH', Date.UTC(2026, 11, 8, 9), Date.UTC(2026, 11, 8, 15), 1, 100, 110));
    const view = await crewView(B, crew.id, deps);
    const text = JSON.stringify(view);
    for (const a of [A, B, C]) expect(text).not.toContain(a.slice(2));
    expect(text).not.toMatch(/usd/i);
    expect(view.members.map((m) => m.name)).toEqual(['alice', 'bob', 'Member']);
    expect(view.feed[0]).toMatchObject({ kind: 'open', coin: 'BTC', side: 'down', pct: 3.2, tail: null });
    expect(view.feed[1]).toMatchObject({ kind: 'closed', coin: 'ETH', side: 'up' });
    const alice = view.members.find((m) => m.name === 'alice')!.id;
    expect(view.board[0]).toMatchObject({ member: alice, rank: 1, calls: 1 });
    expect(view.board[0].pct).toBeGreaterThan(0);
  });

  it('feed: other members’ open calls carry a tail token (Join counts as a tail); your own never do', async () => {
    const asked: Array<[string, string]> = [];
    const { deps } = setup({ tailToken: async (sharer, call) => { asked.push([sharer, call.coin]); return `tok-${call.coin}`; } });
    const crew = await createCrew(A, 'Night owls', deps);
    await joinCrew(B, crew.invite, deps);
    expect((await crewView(A, crew.id, deps)).feed[0]).toMatchObject({ kind: 'open', coin: 'BTC', tail: 'tok-BTC' });
    expect(asked).toEqual([[B, 'BTC']]);
    expect((await crewView(B, crew.id, deps)).feed[0]).toMatchObject({ kind: 'open', tail: null });
    const failing = setup({ tailToken: async () => { throw new Error('down'); } });
    const again = await createCrew(A, 'Night owls', failing.deps);
    await joinCrew(B, again.invite, failing.deps);
    expect((await crewView(A, again.id, failing.deps)).feed[0]).toMatchObject({ tail: null });
  });
});
