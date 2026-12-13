import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ADDRESS_DELAY_MS, HOUR_MS, LOSS_CHECK_FAILED, LOSS_LIMIT_MESSAGE, MAX_ADDRESSES, addBookAddress, checkBookAddress, cleanLabel, cleanLimit,
  clearLossCacheForTests, effectiveLimit, lossLimitBlock, memorySafetyStore, nextUtcMidnight, planLimitChange, realisedPnl, relabelBookAddress, removeBookAddress,
  bookException, setSafetyStoreForTests, setSpaceLimit, todaysLoss, unrealisedPnl, utcDay, utcDayStart, type AddDeps, type LimitRow,
} from '../src/server/safety';
import { memoryPerpsStore, type PerpsAccountRow } from '../src/server/perps-accounts';
import { claimCoins, type InfoFn, type ModePositionsStore } from '../src/server/markets-positions';
import { claimFresh } from '../src/server/auto-open';
import { makeCloid } from '../src/lib/markets/engine/tags';

/** Arcto v2 step 6 "Safety": address book + daily loss limit rules, and the claim refusal hooks. Fakes only. */

const NOW = Date.UTC(2026, 11, 6, 15, 0, 0);
const ACCOUNT = '0x1111111111111111111111111111111111111111';
const SPACE2 = '0x3333333333333333333333333333333333333333';
const DEST = '0x4444444444444444444444444444444444444444';
const DEST2 = '0x5555555555555555555555555555555555555555';

const accountRow = (createdAt = NOW - 5 * 86_400_000): PerpsAccountRow => ({
  address: ACCOUNT, did: 'did:privy:x', username: null, usernameChangedAt: null, mfaOn: true, mfaCheckedAt: null,
  sessionEpoch: null, security: {}, createdAt: new Date(createdAt),
});

function deps(extra: Partial<AddDeps> & { withdrawLogged?: boolean } = {}) {
  const store = memorySafetyStore({ withdrawLogged: () => extra.withdrawLogged === true });
  const perps = memoryPerpsStore();
  void perps.addAccountWallet({ account: ACCOUNT, address: ACCOUNT, index: 0, name: 'Main' });
  void perps.addAccountWallet({ account: ACCOUNT, address: SPACE2, index: 1, name: 'Degen' });
  const alerts: Array<{ account: string; title: string; lines: string[] }> = [];
  const value: AddDeps = {
    store, events: perps, mfaOn: async () => true, ledgerWithdrawn: async () => false,
    alert: async (account, title, lines) => { alerts.push({ account, title, lines }); }, now: () => NOW, ...extra,
  };
  return { deps: value, store, perps, alerts };
}

