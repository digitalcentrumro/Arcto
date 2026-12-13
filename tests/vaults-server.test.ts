import { describe, expect, it, vi } from 'vitest';
import { HL_NETWORKS } from '../src/lib/markets/network';
import { VAULT_RULES } from '../src/lib/markets/vaults';
import {
  buildVaultList, judgeVault, parseStatsVaults, parseVaultDetail, rankRows, readJsonCapped, setVaultDepsForTests, shortlist, toRow, vaultDetail,
  type VaultDeps,
} from '../src/server/markets-vaults';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 5);
const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;
const HLP = '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303';

function stats(n: number, extra: { tvl?: number; ageDays?: number; pnl?: number; closed?: boolean; rel?: string; address?: string } = {}) {
  return {
    apr: 0.1,
    pnls: [['day', ['0']], ['allTime', ['0', '10', String(extra.pnl ?? 1000)]]],
    summary: {
      name: `Vault ${n}`, vaultAddress: extra.address ?? addr(n), leader: addr(1000 + n), tvl: String(extra.tvl ?? 50_000),
      isClosed: extra.closed ?? false, relationship: { type: extra.rel ?? 'normal' }, createTimeMillis: NOW - (extra.ageDays ?? 200) * DAY,
    },
  };
}

/** A vaultDetails answer: account value flat at `size`, PnL growing by `step` a point (or following `pnl`). */
function details(address: string, o: { size?: number; pnl?: number[]; ageDays?: number; vlm?: number; followers?: number; allow?: boolean; closed?: boolean; commission?: number; rel?: string } = {}) {
  const size = o.size ?? 100_000;
  const pnl = o.pnl ?? Array.from({ length: 20 }, (_, i) => i * 1000);
  const start = NOW - (o.ageDays ?? 200) * DAY;
  const t = (i: number) => start + Math.round((i * (NOW - start)) / (pnl.length - 1));
  return {
    name: `Vault ${address.slice(-3)}`, vaultAddress: address, leader: addr(999), description: 'A test vault.',
    portfolio: [['allTime', {
      accountValueHistory: pnl.map((_, i) => [t(i), String(size)]),
      pnlHistory: pnl.map((v, i) => [t(i), String(v)]),
      vlm: String(o.vlm ?? size * 10),
    }]],
    apr: 0.1, followerState: null, leaderFraction: 0.2, leaderCommission: o.commission ?? 0.1,
    followers: Array.from({ length: o.followers ?? 12 }, (_, i) => ({ user: addr(5000 + i), vaultEquity: '1', pnl: '0', allTimePnl: '0', daysFollowing: 1, vaultEntryTime: 0, lockupUntil: 0 })),
    maxDistributable: 0, maxWithdrawable: 0, isClosed: o.closed ?? false, relationship: { type: o.rel ?? 'normal' },
    allowDeposits: o.allow ?? true, alwaysCloseOnWithdraw: false,
  };
}

describe('stats-data list → shortlist', () => {
  it('drops malformed entries; a non-array throws', () => {
    expect(() => parseStatsVaults({})).toThrow();
    const parsed = parseStatsVaults([stats(1), { summary: { vaultAddress: 'x' } }, null, stats(2, { pnl: -5 })]);
    expect(parsed.map((v) => v.address)).toEqual([addr(1), addr(2)]);
    expect(parsed[1].allTimePnlUsd).toBe(-5);
  });

  it('open, not a child, ≥ $10k, PnL positive; steady (30+ days) first by size, then young', () => {
    const list = parseStatsVaults([
      stats(1, { tvl: 20_000 }),
      stats(2, { tvl: 900_000, ageDays: 10 }),
      stats(3, { tvl: 500_000 }),
      stats(4, { tvl: 5_000 }),
      stats(5, { closed: true }),
      stats(6, { rel: 'child' }),
      stats(7, { pnl: -1 }),
    ]);
    expect(shortlist(list, NOW).map((v) => v.address)).toEqual([addr(3), addr(1), addr(2)]);
    expect(shortlist(list, NOW, 1)).toHaveLength(1);
  });
});

