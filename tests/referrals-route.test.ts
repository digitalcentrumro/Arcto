import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Phase 6b: POST /api/referrals decides per ACCOUNT (server/referrals.ts): own code on any wallet, an invite applied on
 * any wallet, a trade on any wallet; the wallet table unreadable → 503. No real database: a fake pool.
 */
const A = '0x00000000000000000000000000000000000000aa';
const A2 = '0x00000000000000000000000000000000000000a2';
const B = '0x00000000000000000000000000000000000000bb';
const CODE_A2 = 'ARCTO-1A2B3C4D5E';
const CODE_B = 'ARCTO-0B0B0B0B0B';

const shared = vi.hoisted(() => ({
  user: null as null | { address: string; namespace: string },
  profiles: [] as Array<{ address: string; namespace: string; referral_id: string }>,
  attributions: [] as Array<{ referred_address: string; referred_namespace: string; referral_id: string }>,
  traded: new Set<string>(),
  inserts: [] as unknown[][],
}));

vi.mock('../src/server/db', () => ({
  database: () => ({
    query: async (sql: string, params: any[] = []) => {
      if (sql.includes('FROM arcto_referral_profiles WHERE referral_id = ANY')) {
        const row = shared.profiles.find((p) => params[0].includes(p.referral_id));
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }
      if (sql.includes('FROM arcto_referral_attributions WHERE referred_address = ANY')) {
        const rows = shared.attributions.filter((r) => params[0].includes(r.referred_address) && r.referred_namespace === params[1]);
        return { rows, rowCount: rows.length };
      }
      if (sql.includes('FROM arcto_builder_fills')) {
        const hit = params[0].some((w: string) => shared.traded.has(w));
        return { rows: hit ? [{}] : [], rowCount: hit ? 1 : 0 };
      }
      if (sql.includes('INSERT INTO arcto_referral_attributions')) { shared.inserts.push(params); return { rows: [], rowCount: 1 }; }
      return { rows: [], rowCount: 0 };
    },
  }),
  ensureDatabaseSchema: async () => undefined,
}));
vi.mock('../src/server/session', () => ({ sessionAccount: async () => shared.user }));
vi.mock('../src/server/turnstile', () => ({ verifyTurnstile: async () => true, TURNSTILE_ERROR: 'bot' }));
vi.mock('../src/server/rate-limit', () => ({ takeRateLimitToken: () => ({ retryAfterSeconds: 0 }) }));

const route = await import('../src/pages/api/referrals');
const { memoryAccountMap, setAccountMapForTests } = await import('../src/server/account-map');

const post = async (body: unknown) => {
  const request = new Request('https://app.arcto.markets/api/referrals', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const response = await (route.POST as any)({ request, clientAddress: '203.0.113.9' });
  return { status: response.status as number, body: await response.json() };
};
const attribute = (referralId: string) => post({ action: 'attribute', referralId, turnstileToken: 't' });
let map: ReturnType<typeof memoryAccountMap>;

beforeEach(() => {
  map = memoryAccountMap([{ account: A, wallet: A, index: 0 }, { account: A, wallet: A2, index: 1 }]);
  setAccountMapForTests(map);
  shared.user = { address: A, namespace: 'eip155' };
  shared.profiles = [{ address: A2, namespace: 'eip155', referral_id: CODE_A2 }, { address: B, namespace: 'eip155', referral_id: CODE_B }];
  shared.attributions = [];
  shared.traded.clear();
  shared.inserts.length = 0;
});
afterEach(() => setAccountMapForTests(null));

describe('POST /api/referrals per account', () => {
  it('a code of another wallet of the same account is your own', async () => {
    expect(await attribute(CODE_A2)).toMatchObject({ status: 400, body: { error: 'You cannot use your own invite code.' } });
    expect(shared.inserts).toEqual([]);
  });

  it('another account’s code applies, stored under the account', async () => {
    expect(await attribute(CODE_B)).toMatchObject({ status: 200, body: { attributed: true } });
    expect(shared.inserts[0]?.slice(0, 3)).toEqual([A, 'eip155', B]);
  });

  it('an invite applied on any wallet of the account counts (same code ok, other code 409)', async () => {
    shared.attributions = [{ referred_address: A2, referred_namespace: 'eip155', referral_id: CODE_B }];
    expect(await attribute(CODE_B)).toMatchObject({ status: 200, body: { alreadyAttributed: true } });
    shared.profiles.push({ address: '0x00000000000000000000000000000000000000cc', namespace: 'eip155', referral_id: 'ARCTO-0C0C0C0C0C' });
    expect((await attribute('ARCTO-0C0C0C0C0C')).status).toBe(409);
    expect(await post({ action: 'welcome-status' })).toMatchObject({ status: 200, body: { referral: { appliedCode: CODE_B, canApply: false } } });
  });

  it('a trade on any wallet of the account closes invites', async () => {
    shared.traded.add(A2);
    expect((await attribute(CODE_B)).status).toBe(409);
    expect(await post({ action: 'welcome-status' })).toMatchObject({ body: { referral: { appliedCode: null, canApply: false } } });
    shared.traded.clear();
    expect(await post({ action: 'welcome-status' })).toMatchObject({ body: { referral: { appliedCode: null, canApply: true } } });
  });

  it('the wallet table unreadable: 503, nothing written', async () => {
    map.state.fail = true;
    expect((await attribute(CODE_B)).status).toBe(503);
    expect((await post({ action: 'welcome-status' })).status).toBe(503);
    expect(shared.inserts).toEqual([]);
  });
});
