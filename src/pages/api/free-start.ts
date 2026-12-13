import type { APIRoute } from 'astro';
import { freeStart } from '../../server/free-start';
import { takeRateLimitToken } from '../../server/rate-limit';
import { clientIp } from '../../server/client-ip';
import { sessionWalletOwned } from '../../server/session';
import { hlAddress } from '../../server/fee-tier';

export const prerender = false;

const EVM = /^0x[a-fA-F0-9]{40}$/;
const SOLANA = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * What's left of the free perps start (lib/fee-rules.ts: first $10,000, $25,000 if invited) for one Hyperliquid address:
 * { on, invited, perpsLimitUsd, perpsUsedUsd, perpsLeftUsd }. The address is ?address= (or ?perps=, the
 * older name); without either, the signed-in wallet when it is EVM. `wallet` is accepted for old callers and ignored
 * (swaps have no free start). Account totals (phase 6b) only for the session's own wallets; any other address is
 * answered for that address alone (public data only).
 */
export const GET: APIRoute = async ({ request, clientAddress }) => {
  const { retryAfterSeconds } = takeRateLimitToken('free-start', clientIp(request, clientAddress), { globalCapacity: 600, globalPerSecond: 30, clientCapacity: 30, clientPerSecond: 1 });
  if (retryAfterSeconds) return Response.json({ message: 'Too many requests.' }, { status: 429, headers: { 'retry-after': String(retryAfterSeconds) } });
  const url = new URL(request.url);
  const wallet = url.searchParams.get('wallet') || '';
  const perps = url.searchParams.get('address') || url.searchParams.get('perps') || '';
  if ((wallet && !EVM.test(wallet) && !SOLANA.test(wallet)) || (perps && !EVM.test(perps))) return Response.json({ message: 'Invalid address.' }, { status: 400 });
  // Phase 6a: the session's WALLET. Phase 6b: its free start is the ACCOUNT's (all wallets), answered only for the
  // caller's own wallets; any other ?address= gets that address alone (as signed out), so wallets can't be linked.
  const session = await sessionWalletOwned(request).catch(() => null);
  const own = session?.namespace === 'eip155' ? session : null;
  const address = perps ? hlAddress(perps) : own ? hlAddress(own.address) : null;
  const scope = address && own?.wallets.includes(address) ? 'account' : 'address';
  return Response.json(await freeStart(address, { scope }), { headers: { 'cache-control': 'no-store' } });
};
