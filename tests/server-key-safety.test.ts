import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

/**
 * Auto trading key (server/server-key.ts), review 7 Dec 2026: lost order answers, turn-off keeps protection, the key is
 * destroyed with the switch off, NaN values, network per row, fencing. The database, Hyperliquid and sanctions are fakes.
 */
const shared = vi.hoisted(() => {
  process.env.PUBLIC_HL_TESTNET = 'true';
  return {
    queries: [] as Array<{ sql: string; values: unknown[] }>,
    agentRow: null as null | Record<string, unknown>,
    pendingStill: true,
    order: async (_action: unknown): Promise<unknown> => ({ status: 'ok', response: { type: 'order', data: { statuses: [{ resting: { oid: 1 } }] } } }),
    cancel: async (_action: unknown): Promise<unknown> => ({ status: 'ok', response: { type: 'cancel', data: { statuses: ['success'] } } }),
    orderStatus: async (_params: unknown): Promise<unknown> => ({ status: 'unknownOid' }),
    openOrders: async (_params: unknown): Promise<unknown[]> => [],
    extraAgents: async (): Promise<unknown[]> => [],
    calls: [] as string[],
  };
});

vi.mock('../src/server/db', () => {
  const answer = async (sql: string, values: unknown[] = []) => {
    shared.queries.push({ sql, values });
    if (/SELECT agent_address, sealed, limits/.test(sql)) return { rows: shared.agentRow ? [shared.agentRow] : [], rowCount: shared.agentRow ? 1 : 0 };
    if (/INSERT INTO arcto_server_key_log[\s\S]*RETURNING id/.test(sql)) return { rows: [{ id: 42 }], rowCount: 1 };
    if (/SUM\(notional_usd\)/.test(sql)) return { rows: [{ used: 0 }], rowCount: 1 };
    if (/SET status='off'/.test(sql)) return { rows: [{ agent_address: '0xagent' }], rowCount: 1 };
    if (/SELECT agent_address FROM arcto_server_agents/.test(sql)) return { rows: [{ agent_address: '0xagent' }], rowCount: 1 };
    if (/SELECT 1 FROM arcto_server_agents/.test(sql)) return { rows: shared.pendingStill ? [{}] : [], rowCount: shared.pendingStill ? 1 : 0 };
    if (/SET status='active'/.test(sql)) return { rows: [], rowCount: 1 };
    if (/FROM arcto_perps_attestations/.test(sql)) return { rows: [{ terms_version: '2026-11-28', country: 'RO', region: '' }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  };
  const pool = { query: answer, connect: async () => ({ query: answer, release: () => undefined }) };
  return { database: () => pool, ensureDatabaseSchema: async () => undefined, normalizeAccountAddress: (a: string) => a.toLowerCase() };
});
vi.mock('../src/server/sanctions', () => ({ isSanctioned: async () => false, ScreeningUnavailable: class extends Error {} }));
vi.mock('../src/server/markets-positions', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  hlInfo: async (_network: string, body: Record<string, unknown>) => {
    if (body.type === 'perpDexs') return [null, { name: 'xyz' }, { name: 'io' }];
    if (body.type === 'metaAndAssetCtxs') return [{ universe: [{ name: 'BTC', szDecimals: 3, maxLeverage: 40 }] }, [{ markPx: '100', midPx: '100' }]];
    throw new Error(`unexpected ${String(body.type)}`);
  },
}));
vi.mock('@nktkas/hyperliquid', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@nktkas/hyperliquid')>();
  class ExchangeClient {
    order(action: unknown) { shared.calls.push('order'); return shared.order(action); }
    cancel(action: unknown) { shared.calls.push('cancel'); return shared.cancel(action); }
  }
  class InfoClient {
    orderStatus(params: unknown) { shared.calls.push('orderStatus'); return shared.orderStatus(params); }
    frontendOpenOrders(params: unknown) { shared.calls.push('frontendOpenOrders'); return shared.openOrders(params); }
    extraAgents() { return shared.extraAgents(); }
    maxBuilderFee() { return Promise.resolve(0); }
  }
  return { ...actual, ExchangeClient, InfoClient };
});

const { ApiRequestError } = await import('@nktkas/hyperliquid');
const sk = await import('../src/server/server-key');
const { makeCloid, newGroupId } = await import('../src/lib/markets/engine/tags');
const { workerTick, WeightBudget } = await import('../src/server/worker/core');

