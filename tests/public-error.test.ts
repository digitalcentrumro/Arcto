import { describe, expect, it } from 'vitest';
import { publicMessage, scrubErrorText, scrubStack } from '../src/lib/public-error';

describe('error text users and analytics see', () => {
  it('keeps short sentences written for people', () => {
    expect(publicMessage(new Error('You are already a partner.'), 'fallback')).toBe('You are already a partner.');
  });
  it('hides database, network and code internals', () => {
    expect(publicMessage(new Error('duplicate key value violates unique constraint "x"'), 'Try again.')).toBe('Try again.');
    expect(publicMessage(new Error('fetch failed'), 'Try again.')).toBe('Try again.');
    expect(publicMessage(new Error('connect ECONNREFUSED 10.0.0.1:5432'), 'Try again.')).toBe('Try again.');
    expect(publicMessage(new Error('Request to https://base-mainnet.g.alchemy.com/v2/abc failed'), 'Try again.')).toBe('Try again.');
    expect(publicMessage(new Error('x'.repeat(300)), 'Try again.')).toBe('Try again.');
    expect(publicMessage(null, 'Try again.')).toBe('Try again.');
  });
  it('scrubs keys from error reports but keeps addresses, hashes and file locations', () => {
    const text = scrubErrorText('RPC https://base-mainnet.g.alchemy.com/v2/AbCdEfGhIjKlMnOpQrStUvWxYz123 failed for 0x943f3e725c23f28fbee838fa30629cce9156365f');
    expect(text).not.toContain('AbCdEf');
    expect(text).toContain('0x943f3e725c23f28fbee838fa30629cce9156365f');
    const stack = scrubStack('at x (https://app.picoswap.xyz/_astro/SwapWorkspace.B1x2.js:1:200)\nat y (https://rpc.example/v2/AbCdEfGhIjKlMnOpQrSt?apiKey=secret)');
    expect(stack).toContain('/_astro/SwapWorkspace.B1x2.js:1:200');
    expect(stack).not.toContain('secret');
    expect(stack).not.toContain('AbCdEfGhIjKlMnOpQrSt');
  });
});
