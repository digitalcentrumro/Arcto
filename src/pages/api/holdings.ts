import type { APIRoute } from 'astro';
import { sharedRateLimit } from '../../server/redis';
import { isEvmAddress, loadHoldings, zerionConfigured } from '../../server/wallet-data';
import { dedupeWalletTokens, relayChainForZerion, walletTokenAddress, type WalletToken } from '../../lib/zerion-chains';
import { clientIp } from '../../server/client-ip';

export const prerender = false;

/** Token balances of one wallet (public on-chain data, cached 5 minutes): "Your tokens" in the Deposit sheet. */
export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  const address = (url.searchParams.get('address') || '').trim();
  if (!isEvmAddress(address)) return Response.json({ error: 'Enter a valid EVM wallet address.' }, { status: 400 });
  if (!zerionConfigured()) return Response.json({ holdings: [] });
  // Per minute, and per hour so one visitor can't use up the day's shared Zerion quota (review X6, 26 Nov).
  const ip = clientIp(request, clientAddress);
  const wait = await sharedRateLimit('holdings', ip, 40, 60) || await sharedRateLimit('holdings-hour', ip, 400, 3600);
  if (wait) return Response.json({ error: 'Too many requests. Try again shortly.' }, { status: 429, headers: { 'Retry-After': String(wait) } });
  try {
    const holdings: WalletToken[] = dedupeWalletTokens((await loadHoldings(address)).flatMap((row) => {
      const chainId = relayChainForZerion(row.chain);
      if (!chainId || row.decimals == null || !row.rawQuantity || !((row.valueUsd ?? 0) > 0)) return [];
      return [{ chainId, address: walletTokenAddress(chainId, row.address), symbol: row.symbol, name: row.name, icon: row.icon, decimals: row.decimals,
        raw: row.rawQuantity, quantity: row.quantity, priceUsd: row.priceUsd, valueUsd: row.valueUsd, change24hPercent: row.change24hPercent }];
    })).sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0));
    return Response.json({ holdings }, { headers: { 'Cache-Control': 'private, max-age=60' } });
  } catch {
    return Response.json({ holdings: [] }, { status: 200 });
  }
};
