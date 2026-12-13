import { afterEach, describe, expect, it } from 'vitest';
import {
  AVATARS, avatarGlyph, defaultAvatar, heldText, isAvatarId, marketName, pctText, profileNameFromPath, profilePath, publicNameProblem, publicView, sinceText,
} from '../src/lib/identity';
import {
  CACHE_MS, coarseMinutes, entryValues, memoryIdentityStore, myPublicProfile, publicCalls, publicProfileByName, publicProfiles,
  setIdentityClockForTests, setIdentityStoreForTests, updatePublicProfile,
} from '../src/server/public-identity';
import { buildTrades, type FillRow } from '../src/server/markets-logbook';
import { parseMyProfile } from '../src/components/identity/profile-store';

const A = '0x00000000000000000000000000000000000000aa';
const B = '0x00000000000000000000000000000000000000bb';

afterEach(() => { setIdentityStoreForTests(null); setIdentityClockForTests(null); });

describe('names and paths', () => {
  it('filters offensive names, plain and leet, and requires a username', () => {
    expect(publicNameProblem('frost_orca42')).toBeNull();
    expect(publicNameProblem(null)).toMatch(/username first/);
    expect(publicNameProblem('12345')).toMatch(/username first/);
    expect(publicNameProblem('big_fuck')).toMatch(/another/);
    expect(publicNameProblem('sh1tcoin')).toMatch(/another/);
    expect(publicNameProblem('ass_42')).toMatch(/another/);
    expect(publicNameProblem('classic')).toBeNull(); // "ass" only as a whole part
  });
  it('profile paths round-trip, lower-cased; junk is refused', () => {
    expect(profilePath('Frost_Orca')).toBe('/p/frost_orca');
    expect(profileNameFromPath('/p/Frost_Orca/')).toBe('frost_orca');
    for (const bad of ['/p/', '/p/ab', '/p/a/b', '/p/x y', '/q/frost', '/p/' + 'a'.repeat(21)]) expect(profileNameFromPath(bad)).toBeNull();
  });
  it('avatars: 24 known glyphs, a stable default, unknown ids fall back', () => {
    expect(AVATARS).toHaveLength(24);
    expect(isAvatarId('peak')).toBe(true);
    expect(isAvatarId('toString')).toBe(false);
    expect(defaultAvatar('frost')).toBe(defaultAvatar('FROST'));
    expect(avatarGlyph('nope').label).toBe('Aurora');
  });
  it('publicView strips the address', () => {
    expect(publicView({ address: A, name: 'frost', avatar: 'peak', path: '/p/frost' })).toEqual({ name: 'frost', avatar: 'peak', path: '/p/frost' });
  });
  it('formatters', () => {
    expect(sinceText('2026-12')).toBe('Dec 2026');
    expect(sinceText('2026-13')).toBe('');
    expect(pctText(4.24)).toBe('+4.2%');
    expect(pctText(-1)).toBe('−1.0%');
    expect(pctText(0.01)).toBe('0.0%');
    expect(pctText(null)).toBe('–');
    expect(heldText(5)).toBe('5m');
    expect(heldText(180)).toBe('3h');
    expect(heldText(2_880)).toBe('2d');
    expect(marketName('xyz:NVDA')).toBe('NVDA');
    expect(coarseMinutes(7 * 60_000)).toBe(5);
    expect(coarseMinutes(100 * 60_000)).toBe(120);
  });
});

