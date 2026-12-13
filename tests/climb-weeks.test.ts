import { describe, expect, it } from 'vitest';
import {
  climbView, closeForMember, FINALIZE_MAX_WAIT_MS, FINALIZE_MIN_WAIT_MS, joinClimb, leaveClimb, makeGroups, memoryClimbStore, moveCounts, nightlyDue, rankGroup,
  runClimbNightly, runClimbWeekRollover, TOP_TIER, WEEK_MS, weekStart, type ClimbDeps, type Standing,
} from '../src/server/markets-climb';
import type { PublicProfile } from '../src/server/public-identity';
import { memoryScoresStore, roundTrip, scoresDepsFor } from './fixtures/scores-memory';

const H = 3_600_000;
const MON = Date.UTC(2026, 10, 30); // Monday 30 Nov 2026
const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;

describe('pure', () => {
  it('weeks start Monday 00:00 UTC', () => {
    expect(weekStart(MON)).toBe(MON);
    expect(weekStart(MON + 6 * 86_400_000 + 23 * H)).toBe(MON);
    expect(weekStart(MON - 1)).toBe(MON - WEEK_MS);
  });
  it('moves: ceil(n/6), at most 5', () => {
    expect(moveCounts(1)).toEqual({ up: 0, down: 0 });
    expect(moveCounts(6)).toEqual({ up: 1, down: 1 });
    expect(moveCounts(30)).toEqual({ up: 5, down: 5 });
    expect(moveCounts(100)).toEqual({ up: 5, down: 5 });
  });
  it('groups are balanced per tier, active-last-week first', () => {
    const members = Array.from({ length: 61 }, (_, i) => ({ address: addr(i + 1), tier: 0, joinSeq: i, activeLastWeek: i === 60 }));
    const groups = makeGroups([...members, { address: addr(999), tier: 2, joinSeq: 0, activeLastWeek: false }]);
    expect(groups.filter((g) => g.tier === 0).map((g) => g.addresses.length)).toEqual([21, 20, 20]);
    expect(groups[0].addresses[0]).toBe(addr(61));
    expect(groups.find((g) => g.tier === 2)?.addresses).toEqual([addr(999)]);
  });
  it('rank: counted by %, then no calls, then excluded; zones', () => {
    const rows: Standing[] = [
      { address: 'a', joinSeq: 1, pct: 5, calls: 2, wins: 1, excluded: null },
      { address: 'b', joinSeq: 2, pct: null, calls: 0, wins: 0, excluded: null },
      { address: 'c', joinSeq: 3, pct: 9, calls: 1, wins: 1, excluded: 'burst' },
      { address: 'd', joinSeq: 4, pct: 7, calls: 3, wins: 2, excluded: null },
      { address: 'e', joinSeq: 5, pct: -2, calls: 1, wins: 0, excluded: null },
      { address: 'f', joinSeq: 6, pct: 7, calls: 1, wins: 1, excluded: null },
      { address: 'g', joinSeq: 7, pct: 1, calls: 1, wins: 1, excluded: null },
    ];
    const ranked = rankGroup(rows, 1);
    expect(ranked.map((r) => r.address)).toEqual(['d', 'f', 'a', 'g', 'e', 'b', 'c']);
    expect(ranked.filter((r) => r.zone === 'up').map((r) => r.address)).toEqual(['d', 'f']);
    expect(ranked.filter((r) => r.zone === 'down').map((r) => r.address)).toEqual(['b', 'c']);
    expect(rankGroup(rows, 0).some((r) => r.zone === 'down')).toBe(false);
    expect(rankGroup(rows, TOP_TIER).some((r) => r.zone === 'up')).toBe(false);
  });
  it('badges after a week', () => {
    const base = { tier: 0, bestTier: 0, greenStreak: 2, weeksWithCalls: 0 };
    const row = { address: 'a', joinSeq: 1, pct: 3, calls: 2, wins: 2, excluded: null, rank: 1, zone: 'up' as const };
    const { progress, badges } = closeForMember(base, row);
    expect(progress).toEqual({ tier: 1, bestTier: 1, greenStreak: 3, weeksWithCalls: 1 });
    expect(badges.sort()).toEqual(['first-week', 'green-3', 'group-top', 'moved-up', 'reached-ridge'].sort());
  });
  it('nightly once per UTC day after 01:00', () => {
    const day = MON + 86_400_000;
    expect(nightlyDue(day + 2 * H, null)).toBe(true);
    expect(nightlyDue(day + 2 * H, day + 1.5 * H)).toBe(false);
    expect(nightlyDue(day + 2 * H, day - H)).toBe(true);
    expect(nightlyDue(day + 0.5 * H, day - 20 * H)).toBe(false); // yesterday's run after 01:00 still counts before today's 01:00
  });
});