describe('safety · pure rules', () => {
  it('UTC day helpers', () => {
    expect(new Date(utcDayStart(NOW)).toISOString()).toBe('2026-12-06T00:00:00.000Z');
    expect(nextUtcMidnight(NOW).toISOString()).toBe('2026-12-07T00:00:00.000Z');
    expect(utcDay(NOW)).toBe('2026-12-06');
  });
  it('checks book addresses: format, checksum, never-destinations, company and own Spaces', () => {
    expect(checkBookAddress(DEST, [ACCOUNT])).toEqual({ ok: true, address: DEST });
    expect(checkBookAddress(DEST.toUpperCase().replace('0X', '0x'), [])).toEqual({ ok: true, address: DEST });
    expect(checkBookAddress('0xAbCdEf0000000000000000000000000000000000', [])).toMatchObject({ ok: false, error: 'Checksum doesn’t match. Paste it again.' });
    expect(checkBookAddress('hello', [])).toMatchObject({ ok: false, error: 'Not an EVM address.' });
    expect(checkBookAddress('0x0000000000000000000000000000000000000000', [])).toMatchObject({ ok: false });
    expect(checkBookAddress('0x2df1c51e09aecf9cacb7bc98cb1742757f163df7', [])).toMatchObject({ ok: false, error: 'Can’t receive USDC. Pick your own address.' });
    expect(checkBookAddress('0xbf92f22048693cda6754a6cc675965eb14a5aedd', [], ['0xbf92f22048693cda6754a6cc675965eb14a5aedd'])).toMatchObject({ ok: false, error: 'That’s an Arcto wallet. Pick your own address.' });
    expect(checkBookAddress(SPACE2, [ACCOUNT, SPACE2])).toMatchObject({ ok: false, error: 'That’s one of your Spaces. Use Move.' });
  });
  it('labels and limits', () => {
    expect(cleanLabel(undefined)).toBe('');
    expect(cleanLabel('  My   Ledger ')).toBe('My Ledger');
    expect(cleanLabel('x'.repeat(25))).toBeNull();
    expect(cleanLabel('<script>')).toBeNull();
    expect(cleanLimit(null)).toBeNull();
    expect(cleanLimit(50)).toBe(50);
    expect(cleanLimit('99.999')).toBe(100);
    expect(cleanLimit(9.99)).toBeUndefined();
    expect(cleanLimit(2_000_000)).toBeUndefined();
    expect(cleanLimit('abc')).toBeUndefined();
    expect(cleanLimit(Number.NaN)).toBeUndefined();
  });
  it('tighter applies now, looser (higher or off) from 00:00 UTC', () => {
    const tomorrow = nextUtcMidnight(NOW);
    expect(planLimitChange(null, 100, NOW)).toEqual({ limitUsd: 100, nextLimitUsd: null, nextFrom: null, applies: 'now' });
    expect(planLimitChange(null, null, NOW).applies).toBe('same');
    const row: LimitRow = { wallet: ACCOUNT, account: ACCOUNT, limitUsd: 100, nextLimitUsd: null, nextFrom: null, notifiedDay: null };
    expect(planLimitChange(row, 50, NOW)).toMatchObject({ limitUsd: 50, applies: 'now' });
    expect(planLimitChange(row, 100, NOW).applies).toBe('same');
    expect(planLimitChange(row, 250, NOW)).toEqual({ limitUsd: 100, nextLimitUsd: 250, nextFrom: tomorrow, applies: 'tomorrow' });
    expect(planLimitChange(row, null, NOW)).toEqual({ limitUsd: 100, nextLimitUsd: null, nextFrom: tomorrow, applies: 'tomorrow' });
    // A waiting change takes over at its time.
    const waiting = { ...row, nextLimitUsd: null, nextFrom: tomorrow };
    expect(effectiveLimit(waiting, NOW)).toBe(100);
    expect(effectiveLimit(waiting, tomorrow.getTime())).toBeNull();
  });
  it('realised P&L: perp fills only, fees off; unrealised from every dex; unreadable → throws', () => {
    expect(realisedPnl([
      { coin: 'BTC', closedPnl: '-30', fee: '1.5' }, { coin: 'xyz:TSLA', closedPnl: '10', fee: '0.5' },
      { coin: '@107', closedPnl: '0', fee: '3', feeToken: 'HYPE' }, { coin: 'PURR/USDC', closedPnl: '0', fee: '1' }, { coin: 'ETH', closedPnl: 'x', fee: 'y' },
    ])).toBeCloseTo(-22);
    expect(unrealisedPnl([{ assetPositions: [{ position: { unrealizedPnl: '-12.5' } }, { position: { unrealizedPnl: '4' } }] }, { assetPositions: [] }])).toBeCloseTo(-8.5);
    expect(() => unrealisedPnl([null as never])).toThrow();
  });
  it('today’s loss: since 00:00 UTC, pages full answers, main dex + HIP-3 dexes', async () => {
    const asked: Array<Record<string, unknown>> = [];
    const page = Array.from({ length: 2000 }, (_, i) => ({ coin: 'BTC', closedPnl: '-0.01', fee: '0', time: utcDayStart(NOW) + i }));
    const info = async <T,>(body: Record<string, unknown>): Promise<T> => {
      asked.push(body);
      if (body.type === 'userFillsByTime') return (Number(body.startTime) === utcDayStart(NOW) ? page : [{ coin: 'ETH', closedPnl: '-5', fee: '1', time: NOW }]) as T;
      if (body.type === 'perpDexs') return [null, { name: 'xyz' }] as T;
      if (body.type === 'clearinghouseState') return { assetPositions: body.dex === 'xyz' ? [{ position: { unrealizedPnl: '-4' } }] : [] } as T;
      throw new Error('unexpected');
    };
    // 'io' isn't on this network (testnet, 8 Dec 2026): never read, so the check doesn't fail on its HTTP 500.
    expect(await todaysLoss(info, ACCOUNT, NOW, ['xyz', 'io'])).toBe(30); // 20 + 6 + 4
    expect(asked.filter((b) => b.type === 'userFillsByTime').map((b) => b.startTime)).toEqual([utcDayStart(NOW), utcDayStart(NOW) + 2000]);
    expect(asked.filter((b) => b.type === 'clearinghouseState').map((b) => b.dex ?? '')).toEqual(['', 'xyz']);
    const gains = async <T,>(body: Record<string, unknown>): Promise<T> => (body.type === 'userFillsByTime' ? [{ coin: 'BTC', closedPnl: '50', fee: '1' }] : { assetPositions: [] }) as T;
    expect(await todaysLoss(gains, ACCOUNT, NOW, [])).toBe(0);
    await expect(todaysLoss(async <T,>() => null as T, ACCOUNT, NOW, [])).rejects.toThrow();
  });
});

