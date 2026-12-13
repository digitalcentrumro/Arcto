import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Rule } from '../src/server/markets-autopilot';
import type { Moment } from '../src/server/markets-moments';

/**
 * Automatic opens with the Auto key (review 7 Dec 2026): an order whose answer is lost keeps its claim; Autopilot prices
 * its exits from the fill and closes again when the market already passed one; one share per Ping alert; Moments retries
 * a partial close; a lost worker lease stops the tick. Orders, claims and Hyperliquid reads are fakes.
 */
const shared = vi.hoisted(() => ({
  orders: [] as Array<Record<string, unknown>>,
  next: [] as Array<(input: Record<string, unknown>) => unknown>,
  claimed: new Set<string>(),
  released: [] as string[],
  mark: 100,
}));

vi.mock('../src/server/db', () => ({ database: () => ({}), ensureDatabaseSchema: async () => undefined, normalizeAccountAddress: (a: string) => a.toLowerCase() }));
vi.mock('../src/server/server-key', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  serverOrder: async (_user: string, input: Record<string, unknown>) => {
    shared.orders.push(input);
    const step = shared.next.shift();
    return step ? step(input) : { status: 'ok', response: { type: 'order', data: { statuses: [{ resting: { oid: 1 } }] } } };
  },
  serverSetLeverage: async () => ({}),
  serverAddMargin: async () => ({}),
  cancelAutoOrders: async () => 0,
}));
vi.mock('../src/server/auto-open', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // A claim per share (coin, mode, group): a second one of the same share is refused, as the real store's 'exists'.
  claimFresh: async (_info: unknown, row: { coin: string; mode: string; groupId: string; cloid: string }) => {
    const share = `${row.coin}|${row.mode}|${row.groupId}`;
    if (shared.claimed.has(share)) throw new Error(`${row.coin} is already open here. Nothing was opened.`);
    shared.claimed.add(share);
    return { joined: null, release: async () => { shared.claimed.delete(share); shared.released.push(row.cloid); return 1; }, confirm: async () => undefined };
  },
}));
const hl = async (body: Record<string, unknown>) => {
  if (body.type === 'metaAndAssetCtxs') return [{ universe: [{ name: 'BTC', szDecimals: 3, maxLeverage: 40 }] }, [{ markPx: '100', midPx: '100' }]];
  if (body.type === 'allMids') return { BTC: String(shared.mark) };
  throw new Error(`unexpected ${String(body.type)}`);
};
vi.mock('../src/server/markets-positions', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  hlInfo: async (_network: string, body: Record<string, unknown>) => hl(body),
}));

const { OrderUnknownError, LeaseLostError } = await import('../src/server/server-key');
const { liveAutopilotDeps, autopilotEngine, memoryAutopilotStore, exitsOnRightSide } = await import('../src/server/markets-autopilot');
const { liveTapDeps, tapGroupId } = await import('../src/server/markets-ping-tap');
const { liveCopyLegs } = await import('../src/server/markets-mirror-copy');
const { closeOutcome, memoryMomentStore, momentsEngine, MAX_CLOSE_ATTEMPTS, MOMENT_CLOSE_FAILED, MOMENT_NOT_CONFIRMED } = await import('../src/server/markets-moments');
const { WeightBudget } = await import('../src/server/worker/core');

const U = '0x00000000000000000000000000000000000000aa';
const info = hl as <T>(body: Record<string, unknown>) => Promise<T>;
const filled = (totalSz: string, avgPx?: string) => () => ({ status: 'ok', response: { type: 'order', data: { statuses: [{ filled: { totalSz, oid: 5, ...(avgPx ? { avgPx } : {}) } }] } } });
const rule: Rule = { id: 'r1', network: 'testnet', address: U, enabled: true, lastFiredAt: null, createdAt: 0, coin: 'BTC', when: 'drops', movePct: 5, isLong: true, usd: 50, leverage: 5, takePct: 10, stopPct: 5 };

beforeEach(() => {
  shared.orders = [];
  shared.next = [];
  shared.claimed.clear();
  shared.released = [];
  shared.mark = 100;
});

