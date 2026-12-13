import { afterEach, describe, expect, it } from 'vitest';
import {
  AccountMapUnavailable, CACHE_MS, IDENTITY_ACCOUNT_MAP, memoryAccountMap, NEGATIVE_MS, resolveLinks, setAccountMapForTests, type WalletLink,
} from '../src/server/account-map';
import {
  accountScoredCalls, BOT_FILLS, BOT_RECENT_FILLS, botReasonFromWallets, botReasons, checkBots, closedCalls, FILLS_PER_ACCOUNT_MAX, hasBurst, netAccountFills,
  scoreAddresses, scoredCalls, type ScoredCall, type ScoresDeps,
} from '../src/server/markets-scores';
import { climbView, joinClimb, leaveClimb, memoryClimbStore, runClimbNightly, type ClimbDeps } from '../src/server/markets-climb';
import { actOnShowdown, createShowdown, memoryShowdownStore, settleDueShowdowns, showdownView, type ShowdownDeps } from '../src/server/markets-showdown';
import { createCrew, crewView, joinCrew, memoryCrewStore, myCrews, type CrewDeps } from '../src/server/markets-crews';
import { memoryIdentityStore, publicProfiles, publicResults, setIdentityStoreForTests, setResultsReaderForTests } from '../src/server/public-identity';
import { freeStart, setFreeStartDepsForTests } from '../src/server/free-start';
import { accountAppliedCode, accountHasTraded, isOwnInvite } from '../src/server/referrals';
import type { PublicProfile } from '../src/server/public-identity';
import type { FillRow } from '../src/server/markets-logbook';
import { makeFill, memoryScoresStore, roundTrip } from './fixtures/scores-memory';

const H = 3_600_000;
const A = '0x00000000000000000000000000000000000000aa'; // account (sign-in wallet)
const A2 = '0x00000000000000000000000000000000000000a2'; // A's second wallet
const A3 = '0x00000000000000000000000000000000000000a3'; // A's third wallet
const B = '0x00000000000000000000000000000000000000bb';
const C = '0x00000000000000000000000000000000000000cc';
const rows = (): WalletLink[] => [
  { account: A, wallet: A, index: 0 },
  { account: A, wallet: A3, index: 2 },
  { account: A, wallet: A2, index: 1 },
];

afterEach(() => { setAccountMapForTests(null); setFreeStartDepsForTests(null); setIdentityStoreForTests(null); setResultsReaderForTests(null); });

describe('account map', () => {
  it('resolves any wallet to its account; wallets in index order, account first', async () => {
    const map = memoryAccountMap(rows());
    expect(await map.accountOf(A2.toUpperCase().replace('0X', '0x'))).toBe(A);
    expect(await map.accountOf(A)).toBe(A);
    expect(await map.accountOf(B)).toBe(B); // not in the table = its own account
    expect(await map.walletsOf(A)).toEqual([A, A2, A3]);
    expect(await map.walletsOf(A3)).toEqual([A, A2, A3]); // a wallet resolves to its account first
    expect(await map.walletsOf(B)).toEqual([B]);
    expect([...(await map.accountsOf([A2, B, A3]))]).toEqual([[A2, A], [B, B], [A3, A]]);
    expect(resolveLinks([C], rows()).get(C)).toEqual({ account: C, wallets: [C], known: false });
  });

  it('caches (shorter for addresses not in the table) and forgets on demand', async () => {
    let now = 1_000;
    const map = memoryAccountMap([{ account: A, wallet: A2, index: 1 }], () => now);
    await map.walletsOfAll([A, A2, B]);
    const loads = map.state.loads;
    await map.walletsOfAll([A, A2, B]);
    expect(map.state.loads).toBe(loads);
    map.state.rows.push({ account: B, wallet: C, index: 1 });
    now += NEGATIVE_MS;
    expect(await map.walletsOf(B)).toEqual([B, C]); // the negative entry expired
    map.state.rows.push({ account: A, wallet: A3, index: 2 });
    expect(await map.walletsOf(A)).toEqual([A, A2]); // still cached
    map.forget([A3]);
    expect(await map.walletsOf(A2)).toEqual([A, A2]); // A3 isn't cached anywhere yet: nothing dropped for A
    map.forget([A]);
    expect(await map.walletsOf(A)).toEqual([A, A2, A3]);
    now += CACHE_MS;
    expect(await map.accountOf(A3)).toBe(A);
  });

  it('strict reads throw when the table is unreadable; lenient ones fall back to identity (not cached)', async () => {
    const map = memoryAccountMap(rows());
    map.state.fail = true;
    await expect(map.accountOf(A2)).rejects.toBeInstanceOf(AccountMapUnavailable);
    await expect(map.walletsOfAll([A])).rejects.toBeInstanceOf(AccountMapUnavailable);
    expect(await map.accountOf(A2, { lenient: true })).toBe(A2);
    map.state.fail = false;
    expect(await map.accountOf(A2, { lenient: true })).toBe(A);
  });
});

