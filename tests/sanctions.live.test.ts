import { describe, expect, it } from 'vitest';

// Network test: downloads the real OFAC lists. Run with LIVE_TESTS=1 npm test.
describe.runIf(process.env.LIVE_TESTS === '1')('OFAC lists (live)', () => {
  it('flags an SDN-listed address and passes a normal one', async () => {
    process.env.SANCTIONS_SCREENING_ENABLED = 'true';
    delete process.env.TRM_API_KEY;
    const { isSanctioned, sanctionsStatus } = await import('../src/server/sanctions');
    expect(await isSanctioned('0x0330070FD38Ec3bB94F58FA55D40368271E9e54A')).toBe(true);
    expect(await isSanctioned('0x000000000000000000000000000000000000dEaD')).toBe(false);
    const status = await sanctionsStatus();
    expect(status.enabled && 'evmEntries' in status && status.evmEntries).toBeGreaterThan(100);
  }, 60_000);
});
