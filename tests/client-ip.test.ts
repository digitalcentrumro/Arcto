import { afterEach, describe, expect, it } from 'vitest';
import { clientIp } from '../src/server/client-ip';

const request = (headers: Record<string, string>) => new Request('https://app.picoswap.xyz/api/fee-ledger', { headers });

describe('clientIp', () => {
  afterEach(() => { delete process.env.EDGE_SECRET; });

  it('uses cf-connecting-ip only when the request proves it came through Cloudflare', () => {
    process.env.EDGE_SECRET = 'edge-secret-value';
    expect(clientIp(request({ 'x-pico-edge': 'edge-secret-value', 'cf-connecting-ip': '203.0.113.7', 'x-real-ip': '198.51.100.1' }), '192.0.2.9')).toBe('203.0.113.7');
    // Wrong or missing edge header: the Cloudflare header is ignored.
    expect(clientIp(request({ 'x-pico-edge': 'wrong', 'cf-connecting-ip': '203.0.113.7', 'x-real-ip': '198.51.100.1' }), '192.0.2.9')).toBe('198.51.100.1');
  });

  it('never trusts cf-connecting-ip without an edge secret', () => {
    expect(clientIp(request({ 'cf-connecting-ip': '203.0.113.7', 'x-real-ip': '198.51.100.1' }), '192.0.2.9')).toBe('198.51.100.1');
  });

  it('ignores a spoofed X-Forwarded-For when Railway gives x-real-ip', () => {
    const spoofed = request({ 'x-forwarded-for': '10.0.0.1, 198.51.100.1', 'x-real-ip': '198.51.100.1' });
    expect(clientIp(spoofed, '10.0.0.1')).toBe('198.51.100.1');
  });

  it('skips header values that are not IP addresses', () => {
    process.env.EDGE_SECRET = 'edge-secret-value';
    expect(clientIp(request({ 'x-pico-edge': 'edge-secret-value', 'cf-connecting-ip': 'not-an-ip', 'x-real-ip': 'also bad' }), '192.0.2.9')).toBe('192.0.2.9');
  });

  it('falls back to the given address or "unknown"', () => {
    expect(clientIp(request({}), 'scheduled-rewards-refresh')).toBe('scheduled-rewards-refresh');
    expect(clientIp(request({}), '')).toBe('unknown');
    expect(clientIp(request({}), undefined)).toBe('unknown');
  });
});

describe('rateLimitKey', async () => {
  const { rateLimitKey } = await import('../src/server/client-ip');
  it('groups IPv6 addresses by /64 and leaves IPv4 and labels alone', () => {
    expect(rateLimitKey('2001:db8:abcd:12:1::7')).toBe('2001:db8:abcd:12::/64');
    expect(rateLimitKey('2001:0db8:abcd:0012:ffff:ffff:ffff:ffff')).toBe('2001:db8:abcd:12::/64');
    expect(rateLimitKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(rateLimitKey('::1')).toBe('0:0:0:0::/64');
    expect(rateLimitKey('::ffff:203.0.113.7')).toBe('::ffff:203.0.113.7');
    expect(rateLimitKey('203.0.113.7')).toBe('203.0.113.7');
    expect(rateLimitKey('scheduled-rewards-refresh')).toBe('scheduled-rewards-refresh');
    expect(rateLimitKey('')).toBe('');
  });
});
