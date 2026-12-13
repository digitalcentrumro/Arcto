import { afterEach, describe, expect, it, vi } from 'vitest';
import { marketsArchiveEnabled } from '../src/server/markets-jobs';
import {
  ARCHIVE_EVERY_MS, FILLS_PAGE, FUNDING_PAGE, OVERLAP_MS, archiveAddress, archiveDue, archiveOverview, completeness, completenessOf, parseFills,
  modeFromTags, parseFunding, pgArchiveStore, weightUnits,
  type ArchiveBudget, type ArchiveDeps, type ArchiveState, type ArchiveStore, type ArchivedFill, type ArchivedFunding, type FetchInfo,
} from '../src/server/markets-archive';
import type { HlNetworkName } from '../src/lib/markets/network';

const A = '0x' + 'a'.repeat(40);
const newGroup = () => '0123456789abcd';
const B = '0x' + 'b'.repeat(40);
const NOW = Date.UTC(2026, 11, 5, 12);

/* ---------- A fake Hyperliquid (fills oldest first, pages of 2,000 / 500, like the real one) ---------- */

type RawFill = Record<string, unknown> & { time: number; tid: number };
const rawFill = (time: number, tid: number, extra: Record<string, unknown> = {}): RawFill => ({
  coin: 'BTC', px: '97000.5', sz: '0.01', side: 'B', time, startPosition: '0', dir: 'Open Long', closedPnl: '0', hash: '0x' + 'f'.repeat(64),
  oid: 1000 + tid, crossed: true, fee: '0.4365', tid, feeToken: 'USDC', builderFee: '0.0485', ...extra,
});
const rawFunding = (time: number, coin = 'BTC', usdc = '-0.0123') => ({
  time, hash: '0x' + '0'.repeat(64), delta: { type: 'funding', coin, usdc, szi: '0.01', fundingRate: '0.0000125', nSamples: null },
});

function fakeHl(fills: RawFill[], funding: ReturnType<typeof rawFunding>[], opts: { fillCap?: number } = {}) {
  const calls: Record<string, unknown>[] = [];
  // Hyperliquid keeps only the newest N fills.
  const kept = [...fills].sort((a, b) => a.time - b.time).slice(-(opts.fillCap ?? 10_000));
  const fetchInfo: FetchInfo = async (body) => {
    calls.push(body);
    const start = Number(body.startTime); const end = body.endTime == null ? Infinity : Number(body.endTime);
    if (body.type === 'userFillsByTime') return kept.filter((f) => f.time >= start && f.time <= end).slice(0, FILLS_PAGE);
    if (body.type === 'userFunding') return funding.filter((f) => f.time >= start && f.time <= end).sort((a, b) => a.time - b.time).slice(0, FUNDING_PAGE);
    throw new Error(`unexpected ${String(body.type)}`);
  };
  return { fetchInfo, calls };
}

/* ---------- A mocked database (the same rules as the Postgres store, in memory) ---------- */

function memoryStore() {
  const fills = new Map<string, ArchivedFill & { address: string; network: string }>();
  const funding = new Map<string, ArchivedFunding & { address: string; network: string }>();
  const states = new Map<string, ArchiveState>();
  const perpsAccounts = new Set<string>();
  const store: ArchiveStore = {
    async ensureSchema() {},
    async state(network, address) { const s = states.get(`${network}:${address}`); return s ? { ...s } : null; },
    async saveState(state) { states.set(`${state.network}:${state.address}`, { ...state }); },
    async insertFills(network, address, rows) {
      let added = 0;
      for (const row of rows) { const key = `${network}:${address}:${row.tid}`; if (!fills.has(key)) { fills.set(key, { ...row, address, network }); added += 1; } }
      return added;
    },
    async insertFunding(network, address, rows) {
      let added = 0;
      for (const row of rows) { const key = `${network}:${address}:${row.coin}:${row.time}`; if (!funding.has(key)) { funding.set(key, { ...row, address, network }); added += 1; } }
      return added;
    },
    async summary(network, address) {
      const f = [...fills.values()].filter((r) => r.network === network && r.address === address);
      const g = [...funding.values()].filter((r) => r.network === network && r.address === address);
      const times = (rows: { time: number }[]) => rows.map((r) => r.time);
      return {
        fills: f.length, firstFillAt: f.length ? Math.min(...times(f)) : null, lastFillAt: f.length ? Math.max(...times(f)) : null,
        feesUsd: f.filter((r) => !r.feeToken || r.feeToken === 'USDC').reduce((s, r) => s + Number(r.fee), 0),
        builderFeesUsd: f.reduce((s, r) => s + Number(r.builderFee ?? 0), 0), closedPnlUsd: f.reduce((s, r) => s + Number(r.closedPnl), 0),
        fundingPayments: g.length, fundingUsd: g.reduce((s, r) => s + Number(r.usdc), 0),
        firstFundingAt: g.length ? Math.min(...times(g)) : null, lastFundingAt: g.length ? Math.max(...times(g)) : null,
      };
    },
    async dueAddresses(network, before, limit) {
      const seen = new Set([...perpsAccounts, ...[...states.values()].filter((s) => s.network === network).map((s) => s.address)]);
      return [...seen]
        .map((address) => ({ address, last: states.get(`${network}:${address}`)?.lastRunAt ?? null }))
        .filter((row) => row.last === null || row.last < before)
        .sort((a, b) => (a.last ?? -1) - (b.last ?? -1))
        .slice(0, limit).map((row) => row.address);
    },
  };
  return { store, fills, funding, states, perpsAccounts };
}

