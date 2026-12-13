import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { claimDue, claimGuard, claimNetwork, MIN_CLAIM_USD, runBuilderClaim, type ClaimConfig, type ClaimDeps } from '../src/server/builder-move';
import { HL_NETWORKS } from '../src/lib/markets/network';

/** Builder fee claim (server/builder-move.ts): fees are claimed into the builder account, never sent anywhere else. */
/** The builder this build is set to (PUBLIC_HL_BUILDER_ADDRESS): no builder is built in. */
const BUILDER = `0x${'b'.repeat(40)}`;
const OK: ClaimConfig = { enabled: true, builderAddress: BUILDER, keyAddress: BUILDER, keyProblem: null };
const DAY = 86_400_000;

function deps(over: Partial<ClaimDeps> & { unclaimed?: number; last?: number | null; fail?: boolean } = {}) {
  const calls = { claims: 0, saved: [] as number[], notes: [] as string[] };
  const d: ClaimDeps = {
    config: OK,
    unclaimedUsd: async () => over.unclaimed ?? 12.5,
    claim: async () => { calls.claims += 1; if (over.fail) throw new Error('refused'); },
    lastClaimMs: async () => over.last ?? null,
    saveClaim: async (at) => { calls.saved.push(at); },
    notify: async (text) => { calls.notes.push(text); },
    now: () => 10 * DAY,
    ...over,
  };
  return { d, calls };
}

describe('builder fee claim', () => {
  it('only signs for the configured builder, with that wallet\'s own key', () => {
    expect(claimGuard(OK)).toBeNull();
    expect(claimGuard({ ...OK, enabled: false })).toMatch(/BUILDER_CLAIM_ENABLED/);
    expect(claimGuard({ ...OK, builderAddress: '0x' + '1'.repeat(40), keyAddress: '0x' + '1'.repeat(40) })).toBeNull();
    expect(claimGuard({ ...OK, keyAddress: null, keyProblem: 'BUILDER_PRIVATE_KEY is not set.' })).toBe('BUILDER_PRIVATE_KEY is not set.');
    expect(claimGuard({ ...OK, keyAddress: '0x' + '2'.repeat(40) })).toMatch(/BUILDER_PRIVATE_KEY/);
  });

  it('no builder set: never claims; a key for another wallet is refused', () => {
    expect(claimGuard({ ...OK, builderAddress: '' })).toMatch(/PUBLIC_HL_BUILDER_ADDRESS is not set/);
    expect(claimGuard({ ...OK, keyAddress: `0x${'9'.repeat(40)}` })).toMatch(/not the builder/);
  });

  it('open source: no builder wallet or referral code is built in (case fee-no-builder)', () => {
    const src = (path: string) => readFileSync(path, 'utf8');
    // The former operator's builder wallet appears nowhere in the app's code.
    for (const path of ['src/server/builder-move.ts', 'src/lib/builder-minimum.ts', 'src/lib/perps-account/withdraw-rules.ts', 'src/pages/api/admin/relayer.ts', 'src/lib/hyperliquid.ts']) {
      expect(src(path).toLowerCase(), path).not.toContain('0xbf92f22048693cda6754a6cc675965eb14a5aedd');
    }
    // The referral code is the operator's own setting; unset = off.
    expect(src('src/lib/hyperliquid.ts')).toMatch(/PUBLIC_HL_REFERRAL_CODE \?\? ''\)/);
  });

  it('claims at most about once a day, from $1', () => {
    expect(claimDue(MIN_CLAIM_USD - 0.01, null, DAY)).toBe(false);
    expect(claimDue(5, null, DAY)).toBe(true);
    expect(claimDue(5, DAY, DAY + 3_600_000)).toBe(false);
    expect(claimDue(5, DAY, 2 * DAY)).toBe(true);
  });

  it('claims, remembers the time and tells the admins', async () => {
    const { d, calls } = deps();
    expect(await runBuilderClaim(d)).toEqual({ status: 'claimed', amountUsd: 12.5 });
    expect(calls.claims).toBe(1);
    expect(calls.saved).toEqual([10 * DAY]);
    expect(calls.notes[0]).toMatch(/Claimed \$12\.50 .*builder account/);
  });

  it('skips when not due, refuses on a bad guard, reports a refused claim', async () => {
    expect((await runBuilderClaim(deps({ last: 10 * DAY - 3_600_000 }).d)).status).toBe('skipped');
    const refused = deps({ config: { ...OK, keyAddress: null, keyProblem: 'x' } });
    expect((await runBuilderClaim(refused.d)).status).toBe('refused');
    expect(refused.calls.claims).toBe(0);
    const failed = deps({ fail: true });
    expect(await runBuilderClaim(failed.d)).toMatchObject({ status: 'failed', reason: 'refused' });
    expect(failed.calls.saved).toEqual([]);
  });

  it('claims on the build’s network: a testnet build never signs a mainnet claim (review 7 Dec)', () => {
    expect(claimNetwork(HL_NETWORKS.testnet)).toEqual({ transport: { isTestnet: true, apiUrl: 'https://api.hyperliquid-testnet.xyz', rpcUrl: 'https://rpc.hyperliquid-testnet.xyz' }, signatureChainId: '0x66eee' });
    expect(claimNetwork(HL_NETWORKS.mainnet)).toMatchObject({ transport: { isTestnet: false, apiUrl: 'https://api.hyperliquid.xyz' }, signatureChainId: '0xa4b1' });
  });
});