const scoresFor = (store = memoryScoresStore(), now = () => 10 * 86_400_000, accounts = memoryAccountMap(rows())): ScoresDeps & { store: ReturnType<typeof memoryScoresStore> } =>
  ({ store, network: 'testnet', now, accounts });

describe('scores per account', () => {
  const T = 5 * 86_400_000;
  it('two wallets of one account → one result over both (counted once)', async () => {
    const deps = scoresFor();
    deps.store.addFills(A, roundTrip('BTC', T, T + H, 0.01, 100_000, 110_000)); // +10% on $1,000
    deps.store.addFills(A2, roundTrip('ETH', T + 30 * 60_000, T + 2 * H, 0.5, 2_000, 1_800)); // −10% on $1,000, another coin
    deps.store.addFills(B, roundTrip('ETH', T, T + H, 1, 3_000, 3_300));
    const scores = await scoreAddresses([{ address: A, from: T - H }, { address: B, from: T - H }], T + 3 * H, 'closed-in', deps);
    expect(scores.get(A)).toMatchObject({ calls: 2, wins: 1, pct: 0, resultUsd: 0, putInUsd: 2_000 });
    expect(scores.get(B)).toMatchObject({ calls: 1, pct: 10 });
    expect(scores.has(A2)).toBe(false);
    // A second wallet given on its own is scored as the whole account.
    expect((await scoreAddresses([{ address: A2, from: T - H }], T + 3 * H, 'closed-in', deps)).get(A2)).toMatchObject({ calls: 2 });
    // Crews feed: closed calls of both wallets, newest first.
    const feed = await closedCalls([A], T - H, T + 3 * H, deps);
    expect(feed.get(A)?.map((c) => c.closedAt)).toEqual([T + 2 * H, T + H]);
  });

  it('the same coin in two wallets at once is ONE net position (phase 6 review #1)', async () => {
    const deps = scoresFor();
    deps.store.addFills(A, roundTrip('BTC', T, T + H, 0.01, 100_000, 110_000)); // +$100
    deps.store.addFills(A2, roundTrip('BTC', T + 30 * 60_000, T + 2 * H, 0.01, 100_000, 90_000)); // −$100, overlapping
    expect((await scoreAddresses([{ address: A, from: T - H }], T + 3 * H, 'closed-in', deps)).get(A))
      .toMatchObject({ calls: 1, wins: 0, pct: 0, resultUsd: 0, putInUsd: 2_000 });
    expect((await closedCalls([A], T - H, T + 3 * H, deps)).get(A)?.map((c) => [c.openedAt, c.closedAt])).toEqual([[T, T + 2 * H]]);
  });

  it('a hedge across two wallets scores only its fees: the winner closed in the period, the loser kept open', async () => {
    const fee = 0.5;
    const hedge = (deps: ReturnType<typeof scoresFor>, closeLoser: boolean) => {
      deps.store.addFills(A, [makeFill('BTC', T - 2 * H, true, 0.01, 100_000, 0, { feeUsd: fee })]); // Up in the main wallet
      deps.store.addFills(A2, [makeFill('BTC', T - 2 * H, false, 0.01, 100_000, 0, { feeUsd: fee })]); // Down in the second
      deps.store.addFills(A, [makeFill('BTC', T + H, false, 0.01, 110_000, 0.01, { closedPnl: 100, feeUsd: fee })]); // winner closed: +$100
      if (closeLoser) deps.store.addFills(A2, [makeFill('BTC', T + 3 * H, true, 0.01, 110_000, -0.01, { closedPnl: -100, feeUsd: fee })]);
    };
    // Loser still open (no fill of the second wallet in the period at all): nothing counts.
    const open = scoresFor();
    hedge(open, false);
    const kept = (await scoreAddresses([{ address: A, from: T }], T + 4 * H, 'closed-in', open)).get(A)!;
    expect(kept).toMatchObject({ calls: 0, resultUsd: 0, pct: null });
    expect((await closedCalls([A], T, T + 4 * H, open)).get(A)).toEqual([]);
    // Both legs closed in the period: one flat-to-flat net call (Down $1,100 opened by the winner's close) at ~0, minus fees.
    const both = scoresFor();
    hedge(both, true);
    const closed = (await scoreAddresses([{ address: A, from: T }], T + 4 * H, 'closed-in', both)).get(A)!;
    expect(closed.calls).toBe(1);
    expect(closed.resultUsd).toBeCloseTo(-2 * fee, 6);
    expect(Math.abs(closed.pct!)).toBeLessThan(0.1);
    // Per wallet (the old way) the winner alone would have scored +10%.
    const mainOnly = (await both.store.fills('testnet', [{ address: A, from: T }], T + 4 * H)).get(A)!;
    expect(scoredCalls(mainOnly)[0].pct).toBeGreaterThan(9);
    // Showdown ('inside'): both legs opened and the winner closed inside the window → the hedge is flat, ~−fees.
    const inside = scoresFor();
    inside.store.addFills(A, roundTrip('ETH', T + H, T + 2 * H, 1, 3_000, 3_300, fee));
    inside.store.addFills(A2, [makeFill('ETH', T + H, false, 1, 3_000, 0, { feeUsd: fee })]);
    const duel = (await scoreAddresses([{ address: A, from: T }], T + 4 * H, 'inside', inside)).get(A)!;
    expect(duel.resultUsd).toBeCloseTo(-2 * fee, 6);
    expect(duel.pct! <= 0).toBe(true);
  });

  it('normal trading in two wallets scores as before (other coins, or the same coin one after the other)', async () => {
    const perWallet = scoresFor(memoryScoresStore(), undefined, memoryAccountMap([]));
    const merged = scoresFor();
    for (const deps of [perWallet, merged]) {
      deps.store.addFills(A, [...roundTrip('BTC', T, T + H, 0.01, 100_000, 103_000, 0.2), ...roundTrip('SOL', T + H, T + 4 * H, 10, 200, 190, 0.1)]);
      deps.store.addFills(A2, [...roundTrip('ETH', T + 30 * 60_000, T + 2 * H, 1, 3_000, 2_940, 0.3), ...roundTrip('BTC', T + 2 * H, T + 3 * H, 0.02, 101_000, 102_000, 0.4)]);
    }
    const before = [
      ...(await scoreAddresses([{ address: A, from: T - H }], T + 5 * H, 'closed-in', perWallet)).values(),
      ...(await scoreAddresses([{ address: A2, from: T - H }], T + 5 * H, 'closed-in', perWallet)).values(),
    ];
    const after = (await scoreAddresses([{ address: A, from: T - H }], T + 5 * H, 'closed-in', merged)).get(A)!;
    expect(after.calls).toBe(before.reduce((n, s) => n + s.calls, 0));
    expect(after.calls).toBe(4);
    expect(after.resultUsd).toBeCloseTo(before.reduce((n, s) => n + s.resultUsd, 0), 6);
    expect(after.putInUsd).toBeCloseTo(before.reduce((n, s) => n + s.putInUsd, 0), 6);
    const ids = (list: ScoredCall[]) => list.map((c) => [c.coin, c.openedAt, c.closedAt, c.resultUsd, c.putInUsd]);
    const one = (await closedCalls([A], T - H, T + 5 * H, perWallet)).get(A)!;
    const two = (await closedCalls([A2], T - H, T + 5 * H, perWallet)).get(A2)!;
    expect(ids((await closedCalls([A], T - H, T + 5 * H, merged)).get(A)!)).toEqual(ids([...one, ...two].sort((x, y) => y.closedAt - x.closedAt)));
  });

  it('net fills: a position open where the merged timeline starts is left out (partial), never scored', () => {
    // The main wallet's BTC Up was opened before anything read; the second wallet trades BTC meanwhile.
    const fills = netAccountFills([
      { from: T, fills: [makeFill('BTC', T + H, false, 0.01, 105_000, 0.01, { closedPnl: 50 })] },
      { from: T, fills: roundTrip('BTC', T + 30 * 60_000, T + 2 * H, 0.01, 100_000, 110_000) },
    ]);
    expect(fills.map((f) => f.startPosition)).toEqual([0.01, 0.02, 0.01]);
    expect(accountScoredCalls([
      { from: T, fills: [makeFill('BTC', T + H, false, 0.01, 105_000, 0.01, { closedPnl: 50 })] },
      { from: T, fills: roundTrip('BTC', T + 30 * 60_000, T + 2 * H, 0.01, 100_000, 110_000) },
    ])).toEqual([]);
    // Pace: the lowest leverage any wallet showed on the coin while the net call was open.
    const calls = accountScoredCalls([
      { from: T, fills: roundTrip('ETH', T, T + 2 * H, 1, 3_000, 3_030), spans: [{ coin: 'ETH', leverage: 40, firstSeen: T, lastSeen: T + 2 * H }] },
      { from: T, fills: roundTrip('ETH', T + H, T + 3 * H, 0.01, 3_000, 3_030), spans: [{ coin: 'ETH', leverage: 2, firstSeen: T + H, lastSeen: T + 3 * H }] },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0].putInUsd).toBeCloseTo((1.01 * 3_000) / 2, 6);
  });

  it('the busy cap counts the fills of all wallets', async () => {
    const deps = scoresFor();
    const half = Math.floor(FILLS_PER_ACCOUNT_MAX / 2) + 1;
    deps.store.addFills(A, Array.from({ length: half }, (_, i) => makeFill('BTC', T + i, true, 0.001, 100_000, i * 0.001)));
    deps.store.addFills(A2, Array.from({ length: half }, (_, i) => makeFill('ETH', T + i, true, 0.01, 3_000, i * 0.01)));
    expect((await scoreAddresses([{ address: A, from: T }], T + H, 'closed-in', deps)).get(A)).toMatchObject({ busy: true });
  });

  it('fails closed: an unreadable wallet table throws instead of scoring part of an account', async () => {
    const accounts = memoryAccountMap(rows());
    accounts.state.fail = true;
    const deps = scoresFor(memoryScoresStore(), () => T, accounts);
    await expect(scoreAddresses([{ address: A, from: T - H }], T, 'closed-in', deps)).rejects.toBeInstanceOf(AccountMapUnavailable);
    await expect(checkBots([A], deps)).rejects.toBeInstanceOf(AccountMapUnavailable);
  });

  it('bot rule: a burst split across wallets counts; stored under the account', async () => {
    const now = 10 * 86_400_000;
    const store = memoryScoresStore();
    const half = BOT_FILLS / 2;
    store.addFills(A, Array.from({ length: half }, (_, i) => makeFill('BTC', now - H + i * 100, i % 2 === 0, 0.001, 100_000, 0)));
    store.addFills(A2, Array.from({ length: half }, (_, i) => makeFill('BTC', now - H + i * 100 + 50, i % 2 === 0, 0.001, 100_000, 0)));
    // Without burstGroups (old stores) neither wallet bursts alone.
    expect((await checkBots([A], scoresFor(store, () => now))).get(A)).toBeNull();
    // With it, the account's fills together burst.
    const grouped = Object.assign(store, {
      async burstGroups(_n: string, groups: ReadonlyArray<{ key: string; addresses: readonly string[] }>, since: number) {
        const all = await store.recentFills('testnet', groups.flatMap((g) => g.addresses), 1_000_000);
        return new Set(groups.filter((g) => hasBurst(g.addresses.flatMap((a) => all.get(a) ?? []).map((f) => f.time).filter((t) => t >= since).sort((x, y) => x - y))).map((g) => g.key));
      },
    });
    const deps = scoresFor(grouped, () => now);
    expect((await checkBots([A], deps)).get(A)).toBe('burst');
    expect(store.botChecks.get(A)?.reason).toBe('burst');
    expect(store.botChecks.has(A2)).toBe(false);
    expect((await botReasons([A], deps)).get(A)).toBe('burst');
  });

  it('bot rule: the median hold is over the account’s newest fills on all wallets', () => {
    const quick = (base: number, n: number) => Array.from({ length: n }, (_, i) => roundTrip('BTC', base + i * 60_000, base + i * 60_000 + 10_000, 0.01, 100_000, 100_000)).flat();
    const each = quick(0, BOT_RECENT_FILLS / 4); // 100 fills per wallet: neither has 200 alone
    expect(botReasonFromWallets(false, [each])).toBeNull();
    expect(botReasonFromWallets(false, [each, quick(5 * H, BOT_RECENT_FILLS / 4)])).toBe('fast');
  });
});

