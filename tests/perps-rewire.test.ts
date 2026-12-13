import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** U7 (docs/perps-accounts-design-2026-12-05.md §4.5, §4.7, §4.11): the perps app reads the account, not own wallets. */
const root = join(__dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

describe('perps rewire · trading key lifetime (§4.5)', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const store = (value: string | null) => vi.stubGlobal('localStorage', { getItem: () => value, setItem: () => {}, removeItem: () => {} });

  it('offers 7, 30 and 90 days, 30 by default', async () => {
    const { KEY_LIFETIME_OPTIONS, AGENT_LIFETIME_DAYS, keyLifetimeDays } = await import('../src/lib/hyperliquid');
    expect([...KEY_LIFETIME_OPTIONS]).toEqual([7, 30, 90]);
    expect(AGENT_LIFETIME_DAYS).toBe(30);
    store(null);
    expect(keyLifetimeDays()).toBe(30);
  });
  it('keeps a valid pick and reads an old 1-day pick as the default', async () => {
    const { keyLifetimeDays } = await import('../src/lib/hyperliquid');
    store('90');
    expect(keyLifetimeDays()).toBe(90);
    store('1');
    expect(keyLifetimeDays()).toBe(30);
  });
});

describe('perps rewire · one account wallet (§4.11)', () => {
  it('has no "Trading from" picker left', () => {
    expect(existsSync(join(root, 'src/components/perps-app/TradingFrom.tsx'))).toBe(false);
    // The old one-page perps app (PerpsApp.tsx) is gone (v2: Trade, Positions… replace it).
    expect(existsSync(join(root, 'src/components/perps-app/PerpsApp.tsx'))).toBe(false);
    expect(read('src/styles/perps-app.css')).not.toMatch(/\.pz-from/);
  });
  it('reads the account from usePerpsAccount, not the swaps wallet session', () => {
    const hook = read('src/components/perps-app/use-perps-data.ts');
    expect(hook).toMatch(/usePerpsAccount\(\)/);
    expect(hook).not.toMatch(/Web3Providers|perpsEvmAddress|perpsEvmProvider|perpsSilent/);
    expect(hook).toMatch(/walletClient\(\)/);
  });
  it('has no withdraw path in the perps hook (WithdrawSheet withdraws, after its confirm screen and 2FA, §4.7)', () => {
    const hook = read('src/components/perps-app/use-perps-data.ts');
    expect(hook).not.toMatch(/withdrawUsd/);
    expect(hook).not.toMatch(/withdraw\(/);
  });
  it('asks for the step-up (2FA code + wallet signature) to turn on or raise limits; never to turn off or lower (§4.5)', () => {
    const auto = read('src/components/perps-app/AutoTrading.tsx');
    // Turning on and Renew (a fresh key) both need 'auto.on'; raising a limit needs 'auto.limits' (the rule itself:
    // lib/server-key.ts autoFirstStep, tests/auto-mainnet.test.ts).
    expect(auto).toMatch(/const fresh = kind === 'on' \|\| kind === 'renew';/);
    expect(auto).toMatch(/autoFirstStep\(kind, networkOk, limitsRaised\(/);
    expect(auto).toMatch(/stepUp\(first\.stepUp, /);
    expect(auto).toMatch(/Two-factor needed for Auto trading/);
    expect(auto).not.toMatch(/2FA needed/);
  });
  it('the v1 perps page, its guide, news row and examples are removed (nothing renders them)', () => {
    for (const path of ['PerpsApp.tsx', 'GuideTabs.tsx', 'NewsRow.tsx', 'NewsReader.tsx', 'examples']) {
      expect(existsSync(join(root, 'src/components/perps-app', path)), path).toBe(false);
    }
  });
});