describe('safety · address book', () => {
  it('needs 2FA on (403 needsMfa); nothing saved or logged', async () => {
    const { deps: d, store, perps } = deps({ mfaOn: async () => false });
    expect(await addBookAddress(accountRow(), { address: DEST }, d)).toEqual({ ok: false, status: 403, error: 'Turn on 2FA first.', needsMfa: true });
    expect(store.book).toHaveLength(0);
    expect(perps.eventLog).toHaveLength(0);
  });
  it('a sanctioned address is refused, and nothing is saved when screening can’t answer (fail closed)', async () => {
    const listed = deps();
    expect(await addBookAddress(accountRow(), { address: DEST }, { ...listed.deps, sanctioned: async () => true })).toEqual({ ok: false, status: 403, error: 'This address can’t be used.' });
    expect(listed.store.book).toHaveLength(0);
    const down = deps();
    expect(await addBookAddress(accountRow(), { address: DEST }, { ...down.deps, sanctioned: async () => { throw new Error('no list'); } })).toMatchObject({ ok: false, status: 503 });
    expect(down.store.book).toHaveLength(0);
    const clean = deps();
    expect(await addBookAddress(accountRow(), { address: DEST }, { ...clean.deps, sanctioned: async () => false })).toMatchObject({ ok: true });
  });
  it('a new address is ready 24 h later; logged and pushed; removing is instant', async () => {
    const { deps: d, perps, alerts } = deps();
    const added = await addBookAddress(accountRow(), { address: DEST, label: 'Ledger' }, d, { device: 'Chrome', country: 'DE' });
    expect(added).toMatchObject({ ok: true, instant: false, address: { label: 'Ledger', ready: false, readyAt: new Date(NOW + ADDRESS_DELAY_MS).toISOString() } });
    expect(perps.eventLog.at(-1)).toMatchObject({ address: ACCOUNT, kind: 'withdraw_address_added', source: 'server', device: 'Chrome', detail: { address: DEST, instant: false } });
    expect(alerts[0]).toMatchObject({ account: ACCOUNT, title: 'New withdrawal address' });
    expect(alerts[0].lines[0]).toContain('in 24 h');
    expect(await addBookAddress(accountRow(), { address: DEST }, d)).toMatchObject({ ok: false, status: 409 });
    // Renaming changes only the name: the 24 h wait stays (owner, 7 Dec 2026).
    const relabelled = await relabelBookAddress(accountRow(), { address: DEST, label: 'Cold wallet' }, d);
    expect(relabelled).toMatchObject({ ok: true, addresses: [{ label: 'Cold wallet', ready: false, readyAt: new Date(NOW + ADDRESS_DELAY_MS).toISOString() }] });
    expect(await relabelBookAddress(accountRow(), { address: DEST, label: '<b>' }, d)).toMatchObject({ ok: false, status: 400 });
    const removed = await removeBookAddress(accountRow(), { address: DEST.toUpperCase().replace('0X', '0x') }, d);
    expect(removed).toEqual({ ok: true, addresses: [] });
    expect(perps.eventLog.at(-1)).toMatchObject({ kind: 'withdraw_address_removed' });
    expect(await removeBookAddress(accountRow(), { address: DEST }, d)).toMatchObject({ ok: false, status: 404 });
    expect(await removeBookAddress(accountRow(), { address: 'nope' }, d)).toMatchObject({ ok: false, status: 400 });
    // Re-adding a removed one waits 24 h again (even within the first hour: the account had an address).
    expect(await addBookAddress(accountRow(NOW - 60_000), { address: DEST }, d)).toMatchObject({ ok: true, instant: false });
  });
  it('first-hour rule: the first address within 1 h of sign-up is ready now only when the account never withdrew', async () => {
    const young = accountRow(NOW - 30 * 60_000);
    expect(await addBookAddress(young, { address: DEST }, deps().deps)).toMatchObject({ ok: true, instant: true, address: { ready: true } });
    // Not the first address.
    const second = deps();
    await addBookAddress(young, { address: DEST }, second.deps);
    expect(await addBookAddress(young, { address: DEST2 }, second.deps)).toMatchObject({ ok: true, instant: false });
    // Older than an hour.
    expect(await addBookAddress(accountRow(NOW - HOUR_MS - 1), { address: DEST }, deps().deps)).toMatchObject({ instant: false });
    // A withdrawal in the account's log, in Hyperliquid's ledger, or a ledger that can't be read.
    expect(await addBookAddress(young, { address: DEST }, deps({ withdrawLogged: true }).deps)).toMatchObject({ instant: false });
    expect(await addBookAddress(young, { address: DEST }, deps({ ledgerWithdrawn: async () => true }).deps)).toMatchObject({ instant: false });
    expect(await addBookAddress(young, { address: DEST }, deps({ ledgerWithdrawn: async () => { throw new Error('down'); } }).deps)).toMatchObject({ instant: false });
  });
  it('ledger check covers every Space of the account', async () => {
    const seen: string[][] = [];
    await addBookAddress(accountRow(NOW - 60_000), { address: DEST }, deps({ ledgerWithdrawn: async (wallets) => { seen.push(wallets); return false; } }).deps);
    expect(seen[0]).toEqual(expect.arrayContaining([ACCOUNT, SPACE2]));
  });
  it('refuses own Spaces, bad labels, more than the maximum; a failing store throws (route 500)', async () => {
    const { deps: d, store } = deps();
    expect(await addBookAddress(accountRow(), { address: SPACE2 }, d)).toMatchObject({ ok: false, status: 400, error: 'That’s one of your Spaces. Use Move.' });
    expect(await addBookAddress(accountRow(), { address: DEST, label: 42 }, d)).toMatchObject({ ok: false, status: 400 });
    for (let i = 0; i < MAX_ADDRESSES; i += 1) {
      expect(await addBookAddress(accountRow(), { address: `0x${(0x9000 + i).toString(16).padStart(40, '0')}` }, d)).toMatchObject({ ok: true });
    }
    expect(await addBookAddress(accountRow(), { address: DEST }, d)).toMatchObject({ ok: false, status: 409 });
    store.fail = true;
    await expect(addBookAddress(accountRow(), { address: DEST2 }, d)).rejects.toThrow();
  });
});