describe('Climb per account', () => {
  const MON = Date.UTC(2026, 10, 30);
  it('a second wallet joins as its account; ranks cover both wallets', async () => {
    let now = MON + 2 * H;
    const scores = scoresFor(memoryScoresStore(), () => now);
    const climb = memoryClimbStore();
    const deps: ClimbDeps = { store: climb, scores, network: 'testnet', now: () => now, profiles: async () => new Map() };
    expect(await joinClimb(A2, deps)).toEqual({ ok: true });
    expect(await joinClimb(A, deps)).toEqual({ ok: true }); // same account: already in
    expect(await joinClimb(B, deps)).toEqual({ ok: true });
    expect((await climb.activeMembers('testnet')).map((m) => m.address)).toEqual([A, B]);
    scores.store.addFills(A3, roundTrip('BTC', MON + 3 * H, MON + 4 * H, 0.01, 100_000, 105_000));
    scores.store.addFills(B, roundTrip('ETH', MON + 3 * H, MON + 4 * H, 1, 3_000, 3_030));
    now = MON + 26 * H;
    expect((await runClimbNightly(deps)).ranked).toBe(2);
    const view = await climbView(A2, deps);
    expect(view.joined).toBe(true);
    expect(view.group?.rows.find((r) => r.me)).toMatchObject({ rank: 1, calls: 1, pct: 5 });
    await leaveClimb(A3, deps);
    expect((await climbView(A, deps)).joined).toBe(false);
  });
});