function budget(limit = Infinity) {
  let used = 0;
  const charged: number[] = [];
  const b: ArchiveBudget = {
    async gate() { if (used >= limit) return 30; used += 1; return 0; },
    async charge(units) { used += units; charged.push(units); },
  };
  return { b, charged, used: () => used };
}

function deps(hl: { fetchInfo: FetchInfo }, mem = memoryStore(), opts: { now?: number; budget?: ArchiveBudget; network?: HlNetworkName } = {}): ArchiveDeps & { mem: ReturnType<typeof memoryStore> } {
  let now = opts.now ?? NOW;
  return {
    store: mem.store, fetchInfo: hl.fetchInfo, budget: opts.budget ?? budget().b, network: opts.network ?? 'mainnet',
    now: () => now, modeOf: (cloid) => (cloid?.startsWith('0xa7c0') ? 'calls' : null), mem,
    // @ts-expect-error test helper
    setNow(value: number) { now = value; },
  };
}

describe('F7 archive: parsing', () => {
  it('reads the mode from the F3 cloid tags by default', async () => {
    const { makeCloid } = await import('../src/lib/markets/engine/tags');
    const cloid = makeCloid({ mode: 'packs', groupId: newGroup(), leg: 1, address: '0x00000000000000000000000000000000000000aa' });
    const fills = [rawFill(NOW, 1, { cloid }), rawFill(NOW + 1, 2, { cloid: '0x' + '1'.repeat(32) })];
    const [ours, theirs] = parseFills(fills, modeFromTags, '0x00000000000000000000000000000000000000aa');
    expect(ours).toMatchObject({ cloid: cloid.toLowerCase(), mode: 'packs' });
    expect(theirs).toMatchObject({ mode: null });
    // Another account's archive never counts our-looking cloids (check bytes are bound to the address), nor does no address.
    expect(parseFills(fills, modeFromTags, '0x00000000000000000000000000000000000000bb')[0].mode).toBeNull();
    expect(parseFills(fills, modeFromTags)[0].mode).toBeNull();
  });

  it('reads fills (cloid → mode, broken rows skipped, oldest first)', () => {
    const rows = parseFills([
      rawFill(NOW - 1000, 2, { cloid: '0xA7C0' + '1'.repeat(28), side: 'A', closedPnl: '12.5', liquidation: { method: 'market' } }),
      rawFill(NOW - 2000, 1),
      { coin: 'ETH', px: 'x', sz: '1', side: 'B', time: NOW, tid: 3, fee: '0' },
      { coin: 'ETH', px: '1', sz: '1', side: 'Q', time: NOW, tid: 4, fee: '0' },
      null,
    ], (cloid) => (cloid?.startsWith('0xa7c0') ? 'calls' : null));
    expect(rows.map((r) => r.tid)).toEqual(['1', '2']);
    expect(rows[1]).toMatchObject({ side: 'A', cloid: '0xa7c0' + '1'.repeat(28), mode: 'calls', closedPnl: '12.5', liquidation: true, feeToken: 'USDC', builderFee: '0.0485' });
    expect(rows[0]).toMatchObject({ cloid: null, mode: null, oid: '1001' });
  });

  it('reads funding payments only', () => {
    const rows = parseFunding([rawFunding(NOW, 'ETH', '0.5'), { time: NOW, delta: { type: 'deposit', usdc: '10' } }, rawFunding(NOW - 3600_000)]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ coin: 'BTC', usdc: '-0.0123', szi: '0.01', rate: '0.0000125' });
    expect(rows[1].coin).toBe('ETH');
  });

  it('counts Hyperliquid weight in units of 20 (20 + 1 per 20 items)', () => {
    expect(weightUnits(0)).toBe(1);
    expect(weightUnits(20)).toBe(2);
    expect(weightUnits(400)).toBe(2);
    expect(weightUnits(401)).toBe(3);
    expect(weightUnits(2000)).toBe(6);
    expect(weightUnits(500)).toBe(3);
  });
});

