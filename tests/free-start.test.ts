import { describe, expect, it } from 'vitest';

describe('free perps start per Hyperliquid address (wallet model v3)', () => {
  it('gives $10K, or $25K when the address was invited, minus its Hyperliquid volume', async () => {
    const { freeStartFrom } = await import('../src/server/free-start');
    expect(freeStartFrom(true, false, 2_500)).toEqual({ on: true, invited: false, perpsLimitUsd: 10_000, perpsUsedUsd: 2_500, perpsLeftUsd: 7_500 });
    expect(freeStartFrom(true, true, 2_500).perpsLeftUsd).toBe(22_500);
    expect(freeStartFrom(true, false, 50_000).perpsLeftUsd).toBe(0);
  });
  it('gives nothing when the volume is unknown or the switch is off', async () => {
    const { freeStartFrom } = await import('../src/server/free-start');
    expect(freeStartFrom(true, false, Number.POSITIVE_INFINITY)).toMatchObject({ perpsUsedUsd: 10_000, perpsLeftUsd: 0 });
    expect(freeStartFrom(false, true, 0)).toMatchObject({ on: false, perpsLimitUsd: 0, perpsLeftUsd: 0 });
  });
  it('a Solana or missing address has no free start', async () => {
    const { freeStart } = await import('../src/server/free-start');
    expect((await freeStart(null)).perpsLeftUsd).toBe(0);
    expect((await freeStart('6J36owXFh4P2JF5ZqYQ3TQ6tYtX6Jg6QWdXmqwP6axw')).perpsLeftUsd).toBe(0);
  });
});

describe('fee tier per Hyperliquid address (wallet model v3)', () => {
  it('reads only EVM addresses, lower-case', async () => {
    const { hlAddress } = await import('../src/server/fee-tier');
    expect(hlAddress('0x943F3e725C23F28fbEe838fA30629CcE9156365F')).toBe('0x943f3e725c23f28fbee838fa30629cce9156365f');
    expect(hlAddress('6J36owXFh4P2JF5ZqYQ3TQ6tYtX6Jg6QWdXmqwP6axw')).toBeNull();
    expect(hlAddress('')).toBeNull();
  });
  it('a missing address gets the signed-out tier', async () => {
    const { feeTierFor } = await import('../src/server/fee-tier');
    const info = await feeTierFor('nope');
    expect(info).toMatchObject({ signedIn: false, address: null, tier: 'standard', invite: { code: null, handle: null } });
  });
});