describe('vaultDetails → record', () => {
  it('reads the numbers shown on the page', () => {
    const { detail, turnoverPerDay } = parseVaultDetail(details(addr(1), { pnl: [0, 1000, 500, 3000], followers: 100 }), 'mainnet', NOW);
    expect(detail.allTimePnlUsd).toBe(3000);
    expect(detail.returnAll).toBeCloseTo(1.01 * 0.995 * 1.025 - 1, 9);
    expect(detail.maxDrop).toBeCloseTo(0.005, 9);
    expect(detail.tvlUsd).toBe(100_000);
    expect(Math.round(detail.ageDays)).toBe(200);
    expect(detail.followers).toBe(100);
    expect(detail.followersCapped).toBe(true);
    expect(detail.leaderShare).toBe(0.2);
    expect(detail.profitShare).toBe(0.1);
    expect(detail.protocol).toBe(false);
    expect(detail.lockupDays).toBe(1);
    expect(detail.pnlSeries.map((p) => p.v)).toEqual([0, 1000, 500, 3000]);
    expect(turnoverPerDay).toBeCloseTo(10 / 200, 6);
  });

  it('max drop also reads the finer month/week histories (a fall between all-time points is not hidden)', () => {
    const raw = details(addr(1), { pnl: [0, 1000, 2000, 3000] });
    (raw.portfolio as unknown[]).push(['month', { accountValueHistory: [[1, '100000'], [2, '100000'], [3, '100000']], pnlHistory: [[1, '0'], [2, '-20000'], [3, '3000']] }]);
    expect(parseVaultDetail(raw, 'mainnet', NOW).detail.maxDrop).toBeCloseTo(0.2, 6);
  });

  it('HLP: 4-day lock-up, its own (zero) profit share; age from the list when given', () => {
    const { detail } = parseVaultDetail(details(HLP, { commission: 0, rel: 'parent' }), 'mainnet', NOW, NOW - 1000 * DAY);
    expect(detail.protocol).toBe(true);
    expect(detail.lockupDays).toBe(4);
    expect(detail.profitShare).toBe(0);
    expect(Math.round(detail.ageDays)).toBe(1000);
  });

  it('null (not a vault) and missing history or terms throw', () => {
    expect(() => parseVaultDetail(null, 'mainnet', NOW)).toThrow('Not a vault.');
    const broken = details(addr(1));
    (broken.portfolio[0][1] as { pnlHistory: unknown }).pnlHistory = [];
    expect(() => parseVaultDetail(broken, 'mainnet', NOW)).toThrow();
    expect(() => parseVaultDetail({ ...details(addr(1)), leaderCommission: 'x' }, 'mainnet', NOW)).toThrow();
  });
});

describe('steady-record rules', () => {
  const judge = (o: Parameters<typeof details>[1], fills: number | null = null) => judgeVault(parseVaultDetail(details(addr(1), o), 'mainnet', NOW), fills);

  it('accepts a steady positive record', () => {
    expect(judge({}).ok).toBe(true);
  });
  it('rejects closed or not taking deposits', () => {
    expect(judge({ allow: false })).toEqual({ ok: false, reason: 'closed' });
    expect(judge({ closed: true })).toEqual({ ok: false, reason: 'closed' });
  });
  it('rejects small, losing, absurd and deep-drop records', () => {
    expect(judge({ size: 5_000 })).toEqual({ ok: false, reason: 'small' });
    expect(judge({ pnl: [0, -100, -200] })).toEqual({ ok: false, reason: 'not-positive' });
    // ×10 in 200 days: far above 300% a year.
    expect(judge({ pnl: Array.from({ length: 20 }, (_, i) => i * 50_000) })).toEqual({ ok: false, reason: 'absurd' });
    expect(judge({ pnl: [0, 60_000, 0, 70_000] })).toEqual({ ok: false, reason: 'drop' });
  });
  it('rejects bot-like: very high fills or turnover', () => {
    expect(judge({}, VAULT_RULES.botFillsPerDay)).toEqual({ ok: false, reason: 'bot' });
    expect(judge({}, VAULT_RULES.botFillsPerDay - 1).ok).toBe(true);
    expect(judge({ vlm: 100_000 * 200 * 6 })).toEqual({ ok: false, reason: 'bot' });
  });
  it('steadier (smaller drop) ranks higher; young after steady', () => {
    const smooth = judgeVault(parseVaultDetail(details(addr(1), { pnl: [0, 5000, 10_000, 15_000] }), 'mainnet', NOW));
    const bumpy = judgeVault(parseVaultDetail(details(addr(2), { pnl: [0, 20_000, 0, 15_000] }), 'mainnet', NOW));
    expect(smooth.ok && bumpy.ok && smooth.score > bumpy.score).toBe(true);
    const young = toRow(parseVaultDetail(details(addr(3), { ageDays: 10 }), 'mainnet', NOW).detail);
    const old = toRow(parseVaultDetail(details(addr(4)), 'mainnet', NOW).detail);
    expect(young.young).toBe(true);
    expect(rankRows([{ row: young, score: 100 }, { row: old, score: 1 }]).map((r) => r.address)).toEqual([addr(4), addr(3)]);
    // The list row carries no page-only fields.
    expect(Object.keys(old)).not.toContain('pnlSeries');
  });
});

