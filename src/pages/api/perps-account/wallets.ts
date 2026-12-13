import type { APIRoute } from 'astro';
import { clientIp } from '../../../server/client-ip';
import { visitorRegion } from '../../../server/geo';
import { isSanctioned } from '../../../server/sanctions';
import { privyIdentity } from '../../../server/privy-auth';
import { PrivyUnavailable, privyUser } from '../../../server/privy-api';
import { cleanAddress, listWallets, registerWallet, removeWallet, renameWallet, selectWallet, type WalletResult } from '../../../server/account-wallets';
import { hlInfo } from '../../../server/markets-positions';
import { pingDexes } from '../../../server/markets-ping';
import { turnOffServerKey } from '../../../server/server-key';
import { hlNetwork } from '../../../lib/markets/network';
import { forgetAccounts } from '../../../server/account-map';
import {
  deviceLabel, isPerpsRequest, perpsJson, perpsNotFound, perpsAccountRateLimit, perpsRateLimit, perpsStore, readSmallJson, requirePerpsAccount, tooMany,
} from '../../../server/perps-accounts';

export const prerender = false;

/**
 * Phase 6a: the account's wallets (docs/phase6-wallets-design.md; rules in server/account-wallets.ts). Perps site only.
 *  GET → { wallets: [{ address, index, name, active, main }], active }
 *  POST { action: 'register', address, name?, accessToken, identityToken } → same shape. The wallet must be listed by the
 *    verified identity token of THIS account's Privy user as an embedded EVM wallet with index > 0 (else 403); 409 when
 *    the account has 5.
 *  POST { action: 'select', address, accessToken?, identityToken? } → same shape. The wallet must be registered to this
 *    account and (any but the main one) listed in the verified identity token (else 403). The session works with it from
 *    then on (sessionWallet()).
 *  PATCH { address, name } → same shape.
 *  DELETE { address, confirm, backedUp } → same shape: removes a Space (account-wallets.ts removeWallet).
 * Errors: JSON { error } (401 no session or bad tokens, 503 Privy unavailable).
 */
const READ = { globalCapacity: 600, globalPerSecond: 20, clientCapacity: 60, clientPerSecond: 1 };
const WRITE = { globalCapacity: 120, globalPerSecond: 2, clientCapacity: 12, clientPerSecond: 0.2 };

const answer = (result: WalletResult) => (result.ok
  ? perpsJson({ wallets: result.wallets, active: result.active })
  : perpsJson({ error: result.error }, result.status));
const context = (request: Request) => ({ device: deviceLabel(request.headers.get('user-agent')), country: visitorRegion(request).country || null });
const failed = (where: string, error: unknown) => {
  console.error(`[perps-account/wallets] ${where}`, error instanceof Error ? error.message.slice(0, 160) : 'unknown');
  return perpsJson({ error: 'Couldn’t update your wallets. Try again.' }, 500);
};

export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const wait = perpsRateLimit('wallets-read', clientIp(request, clientAddress), READ);
  if (wait) return tooMany(wait);
  try {
    const found = await requirePerpsAccount(request, url);
    if ('response' in found) return found.response;
    const accountWait = perpsAccountRateLimit('wallets-read', found.account.address, READ);
    if (accountWait) return tooMany(accountWait);
    return answer(await listWallets(perpsStore(), found.account, found.session));
  } catch (error) {
    return failed('list', error);
  }
};

