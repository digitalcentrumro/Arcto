import type { APIRoute } from 'astro';
import { database, ensureDatabaseSchema } from '../../server/db';
import { visitorRegion } from '../../server/geo';
import { takeRateLimitToken } from '../../server/rate-limit';
import { clientIp } from '../../server/client-ip';
import { isPerpsRequest } from '../../server/perps-accounts';
import { sessionWallet } from '../../server/session';

export const prerender = false;

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });

/** Whether perps may be shown to this visitor (Hyperliquid's restricted regions). */
export const GET: APIRoute = async ({ request, url }) => {
  const { perpsAllowed, country } = visitorRegion(request);
  // ?address=0x…&version=… : did this wallet confirm its location for this version (e.g. during onboarding on the other site)?
  // On the perps site the account's session address is used instead (F13 §4.3: never a client address).
  const perps = isPerpsRequest(url, request);
  // Phase 6a: per WALLET (each wallet is its own Hyperliquid account).
  const session = perps ? await sessionWallet(request).catch(() => null) : null;
  const address = perps ? session?.address ?? '' : (url.searchParams.get('address') || '').trim().toLowerCase();
  const version = (url.searchParams.get('version') || '').slice(0, 20);
  let attested = false;
  if (/^0x[a-f0-9]{40}$/.test(address) && version) {
    const db = database();
    if (db) {
      await ensureDatabaseSchema();
      // Per Hyperliquid address (wallet model v3: no accounts).
      const row = await db.query('SELECT 1 FROM arcto_perps_attestations WHERE address = $1 AND terms_version=$2 LIMIT 1', [address, version]).catch(() => ({ rowCount: 0 }));
      attested = Boolean(row.rowCount);
    }
  }
  return json({ perpsAllowed, country, attested });
};

/**
 * Records the signed-in perps account's "I'm not a restricted person and won't use a VPN" confirmation before perps
 * trading. Perps app only (plan §17; F13 §4.3): 404 on any other host, 401 without the account session; the address is
 * always the session's (a body address is ignored).
 */
export const POST: APIRoute = async ({ request, clientAddress, url }) => {
  if (!isPerpsRequest(url, request)) return json({ error: 'Not found.' }, 404);
  const { retryAfterSeconds } = takeRateLimitToken('perps-attest', clientIp(request, clientAddress), { globalCapacity: 60, globalPerSecond: 2, clientCapacity: 5, clientPerSecond: 0.1 });
  if (retryAfterSeconds) return json({ error: 'Please wait a moment.' }, 429);
  const geo = visitorRegion(request);
  if (!geo.perpsAllowed) return json({ error: 'Perps aren’t available in your region.' }, 403);
  let body: { version?: unknown };
  try { body = await request.json(); } catch { return json({ error: 'Invalid request.' }, 400); }
  const session = await sessionWallet(request).catch(() => null);
  if (!session) return json({ error: 'Sign in first.' }, 401);
  const address = session.address;
  if (!/^0x[a-f0-9]{40}$/.test(address)) return json({ error: 'Invalid wallet address.' }, 400);
  const version = typeof body.version === 'string' ? body.version.slice(0, 20) : '';
  const db = database();
  if (db) {
    await ensureDatabaseSchema();
    // Per Hyperliquid address (wallet model v3: no accounts).
    await db.query(`INSERT INTO arcto_perps_attestations (address, country, region, terms_version) VALUES ($1,$2,$3,$4)
      ON CONFLICT (address) DO UPDATE SET country=EXCLUDED.country, region=EXCLUDED.region, terms_version=EXCLUDED.terms_version, attested_at=now()`,
      [address, geo.country, geo.region, version]);
  }
  return json({ saved: true });
};