describe('F7 archive: archiveAddress', () => {
  it('first pull from the start, then incremental from the last synced time (with overlap, no duplicates)', async () => {
    const fills = Array.from({ length: 30 }, (_, i) => rawFill(NOW - 30 * 3600_000 + i * 3600_000, i + 1));
    const funding = Array.from({ length: 24 }, (_, i) => rawFunding(NOW - 24 * 3600_000 + i * 3600_000));
    const hl = fakeHl(fills, funding);
    const d = deps(hl);
    const first = await archiveAddress(A.toUpperCase().replace('0X', '0x'), { deps: d });
    expect(first).toMatchObject({ address: A, newFills: 30, newFunding: 24, caughtUp: true, waitSeconds: 0, calls: 2 });
    expect(hl.calls[0]).toMatchObject({ type: 'userFillsByTime', user: A, startTime: 0, endTime: NOW, aggregateByTime: false });
    expect(hl.calls[1]).toMatchObject({ type: 'userFunding', user: A, startTime: 0, endTime: NOW });

    // An hour later: one new fill and one new funding payment; the pull starts at the last synced time minus the overlap.
    fills.push(rawFill(NOW + 10 * 60_000, 31));
    funding.push(rawFunding(NOW + 3600_000 - 5));
    const hl2 = fakeHl(fills, funding);
    (d as unknown as { setNow(v: number): void }).setNow(NOW + 3600_000);
    const again = await archiveAddress(A, { deps: { ...d, fetchInfo: hl2.fetchInfo } });
    expect(again).toMatchObject({ newFills: 1, newFunding: 1, caughtUp: true });
    expect(hl2.calls[0]).toMatchObject({ startTime: NOW - OVERLAP_MS, endTime: NOW + 3600_000 });
    expect(d.mem.fills.size).toBe(31);
    // Nothing new: nothing added twice.
    const quiet = await archiveAddress(A, { deps: { ...d, fetchInfo: hl2.fetchInfo } });
    expect(quiet).toMatchObject({ newFills: 0, newFunding: 0 });
  });

  it('pages through more than 2,000 fills and 500 funding rows', async () => {
    const fills = Array.from({ length: 4_500 }, (_, i) => rawFill(NOW - 5_000_000 + i * 1000, i + 1));
    const funding = Array.from({ length: 1_200 }, (_, i) => rawFunding(NOW - 5_000_000 + i * 3600));
    const hl = fakeHl(fills, funding);
    const b = budget();
    const d = deps(hl, memoryStore(), { budget: b.b });
    const result = await archiveAddress(A, { deps: d });
    expect(result).toMatchObject({ newFills: 4_500, newFunding: 1_200, caughtUp: true });
    expect(hl.calls.filter((c) => c.type === 'userFillsByTime')).toHaveLength(3);
    expect(hl.calls.filter((c) => c.type === 'userFunding')).toHaveLength(3);
    // Two full fill pages cost 5 extra units each; the 500-row funding pages 2 each.
    expect(b.charged).toEqual(expect.arrayContaining([5, 5, 2, 2]));
    const state = await d.store.state('mainnet', A);
    expect(state).toMatchObject({ fillsBackfillDone: true, fundingBackfillDone: true, fillsSyncedTo: NOW, fundingSyncedTo: NOW, backfillFillCount: 4_500 });
  });

  it('stops when the weight budget refuses and resumes from the last full page', async () => {
    const fills = Array.from({ length: 4_500 }, (_, i) => rawFill(NOW - 5_000_000 + i * 1000, i + 1));
    const hl = fakeHl(fills, []);
    const mem = memoryStore();
    const tight = budget(1);
    const first = await archiveAddress(A, { deps: deps(hl, mem, { budget: tight.b }) });
    expect(first).toMatchObject({ newFills: 2_000, caughtUp: false });
    expect(first.waitSeconds).toBeGreaterThan(0);
    expect(hl.calls.some((c) => c.type === 'userFunding')).toBe(false); // funding waits for the next pull
    const mid = await mem.store.state('mainnet', A);
    expect(mid).toMatchObject({ fillsBackfillDone: false });
    expect(mid!.fillsSyncedTo).toBe(fills[1_999].time);
    const second = await archiveAddress(A, { deps: deps(hl, mem) });
    expect(second).toMatchObject({ newFills: 2_500, caughtUp: true });
    expect(mem.fills.size).toBe(4_500);
  });

  it('waits out short budget refusals when allowed, then stops past the allowance', async () => {
    let refusals = 2;
    const slept: number[] = [];
    const flaky: ArchiveBudget = { async gate() { if (refusals > 0) { refusals -= 1; return 3; } return 0; }, async charge() {} };
    const hl = fakeHl([rawFill(NOW - 1000, 1)], [rawFunding(NOW - 500)]);
    const d = { ...deps(hl), budget: flaky, sleep: async (ms: number) => { slept.push(ms); } };
    const ok = await archiveAddress(A, { deps: d, waitUpToMs: 10_000 });
    expect(ok).toMatchObject({ newFills: 1, newFunding: 1, caughtUp: true, waitSeconds: 0 });
    expect(slept).toEqual([3000, 3000]);
    refusals = 5;
    const stopped = await archiveAddress(B, { deps: { ...d, budget: flaky }, waitUpToMs: 4_000 });
    expect(stopped).toMatchObject({ caughtUp: false, waitSeconds: 3 });
  });

  it('stops after maxPages and continues next time', async () => {
    const fills = Array.from({ length: 4_500 }, (_, i) => rawFill(NOW - 5_000_000 + i * 1000, i + 1));
    const mem = memoryStore();
    const hl = fakeHl(fills, []);
    const first = await archiveAddress(A, { deps: deps(hl, mem), maxPages: 1 });
    expect(first).toMatchObject({ newFills: 2_000, caughtUp: false });
    const second = await archiveAddress(A, { deps: deps(hl, mem), maxPages: 5 });
    expect(second).toMatchObject({ newFills: 2_500, caughtUp: true });
  });

  it('records the error and the run time when Hyperliquid fails', async () => {
    const mem = memoryStore();
    const failing: FetchInfo = async () => { throw new Error('Hyperliquid info userFillsByTime returned 429'); };
    const result = await archiveAddress(A, { deps: deps({ fetchInfo: failing }, mem) });
    expect(result.error).toContain('429');
    expect(await mem.store.state('mainnet', A)).toMatchObject({ lastError: expect.stringContaining('429'), lastRunAt: NOW, fillsSyncedTo: 0 });
  });

  it('keeps testnet rows apart from mainnet rows', async () => {
    const mem = memoryStore();
    const hl = fakeHl([rawFill(NOW - 1000, 1)], []);
    await archiveAddress(A, { deps: deps(hl, mem, { network: 'testnet' }) });
    expect((await mem.store.summary('testnet', A)).fills).toBe(1);
    expect((await mem.store.summary('mainnet', A)).fills).toBe(0);
    expect(await mem.store.state('mainnet', A)).toBeNull();
  });

  it('refuses anything that is not an address', async () => {
    await expect(archiveAddress('not-an-address', { deps: deps(fakeHl([], [])) })).rejects.toThrow('Invalid address');
  });
});

