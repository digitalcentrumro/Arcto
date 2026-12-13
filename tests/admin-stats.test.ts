import { describe, expect, it } from 'vitest';
import { activity, earnings, features, fillDays, growth, health, snapshotDaily, soft, type Query } from '../src/server/admin-stats';
import { _testing } from '../src/components/admin/StatsSection';

/** Admin › Stats (owner, 7 Dec 2026). Shapes and fail-soft behaviour; the SQL itself was run read-only on the real schema. */
const NOW = Date.UTC(2026, 11, 7, 15);
const fake = (answers: Array<[RegExp, Record<string, unknown>[] | Error]>): Query & { seen: string[] } => {
  const seen: string[] = [];
  const q = (async (sql: string) => {
    seen.push(sql);
    const hit = answers.find(([pattern]) => pattern.test(sql));
    if (!hit) return [];
    if (hit[1] instanceof Error) throw hit[1];
    return hit[1];
  }) as Query & { seen: string[] };
  q.seen = seen;
  return q;
};

describe('helpers', () => {
  it('fillDays: every UTC day of the range, zeros where nothing happened, null stays null', () => {
    const series = fillDays([{ day: '2026-12-06', value: '12.345' }], 3, NOW)!;
    expect(series).toEqual([{ day: '2026-12-05', value: 0 }, { day: '2026-12-06', value: 12.35 }, { day: '2026-12-07', value: 0 }]);
    expect(fillDays(null, 3, NOW)).toBeNull();
  });
  it('soft: a missing table is null, not an error', async () => {
    expect(await soft(fake([[/x/, new Error('relation "x" does not exist')]]), 'SELECT x')).toBeNull();
  });
  it('axis labels: one style per axis', () => {
    expect([0, 2500, 9000].map(_testing.axisFormat(9000))).toEqual(['0', '2,500', '9,000']);
    expect([0, 4500, 18000].map(_testing.axisFormat(18000))).toEqual(['0', '4.5K', '18K']);
  });
});

describe('earnings', () => {
  it('fees and volume from Arcto’s own fills on this network; live builder rewards; tiers', async () => {
    const q = fake([
      [/SUM\(COALESCE\(builder_fee, 0\)\) AS value/, [{ day: '2026-12-07', value: '4.5' }]],
      [/SUM\(px \* sz\) AS value/, [{ day: '2026-12-07', value: '30000' }]],
      [/COUNT\(DISTINCT address\) AS n FROM arcto_fill_archive/, [{ n: '3' }]],
      [/COALESCE\(mode, 'other'\) AS product/, [{ product: 'calls', fees: '4.5', volume: '30000', fills: '7' }]],
      [/SUM\(full_fee_usd\) AS fees/, new Error('no table')],
      [/SUM\(volume_usd - spot_volume_usd\) AS volume FROM arcto_builder_fills/, [{ address: '0xa', volume: '6000000' }, { address: '0xb', volume: '10' }]],
    ]);
    const out = await earnings(q, { days: 7, now: NOW, network: 'testnet', builder: '0xbf92', referral: async () => ({ unclaimedRewards: '5.5', claimedRewards: '100', builderRewards: '105.5', referrerState: { data: { referralStates: [{}, {}] } } }) });
    expect(out.fees?.at(-1)).toEqual({ day: '2026-12-07', value: 4.5 });
    expect(out.traders).toBe(3);
    expect(out.byProduct).toEqual([{ product: 'calls', feesUsd: 4.5, volumeUsd: 30000, fills: 7 }]);
    expect(out.official.fees).toBeNull();
    expect(out.builder).toEqual({ address: '0xbf92', unclaimedUsd: 5.5, claimedUsd: 100, builderRewardsUsd: 105.5, referredUsers: 2 });
    expect(out.tiers).toEqual({ pro: 1, standard: 1 });
    // Only Arcto-placed fills on this network count.
    expect(q.seen.find((sql) => sql.includes('builder_fee'))).toMatch(/network = \$1 AND time >= \$2 AND \(mode IS NOT NULL OR cloid IS NOT NULL\)/);
  });
  it('no builder address: no live call', async () => {
    let called = false;
    const out = await earnings(fake([]), { days: 7, now: NOW, network: 'testnet', builder: null, referral: async () => { called = true; return null; } });
    expect(called).toBe(false);
    expect(out.builder.unclaimedUsd).toBeNull();
  });
});

describe('growth, activity, features', () => {
  it('growth counts and lists', async () => {
    const out = await growth(fake([
      [/COUNT\(\*\) AS n, COUNT\(\*\) FILTER \(WHERE mfa_on\)/, [{ n: '10', mfa: '7' }]],
      [/FROM arcto_account_wallets/, [{ n: '14', multi: '3' }]],
      [/arcto_perps_attestations/, [{ country: 'RO', accounts: '6' }]],
    ]), { days: 7, now: NOW });
    expect(out).toMatchObject({ accounts: 10, mfaOn: 7, spaces: 14, multiSpace: 3, countries: [{ country: 'RO', accounts: 6 }] });
  });
  it('activity: active now; the daily history is null until the first snapshot', async () => {
    const out = await activity(fake([
      [/FROM arcto_wallet_sessions/, [{ day: '5', week: '9', month: '20' }]],
      [/FROM arcto_daily_stats/, new Error('relation "arcto_daily_stats" does not exist')],
    ]), { days: 7, now: NOW, network: 'testnet' });
    expect(out.active).toEqual({ day: 5, week: 9, month: 20 });
    expect(out.dau).toBeNull();
  });
  it('features: one row each; a missing table is "–" (null), not a failure', async () => {
    const rows = await features(fake([
      [/FROM arcto_autopilot_rules/, [{ n: '4', on_: '6' }]],
      [/FROM arcto_treat_gifts/, new Error('no table')],
    ]), { network: 'testnet' });
    expect(rows.find((r) => r.feature === 'Autopilot')).toMatchObject({ users: 4, detail: '6 rules on' });
    expect(rows.find((r) => r.feature === 'Gifts')).toMatchObject({ users: null, detail: null });
  });
});

describe('health and the snapshot', () => {
  it('reports each part on its own', async () => {
    const out = await health({
      q: fake([[/arcto_archive_state/, [{ n: '2' }]]]), now: NOW,
      pingDb: async () => undefined, pingRedis: async () => { throw new Error('down'); },
      heartbeat: async () => ({ at: NOW - 3 * 60_000, engines: { lifeline: { error: '429', at: NOW } } }),
      halted: async () => false, status: async () => ({ state: 'operational', affected: [] }),
      cacheGet: async <T,>(key: string) => (key === 'builder-claim:status' ? { status: 'refused', reason: 'not pinned', at: NOW } : NOW - 1000) as T,
    });
    expect(out.database.ok).toBe(true);
    expect(out.redis).toEqual({ ok: false, ms: null });
    expect(out.worker).toMatchObject({ ageMinutes: 3, engines: [{ id: 'lifeline', error: '429' }] });
    expect(out.builderClaim).toMatchObject({ status: 'refused', reason: 'not pinned' });
    expect(out.archiveErrors).toBe(2);
  });
  it('the daily snapshot makes its table and upserts today', async () => {
    const q = fake([]);
    await snapshotDaily(q);
    expect(q.seen[0]).toMatch(/CREATE TABLE IF NOT EXISTS arcto_daily_stats/);
    expect(q.seen[1]).toMatch(/ON CONFLICT \(day\) DO UPDATE/);
  });
});