describe('rollover end to end', () => {
  const setup = (start = MON + 2 * H) => {
    const climb = memoryClimbStore();
    const scores = memoryScoresStore();
    let now = start;
    const profiles = new Map<string, PublicProfile>();
    const deps: ClimbDeps = {
      store: climb, scores: scoresDepsFor(scores, () => now), network: 'testnet', now: () => now,
      profiles: async (list) => new Map(list.filter((a) => profiles.has(a)).map((a) => [a, profiles.get(a)!])),
    };
    return { climb, scores, deps, profiles, setNow: (t: number) => { now = t; } };
  };

  it('join → rank → close → tiers → next week; names only through public profiles', async () => {
    const { climb, scores, deps, profiles, setNow } = setup();
    const people = Array.from({ length: 6 }, (_, i) => addr(i + 1));
    for (const a of people) expect(await joinClimb(a, deps)).toEqual({ ok: true });
    // addr1 wins big, addr2 small, addr6 loses.
    scores.addFills(people[0], roundTrip('BTC', MON + 3 * H, MON + 4 * H, 0.01, 100_000, 105_000));
    scores.addFills(people[1], roundTrip('ETH', MON + 3 * H, MON + 4 * H, 1, 3_000, 3_030));
    scores.addFills(people[5], roundTrip('ETH', MON + 3 * H, MON + 4 * H, 1, 3_000, 2_900));
    setNow(MON + 26 * H);
    expect((await runClimbNightly(deps)).ranked).toBe(6);
    profiles.set(people[0], { address: people[0] as `0x${string}`, name: 'frost', avatar: 'peak', path: '/p/frost' });
    const view = await climbView(people[1], deps);
    expect(view.group?.rows[0]).toMatchObject({ profile: { name: 'frost', avatar: 'peak', path: '/p/frost' }, rank: 1 });
    expect(JSON.stringify(view)).not.toContain(people[0]); // no address of anyone else
    expect(view.group?.rows.filter((r) => !r.profile).length).toBe(5);

    // After the week: waits for the archive, then closes.
    const end = MON + WEEK_MS;
    setNow(end + FINALIZE_MIN_WAIT_MS + 1);
    expect((await runClimbWeekRollover(deps)).action).toBe('waiting');
    for (const a of people) climb.setSynced(a, end);
    const closed = await runClimbWeekRollover(deps);
    expect(closed).toMatchObject({ action: 'closed', week: MON, members: 6, created: end });
    const top = await climbView(people[0], deps);
    expect(top.member?.tier).toBe(1);
    expect(top.last).toMatchObject({ rank: 1, zone: 'up' });
    expect(top.badges.map((b) => b.badge)).toContain('moved-up');
    expect((await climbView(people[5], deps)).member?.tier).toBe(0); // bottom tier: no down
  });

  it('closes anyway after the max wait', async () => {
    const { deps, setNow } = setup();
    await joinClimb(addr(1), deps);
    setNow(MON + WEEK_MS + FINALIZE_MAX_WAIT_MS + 1);
    expect((await runClimbWeekRollover(deps)).action).toBe('closed');
  });

  it('a mid-week joiner is scored from when they joined; leaving takes them out', async () => {
    const { scores, deps, setNow } = setup();
    await joinClimb(addr(1), deps);
    scores.addFills(addr(2), roundTrip('BTC', MON + 3 * H, MON + 4 * H, 0.01, 100_000, 105_000)); // before joining
    setNow(MON + 50 * H);
    await joinClimb(addr(2), deps);
    setNow(MON + 74 * H);
    await runClimbNightly(deps, { force: true });
    const view = await climbView(addr(2), deps);
    expect(view.group?.size).toBe(2);
    expect(view.group?.rows.find((r) => r.me)).toMatchObject({ calls: 0, pct: null });
    await leaveClimb(addr(2), deps);
    expect((await climbView(addr(1), deps)).group?.size).toBe(1);
    expect((await climbView(addr(2), deps)).joined).toBe(false);
  });

  it('bots are refused with the reason', async () => {
    const { scores, deps } = setup();
    scores.addFills(addr(9), Array.from({ length: 2_000 }, (_, i) => roundTrip('BTC', MON + i * 100, MON + i * 100 + 50, 0.001, 100_000, 100_000)[i % 2]));
    const result = await joinClimb(addr(9), deps);
    expect(result.ok).toBe(false);
  });
});