describe('autopilot: lost answers, exits from the fill', () => {
  const open = () => liveAutopilotDeps('testnet', info)!.open(rule, 100);

  it('an unknown outcome keeps the claim (and says so); a refusal releases it', async () => {
    shared.next = [() => { throw new OrderUnknownError(); }];
    await expect(open()).rejects.toBeInstanceOf(OrderUnknownError);
    expect(shared.released).toEqual([]);
    expect(shared.claimed.size).toBe(1);
    shared.claimed.clear();
    shared.next = [() => { throw new Error('Insufficient margin'); }];
    await expect(open()).rejects.toThrow('Insufficient margin');
    expect(shared.released).toHaveLength(1);
  });

  it('take-profit and stop are priced from the average fill, not the mid before the order', async () => {
    shared.next = [filled('2.5', '101')];
    await open();
    const triggers = shared.orders.filter((o) => o.trigger).map((o) => (o.trigger as { tpsl: string; triggerPx: string }));
    // +10% / −5% of the stake at 5× from 101: 101 × 1.02 and 101 × 0.99 (from the mid 100 they would be 102 and 99).
    expect(triggers).toEqual([expect.objectContaining({ tpsl: 'tp', triggerPx: '103.02' }), expect.objectContaining({ tpsl: 'sl', triggerPx: '99.99' })]);
    expect(shared.orders.every((o, i) => i === 0 || o.reduceOnly === true)).toBe(true);
  });

  it('when the market already passed the stop, it closes again (reduce-only) instead of leaving it', async () => {
    shared.next = [filled('2.5', '101')];
    shared.mark = 99.5;
    await expect(open()).rejects.toThrow(/closed again/);
    expect(shared.orders).toHaveLength(2);
    expect(shared.orders[1]).toMatchObject({ reduceOnly: true, tif: 'Ioc', isBuy: false, sz: '2.500' });
    expect(shared.orders.some((o) => o.trigger)).toBe(false);
  });

  it('pure: which side the exits must be on', () => {
    expect(exitsOnRightSide(true, 103, 99, 100)).toBe(true);
    expect(exitsOnRightSide(true, 103, 99, 98)).toBe(false);
    expect(exitsOnRightSide(false, 97, 101, 100)).toBe(true);
    expect(exitsOnRightSide(false, 97, 101, 96)).toBe(false);
  });

  it('a lost lease stops the tick and writes no event', async () => {
    const store = memoryAutopilotStore();
    await store.insert({ ...rule });
    const engine = autopilotEngine({ store, network: 'testnet', prevDay: async () => new Map([['BTC', 110]]), open: async () => { throw new LeaseLostError(); } });
    await expect(engine.tick({ network: 'testnet', now: 1e12, mids: new Map([['BTC', 100]]), budget: new WeightBudget(600, () => 1e12), canTrade: true, info })).rejects.toBeInstanceOf(LeaseLostError);
    expect(await store.events('testnet', U, 10)).toEqual([]);
  });
});

describe('ping one-tap: one share per alert', () => {
  it('the group is fixed per alert', () => {
    expect(tapGroupId('7')).toBe(tapGroupId('7'));
    expect(tapGroupId('7')).not.toBe(tapGroupId('8'));
    expect(tapGroupId('7')).toMatch(/^[0-9a-f]{14}$/);
  });
  it('a second tap of the same alert is refused; another alert is its own share', async () => {
    const deps = liveTapDeps('testnet')!;
    shared.next = [filled('0.5', '100')];
    await deps.open(U, 'BTC', true, 25, '7');
    await expect(deps.open(U, 'BTC', true, 25, '7')).rejects.toMatchObject({ status: 409, message: /already open here/ });
    shared.next = [filled('0.5', '100')];
    await deps.open(U, 'BTC', true, 25, '8');
    expect(shared.orders.filter((o) => o.reduceOnly === false)).toHaveLength(2);
  });
  it('a retry after an unknown outcome is refused (the claim stays); after a refusal it may go again', async () => {
    const deps = liveTapDeps('testnet')!;
    shared.next = [() => { throw new OrderUnknownError(); }];
    await expect(deps.open(U, 'BTC', true, 25, '9')).rejects.toMatchObject({ status: 502 });
    await expect(deps.open(U, 'BTC', true, 25, '9')).rejects.toMatchObject({ status: 409 });
    shared.next = [() => { throw new Error('Insufficient margin'); }];
    await expect(deps.open(U, 'BTC', true, 25, '10')).rejects.toThrow('Insufficient margin');
    shared.next = [filled('0.5', '100')];
    await deps.open(U, 'BTC', true, 25, '10');
  });
});

