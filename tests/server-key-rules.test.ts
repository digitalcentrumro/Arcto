import { describe, expect, it } from 'vitest';
import { actionRules, type RuleDeps } from '../src/server/server-key';
import { regionAllowsPerps } from '../src/server/geo';
import { ScreeningUnavailable } from '../src/server/sanctions';
import { ATTEST_VERSION } from '../src/lib/perps-attest';

const U = '0x00000000000000000000000000000000000000aa';
const deps = (over: Partial<RuleDeps> = {}): RuleDeps => ({
  sanctioned: async () => false,
  attestation: async () => ({ version: ATTEST_VERSION, country: 'DE', region: '' }),
  ...over,
});

describe('auto key: rules at action time', () => {
  it('passes a clean, attested account in an allowed region', async () => {
    expect(await actionRules(U, deps())).toBeNull();
  });
  it('refuses sanctioned accounts and fails closed when screening is down', async () => {
    expect(await actionRules(U, deps({ sanctioned: async () => true }))).toMatch(/can’t trade/);
    expect(await actionRules(U, deps({ sanctioned: async () => { throw new ScreeningUnavailable('x'); } }))).toMatch(/unavailable/);
  });
  it('needs the current attestation version (bumping it pauses Auto)', async () => {
    expect(await actionRules(U, deps({ attestation: async () => null }))).toMatch(/Confirm your location/);
    expect(await actionRules(U, deps({ attestation: async () => ({ version: '2020-01-01', country: 'DE', region: '' }) }))).toMatch(/Confirm your location/);
  });
  it('refuses restricted regions', async () => {
    expect(await actionRules(U, deps({ attestation: async () => ({ version: ATTEST_VERSION, country: 'US', region: '' }) }))).toMatch(/region/);
    expect(regionAllowsPerps('CA', 'ON')).toBe(false);
    expect(regionAllowsPerps('CA', 'QC')).toBe(true);
    expect(regionAllowsPerps('T1')).toBe(false);
  });
});