describe('Showdown per account', () => {
  const T0 = Date.UTC(2026, 11, 1, 10);
  const setup = () => {
    let now = T0; let n = 0;
    const scores = scoresFor(memoryScoresStore(), () => now);
    const bea: PublicProfile = { address: A as `0x${string}`, name: 'bea', avatar: 'moon', path: '/p/bea' };
    const deps: ShowdownDeps = {
      store: memoryShowdownStore(), scores, network: 'testnet', now: () => now,
      profiles: async () => new Map(), profileByName: async (name) => (name === 'bea' ? bea : null),
      nudge: async () => undefined, newId: () => `id${String(n++).padStart(20, '0')}`,
    };
    return { deps, scores, setNow: (t: number) => { now = t; } };
  };

  it('a second wallet can’t accept, name or decline as someone else: it is the creator', async () => {
    const { deps } = setup();
    const open = await createShowdown(A, { durationMs: H }, deps);
    await expect(actOnShowdown(open.id, A2, 'accept', deps)).rejects.toMatchObject({ status: 403, message: expect.stringMatching(/your own/) });
    await expect(createShowdown(A3, { durationMs: H, opponent: 'bea' }, deps)).rejects.toThrow(/someone else/);
    // The creator's other wallet may cancel it (same account); the view shows it as the creator's.
    expect((await showdownView(open.id, A2, deps))?.role).toBe('creator');
    expect((await actOnShowdown(open.id, A3, 'cancel', deps)).status).toBe('cancelled');
    // Created from a second wallet: stored under the account.
    expect((await createShowdown(A2, { durationMs: H }, deps)).creator).toBe(A);
  });

  it('fails closed when the wallet table can’t be read', async () => {
    const { deps } = setup();
    const open = await createShowdown(A, { durationMs: H }, deps);
    (deps.scores.accounts as ReturnType<typeof memoryAccountMap>).state.fail = true;
    await expect(actOnShowdown(open.id, A2, 'accept', deps)).rejects.toBeInstanceOf(AccountMapUnavailable);
  });

  it('settles over all wallets and waits for every wallet to sync', async () => {
    const { deps, scores, setNow } = setup();
    const row = await createShowdown(A, { durationMs: 2 * H }, deps);
    await actOnShowdown(row.id, B, 'accept', deps);
    scores.store.addFills(A2, roundTrip('BTC', T0 + 10 * 60_000, T0 + H, 0.01, 100_000, 104_000));
    scores.store.addFills(B, roundTrip('ETH', T0 + 10 * 60_000, T0 + H, 1, 3_000, 3_060));
    setNow(T0 + 2 * H + 60_000);
    for (const a of [A, A3, B]) scores.store.setSynced(a, T0 + 3 * H);
    expect(await settleDueShowdowns(deps)).toMatchObject({ waiting: 1, settled: 0 }); // A2 not synced yet
    scores.store.setSynced(A2, T0 + 3 * H);
    expect(await settleDueShowdowns(deps)).toMatchObject({ settled: 1 });
    expect((await deps.store.get(row.id))?.result).toMatchObject({ creatorPct: 4, opponentPct: 2, winner: 'creator', creatorCalls: 1 });
  });
});

