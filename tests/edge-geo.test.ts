import { afterEach, describe, expect, it, vi } from 'vitest';
import { edgeCheckExempt, fromTrustedEdge, sanctionedVisitor, visitorRegion } from '../src/server/geo';

const request = (headers: Record<string, string>, path = '/api/geo') => new Request(`https://app.arcto.markets${path}`, { headers });

describe('edge secret and geo-blocking (server/geo.ts)', () => {
  afterEach(() => { delete process.env.EDGE_SECRET; delete process.env.GEO_BLOCK_ENABLED; vi.unstubAllEnvs(); });

  it('with EDGE_SECRET, only requests that carry it are trusted', () => {
    process.env.EDGE_SECRET = 'edge-secret-value';
    expect(fromTrustedEdge(request({ 'x-pico-edge': 'edge-secret-value' }))).toBe(true);
    expect(fromTrustedEdge(request({ 'x-pico-edge': 'wrong' }))).toBe(false);
    expect(fromTrustedEdge(request({}))).toBe(false);
  });

  it('only the health check skips the edge secret (Railway calls it on the container)', () => {
    expect(edgeCheckExempt('/api/health')).toBe(true);
    for (const path of ['/', '/api/health/x', '/api/healthz', '/api/geo', '/admin', '/api/perps-account/session']) expect(edgeCheckExempt(path), path).toBe(false);
  });

  it('geo-blocking off: everyone may trade', () => {
    expect(visitorRegion(request({ 'cf-ipcountry': 'US' })).perpsAllowed).toBe(true);
    expect(sanctionedVisitor(request({ 'cf-ipcountry': 'IR' }))).toBe(false);
  });

  it('geo-blocking on: restricted countries lose perps, sanctioned ones the whole app, the rest are unaffected', () => {
    process.env.GEO_BLOCK_ENABLED = 'true';
    expect(visitorRegion(request({ 'cf-ipcountry': 'US' })).perpsAllowed).toBe(false);
    expect(visitorRegion(request({ 'cf-ipcountry': 'GB' })).perpsAllowed).toBe(false);
    expect(visitorRegion(request({ 'cf-ipcountry': 'CA', 'cf-region-code': 'ON' })).perpsAllowed).toBe(false);
    expect(visitorRegion(request({ 'cf-ipcountry': 'RO' })).perpsAllowed).toBe(true);
    expect(visitorRegion(request({ 'cf-ipcountry': 'CA', 'cf-region-code': 'QC' })).perpsAllowed).toBe(true);
    expect(sanctionedVisitor(request({ 'cf-ipcountry': 'IR' }))).toBe(true);
    expect(sanctionedVisitor(request({ 'cf-ipcountry': 'RO' }))).toBe(false);
  });

  it('geo-blocking on with an edge secret: a request that skipped Cloudflare is not trusted for its country', () => {
    process.env.GEO_BLOCK_ENABLED = 'true';
    process.env.EDGE_SECRET = 'edge-secret-value';
    expect(visitorRegion(request({ 'cf-ipcountry': 'RO' })).perpsAllowed).toBe(false);
    expect(visitorRegion(request({ 'cf-ipcountry': 'RO', 'x-pico-edge': 'edge-secret-value' })).perpsAllowed).toBe(true);
  });

  it('geo-blocking on in a production build without an edge secret: no country header is trusted, perps stay off', () => {
    process.env.GEO_BLOCK_ENABLED = 'true';
    vi.stubEnv('PROD', true);
    expect(visitorRegion(request({ 'cf-ipcountry': 'RO' }))).toMatchObject({ perpsAllowed: false, reason: 'unverified' });
    process.env.EDGE_SECRET = 'edge-secret-value';
    expect(visitorRegion(request({ 'cf-ipcountry': 'RO', 'x-pico-edge': 'edge-secret-value' })).perpsAllowed).toBe(true);
  });
});