const U = '0x00000000000000000000000000000000000000aa';
const SECRET = 'ab'.repeat(32);
const key = generatePrivateKey();
const agent = privateKeyToAccount(key).address.toLowerCase();
const tag = (mode: 'autopilot' | 'calls' = 'autopilot', reduce = false) => makeCloid({ mode, groupId: newGroupId(), leg: reduce ? 1 : 0, address: U });
const switchOn = () => { process.env.ARCTO_SERVER_KEY_ENABLED = 'true'; process.env.SERVER_KEY_SECRET = SECRET; };
const switchOff = () => { delete process.env.ARCTO_SERVER_KEY_ENABLED; delete process.env.SERVER_KEY_SECRET; };
const reduceOrder = (cloid: `0x${string}`) => ({ asset: 0, isBuy: false, px: '99', sz: '1', reduceOnly: true, tif: 'Ioc' as const, notionalUsd: 0, purpose: 'test', cloid });
const releasedReservation = () => shared.queries.some((q) => /UPDATE arcto_server_key_log SET ok=false/.test(q.sql));
const sql = (pattern: RegExp) => shared.queries.filter((q) => pattern.test(q.sql));

beforeEach(() => {
  switchOn();
  shared.queries = [];
  shared.calls = [];
  shared.pendingStill = true;
  shared.agentRow = { agent_address: agent, sealed: sk.sealAgentKey(key, U, agent, Buffer.from(SECRET, 'hex')), limits: { maxTradeUsd: 100, maxDayUsd: 500 } };
  shared.order = async () => ({ status: 'ok', response: { type: 'order', data: { statuses: [{ resting: { oid: 1 } }] } } });
  shared.orderStatus = async () => ({ status: 'unknownOid' });
  shared.openOrders = async () => [];
});

describe('a lost order answer is looked up by its cloid (settleByCloid)', () => {
  const instant = async () => undefined;
  const order = (status: string, origSz: string, sz: string) => ({ status: 'order', order: { order: { origSz, sz, oid: 7 }, status } });

  it('resting or (partly) filled orders count as placed; the fill size comes from the order', async () => {
    expect(await sk.settleByCloid(async () => order('open', '1', '1'), instant)).toEqual({ result: { status: 'ok', response: { type: 'order', data: { statuses: [{ resting: { oid: 7 } }] } } } });
    expect(await sk.settleByCloid(async () => order('canceled', '1', '0.4'), instant)).toEqual({ result: { status: 'ok', response: { type: 'order', data: { statuses: [{ filled: { totalSz: '0.6', oid: 7 } }] } } } });
  });
  it('an unknown cloid is asked again once; still unknown → "Not placed." (explicit, releases)', async () => {
    const slept: number[] = [];
    const answers = [{ status: 'unknownOid' }, order('filled', '1', '0')];
    expect(await sk.settleByCloid(async () => answers.shift(), async (ms) => { slept.push(ms); })).toMatchObject({ result: { response: { data: { statuses: [{ filled: { totalSz: '1' } }] } } } });
    expect(slept).toEqual([sk.STATUS_RETRY_MS]);
    expect(await sk.settleByCloid(async () => ({ status: 'unknownOid' }), instant)).toEqual({ rejected: 'Not placed.' });
  });
  it('cancelled with nothing filled is a refusal; a failed or unreadable lookup stays unknown', async () => {
    expect(await sk.settleByCloid(async () => order('marginCanceled', '1', '1'), instant)).toEqual({ rejected: 'Not filled (marginCanceled).' });
    expect(await sk.settleByCloid(async () => { throw new Error('timeout'); }, instant)).toEqual({ unknown: true });
    expect(await sk.settleByCloid(async () => ({ weird: true }) as never, instant)).toEqual({ unknown: true });
  });
});

