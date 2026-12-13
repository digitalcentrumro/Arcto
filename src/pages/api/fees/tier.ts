import type { APIRoute } from 'astro';
import { sessionWalletOwned } from '../../../server/session';
import { sharedRateLimit } from '../../../server/redis';
import { clientIp } from '../../../server/client-ip';
import { feeTierFor, hlAddress, signedOutTier } from '../../../server/fee-tier';

export const prerender = false;

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });

/**
 * GET /api/fees/tier?address=0x…: that Hyperliquid address's perps fee tier (lib/fee-rules.ts), 30-day volume, progress
 * to the next tier, fees paid this month and free volume left. For the session's own wallets (any wallet of its account):
 * the account's totals and the invite part (own invite code, inviter, invited friends; `signedIn: true`). Any other
 * address: that address alone, public data only (`signedIn: false`).
 * Without ?address: the signed-in wallet when it is EVM, else Standard rates and the plain free start (`signedIn: false`).
 * Shape: FeeTierInfo in server/fee-tier.ts.
 */
export const GET: APIRoute = async ({ request, clientAddress, url }) => {
  if (await sharedRateLimit('fee-tier', clientIp(request, clientAddress), 60, 60)) return json({ error: 'Too many requests.' }, 429);
  const raw = url.searchParams.get('address');
  if (raw && !hlAddress(raw)) return json({ error: 'Invalid address.' }, 400);
  // Phase 6a: the session's WALLET. Phase 6b: tier, volume and invites are the ACCOUNT's, answered only for the
  // caller's own wallets; any other ?address= gets that address alone and no invite part (as signed out), so nobody can
  // link wallets through it.
  const session = await sessionWalletOwned(request).catch(() => null);
  const ownWallets = session?.namespace === 'eip155' ? session.wallets : [];
  const own = session?.namespace === 'eip155' ? hlAddress(session.address) : null;
  const address = raw ? hlAddress(raw) : own;
  if (!address) return json(signedOutTier());
  const withInvites = ownWallets.includes(address);
  try {
    return json(await feeTierFor(address, { withInvites, scope: withInvites ? 'account' : 'address' }));
  } catch (error) {
    console.error('[fees/tier] failed', error instanceof Error ? error.message : 'unknown');
    return json({ ...signedOutTier(), signedIn: withInvites, address, error: 'Your tier is not available right now.' }, 200);
  }
};
