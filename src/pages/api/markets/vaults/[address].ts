import type { APIRoute } from 'astro';
import { clientIp } from '../../../../server/client-ip';
import { VaultsBusyError, vaultDetail } from '../../../../server/markets-vaults';
import { sharedRateLimit } from '../../../../server/redis';
import { isAddress } from '../../../../lib/markets/vaults';

export const prerender = false;

/**
 * GET /api/markets/vaults/<vault address> → VaultDetail (lib/markets/vaults.ts): one vault's full record for its page
 * (all-time PnL over time, max drop, age, TVL, followers, leader share, profit share, lock-up, open for deposits).
 * Read-only, public, cached 2 minutes per vault. 404 when the address is not a vault.
 */
const noStore = { 'Cache-Control': 'no-store' };

export const GET: APIRoute = async ({ params, request, clientAddress }) => {
  const wait = await sharedRateLimit('markets-vault-detail', clientIp(request, clientAddress), 30, 60).catch(() => 0);
  if (wait) return Response.json({ error: 'Too many requests. Try again shortly.' }, { status: 429, headers: { 'Retry-After': String(wait), ...noStore } });
  const address = String(params.address ?? '');
  if (!isAddress(address)) return Response.json({ error: 'Invalid vault.' }, { status: 400, headers: noStore });
  try {
    const detail = await vaultDetail(address);
    if (!detail) return Response.json({ error: 'Not a vault.' }, { status: 404, headers: noStore });
    return Response.json(detail, { headers: { 'Cache-Control': 'public, max-age=30, stale-while-revalidate=120' } });
  } catch (error) {
    if (error instanceof VaultsBusyError) return Response.json({ error: 'Busy. Try again shortly.' }, { status: 429, headers: { 'Retry-After': '10', ...noStore } });
    return Response.json({ error: 'Vault unavailable right now.' }, { status: 502, headers: noStore });
  }
};