describe('serverOrder when the answer is lost', () => {
  it('filled after all: returned as success, the spend stays reserved', async () => {
    const cloid = tag();
    shared.order = async () => { throw new TypeError('fetch failed'); };
    shared.orderStatus = async (params) => { expect(params).toMatchObject({ user: U, oid: cloid }); return { status: 'order', order: { order: { origSz: '1', sz: '0', oid: 9 }, status: 'filled' } }; };
    const result = await sk.serverOrder(U, reduceOrder(cloid));
    expect(result).toMatchObject({ response: { data: { statuses: [{ filled: { totalSz: '1', oid: 9 } }] } } });
    expect(releasedReservation()).toBe(false);
  });
  it('still unknown: OrderUnknownError, and the reservation is kept (ok stays true)', async () => {
    shared.order = async () => { throw new TypeError('fetch failed'); };
    shared.orderStatus = async () => { throw new Error('timeout'); };
    await expect(sk.serverOrder(U, reduceOrder(tag()))).rejects.toBeInstanceOf(sk.OrderUnknownError);
    expect(releasedReservation()).toBe(false);
    expect(sql(/UPDATE arcto_server_key_log SET detail/)[0].values[1]).toContain('"unknown":true');
  });
  it('an explicit Hyperliquid refusal is not looked up and releases the reservation', async () => {
    shared.order = async () => { throw new ApiRequestError({ status: 'err', response: 'Insufficient margin' }, 'Insufficient margin'); };
    await expect(sk.serverOrder(U, reduceOrder(tag()))).rejects.toThrow(/Insufficient margin/);
    expect(shared.calls).not.toContain('orderStatus');
    expect(releasedReservation()).toBe(true);
  });
});

describe('values that are not numbers never pass (NaN)', () => {
  it('limits refuse a NaN value or a NaN day total', () => {
    expect(sk.limitProblem({ maxTradeUsd: 50, maxDayUsd: 200 }, 0, Number.NaN)).toMatch(/unknown/);
    expect(sk.limitProblem({ maxTradeUsd: 50, maxDayUsd: 200 }, Number.NaN, 10)).toMatch(/unknown/);
    expect(sk.limitProblem({ maxTradeUsd: 50, maxDayUsd: 200 }, 0, 0)).toBeNull();
  });
  it('an opening order or margin with a NaN value is refused before anything is reserved', async () => {
    await expect(sk.serverOrder(U, { ...reduceOrder(tag()), reduceOnly: false, notionalUsd: Number.NaN })).rejects.toThrow(/unknown/);
    await expect(sk.serverAddMargin(U, { asset: 0, isBuy: true, usd: Number.NaN, purpose: 'lifeline' })).rejects.toThrow(/unknown/);
    expect(sql(/RETURNING id/)).toHaveLength(0);
    expect(shared.calls).toEqual([]);
  });
});

describe('network per key and per log row', () => {
  it('the active key and the 24 h sum are read for this network (newest key first); rows are written with it', async () => {
    await sk.serverOrder(U, reduceOrder(tag()));
    const pick = sql(/SELECT agent_address, sealed, limits/)[0];
    expect(pick.sql).toMatch(/network=\$2/);
    expect(pick.sql).toMatch(/ORDER BY approved_at DESC/);
    expect(pick.values).toEqual([U, 'testnet']);
    expect(sql(/SUM\(notional_usd\)/)[0].values).toEqual([U, 'testnet']);
    expect(sql(/RETURNING id/)[0].values.at(-1)).toBe('testnet');
  });
  it('confirm only activates a key that is still pending', async () => {
    shared.extraAgents = async () => [{ address: agent, validUntil: Date.now() + 86_400_000, name: 'Arcto Auto' }];
    shared.pendingStill = false;
    expect(await sk.confirmServerKey(U, agent)).toEqual({ active: false, reason: 'not-found' });
    expect(sql(/SET status='active'/)).toHaveLength(0);
    shared.pendingStill = true;
    expect(await sk.confirmServerKey(U, agent)).toEqual({ active: true });
    expect(sql(/SET status='active'/)[0].sql).toMatch(/AND status='pending'/);
  });
});

