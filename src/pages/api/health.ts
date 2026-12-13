import type { APIRoute } from 'astro';
import { database } from '../../server/db';
import { redis } from '../../server/redis';
import { takeRateLimitToken } from '../../server/rate-limit';
import { clientIp } from '../../server/client-ip';

export const prerender = false;

/**
 * Health check for Better Stack: 200 when the database answers, 503 when it doesn't. Redis and Relay are
 * reported but only degrade (the app falls back to memory for Redis, and Relay outages show in the UI).
 */
export const GET: APIRoute = async ({ request, clientAddress }) => {
  const { retryAfterSeconds } = takeRateLimitToken('health', clientIp(request, clientAddress), { globalCapacity: 30, globalPerSecond: 1, clientCapacity: 10, clientPerSecond: 0.5 });
  if (retryAfterSeconds) return Response.json({ status: 'busy' }, { status: 429 });

  const timed = async (check: () => Promise<unknown>) => {
    const started = Date.now();
    try { await Promise.race([check(), new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 4_000))]); return { ok: true, ms: Date.now() - started }; }
    catch { return { ok: false, ms: Date.now() - started }; }
  };

  const db = database();
  const client = redis();
  const [postgres, cache, relay] = await Promise.all([
    db ? timed(() => db.query('SELECT 1')) : Promise.resolve({ ok: false, ms: 0 }),
    client ? timed(() => client.ping()) : Promise.resolve({ ok: false, ms: 0 }),
    timed(async () => { const response = await fetch('https://api.relay.link/chains', { signal: AbortSignal.timeout(4_000) }); if (!response.ok) throw new Error(String(response.status)); }),
  ]);
  const status = postgres.ok ? (cache.ok && relay.ok ? 'ok' : 'degraded') : 'down';
  return Response.json({ status, checks: { postgres, redis: cache, relay }, time: new Date().toISOString() }, {
    status: postgres.ok ? 200 : 503,
    headers: { 'Cache-Control': 'no-store' },
  });
};
