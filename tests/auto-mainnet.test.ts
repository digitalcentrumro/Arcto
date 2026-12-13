import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AUTO_TESTNET_ONLY, autoFirstStep, autoKeyNetworkAllowed, type AutoAction } from '../src/lib/server-key';

/**
 * Catalog case auto-mainnet (Auto trading): turning Auto trading on while mainnet is locked shows the testnet-only line
 * BEFORE any two-factor code is asked. The rule is lib/server-key.ts autoFirstStep; AutoTrading.tsx runs it first.
 */
const MAINNET = { isTestnet: false };
const TESTNET = { isTestnet: true };
const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');

describe('Auto trading on a locked network', () => {
  it('the network gate: testnet always; mainnet only once the engine switch is on', () => {
    expect(autoKeyNetworkAllowed(MAINNET, false)).toBe(false);
    expect(autoKeyNetworkAllowed(MAINNET, true)).toBe(true);
    expect(autoKeyNetworkAllowed(TESTNET, false)).toBe(true);
  });

  it('turning on (or renewing) on locked mainnet stops at the testnet-only line, with no step-up asked', () => {
    const locked = autoKeyNetworkAllowed(MAINNET, false);
    expect(autoFirstStep('on', locked, true)).toEqual({ refuse: AUTO_TESTNET_ONLY });
    expect(autoFirstStep('renew', locked, false)).toEqual({ refuse: AUTO_TESTNET_ONLY });
    expect(AUTO_TESTNET_ONLY).toBe('Auto trading is testnet-only for now.');
  });

  it('where it is allowed, turning on asks the code first (auto.on); raising a limit asks auto.limits; off and lowering ask nothing', () => {
    expect(autoFirstStep('on', true, false)).toEqual({ stepUp: 'auto.on' });
    expect(autoFirstStep('renew', true, false)).toEqual({ stepUp: 'auto.on' });
    expect(autoFirstStep('limits', true, true)).toEqual({ stepUp: 'auto.limits' });
    expect(autoFirstStep('limits', true, false)).toEqual({ stepUp: null });
    expect(autoFirstStep('off', true, true)).toEqual({ stepUp: null });
  });

  it('only risk-lowering actions get through while locked (turning off, limits): they never needed the network', () => {
    const results = (['on', 'renew', 'off', 'limits'] as AutoAction[]).map((kind) => 'refuse' in autoFirstStep(kind, false, false));
    expect(results).toEqual([true, true, false, false]);
  });

  it('the component checks the gate before the step-up, and shows the line in place of Turn on', () => {
    const auto = read('src/components/perps-app/AutoTrading.tsx');
    const gate = auto.indexOf("if ('refuse' in first)");
    const code = auto.indexOf('await stepUp(');
    expect(gate).toBeGreaterThan(0);
    expect(code).toBeGreaterThan(gate);
    expect(auto).toMatch(/autoKeyNetworkAllowed\(hlNetwork\(\), ENGINE_MAINNET_ALLOWED\)/);
    expect(auto).toMatch(/!data\.active && !networkOk && <p className="at-warn" role="status">\{AUTO_TESTNET_ONLY\}<\/p>/);
    expect(auto).toMatch(/disabled=\{!dayOk \|\| !networkOk \|\| busy !== null\} onClick=\{\(\) => void run\('on'\)\}/);
  });
});