describe('profiles: store, cache, hide', () => {
  const setup = () => {
    const store = memoryIdentityStore([{ address: A, username: 'frost', createdAt: new Date('2026-11-03') }, { address: B, username: null }]);
    setIdentityStoreForTests(store);
    let now = 1_000_000;
    setIdentityClockForTests(() => now);
    return { store, tick: (ms: number) => { now += ms; } };
  };

  it('off by default: nobody is public', async () => {
    setup();
    expect((await publicProfiles([A, B])).size).toBe(0);
    expect(await publicProfileByName('frost')).toBeNull();
  });

  it('turning on shows the profile; hiding is immediate on this instance', async () => {
    const { store } = setup();
    const on = await updatePublicProfile(store, { address: A, username: 'frost' }, { public: true, avatar: 'peak' });
    expect(on.ok && on.profile).toMatchObject({ public: true, avatar: 'peak', path: '/p/frost', problem: null });
    const map = await publicProfiles([A.toUpperCase().replace('0X', '0x'), B]);
    expect([...map.keys()]).toEqual([A]);
    expect(map.get(A)).toMatchObject({ name: 'frost', avatar: 'peak', path: '/p/frost' });
    expect(await publicProfileByName('FROST')).toMatchObject({ address: A });
    await updatePublicProfile(store, { address: A, username: 'frost' }, { public: false });
    expect((await publicProfiles([A])).size).toBe(0);
    expect(await publicProfileByName('frost')).toBeNull();
  });

  it('caches for 30 s: a change made elsewhere shows after the window', async () => {
    const { store, tick } = setup();
    await updatePublicProfile(store, { address: A, username: 'frost' }, { public: true });
    expect((await publicProfiles([A])).size).toBe(1);
    const reads = store.reads;
    await store.save(A, { isPublic: false }, new Date()); // another instance hid it
    expect((await publicProfiles([A])).size).toBe(1);
    expect(store.reads).toBe(reads);
    tick(CACHE_MS + 1);
    expect((await publicProfiles([A])).size).toBe(0);
  });

  it('fail-closed without a database', async () => {
    setIdentityStoreForTests(null);
    expect((await publicProfiles([A])).size).toBe(0);
  });

  it('update rules', async () => {
    const { store } = setup();
    const acct = { address: A, username: 'frost' };
    expect(await updatePublicProfile(store, acct, {})).toMatchObject({ ok: false, status: 400 });
    expect(await updatePublicProfile(store, acct, { public: 'yes' })).toMatchObject({ ok: false, status: 400 });
    expect(await updatePublicProfile(store, acct, { avatar: '<svg>' })).toMatchObject({ ok: false, error: 'Pick one of the avatars.' });
    expect(await updatePublicProfile(store, { address: B, username: null }, { public: true })).toMatchObject({ ok: false, status: 400 });
    expect(await updatePublicProfile(store, { address: B, username: 'big_fuck' }, { public: true })).toMatchObject({ ok: false, status: 400 });
    // Avatar alone is fine without a username, and the profile stays off.
    const avatar = await updatePublicProfile(store, { address: B, username: null }, { avatar: 'moon' });
    expect(avatar.ok && avatar.profile).toMatchObject({ public: false, avatar: 'moon', path: null });
  });

  it('a filtered name never shows, even if stored as public', async () => {
    const store = memoryIdentityStore([{ address: A, username: 'big_fuck' }]);
    setIdentityStoreForTests(store);
    await store.save(A, { isPublic: true }, new Date());
    expect(await myPublicProfile(store, { address: A, username: 'big_fuck' })).toMatchObject({ public: false, path: null });
    expect((await publicProfiles([A])).size).toBe(0);
  });

  it('parseMyProfile accepts only the known shape', () => {
    expect(parseMyProfile({ public: true, avatar: 'peak', username: 'frost', path: '/p/frost', problem: null })).toMatchObject({ public: true });
    expect(parseMyProfile({ public: true, avatar: 'nope' })).toBeNull();
    expect(parseMyProfile({ public: false, avatar: 'peak', path: 'https://evil' })).toMatchObject({ path: null });
  });
});

describe('public results', () => {
  const H = 3_600_000;
  const T0 = Date.UTC(2026, 10, 2, 9);
  let tid = 1;
  const fill = (time: number, side: 'B' | 'A', sz: number, px: number, startPosition: number, extra: Partial<FillRow> = {}): FillRow => ({
    tid: String(tid++), coin: 'BTC', px, sz, side, time, fee: 0, feeToken: 'USDC', closedPnl: 0, mode: null, dir: null, oid: null,
    liquidation: false, startPosition, ...extra,
  });

  it('entry value = largest size × average opening price', () => {
    const fills = [fill(T0, 'B', 0.001, 100_000, 0), fill(T0 + H, 'B', 0.001, 102_000, 0.001), fill(T0 + 2 * H, 'A', 0.002, 103_000, 0.002, { closedPnl: 4 })];
    const { closed } = buildTrades(fills, []);
    expect(closed).toHaveLength(1);
    expect(entryValues(fills, closed).get(closed[0].id)).toBeCloseTo(0.002 * 101_000, 6);
  });

  it('percent of entry, wins and losses, newest data only from day/hold; calls under $10 dropped', () => {
    const fills = [
      // $200 long, +$4 → +2.0%
      fill(T0, 'B', 0.002, 100_000, 0), fill(T0 + 2 * H, 'A', 0.002, 102_000, 0.002, { closedPnl: 4 }),
      // $100 short, −$3 → −3.0%
      fill(T0 + 5 * H, 'A', 0.001, 100_000, 0), fill(T0 + 30 * H, 'B', 0.001, 103_000, -0.001, { closedPnl: -3 }),
      // $5 long: under $10, dropped
      fill(T0 + 40 * H, 'B', 0.00005, 100_000, 0), fill(T0 + 41 * H, 'A', 0.00005, 101_000, 0.00005, { closedPnl: 0.05 }),
    ];
    const { calls, stats } = publicCalls(fills, []);
    expect(calls.map((c) => [c.side, c.pct])).toEqual([['long', 2], ['short', -3]]);
    expect(calls[0]).toMatchObject({ id: '1', closedDay: '2026-11-02', heldMin: 120, liquidated: false });
    expect(calls[1].heldMin).toBe(1_440);
    expect(stats).toEqual({ calls: 2, wins: 1, losses: 1, winRate: 50, avgPct: -0.5 });
    // No Hyperliquid trade ids leave: ids are positions.
    expect(JSON.stringify(calls)).not.toMatch(/"tid"/);
  });

  it('fees count against the result', () => {
    const fills = [fill(T0, 'B', 0.002, 100_000, 0, { fee: 1 }), fill(T0 + H, 'A', 0.002, 100_000, 0.002, { fee: 1 })];
    expect(publicCalls(fills, []).calls[0].pct).toBe(-1);
  });
});