describe('Crews per account', () => {
  const NOW = Date.UTC(2026, 11, 9, 12);
  const setup = () => {
    let n = 0;
    const scores = scoresFor(memoryScoresStore(), () => NOW);
    const deps: CrewDeps = {
      store: memoryCrewStore(), network: 'testnet', now: () => NOW, scores,
      usernames: async (list) => new Map(list.map((a) => [a, a === A ? 'alice' : 'bob'])),
      openCalls: async (address) => (address === A3 ? [{ coin: 'SOL', side: 'up', leverage: 3, pct: 1.5, openedAt: NOW - H }] : []),
      random: (bytes) => `id${String(++n).padStart(bytes === 12 ? 14 : 6, '0')}`,
    };
    return { deps, scores };
  };
  it('a second wallet is the same member; feed and board cover all wallets', async () => {
    const { deps, scores } = setup();
    const crew = await createCrew(B, 'Night owls', deps);
    await joinCrew(A2, crew.invite, deps);
    await joinCrew(A, crew.invite, deps); // already in as the account
    expect((await deps.store.members(crew.id)).map((m) => m.address)).toEqual([B, A]);
    expect((await myCrews(A3, deps)).map((c) => c.id)).toEqual([crew.id]);
    scores.store.addFills(A2, roundTrip('BTC', NOW - 3 * H, NOW - 2 * H, 0.01, 100_000, 102_000));
    const view = await crewView(A3, crew.id, deps);
    const me = view.members.find((m) => m.me)!;
    expect(me.name).toBe('alice');
    expect(view.board.find((r) => r.member === me.id)).toMatchObject({ rank: 1, pct: 2, calls: 1 });
    expect(view.feed.filter((f) => f.member === me.id).map((f) => f.kind).sort()).toEqual(['closed', 'open']);
  });
});