describe('safety · loss limit settings', () => {
  it('only the account’s own Spaces; tighter now, looser at 00:00 UTC; logged', async () => {
    const { deps: d, store, perps } = deps();
    expect(await setSpaceLimit(accountRow(), { wallet: DEST, limitUsd: 50 }, d)).toMatchObject({ ok: false, status: 403 });
    expect(await setSpaceLimit(accountRow(), { wallet: 'x', limitUsd: 50 }, d)).toMatchObject({ ok: false, status: 400 });
    expect(await setSpaceLimit(accountRow(), { wallet: SPACE2, limitUsd: 5 }, d)).toMatchObject({ ok: false, status: 400 });
    expect(await setSpaceLimit(accountRow(), { wallet: SPACE2, limitUsd: 100 }, d)).toMatchObject({ ok: true, applies: 'now', limit: { limitUsd: 100, nextFrom: null } });
    expect(await setSpaceLimit(accountRow(), { wallet: SPACE2, limitUsd: null }, d)).toMatchObject({ ok: true, applies: 'tomorrow', limit: { limitUsd: 100, nextLimitUsd: null, nextFrom: '2026-12-07T00:00:00.000Z' } });
    expect(await setSpaceLimit(accountRow(), { wallet: SPACE2, limitUsd: 40 }, d)).toMatchObject({ ok: true, applies: 'now', limit: { limitUsd: 40, nextFrom: null } });
    expect(store.limits.get(SPACE2)).toMatchObject({ account: ACCOUNT, limitUsd: 40 });
    expect(perps.eventLog.filter((e) => e.kind === ('loss_limit_set' as never))).toHaveLength(3);
  });
});

