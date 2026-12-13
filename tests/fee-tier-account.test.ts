import { afterEach, describe, expect, it, vi } from 'vitest';

/** Phase 6b: the fee tier is per account (volume over all wallets, the account's invite code). No real database. */
const shared = vi.hoisted(() => ({ queries: [] as Array<{ sql: string; params: unknown[] }>, freeStart: [] as unknown[][] }));

vi.mock('../src/server/db', () => ({
  database: () => ({
    query: async (sql: string, params: unknown[] = []) => {
      shared.queries.push({ sql, params });
      if (sql.includes('SUM(volume_usd - spot_volume_usd) FILTER (WHERE day >')) return { rows: [{ volume: 600_000, fees: 12 }], rowCount: 1 };
      if (sql.includes('SELECT referral_id FROM arcto_referral_profiles')) return { rows: [{ referral_id: 'ARCTO-1A2B3C4D5E' }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
  }),
  ensureDatabaseSchema: async () => undefined,
}));
vi.mock('../src/server/redis', () => ({ cached: async (_key: string, _ttl: number, load: () => Promise<unknown>) => load() }));
vi.mock('../src/server/builder-fills', () => ({ ensureBuilderFillsSchema: async () => undefined }));
vi.mock('../src/server/free-start', () => ({
  freeStart: async (...args: unknown[]) => { shared.freeStart.push(args); return { on: true, invited: false, perpsLimitUsd: 10_000, perpsUsedUsd: 10_000, perpsLeftUsd: 0 }; },
}));

const A = '0x00000000000000000000000000000000000000aa';
const A2 = '0x00000000000000000000000000000000000000a2';

afterEach(async () => {
  shared.queries.length = 0;
  shared.freeStart.length = 0;
  (await import('../src/server/account-map')).setAccountMapForTests(null);
});

describe('fee tier per account', () => {
  it('sums volume over all wallets and serves the account’s invite code to any of its wallets', async () => {
    const { memoryAccountMap, setAccountMapForTests } = await import('../src/server/account-map');
    setAccountMapForTests(memoryAccountMap([{ account: A, wallet: A, index: 0 }, { account: A, wallet: A2, index: 1 }]));
    const { feeTierFor } = await import('../src/server/fee-tier');
    const info = await feeTierFor(A2, { withInvites: true });
    expect(info).toMatchObject({ address: A2, signedIn: true, volume30dUsd: 600_000, invite: { code: 'ARCTO-1A2B3C4D5E' } });
    const volume = shared.queries.find((q) => q.sql.includes('FROM arcto_builder_fills WHERE address = ANY'));
    expect(volume?.params).toEqual([[A, A2]]);
    const code = shared.queries.find((q) => q.sql.includes('INSERT INTO arcto_referral_profiles'));
    expect(code?.params[0]).toBe(A); // the code belongs to the account, not the second wallet
    const friends = shared.queries.find((q) => q.sql.includes('WHERE referrer_address = ANY'));
    expect(friends?.params).toEqual([[A, A2]]);
  });

  it('per-address view (someone else’s address): that wallet alone, never the invite part, never the account', async () => {
    const { memoryAccountMap, setAccountMapForTests } = await import('../src/server/account-map');
    const map = memoryAccountMap([{ account: A, wallet: A, index: 0 }, { account: A, wallet: A2, index: 1 }]);
    setAccountMapForTests(map);
    const { feeTierFor } = await import('../src/server/fee-tier');
    const info = await feeTierFor(A2, { withInvites: true, scope: 'address' });
    expect(info).toMatchObject({ address: A2, signedIn: false, invite: { code: null, invitedBy: null }, friends: { count: 0, list: [] } });
    const volume = shared.queries.find((q) => q.sql.includes('FROM arcto_builder_fills WHERE address = ANY'));
    expect(volume?.params).toEqual([[A2]]);
    expect(shared.queries.some((q) => q.sql.includes('INSERT INTO arcto_referral_profiles'))).toBe(false);
    expect(shared.queries.every((q) => !JSON.stringify(q.params).includes(A))).toBe(true); // the account key never appears
    expect(shared.freeStart).toEqual([[A2, { scope: 'address' }]]);
    expect(map.state.loads).toBe(0); // the wallet table isn't read at all
  });

  it('fails closed: an unreadable wallet table throws (the route then serves Standard)', async () => {
    const { memoryAccountMap, setAccountMapForTests, AccountMapUnavailable } = await import('../src/server/account-map');
    const map = memoryAccountMap([]);
    map.state.fail = true;
    setAccountMapForTests(map);
    const { feeTierFor } = await import('../src/server/fee-tier');
    await expect(feeTierFor(A2)).rejects.toBeInstanceOf(AccountMapUnavailable);
  });
});