describe('public identity over all wallets', () => {
  it('any wallet resolves to its account’s public profile', async () => {
    setAccountMapForTests(memoryAccountMap(rows()));
    const store = memoryIdentityStore([{ address: A, username: 'frost_orca' }]);
    setIdentityStoreForTests(store);
    await store.save(A, { isPublic: true }, new Date());
    const found = await publicProfiles([A2, B]);
    expect(found.get(A2)).toMatchObject({ name: 'frost_orca', address: A });
    expect(found.has(B)).toBe(false);
  });

  it('results cover the closed calls of every wallet', async () => {
    setAccountMapForTests(memoryAccountMap(rows()));
    let tid = 1;
    const fill = (coin: string, time: number, side: 'A' | 'B', px: number, startPosition: number, closedPnl = 0): FillRow =>
      ({ tid: String(tid++), coin, px, sz: 1, side, time, fee: 0, feeToken: 'USDC', closedPnl, mode: null, liquidation: false, startPosition } as unknown as FillRow);
    const byWallet: Record<string, FillRow[]> = {
      [A]: [fill('ETH', 1_000, 'B', 100, 0), fill('ETH', 2_000, 'A', 110, 1, 10)],
      [A3]: [fill('ETH', 1_500, 'B', 100, 0), fill('ETH', 3_000, 'A', 95, 1, -5)],
    };
    setResultsReaderForTests({ fills: async (_n, address) => byWallet[address] ?? [], funding: async () => [] });
    const { calls, stats } = await publicResults(A2, 'testnet');
    expect(calls.map((c) => c.pct)).toEqual([10, -5]);
    expect(stats).toMatchObject({ calls: 2, wins: 1, losses: 1 });
  });
});