describe('F7 archive: completeness', () => {
  it('complete since the first trade when the first pull saw fewer than 10,000 fills', async () => {
    const fills = Array.from({ length: 50 }, (_, i) => rawFill(NOW - 100_000 + i * 1000, i + 1));
    const d = deps(fakeHl(fills, [rawFunding(NOW - 50_000)]));
    expect((await completeness(A, d)).period).toBeNull();
    await archiveAddress(A, { deps: d });
    const c = await completeness(A, d);
    expect(c.fills).toMatchObject({ backfilled: true, fromAccountStart: true, from: fills[0].time, through: NOW });
    expect(c.period).toEqual({ from: null, through: NOW });
    const overview = await archiveOverview(A, d);
    expect(overview).toMatchObject({ address: A, network: 'mainnet', lastSyncAt: NOW, lastError: null });
    expect(overview.summary).toMatchObject({ fills: 50, fundingPayments: 1 });
    expect(overview.summary.feesUsd).toBeCloseTo(50 * 0.4365, 6);
  });

  it('complete only from the oldest kept fill when Hyperliquid had already dropped older ones', async () => {
    const fills = Array.from({ length: 10_400 }, (_, i) => rawFill(NOW - 20_000_000 + i * 1000, i + 1));
    const d = deps(fakeHl(fills, []));
    const result = await archiveAddress(A, { deps: d, maxPages: 10 });
    expect(result.newFills).toBe(10_000);
    const c = await completeness(A, d);
    expect(c.fills.fromAccountStart).toBe(false);
    expect(c.period).toEqual({ from: fills[400].time, through: NOW });
  });

  it('pure rules: nothing complete before both first pulls finish', () => {
    const state: ArchiveState = {
      network: 'mainnet', address: A, fillsSyncedTo: NOW, fundingSyncedTo: NOW - 10, fillsBackfillDone: true, fundingBackfillDone: false,
      backfillFillCount: 5, lastRunAt: NOW, lastError: null,
    };
    expect(completenessOf('mainnet', state, { firstFillAt: 1, firstFundingAt: 1 }).period).toBeNull();
    expect(completenessOf('mainnet', { ...state, fundingBackfillDone: true }, { firstFillAt: 1, firstFundingAt: 1 }).period).toEqual({ from: null, through: NOW - 10 });
    expect(completenessOf('mainnet', null, { firstFillAt: null, firstFundingAt: null }).period).toBeNull();
  });
});