describe('safety · claim refusal hook (lossLimitBlock)', () => {
  beforeEach(() => clearLossCacheForTests());
  afterEach(() => setSafetyStoreForTests(undefined));
  const withLimit = async (limitUsd: number) => {
    const store = memorySafetyStore();
    await store.setLossLimit({ wallet: SPACE2, account: ACCOUNT, limitUsd, nextLimitUsd: null, nextFrom: null });
    return store;
  };
  const noInfo = async <T,>(): Promise<T> => { throw new Error('no Hyperliquid read expected'); };

  it('no store (no database) or no limit: allowed without reading Hyperliquid', async () => {
    expect(await lossLimitBlock(SPACE2, 'testnet', noInfo, { store: null })).toBeNull();
    expect(await lossLimitBlock(SPACE2, 'testnet', noInfo, { store: memorySafetyStore() })).toBeNull();
  });
  it('under the limit: allowed; at or past it: the one line, one notification a day', async () => {
    const store = await withLimit(100);
    const notes: string[] = [];
    const events = memoryPerpsStore();
    const base = { store, events, now: () => NOW, notify: async (account: string, wallet: string) => { notes.push(`${account}:${wallet}`); } };
    expect(await lossLimitBlock(SPACE2, 'testnet', noInfo, { ...base, loss: async () => 99.99 })).toBeNull();
    expect(await lossLimitBlock(SPACE2, 'testnet', noInfo, { ...base, loss: async () => 100 })).toBe(LOSS_LIMIT_MESSAGE);
    expect(await lossLimitBlock(SPACE2.toUpperCase().replace('0X', '0x'), 'testnet', noInfo, { ...base, loss: async () => 140 })).toBe(LOSS_LIMIT_MESSAGE);
    expect(notes).toEqual([`${ACCOUNT}:${SPACE2}`]);
    expect(events.eventLog).toHaveLength(1);
    expect(events.eventLog[0]).toMatchObject({ address: ACCOUNT, kind: 'loss_limit_reached' });
    // Next UTC day: a new notification.
    expect(await lossLimitBlock(SPACE2, 'testnet', noInfo, { ...base, now: () => NOW + 86_400_000, loss: async () => 140 })).toBe(LOSS_LIMIT_MESSAGE);
    expect(notes).toHaveLength(2);
    expect(LOSS_LIMIT_MESSAGE).toBe('Daily loss limit reached in this Space. Resets 00:00 UTC.');
  });
  it('fails closed: unreadable loss or store throws', async () => {
    const store = await withLimit(50);
    await expect(lossLimitBlock(SPACE2, 'testnet', noInfo, { store, now: () => NOW, loss: async () => { throw new Error('hl down'); } })).rejects.toThrow(LOSS_CHECK_FAILED);
    store.fail = true;
    await expect(lossLimitBlock(SPACE2, 'testnet', noInfo, { store, now: () => NOW })).rejects.toThrow();
  });
  it('reads Hyperliquid by default (cached 15 s) through the given info', async () => {
    const store = await withLimit(20);
    let reads = 0;
    const info = async <T,>(body: Record<string, unknown>): Promise<T> => {
      reads += 1;
      if (body.type === 'perpDexs') return [null, { name: 'xyz' }, { name: 'io' }] as T;
      return (body.type === 'userFillsByTime' ? [{ coin: 'BTC', closedPnl: '-25', fee: '0' }] : { assetPositions: [] }) as T;
    };
    const opts = { store, now: () => NOW, notify: async () => undefined, events: null };
    expect(await lossLimitBlock(SPACE2, 'testnet', info, opts)).toBe(LOSS_LIMIT_MESSAGE);
    const first = reads;
    expect(await lossLimitBlock(SPACE2, 'testnet', info, opts)).toBe(LOSS_LIMIT_MESSAGE);
    expect(reads).toBe(first);
  });
});