describe('mirror copy: a lost answer keeps the claim', () => {
  it('unknown → claim kept; refusal → released', async () => {
    const legs = liveCopyLegs('testnet', 'mirror-copy');
    const f = { id: 'f1', network: 'testnet', address: U, vault: '0x' + 'cc'.repeat(20), vaultName: 'V', budgetUsd: 100, lossLimitPct: 20, status: 'active' as const, groupId: 'aaaaaaaaaaaaaa', realizedUsd: 0, note: null, createdAt: 0 };
    shared.next = [() => { throw new OrderUnknownError(); }];
    await expect(legs.trade(f, { coin: 'BTC', deltaUsd: 50, reduceOnly: false, leverage: 2 }, 100, info)).rejects.toBeInstanceOf(OrderUnknownError);
    expect(shared.released).toEqual([]);
    shared.claimed.clear();
    shared.next = [() => { throw new Error('Insufficient margin'); }];
    await expect(legs.trade(f, { coin: 'BTC', deltaUsd: 50, reduceOnly: false, leverage: 2 }, 100, info)).rejects.toThrow('Insufficient margin');
    expect(shared.released).toHaveLength(1);
  });
});

describe('moments: unknown opens stay open, partial closes retry, a lost lease puts it back', () => {
  const AT = 10_000_000;
  const moment = (over: Partial<Moment> = {}): Moment => ({
    id: 'm1', network: 'testnet', address: U, eventId: null, label: 'CPI', at: AT, coin: 'BTC', isLong: true, usd: 50, leverage: 2,
    openBeforeMin: 5, closeAfterMin: 15, status: 'scheduled', groupId: 'bbbbbbbbbbbbbb', openedAt: null, closedAt: null, note: null, createdAt: 0,
    openedSz: null, closeAttempts: 0, ...over,
  });
  const ctx = (now: number) => ({ network: 'testnet' as const, now, mids: new Map([['BTC', 100]]), budget: new WeightBudget(600, () => now), canTrade: true, info });
  const engine = (store: ReturnType<typeof memoryMomentStore>, open: () => Promise<number>, close: () => Promise<'closed' | 'partial' | 'none' | 'not-ours'>) =>
    momentsEngine({ store, network: 'testnet', newId: () => 'x', open, close });

  it('pure: closed only when under one size step is left of what was sent', () => {
    expect(closeOutcome(0.005, 0.005, 3)).toBe('closed');
    expect(closeOutcome(0.005, 0.0045, 3)).toBe('closed');
    expect(closeOutcome(0.005, 0.003, 3)).toBe('partial');
    expect(closeOutcome(0.005, null, 3)).toBe('partial');
  });
  it('an open whose outcome is unknown stays open (its close still runs)', async () => {
    const store = memoryMomentStore();
    await store.insert(moment());
    await engine(store, async () => { throw new OrderUnknownError(); }, async () => 'closed').tick(ctx(AT - 4 * 60_000));
    expect(store.rows.get('m1')).toMatchObject({ status: 'open', note: MOMENT_NOT_CONFIRMED });
  });
  it('a lost lease before the open puts it back to scheduled and stops the tick', async () => {
    const store = memoryMomentStore();
    await store.insert(moment());
    await expect(engine(store, async () => { throw new LeaseLostError(); }, async () => 'closed').tick(ctx(AT - 4 * 60_000))).rejects.toBeInstanceOf(LeaseLostError);
    expect(store.rows.get('m1')?.status).toBe('scheduled');
  });
  it('a partial close keeps it open and counts an attempt; it gives up after the most attempts', async () => {
    const store = memoryMomentStore();
    await store.insert(moment({ status: 'open', openedAt: AT - 300_000, openedSz: 0.5 }));
    const e = engine(store, async () => 0.5, async () => 'partial');
    await e.tick(ctx(AT + 16 * 60_000));
    expect(store.rows.get('m1')).toMatchObject({ status: 'open', closeAttempts: 1, note: 'Partly closed. Trying again.' });
    for (let i = 1; i < MAX_CLOSE_ATTEMPTS; i += 1) await e.tick(ctx(AT + (16 + i) * 60_000));
    expect(store.rows.get('m1')).toMatchObject({ status: 'failed', note: MOMENT_CLOSE_FAILED });
  });
});