describe('free start per account', () => {
  it('volume is the sum of all wallets; the invite of the account covers every wallet', async () => {
    setAccountMapForTests(memoryAccountMap(rows()));
    const volumes: Record<string, number> = { [A]: 4_000, [A2]: 3_000, [A3]: 2_000, [B]: 1_000 };
    setFreeStartDepsForTests({ on: () => true, volume: async (w) => volumes[w] ?? 0, invited: async (wallets) => wallets.includes(A) });
    expect(await freeStart(A2)).toMatchObject({ invited: true, perpsLimitUsd: 25_000, perpsUsedUsd: 9_000, perpsLeftUsd: 16_000 });
    expect((await freeStart(A3)).perpsLeftUsd).toBe(16_000); // shared, not per wallet
    expect(await freeStart(B)).toMatchObject({ invited: false, perpsUsedUsd: 1_000, perpsLeftUsd: 9_000 });
  });
  it('per-address scope (someone else’s address): that wallet alone, the wallet table not read', async () => {
    const map = memoryAccountMap(rows());
    setAccountMapForTests(map);
    const volumes: Record<string, number> = { [A]: 4_000, [A2]: 3_000, [A3]: 2_000 };
    const asked: string[][] = [];
    setFreeStartDepsForTests({ on: () => true, volume: async (w) => volumes[w] ?? 0, invited: async (wallets) => { asked.push([...wallets]); return wallets.includes(A); } });
    expect(await freeStart(A2, { scope: 'address' })).toMatchObject({ invited: false, perpsLimitUsd: 10_000, perpsUsedUsd: 3_000, perpsLeftUsd: 7_000 });
    expect(asked).toEqual([[A2]]);
    expect(map.state.loads).toBe(0);
  });
  it('nothing is free when the wallets are unknown or one wallet’s volume can’t be read', async () => {
    const map = memoryAccountMap(rows());
    setAccountMapForTests(map);
    setFreeStartDepsForTests({ on: () => true, volume: async (w) => { if (w === A3) throw new Error('down'); return 0; }, invited: async () => true });
    expect((await freeStart(A)).perpsLeftUsd).toBe(0);
    map.state.fail = true;
    setFreeStartDepsForTests({ on: () => true, volume: async () => 0, invited: async () => true });
    expect(await freeStart(B)).toMatchObject({ invited: false, perpsLeftUsd: 0 });
  });
});

describe('invites per account', () => {
  const ev = (address: string) => ({ address, namespace: 'eip155' });
  it('a second wallet can’t use its own account’s code; another account can', async () => {
    const map = memoryAccountMap(rows());
    expect(await isOwnInvite(ev(A), ev(A2), map)).toBe(true);
    expect(await isOwnInvite(ev(A3), ev(A), map)).toBe(true);
    expect(await isOwnInvite(ev(A), ev(B), map)).toBe(false);
    expect(await isOwnInvite({ address: 'So1', namespace: 'solana' }, { address: 'So1', namespace: 'solana' }, map)).toBe(true);
    const down = memoryAccountMap(rows());
    down.state.fail = true;
    await expect(isOwnInvite(ev(A), ev(A2), down)).rejects.toBeInstanceOf(AccountMapUnavailable);
  });
  it('"traded" and the applied code look at every wallet of the account', async () => {
    const map = memoryAccountMap(rows());
    const seen: unknown[][] = [];
    const db = {
      query: async (sql: string, params: unknown[]) => {
        seen.push(params);
        const wallets = params[0] as string[];
        if (sql.includes('arcto_builder_fills')) return { rowCount: wallets.includes(A3) ? 1 : 0, rows: [] };
        return { rowCount: 1, rows: wallets.includes(A) ? [{ referral_id: 'ARCTO-1A2B3C4D5E' }] : [] };
      },
    } as never;
    expect(await accountHasTraded(db, A2, map)).toBe(true);
    expect(await accountHasTraded(db, B, map)).toBe(false);
    expect(await accountAppliedCode(db, ev(A2), map)).toBe('ARCTO-1A2B3C4D5E');
    expect(seen[0]).toEqual([[A, A2, A3]]);
    expect(IDENTITY_ACCOUNT_MAP).toBeDefined();
  });
});