describe('buildVaultList', () => {
  function deps(over: Partial<VaultDeps> & { infos?: Record<string, unknown>; fills?: Record<string, number> } = {}) {
    const calls: Array<Record<string, unknown>> = [];
    const fetchInfo = vi.fn(async (body: Record<string, unknown>) => {
      calls.push(body);
      if (body.type === 'vaultDetails') return over.infos?.[String(body.vaultAddress)] ?? null;
      if (body.type === 'userFillsByTime') return Array.from({ length: over.fills?.[String(body.user)] ?? 3 }, () => ({}));
      throw new Error('unexpected');
    });
    const value: VaultDeps = {
      network: HL_NETWORKS.mainnet,
      fetchStats: async () => [stats(1), stats(2), stats(3), stats(4, { pnl: -1 })],
      fetchInfo,
      budget: { gate: async () => 0, charge: async () => {} },
      now: () => NOW,
      sleep: async () => {},
      ...over,
    };
    return { value, calls, fetchInfo };
  }

  it('details for the shortlist, fills only for those that passed, bots dropped, ranked', async () => {
    const { value, calls } = deps({
      infos: {
        [addr(1)]: details(addr(1), { pnl: [0, 5000, 10_000, 15_000] }),
        [addr(2)]: details(addr(2), { pnl: [0, 20_000, 0, 15_000] }),
        [addr(3)]: details(addr(3), { allow: false }),
      },
      fills: { [addr(2)]: 2000 },
    });
    const list = await buildVaultList(value);
    expect(list.network).toBe('mainnet');
    expect(list.vaults.map((v) => v.address)).toEqual([addr(1)]);
    const fillsFor = calls.filter((c) => c.type === 'userFillsByTime').map((c) => c.user);
    expect(fillsFor).toEqual([addr(1), addr(2)]);
    expect(calls.filter((c) => c.type === 'vaultDetails')).toHaveLength(3);
    expect(calls.find((c) => c.type === 'userFillsByTime')?.startTime).toBe(NOW - DAY);
  });

  it('an unreadable fills answer leaves the vault out (fail closed)', async () => {
    const { value } = deps({ infos: { [addr(1)]: details(addr(1)) } });
    value.fetchInfo = vi.fn(async (body) => (body.type === 'vaultDetails' ? (body.vaultAddress === addr(1) ? details(addr(1)) : null) : { error: 'x' }));
    expect((await buildVaultList(value)).vaults).toEqual([]);
  });

  it('waits out the budget, and gives up past the deadline instead of overrunning', async () => {
    let now = NOW;
    const sleep = vi.fn(async (ms: number) => { now += ms; });
    const gate = vi.fn().mockResolvedValueOnce(5).mockResolvedValue(0);
    const { value } = deps({ infos: { [addr(1)]: details(addr(1)) }, budget: { gate, charge: async () => {} }, sleep, now: () => now });
    await buildVaultList(value);
    expect(sleep).toHaveBeenCalledWith(5000);

    const never = deps({ budget: { gate: async () => 30, charge: async () => {} }, sleep: async (ms: number) => { now += ms; }, now: () => now });
    await expect(buildVaultList(never.value)).rejects.toThrow(/budget/);
  });

  it('a broken stats list throws (the last good list stays)', async () => {
    const { value } = deps({ fetchStats: async () => ({ nope: true }) });
    await expect(buildVaultList(value)).rejects.toThrow();
  });
});

describe('fetch safety and cache', () => {
  it('JSON bodies are size-capped: declared or streamed past the cap is refused', async () => {
    const small = new Response(JSON.stringify({ ok: 1 }));
    expect(await readJsonCapped(small, 1024)).toEqual({ ok: 1 });
    const declared = new Response('{}', { headers: { 'content-length': String(64 * 1024 * 1024) } });
    await expect(readJsonCapped(declared, 1024)).rejects.toThrow('too large');
    // No Content-Length (chunked / compressed): counted while streaming.
    const big = new Response(new ReadableStream({
      start(controller) { for (let i = 0; i < 4; i += 1) controller.enqueue(new Uint8Array(600).fill(32)); controller.close(); },
    }));
    await expect(readJsonCapped(big, 1024)).rejects.toThrow('too large');
    await expect(readJsonCapped(new Response('not json'), 1024)).rejects.toThrow();
  });

  it('build: an answer for another vault is never listed', async () => {
    const value: VaultDeps = {
      network: HL_NETWORKS.mainnet,
      fetchStats: async () => [stats(1)],
      fetchInfo: vi.fn(async (body: Record<string, unknown>) => (body.type === 'vaultDetails' ? details(addr(77)) : [])),
      budget: { gate: async () => 0, charge: async () => {} },
      now: () => NOW,
      sleep: async () => {},
    };
    expect((await buildVaultList(value)).vaults).toEqual([]);
  });

  it('vault page: an answer for another vault is not served or cached under the asked address', async () => {
    const asked = addr(4242);
    const fetchInfo = vi.fn(async () => details(addr(77)));
    setVaultDepsForTests({ network: HL_NETWORKS.testnet, fetchInfo, budget: { gate: async () => 0, charge: async () => {} }, now: () => NOW });
    try {
      await expect(vaultDetail(asked)).rejects.toThrow('Vault unavailable.');
      fetchInfo.mockImplementation(async () => details(asked));
      expect((await vaultDetail(asked))?.address).toBe(asked);
      expect(await vaultDetail('0xnope')).toBeNull();
    } finally {
      setVaultDepsForTests(null);
    }
  });
});