describe('turn off', () => {
  const opening = { coin: 'BTC', oid: 1, cloid: tag('autopilot'), reduceOnly: false };
  const target = { coin: 'BTC', oid: 2, cloid: tag('autopilot', true), reduceOnly: true };
  const browser = { coin: 'BTC', oid: 3, cloid: tag('calls'), reduceOnly: false };
  const foreign = { coin: 'BTC', oid: 4, cloid: null, reduceOnly: false };

  it('pure: only the Auto key’s opening orders go; its take-profits and stops are kept and counted', () => {
    const { cancel, kept } = sk.pickAutoOrders([opening, target, browser, foreign], U, { opening: true });
    expect(cancel.map((o) => o.oid)).toEqual([1]);
    expect(kept).toBe(1);
    expect(sk.pickAutoOrders([opening, target, browser, foreign], U).cancel.map((o) => o.oid)).toEqual([1, 2]);
  });
  it('switch on: cancels the opening order only and says how many protective orders stayed', async () => {
    shared.openOrders = async (params) => ((params as { dex?: string }).dex ? [] : [opening, target, browser, foreign]);
    const result = await sk.turnOffServerKey(U);
    expect(result).toEqual({ off: true, keys: 1, cancelled: 1, kept: 1 });
    expect(shared.calls.filter((c) => c === 'cancel')).toHaveLength(1);
  });
  it('switch off: the stored key is still destroyed (nothing can be cancelled without the key)', async () => {
    switchOff();
    expect(await sk.turnOffServerKey(U)).toEqual({ off: true, keys: 1, cancelled: 0, kept: 0 });
    expect(shared.calls).not.toContain('frontendOpenOrders');
    const off = sql(/SET status='off', sealed=NULL/)[0];
    expect(off.values).toEqual([U, 'testnet']);
    await sk.turnOffServerKey(U, 'account-deleted', { allNetworks: true });
    expect(sql(/SET status='off', sealed=NULL/)[1].values).toEqual([U, null]);
  });
  it('support’s turn-off works with the switch off too', async () => {
    switchOff();
    const { adminApi } = await import('../src/server/admin-api');
    expect(await adminApi().turnOffAuto(U)).toBe(1);
  });
  it('leftovers before an open: an unreadable order list throws (no open next to stale exits)', async () => {
    shared.openOrders = async () => { throw new Error('busy'); };
    await expect(sk.cancelAutoOrders(U, { coin: 'BTC', leftovers: true })).rejects.toThrow('busy');
    expect(await sk.cancelAutoOrders(U, { coin: 'BTC' })).toBe(0);
  });
});

describe('fencing: a worker that lost its lease adds no risk', () => {
  const cancelOne = () => sk.serverCancel(U, { asset: 0, oid: 1, purpose: 'test' });
  const openOne = () => sk.serverOrder(U, { ...reduceOrder(tag()), isBuy: true, px: '101', reduceOnly: false, notionalUsd: 10 });

  it('inside a fence an opening order re-checks the lease right before signing; outside (web requests) there is no check', async () => {
    await expect(sk.withSigningFence(async () => false, openOne)).rejects.toBeInstanceOf(sk.LeaseLostError);
    expect(shared.calls).toEqual([]);
    expect(releasedReservation()).toBe(true);
    await sk.withSigningFence(async () => true, openOne);
    await openOne();
    expect(shared.calls).toEqual(['order', 'order']);
  });
  it('exits and cancels still go through with a lost lease: a new position is never left without its stop', async () => {
    await sk.withSigningFence(async () => false, async () => {
      await sk.serverOrder(U, reduceOrder(tag('autopilot', true)));
      await cancelOne();
    });
    expect(shared.calls).toEqual(['order', 'cancel']);
  });
  it('the worker tick stops at the first lost lease: later engines don’t run, no heartbeat', async () => {
    const leases = [true, false];
    const ran: string[] = [];
    const beats: unknown[] = [];
    const engine = (id: string, run: () => Promise<unknown>) => ({ id, dexes: async () => [], tick: async () => { ran.push(id); await run(); return { acted: 1, checked: 1 }; } });
    const result = await workerTick([engine('a', openOne), engine('b', openOne)], {
      network: 'testnet', now: () => 10_000, lease: async () => leases.shift() ?? false, canTrade: () => true, backoff: async () => false,
      info: async () => ({}) as never, beat: async (b) => { beats.push(b); },
    }, { ticks: 0, last: new Map(), budget: new WeightBudget(600, () => 10_000), beat: { at: 0, ticks: 0, weight: 0, engines: {}, feedOk: true } });
    expect(result).toMatchObject({ leader: false, leaseLost: true });
    expect(ran).toEqual(['a']);
    expect(shared.calls).toEqual([]);
    expect(beats).toEqual([]);
  });
});
