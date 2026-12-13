import { isIP } from 'node:net';
import { edgeSecretConfigured, fromTrustedEdge } from './geo';

/**
 * The visitor's IP for rate limits. Astro's `clientAddress` is the first X-Forwarded-For value, which a caller can
 * set to anything, so it is the last resort only:
 *  1. `cf-connecting-ip`, when the request provably came through Cloudflare (EDGE_SECRET is set and matched);
 *  2. `x-real-ip`, which Railway's edge sets to the address that connected to it (without Cloudflare in front);
 *  3. Astro's `clientAddress` (as given: internal callers pass a label such as "scheduled-rewards-refresh").
 * Headers that aren't a valid IP are ignored. Never throws.
 */
/**
 * The key a rate limit counts by. IPv6 addresses are grouped by their /64 network: one home or server usually has a
 * whole /64, so counting single addresses would let one visitor rotate through billions of keys (review A4, 26 Nov).
 * IPv4 addresses and labels pass through unchanged.
 */
export function rateLimitKey(value: string) {
  const key = (value || '').trim();
  if (isIP(key) !== 6) return key;
  const [head, tail = ''] = key.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  // An embedded IPv4 tail (::ffff:1.2.3.4) counts as two groups; only the first four groups matter here.
  const ipv4Tail = (right.length ? right : left).at(-1)?.includes('.') ? 1 : 0;
  const groups = key.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length - ipv4Tail)).fill('0'), ...right] : left;
  if (groups.length >= 6 && groups.slice(0, 5).every((group) => /^0*$/.test(group)) && /^0*ffff$/.test(groups[5] || '')) return key;
  return `${groups.slice(0, 4).map((group) => (group || '0').replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

export function clientIp(request: Request, clientAddress?: string | null) {
  const header = (name: string) => {
    const value = request.headers.get(name)?.trim();
    return value && isIP(value) ? value : null;
  };
  if (edgeSecretConfigured() && fromTrustedEdge(request)) {
    const cloudflare = header('cf-connecting-ip');
    if (cloudflare) return cloudflare;
  }
  const railway = header('x-real-ip');
  if (railway) return railway;
  const fallback = (clientAddress || '').trim();
  return fallback || 'unknown';
}
