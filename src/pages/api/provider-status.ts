import type { APIRoute } from 'astro';
import { env } from 'node:process';
import { privyAppIdForSite } from '../../lib/privy-config';
import { arctoSiteForRequest } from '../../lib/site';

export const prerender = false;

const getServerEnv = (name: string, staticValue?: string) => (env[name] || staticValue || '').trim();

export const GET: APIRoute = async ({ request, url }) => {
  // One Privy app on the app site (lib/privy-config.ts); main has none, so the wallet check doesn't apply there.
  const site = arctoSiteForRequest(url, request.headers.get('cookie')).site;
  const walletApplies = site !== 'main';
  const wallet = walletApplies && Boolean(privyAppIdForSite(site, {
    PUBLIC_PRIVY_APP_ID: getServerEnv('PUBLIC_PRIVY_APP_ID', import.meta.env.PUBLIC_PRIVY_APP_ID),
    PUBLIC_PRIVY_APP_ID_PERPS: getServerEnv('PUBLIC_PRIVY_APP_ID_PERPS', import.meta.env.PUBLIC_PRIVY_APP_ID_PERPS),
  }));
  const relay = Boolean(getServerEnv('RELAY_API_KEY', import.meta.env.RELAY_API_KEY)) || import.meta.env.DEV;
  const alchemy = Boolean(getServerEnv('ALCHEMY_API_KEY', import.meta.env.ALCHEMY_API_KEY));
  // Deposits through Relay carry no app fee (server/quote-policy.ts), so no fee recipient is needed.
  const feeSplit = true;
  const missingSetup = [
    ...(walletApplies && !wallet ? ['Privy app ID'] : []),
    ...(!relay ? ['Relay API key'] : []),
  ];

  return new Response(JSON.stringify({
    site,
    walletApplies,
    wallet,
    relay,
    feeSplit,
    alchemy,
    tradingReady: wallet && relay && feeSplit,
    missingSetup,
  }), {
    status: 200,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
};
