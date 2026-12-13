import type { APIRoute } from 'astro';
import { perpsJson } from '../../../server/perps-accounts';
import { adminFailed, adminGuard } from '../../../server/admin-api';
import { activity, earnings, features, growth, health, STAT_RANGES, type Query } from '../../../server/admin-stats';
import { database } from '../../../server/db';
import { cacheGet, redis } from '../../../server/redis';
import { lastHeartbeat } from '../../../server/worker/core';
import { autoHalted } from '../../../server/auto-halt';

export const prerender = false;

/**
 * Admin › Stats (owner, 7 Dec 2026). Admin only; 404 to everyone else.
 * GET ?section=earnings|growth|activity|features|health&days=7|30|90 → that section (server/admin-stats.ts).
 */
const SECTIONS = new Set(['earnings', 'growth', 'activity', 'features', 'health']);
const env = (name: string) => (process.env[name] || (import.meta.env as Record<string, string | undefined>)[name] || '').trim();

export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  const context = await adminGuard(request, url, clientAddress);
  if ('response' in context) return context.response;
  const section = url.searchParams.get('section') ?? '';
  if (!SECTIONS.has(section)) return perpsJson({ error: 'Unknown section.' }, 400);
  const asked = Number(url.searchParams.get('days'));
  const days = (STAT_RANGES as readonly number[]).includes(asked) ? asked : 30;
  try {
    const db = database();
    if (!db) return perpsJson({ error: 'Storage is unavailable.' }, 503);
    const q: Query = async (sql, params = []) => (await db.query(sql, params)).rows;
    const now = context.api.now();
    const network = context.api.network;
    if (section === 'earnings') {
      const builder = /^0x[0-9a-f]{40}$/i.test(env('PUBLIC_HL_BUILDER_ADDRESS')) ? env('PUBLIC_HL_BUILDER_ADDRESS').toLowerCase() : null;
      return perpsJson({ network, days, ...(await earnings(q, { days, now, network, builder, referral: (user) => context.api.info({ type: 'referral', user }) })) });
    }
    if (section === 'growth') return perpsJson({ network, days, ...(await growth(q, { days, now })) });
    if (section === 'activity') return perpsJson({ network, days, ...(await activity(q, { days, now, network })) });
    if (section === 'features') return perpsJson({ network, rows: await features(q, { network }) });
    return perpsJson({
      network,
      ...(await health({
        q, now,
        pingDb: async () => { await db.query('SELECT 1'); },
        pingRedis: async () => { const client = redis(); if (!client) throw new Error('no redis'); await client.ping(); },
        heartbeat: () => lastHeartbeat() as never,
        halted: () => autoHalted(now),
        status: async () => {
          const { GET: uptime } = await import('../uptime');
          const response = await (uptime as unknown as (context: { url: URL }) => Promise<Response>)({ url: new URL('http://local/api/uptime?summary=1') });
          const body = await response.json() as { state?: string; affected?: string[] };
          return body.state ? { state: body.state, affected: body.affected ?? [] } : null;
        },
        cacheGet,
      })),
    });
  } catch (error) {
    return adminFailed('stats', error);
  }
};
