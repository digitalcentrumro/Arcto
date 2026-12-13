import { timingSafeEqual } from 'node:crypto';

/**
 * Visitor location from Cloudflare's headers, plus the edge-secret check that proves a request came through
 * Cloudflare. Without the secret anyone could call the Railway origin directly and send a fake CF-IPCountry.
 *
 *  - EDGE_SECRET: when set, every request must carry the same value in `x-pico-edge` (set by a Cloudflare
 *    Transform Rule). Requests without it are refused. Unset in local development.
 *  - GEO_BLOCK_ENABLED=true: perps are hidden for Hyperliquid's restricted regions.
 */

const env = (name: string) => (process.env[name] || (import.meta.env as Record<string, string | undefined>)[name] || '').trim();

export const EDGE_HEADER = 'x-pico-edge';

/** True when the request passed through Cloudflare (or no edge secret is configured). */
export function fromTrustedEdge(request: Request) {
  const secret = env('EDGE_SECRET');
  if (!secret) return true;
  const provided = Buffer.from(request.headers.get(EDGE_HEADER) || '');
  const expected = Buffer.from(secret);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

export const edgeSecretConfigured = () => Boolean(env('EDGE_SECRET'));

/** Can country headers be trusted at all? Locally (dev, tests) yes; a production build only with EDGE_SECRET set. */
const edgeTrustable = () => edgeSecretConfigured() || !import.meta.env.PROD;

/**
 * Paths served without the edge secret: the health check. Railway's deploy health check and scripts/start.mjs call it
 * straight on the container (never through Cloudflare), so requiring the secret there would fail every deploy. It
 * only answers "ok/degraded/down" and timings: nothing that could be abused by skipping Cloudflare.
 */
export const edgeCheckExempt = (pathname: string) => pathname === '/api/health';

/** Hyperliquid's restricted persons and territories (app.hyperliquid.xyz/terms and its docs), plus the United Kingdom:
 *  UK rules don't allow crypto derivatives for retail traders, so Arcto doesn't offer perps there (24 Nov 2026).
 *  28 Nov 2026: US territories (Cloudflare sends them as their own codes, so "US" alone missed them) and Russia and
 *  Belarus (EU sanctions limit crypto services to their residents; Arcto operates from the EU). */
const US_TERRITORIES = ['PR', 'GU', 'VI', 'AS', 'MP', 'UM'];
const RESTRICTED_COUNTRIES = new Set(['US', ...US_TERRITORIES, 'GB', 'RU', 'BY', 'CU', 'IR', 'MM', 'KP', 'SY']);
/** Country → restricted ISO 3166-2 subdivisions (Cloudflare sends the part after the dash). */
const RESTRICTED_REGIONS: Record<string, Set<string>> = {
  CA: new Set(['ON']), // Ontario
  UA: new Set(['43', '40', '14', '09']), // Crimea, Sevastopol, Donetsk, Luhansk
};
const REGION_NAMES: Record<string, string> = { 'CA-ON': 'Ontario', 'UA-43': 'Crimea', 'UA-40': 'Sevastopol', 'UA-14': 'Donetsk', 'UA-09': 'Luhansk' };

/** Pure: may perps be used from this country/region (the stored attestation's, for server-side actions)? */
export function regionAllowsPerps(country: string, region = ''): boolean {
  const c = country.toUpperCase();
  return !(c === 'T1' || RESTRICTED_COUNTRIES.has(c) || RESTRICTED_REGIONS[c]?.has(region.toUpperCase()));
}

/**
 * Comprehensively sanctioned countries and regions: Arcto isn't offered there at all (our Terms already say so).
 * The US (and its territories), the UK, Russia, Belarus, Ontario and Myanmar only lose perps.
 */
const SANCTIONED_COUNTRIES = new Set(['CU', 'IR', 'KP', 'SY']);
const SANCTIONED_REGIONS: Record<string, Set<string>> = { UA: new Set(['43', '40', '14', '09']) };

/** True when the whole app must be unavailable to this visitor (GEO_BLOCK_ENABLED=true only). */
export function sanctionedVisitor(request: Request) {
  if (env('GEO_BLOCK_ENABLED') !== 'true') return false;
  const country = (request.headers.get('cf-ipcountry') || '').toUpperCase().slice(0, 2);
  const region = (request.headers.get('cf-region-code') || '').toUpperCase().slice(0, 8);
  return SANCTIONED_COUNTRIES.has(country) || Boolean(SANCTIONED_REGIONS[country]?.has(region));
}

export type VisitorRegion = { country: string; region: string; perpsAllowed: boolean; reason?: string };

export function visitorRegion(request: Request): VisitorRegion {
  const country = (request.headers.get('cf-ipcountry') || '').toUpperCase().slice(0, 2);
  const region = (request.headers.get('cf-region-code') || '').toUpperCase().slice(0, 8);
  if (env('GEO_BLOCK_ENABLED') !== 'true') return { country, region, perpsAllowed: true };
  // A production server without EDGE_SECRET can't tell Cloudflare's country header from one the caller typed (the
  // origin is reachable without Cloudflare, and the source is public), so perps stay off until the secret is set.
  if (!edgeTrustable() || !fromTrustedEdge(request)) return { country, region, perpsAllowed: false, reason: 'unverified' };
  if (country === 'T1') return { country, region, perpsAllowed: false, reason: 'Tor' };
  if (RESTRICTED_COUNTRIES.has(country)) return { country, region, perpsAllowed: false, reason: country };
  if (RESTRICTED_REGIONS[country]?.has(region)) return { country, region, perpsAllowed: false, reason: REGION_NAMES[`${country}-${region}`] || `${country}-${region}` };
  return { country, region, perpsAllowed: true };
}
