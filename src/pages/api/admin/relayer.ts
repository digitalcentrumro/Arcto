import type { APIRoute } from 'astro';
import { HttpTransport, InfoClient } from '@nktkas/hyperliquid';
import { perpsJson } from '../../../server/perps-accounts';
import { adminFailed, adminGuard } from '../../../server/admin-api';
import { relayerAccount, ACTIVATION_FEE_USDC } from '../../../server/treat-relayer';
import { treatConfig } from '../../../lib/treat/config';
import { publicClientFor, type Available } from '../../../lib/treat/client';
import { hlHttpTransportOptions, hlNetwork } from '../../../lib/markets/network';
import { BUILDER_MIN_USDC, builderStanding } from '../../../lib/builder-minimum';

export const prerender = false;

/**
 * The automated test suite's account (owner, 8 Dec 2026: "0 manual testing"; e2e/live specs trade on it): its address
 * from TEST_ACCOUNT_ADDRESS (testnet only, set in Railway), and its USDC, so the admin can top it up from their own Space.
 */
async function testAccount(info: InfoClient): Promise<{ address: `0x${string}`; usdc: number } | null> {
  const address = String(process.env.TEST_ACCOUNT_ADDRESS || '').trim().toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(address)) return null;
  const user = address as `0x${string}`;
  const [spot, perps] = await Promise.all([info.spotClearinghouseState({ user }).catch(() => null), info.clearinghouseState({ user }).catch(() => null)]);
  const usdc = spot?.balances.find((b) => b.coin === 'USDC');
  return { address: user, usdc: (usdc ? Math.max(0, Number(usdc.total) - Number(usdc.hold)) : 0) + (Number(perps?.withdrawable) || 0) };
}

/**
 * Arcto's builder: what counts toward Hyperliquid's 100 USDC minimum (lib/builder-minimum.ts). Under it, new users' fee
 * approvals are refused and they trade with no Arcto fee. The builder this build uses (PUBLIC_HL_BUILDER_ADDRESS) on its
 * network; null when the build sets none (no builder fee).
 */
async function builder(info: InfoClient, isTestnet: boolean) {
  const configured = String(process.env.PUBLIC_HL_BUILDER_ADDRESS || import.meta.env.PUBLIC_HL_BUILDER_ADDRESS || '').trim().toLowerCase();
  const own = /^0x[0-9a-f]{40}$/.test(configured);
  if (!own) return null;
  const user = configured as `0x${string}`;
  const network: 'testnet' | 'mainnet' = isTestnet ? 'testnet' : 'mainnet';
  const [perps, spot, mode] = await Promise.all([
    info.clearinghouseState({ user }).catch(() => null),
    info.spotClearinghouseState({ user }).catch(() => null),
    info.userAbstraction({ user }).catch(() => null),
  ]);
  if (!perps) return { address: user, network, value: null, ok: null, tight: null, short: null, min: BUILDER_MIN_USDC };
  const usdc = spot?.balances.find((b) => b.coin === 'USDC');
  const standing = builderStanding({
    perpsValue: Number(perps.marginSummary.accountValue) || 0,
    spotUsdcFree: usdc ? Number(usdc.total) - Number(usdc.hold) : 0,
    unified: mode === 'unifiedAccount' || mode === 'portfolioMargin',
  });
  return { address: user, network, ...standing, min: BUILDER_MIN_USDC };
}

/**
 * GET → the gift relayer's address and what it holds: { address, network, usdc (HyperCore spot + perps, pays the 1 USDC
 * new-account fee per brand-new friend), coreHype (gas top-ups for givers), evmHype (escrow gas), fee }, plus `builder`
 * (above) and `testAccount`. Admin only. { address: null } when TREAT_RELAYER_KEY isn't set. The key never leaves the server.
 */
export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  const context = await adminGuard(request, url, clientAddress);
  if ('response' in context) return context.response;
  try {
    const account = relayerAccount();
    const network = hlNetwork();
    const info = new InfoClient({ transport: new HttpTransport(hlHttpTransportOptions(network)) });
    const builderNow = await builder(info, network.isTestnet);
    if (!account) return perpsJson({ address: null, network: network.isTestnet ? 'testnet' : 'mainnet', builder: builderNow });
    const config = treatConfig();
    const [spot, perps, evmWei] = await Promise.all([
      info.spotClearinghouseState({ user: account.address }),
      info.clearinghouseState({ user: account.address }),
      config.available ? publicClientFor(config as Available).getBalance({ address: account.address }).catch(() => null) : Promise.resolve(null),
    ]);
    const free = (coin: string) => {
      const row = spot.balances.find((b) => b.coin === coin);
      return row ? Math.max(0, Number(row.total) - Number(row.hold)) : 0;
    };
    return perpsJson({
      address: account.address, network: network.isTestnet ? 'testnet' : 'mainnet', fee: ACTIVATION_FEE_USDC,
      usdc: free('USDC') + (Number(perps.withdrawable) || 0), coreHype: free('HYPE'), evmHype: evmWei == null ? null : Number(evmWei) / 1e18,
      testAccount: network.isTestnet ? await testAccount(info) : null,
      builder: builderNow,
    });
  } catch (error) {
    return adminFailed('relayer', error);
  }
};