export const POST: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const wait = perpsRateLimit('wallets-write', clientIp(request, clientAddress), WRITE);
  if (wait) return tooMany(wait);
  const body = await readSmallJson(request, 20_000);
  if (!body || (body.action !== 'register' && body.action !== 'select')) return perpsJson({ error: 'Invalid request.' }, 400);
  try {
    const found = await requirePerpsAccount(request, url);
    if ('response' in found) return found.response;
    const accountWait = perpsAccountRateLimit(`wallets-${body.action}`, found.account.address, WRITE);
    if (accountWait) return tooMany(accountWait);
    // Ownership comes only from Privy's signed tokens, checked here; the body's address is just the wallet asked for.
    let identity: Awaited<ReturnType<typeof privyIdentity>> = null;
    if (body.accessToken || body.identityToken) {
      identity = await privyIdentity(body.accessToken, body.identityToken || undefined);
      if (!identity) return perpsJson({ error: 'Sign-in couldn’t be verified. Sign in again.' }, 401);
    }
    const store = perpsStore();
    // A wallet Privy just made may not be in the identity token yet: then Privy's server API is asked (same user only).
    const lookupWallets = async (did: string) => (await privyUser(did))?.wallets;
    const result = body.action === 'register'
      ? await registerWallet(found.account, found.session, identity, body, { store, isSanctioned, context: context(request), lookupWallets })
      : await selectWallet(found.account, found.session, identity, body, { store, context: context(request), lookupWallets });
    // Phase 6b: this instance's account map sees the new wallet at once (stats, free start, fee tier, invites).
    if (body.action === 'register' && result.ok) {
      const wallet = cleanAddress(body.address);
      forgetAccounts(wallet ? [found.account.address, wallet] : [found.account.address]);
    }
    return answer(result);
  } catch (error) {
    if (error instanceof PrivyUnavailable) return perpsJson({ error: 'Sign-in is unavailable right now. Try again.' }, 503);
    return failed(String(body.action), error);
  }
};

export const PATCH: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const wait = perpsRateLimit('wallets-rename', clientIp(request, clientAddress), WRITE);
  if (wait) return tooMany(wait);
  const body = await readSmallJson(request, 2_000);
  if (!body) return perpsJson({ error: 'Invalid request.' }, 400);
  try {
    const found = await requirePerpsAccount(request, url);
    if ('response' in found) return found.response;
    const accountWait = perpsAccountRateLimit('wallets-rename', found.account.address, WRITE);
    if (accountWait) return tooMany(accountWait);
    return answer(await renameWallet(found.account, found.session, body, { store: perpsStore() }));
  } catch (error) {
    return failed('rename', error);
  }
};

/** What a wallet still has open on Hyperliquid: positions and resting orders on the main dex and the app's HIP-3 dexes. */
/** One info function per network (networkDexes caches the network's dex list per function object). */
const dexInfos = new Map<string, (body: Record<string, unknown>) => Promise<unknown>>();
async function openOnHyperliquid(wallet: string) {
  const network = hlNetwork().name;
  const infoFn = dexInfos.get(network) ?? ((body: Record<string, unknown>) => hlInfo(network, body));
  dexInfos.set(network, infoFn);
  // Only the HIP-3 dexes this network has (`io` answers HTTP 500 on testnet: removing a Space failed there).
  const { networkDexes } = await import('../../../lib/markets/engine/execute');
  const dexes = ['', ...await networkDexes(infoFn as never, pingDexes())];
  type State = { assetPositions?: Array<{ position?: { szi?: string } }> };
  const [states, orders] = await Promise.all([
    Promise.all(dexes.map((dex) => hlInfo<State>(network, { type: 'clearinghouseState', user: wallet, ...(dex ? { dex } : {}) }))),
    Promise.all(dexes.map((dex) => hlInfo<unknown[]>(network, { type: 'frontendOpenOrders', user: wallet, ...(dex ? { dex } : {}) }))),
  ]);
  const positions = states.reduce((sum, state) => sum + (state?.assetPositions ?? []).filter((p) => Number(p.position?.szi) !== 0).length, 0);
  return { positions, orders: orders.reduce((sum, list) => sum + (Array.isArray(list) ? list.length : 0), 0) };
}

export const DELETE: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const wait = perpsRateLimit('wallets-remove', clientIp(request, clientAddress), WRITE);
  if (wait) return tooMany(wait);
  const body = await readSmallJson(request, 2_000);
  if (!body) return perpsJson({ error: 'Invalid request.' }, 400);
  try {
    const found = await requirePerpsAccount(request, url);
    if ('response' in found) return found.response;
    const accountWait = perpsAccountRateLimit('wallets-remove', found.account.address, WRITE);
    if (accountWait) return tooMany(accountWait);
    const result = await removeWallet(found.account, found.session, body, {
      store: perpsStore(), openOnHyperliquid, context: context(request),
      stopAuto: async (wallet) => { await turnOffServerKey(wallet, 'space-removed'); },
    });
    if (result.ok) forgetAccounts([found.account.address, cleanAddress(body.address) ?? '']);
    return answer(result);
  } catch (error) {
    return failed('remove', error);
  }
};
