import type { APIRoute } from 'astro';
import { database } from '../../../server/db';
import { takeRateLimitToken } from '../../../server/rate-limit';
import { cached } from '../../../server/redis';
import { clientIp } from '../../../server/client-ip';
import { dailyStatsWindow } from '../../../lib/daily-stats';
import { publicUrl } from '../../../lib/site';
import { ensureBuilderFillsSchema } from '../../../server/builder-fills';

export const prerender = false;

/**
 * Public daily stats for data sites such as DefiLlama (perps only, plan §17): one UTC day of perps and Spot traded on
 * Hyperliquid with our builder code. Totals only, no addresses or wallets.
 *
 * - `hyperliquid` (with `complete`, true once that day's builder file is processed): `feesUsd` = builder fees charged
 *   (Arcto pays nothing back: no cashback, no referral earnings). Spot is told apart from 8 Dec 2026 (before that it is inside perps).
 * `GET /api/stats/daily?date=YYYY-MM-DD`. Cached 5 minutes.
 */
export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  const { retryAfterSeconds } = takeRateLimitToken('stats-daily', clientIp(request, clientAddress), { globalCapacity: 600, globalPerSecond: 10, clientCapacity: 60, clientPerSecond: 1 });
  if (retryAfterSeconds) return Response.json({ error: 'Too many requests.' }, { status: 429, headers: { 'Retry-After': String(retryAfterSeconds) } });
  const window = dailyStatsWindow(url.searchParams.get('date'), Date.now());
  if ('error' in window) return Response.json({ error: window.error }, { status: 400 });
  const db = database();
  if (!db) return Response.json({ error: 'Not configured.' }, { status: 503 });
  try {
    const stats = await cached(`stats-daily:v6:${window.date}`, 300, async () => {
      await ensureBuilderFillsSchema(db).catch(() => undefined);
      // Hyperliquid builder fees for the day (arcto_builder_fills, one row per trading wallet), split into perps and Spot.
      const [hl, hlDone] = await Promise.all([
        db.query(`SELECT COALESCE(SUM(volume_usd - spot_volume_usd),0)::float8 AS "perpsVolume", COALESCE(SUM(full_fee_usd - spot_fee_usd),0)::float8 AS "perpsFees",
            COALESCE(SUM(spot_volume_usd),0)::float8 AS "spotVolume", COALESCE(SUM(spot_fee_usd),0)::float8 AS "spotFees"
          FROM arcto_builder_fills WHERE day = $1::date`, [window.date]).catch(() => ({ rows: [] as any[] })),
        db.query('SELECT 1 FROM arcto_builder_days WHERE day = $1::date', [window.date]).catch(() => ({ rowCount: 0 })),
      ]);
      const round = (value: unknown) => Math.round((Number(value) || 0) * 1e6) / 1e6;
      const h = hl.rows[0] ?? {};
      const complete = Boolean(hlDone.rowCount);
      return {
        date: window.date,
        start: window.start.toISOString(),
        end: window.end.toISOString(),
        complete,
        hyperliquid: {
          complete,
          perps: { volumeUsd: round(h.perpsVolume), feesUsd: round(h.perpsFees) },
          spot: { volumeUsd: round(h.spotVolume), feesUsd: round(h.spotFees) },
        },
        source: publicUrl('/docs/trading/fees'),
      };
    });
    // A finished day never changes, so it can be cached longer by clients.
    return Response.json(stats, { headers: { 'Cache-Control': `public, max-age=${stats.complete ? 3600 : 60}`, 'Access-Control-Allow-Origin': '*' } });
  } catch (error) {
    console.error('Daily stats failed', error instanceof Error ? error.message : 'unknown');
    return Response.json({ error: 'Stats are not available right now.' }, { status: 502 });
  }
};
