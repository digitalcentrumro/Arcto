import type { APIRoute } from 'astro';
import { database, ensureDatabaseSchema } from '../../../server/db';
import { takeRateLimitToken } from '../../../server/rate-limit';
import { sessionAccount } from '../../../server/session';
import { clientIp } from '../../../server/client-ip';

export const prerender = false;

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/** Records the signed-in wallet's analytics choice, so consent can be shown later (GDPR Art. 7(1)). */
export const POST: APIRoute = async ({ request, clientAddress }) => {
  const { retryAfterSeconds } = takeRateLimitToken('account-consent', clientIp(request, clientAddress), { globalCapacity: 60, globalPerSecond: 2, clientCapacity: 10, clientPerSecond: 0.2 });
  if (retryAfterSeconds) return json({ error: 'Please wait a moment.' }, 429);
  const db = database();
  if (!db) return json({ saved: false }, 503);
  await ensureDatabaseSchema();
  const user = await sessionAccount(request);
  // Signed out: the choice lives in the browser only. 200 (not 401) so browsers don't log an error.
  if (!user) return json({ saved: false, reason: 'signed-out' }, 200);
  let body: { analytics?: unknown; version?: unknown };
  try { body = await request.json(); } catch { return json({ error: 'Invalid request.' }, 400); }
  if (typeof body.analytics !== 'boolean') return json({ error: 'Invalid request.' }, 400);
  const version = typeof body.version === 'string' ? body.version.slice(0, 20) : '';
  await db.query(`INSERT INTO arcto_consents (account_address, account_namespace, analytics, policy_version, updated_at) VALUES ($1,$2,$3,$4,now())
    ON CONFLICT (account_address, account_namespace) DO UPDATE SET analytics=EXCLUDED.analytics, policy_version=EXCLUDED.policy_version, updated_at=now()`,
    [user.address, user.namespace, body.analytics, version]);
  return json({ saved: true });
};