describe('safety · server claim paths refuse opens past the limit', () => {
  const store: ModePositionsStore = { open: async () => [], close: async () => undefined, insert: async () => ({ result: 'saved' }), releaseClaims: async () => 0 };
  const info: InfoFn = async <T,>(_n: string, body: Record<string, unknown>) => {
    if (body.type === 'clearinghouseState') return { assetPositions: [] } as T;
    if (body.type === 'frontendOpenOrders') return [] as T;
    if (body.type === 'perpDexs') return [null] as T;
    if (body.type === 'userFillsByTime') return [{ coin: 'BTC', closedPnl: '-80', fee: '0' }] as T;
    throw new Error(`unexpected ${String(body.type)}`);
  };
  const plain = { store, info, now: () => NOW, cache: false as const, limit: false as const, budget: false as const };
  afterEach(() => { setSafetyStoreForTests(undefined); clearLossCacheForTests(); });

  it('claimCoins: every claim refused with the one line (reason loss-limit); allowed when the check says no', async () => {
    const cloid = makeCloid({ mode: 'packs', groupId: 'abababababab03', leg: 0, address: SPACE2 });
    const eth = makeCloid({ mode: 'packs', groupId: 'abababababab03', leg: 1, address: SPACE2 });
    const claims = [{ coin: 'BTC', cloid, side: 'up' as const }, { coin: 'ETH', cloid: eth }];
    expect(await claimCoins(SPACE2, 'testnet', claims, { ...plain, lossLimit: async () => LOSS_LIMIT_MESSAGE })).toEqual({
      claimed: [], refused: [
        { coin: 'BTC', ownerMode: 'other', reason: 'loss-limit', message: LOSS_LIMIT_MESSAGE },
        { coin: 'ETH', ownerMode: 'other', reason: 'loss-limit', message: LOSS_LIMIT_MESSAGE },
      ],
    });
    expect((await claimCoins(SPACE2, 'testnet', claims, { ...plain, lossLimit: async () => null })).claimed).toEqual(['BTC', 'ETH']);
  });
  it('claimCoins default hook: the stored limit and Hyperliquid fills decide; no database → no limit', async () => {
    const cloid = makeCloid({ mode: 'packs', groupId: 'abababababab04', leg: 0, address: SPACE2 });
    expect((await claimCoins(SPACE2, 'testnet', [{ coin: 'BTC', cloid, side: 'up' }], plain)).claimed).toEqual(['BTC']);
    const limits = memorySafetyStore();
    await limits.setLossLimit({ wallet: SPACE2, account: ACCOUNT, limitUsd: 50, nextLimitUsd: null, nextFrom: null });
    await limits.markNotified(SPACE2, utcDay(Date.now())); // no notification from a test
    setSafetyStoreForTests(limits);
    const result = await claimCoins(SPACE2, 'testnet', [{ coin: 'BTC', cloid, side: 'up' }], plain);
    expect(result.refused[0]).toMatchObject({ reason: 'loss-limit', message: LOSS_LIMIT_MESSAGE });
  });
  it('claimCoins fails closed when the check can’t be made', async () => {
    const cloid = makeCloid({ mode: 'packs', groupId: 'abababababab05', leg: 0, address: SPACE2 });
    await expect(claimCoins(SPACE2, 'testnet', [{ coin: 'BTC', cloid }], { ...plain, lossLimit: async () => { throw new Error(LOSS_CHECK_FAILED); } })).rejects.toThrow(LOSS_CHECK_FAILED);
  });
  it('claimFresh (automatic opens): throws the line, no claim row', async () => {
    const inserted: unknown[] = [];
    const fake: ModePositionsStore = { ...store, insert: async (row) => { inserted.push(row); return { result: 'saved' }; } };
    const hl = async <T,>(body: Record<string, unknown>): Promise<T> => (body.type === 'frontendOpenOrders' ? [] : { assetPositions: [] }) as T;
    const cloid = makeCloid({ mode: 'autopilot', groupId: 'abababababab01', leg: 0, address: SPACE2 });
    const row = { address: SPACE2, network: 'testnet' as const, coin: 'BTC', mode: 'autopilot' as const, groupId: 'abababababab01', cloid, side: 'up' as const };
    await expect(claimFresh(hl, row, { store: fake, lossLimit: async () => LOSS_LIMIT_MESSAGE })).rejects.toThrow(LOSS_LIMIT_MESSAGE);
    expect(inserted).toHaveLength(0);
    await claimFresh(hl, row, { store: fake, lossLimit: null });
    expect(inserted).toHaveLength(1);
  });
});