describe('F7 archive: the job tick', () => {
  it('pulls perps accounts never pulled, then each at most once an hour, and stops at the budget', async () => {
    const mem = memoryStore();
    mem.perpsAccounts.add(A); mem.perpsAccounts.add(B);
    const hl = fakeHl([rawFill(NOW - 1000, 1)], []);
    const d = deps(hl, mem);
    const first = await archiveDue({ deps: d });
    expect(first).toMatchObject({ addresses: 2, stoppedForBudget: false });
    const again = await archiveDue({ deps: d });
    expect(again.addresses).toBe(0);
    (d as unknown as { setNow(v: number): void }).setNow(NOW + ARCHIVE_EVERY_MS + 1);
    const tight = budget(1);
    const later = await archiveDue({ deps: { ...d, budget: tight.b }, tickMs: 1_000 });
    expect(later).toMatchObject({ addresses: 1, stoppedForBudget: true });
  });
});

describe('F7 archive: Postgres store (mocked pool)', () => {
  it('creates its tables and inserts with ON CONFLICT DO NOTHING on the unique keys', async () => {
    const queries: { text: string; params?: unknown[] }[] = [];
    const pool = {
      query: async (text: string, params?: unknown[]) => {
        queries.push({ text, params });
        if (/to_regclass/.test(text)) return { rows: [{ accounts: true, positions: false }], rowCount: 1 };
        if (/WITH seen/.test(text)) return { rows: [{ address: A }], rowCount: 1 };
        return { rows: [], rowCount: params?.[2] && Array.isArray(params[2]) ? (params[2] as unknown[]).length : 0 };
      },
    };
    const store = pgArchiveStore(pool as never);
    await store.ensureSchema();
    await store.ensureSchema();
    expect(queries.filter((q) => /CREATE TABLE IF NOT EXISTS arcto_fill_archive/.test(q.text))).toHaveLength(1);
    const schema = queries[0].text;
    expect(schema).toContain('UNIQUE (network, address, tid)');
    expect(schema).toContain('UNIQUE (network, address, coin, time)');
    const added = await store.insertFills('mainnet', A, parseFills([rawFill(NOW, 7), rawFill(NOW + 1, 8)]));
    expect(added).toBe(2);
    const insert = queries.at(-1)!;
    expect(insert.text).toMatch(/ON CONFLICT \(network, address, tid\) DO NOTHING/);
    expect(insert.params?.slice(0, 3)).toEqual(['mainnet', A, ['7', '8']]);
    await store.insertFunding('testnet', A, parseFunding([rawFunding(NOW)]));
    expect(queries.at(-1)!.text).toMatch(/ON CONFLICT \(network, address, coin, time\) DO NOTHING/);
    expect(await store.insertFills('mainnet', A, [])).toBe(0);
    expect(await store.dueAddresses('mainnet', NOW, 10)).toEqual([A]);
    const due = queries.at(-1)!.text;
    expect(due).toContain(`model='perps-v1'`);
    expect(due).not.toContain('arcto_mode_positions');
  });
});

describe('F7 archive: no feature switch (owner, 5 Dec 2026)', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('runs whenever background jobs run; the old MARKETS_ARCHIVE_ENABLED changes nothing', () => {
    vi.stubEnv('BACKGROUND_JOBS_ENABLED', '');
    vi.stubEnv('MARKETS_ARCHIVE_ENABLED', 'false');
    expect(marketsArchiveEnabled()).toBe(true);
    vi.stubEnv('BACKGROUND_JOBS_ENABLED', 'true');
    expect(marketsArchiveEnabled()).toBe(true);
    vi.stubEnv('BACKGROUND_JOBS_ENABLED', 'false');
    expect(marketsArchiveEnabled()).toBe(false);
  });
});