describe("safety · the owner's one exception (WITHDRAW_BOOK_EXCEPTION, owner 12 Dec 2026)", () => {
  const BUILDER = '0xbf92f22048693cda6754a6cc675965eb14a5aedd';
  let saved: string | undefined;
  // The builder is an operator wallet only because the build sets it (nothing is built in).
  beforeEach(() => { saved = process.env.WITHDRAW_BOOK_EXCEPTION; vi.stubEnv('PUBLIC_HL_BUILDER_ADDRESS', BUILDER); });
  afterEach(() => { vi.unstubAllEnvs(); if (saved === undefined) delete process.env.WITHDRAW_BOOK_EXCEPTION; else process.env.WITHDRAW_BOOK_EXCEPTION = saved; });

  it('reads one account and one address; anything else means no exception', () => {
    expect(bookException(ACCOUNT, { WITHDRAW_BOOK_EXCEPTION: `${ACCOUNT.toUpperCase().replace('0X', '0x')}:${BUILDER}` })).toBe(BUILDER);
    expect(bookException(SPACE2, { WITHDRAW_BOOK_EXCEPTION: `${ACCOUNT}:${BUILDER}` })).toBeNull();
    expect(bookException(ACCOUNT, {})).toBeNull();
    expect(bookException(ACCOUNT, { WITHDRAW_BOOK_EXCEPTION: `${ACCOUNT}:nope` })).toBeNull();
  });

  it('that account saves that Arcto wallet, ready at once, logged and alerted; other accounts are still refused', async () => {
    process.env.WITHDRAW_BOOK_EXCEPTION = `${ACCOUNT}:${BUILDER}`;
    const { deps: d, perps, alerts } = deps();
    const added = await addBookAddress(accountRow(), { address: BUILDER, label: 'Builder' }, d);
    expect(added).toMatchObject({ ok: true, instant: true, address: { ready: true } });
    expect(perps.eventLog.at(-1)).toMatchObject({ kind: 'withdraw_address_added', detail: { address: BUILDER, instant: true, exception: true } });
    expect(alerts[0].lines[0]).toContain('can receive withdrawals now');
    // Another address for the same account still waits 24 h.
    expect(await addBookAddress(accountRow(), { address: DEST }, d)).toMatchObject({ ok: true, instant: false });
    // Another account: the builder is still an Arcto wallet.
    const other: PerpsAccountRow = { ...accountRow(), address: SPACE2 };
    expect(await addBookAddress(other, { address: BUILDER }, deps().deps)).toMatchObject({ ok: false, status: 400, error: 'That’s an Arcto wallet. Pick your own address.' });
  });

  it('still needs 2FA and the sanctions check', async () => {
    process.env.WITHDRAW_BOOK_EXCEPTION = `${ACCOUNT}:${BUILDER}`;
    expect(await addBookAddress(accountRow(), { address: BUILDER }, deps({ mfaOn: async () => false }).deps)).toMatchObject({ ok: false, status: 403, needsMfa: true });
    expect(await addBookAddress(accountRow(), { address: BUILDER }, { ...deps().deps, sanctioned: async () => true })).toMatchObject({ ok: false, status: 403 });
  });
});
