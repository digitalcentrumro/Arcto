import type { APIRoute } from 'astro';
import { perpsJson, perpsStore, readSmallJson } from '../../../server/perps-accounts';
import { adminFailed, adminGuard, adminStepUpRefusal } from '../../../server/admin-api';
import { signOutEverywhere, spaceSnapshot, type AdminAccount } from '../../../server/admin';
import { normalizeEmail } from '../../../server/privy-email';
import { PrivyUnavailable } from '../../../server/privy-api';
import { ticketView } from '../../../server/support';

export const prerender = false;

/**
 * Admin › Users (docs/ASSISTANT-PLAN.md, Phase 3). Admin only; 404 to everyone else.
 *  GET            → { accounts } the newest 30
 *  GET ?q=        → { accounts } by address (account or Space), Privy id, ticket ref, email (asked to Privy) or username
 *  GET ?address=  → { account, spaces: [live Hyperliquid snapshot + Auto trading], events, tickets, log }
 *  POST { action, address } with a step-up proof (x-arcto-step-up, action 'admin.user'): 'sign-out-everywhere' | 'revoke-auto' |
 *       'clear-username' | 'hide-profile'. Every action is in the admin log and the user's own history where it has one.
 * Arcto is non-custodial: nothing here can move money or show keys.
 */
const ACTIONS = new Set(['sign-out-everywhere', 'revoke-auto', 'clear-username', 'hide-profile']);
const ADDRESS = /^0x[0-9a-f]{40}$/;

const accountJson = (account: AdminAccount) => ({
  address: account.address, did: account.did, username: account.username, createdAt: account.createdAt.toISOString(),
  mfaOn: account.mfaOn, profilePublic: account.profilePublic,
});

export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  const context = await adminGuard(request, url, clientAddress);
  if ('response' in context) return context.response;
  const { store, api } = context;
  try {
    const address = (url.searchParams.get('address') ?? '').toLowerCase();
    if (address) {
      if (!ADDRESS.test(address)) return perpsJson({ error: 'Not an address.' }, 400);
      const account = await store.account(address);
      if (!account) return perpsJson({ error: 'No account with that address.' }, 404);
      const wallets = await perpsStore().accountWallets(address).catch(() => []);
      const spaces = [{ wallet: address, name: wallets.find((w) => w.address === address)?.name ?? 'Main', main: true },
        ...wallets.filter((w) => w.address !== address).map((w) => ({ wallet: w.address, name: w.name, main: false }))];
      const [snapshots, events, tickets, log] = await Promise.all([
        Promise.all(spaces.map(async (space) => ({
          ...(await spaceSnapshot(space, api.info)),
          autoTrading: await api.autoTrading(space.wallet).catch(() => null),
        }))),
        perpsStore().events(address, 30).catch(() => []),
        store.accountTickets(address),
        store.auditLog(30, address),
      ]);
      const now = api.now();
      return perpsJson({
        account: accountJson(account), network: api.network, spaces: snapshots,
        events: events.map((event) => ({ kind: event.kind, detail: event.detail, source: event.source, device: event.device, country: event.country, createdAt: event.createdAt.toISOString() })),
        tickets: tickets.map((ticket) => ticketView(ticket, now)),
        log: log.map((row) => ({ ...row, at: row.at.toISOString() })),
      });
    }
    const query = (url.searchParams.get('q') ?? '').trim().slice(0, 120);
    if (!query) return perpsJson({ accounts: (await store.recentAccounts(30)).map(accountJson) });
    if (query.includes('@')) {
      const email = normalizeEmail(query);
      if (!email) return perpsJson({ accounts: [] });
      const did = await api.didByEmail(email);
      const account = did ? await store.accountByDid(did) : null;
      return perpsJson({ accounts: account ? [accountJson(account)] : [] });
    }
    return perpsJson({ accounts: (await store.findAccounts(query, 30)).map(accountJson) });
  } catch (error) {
    if (error instanceof PrivyUnavailable) return perpsJson({ error: 'Privy didn’t answer. Try again.' }, 503);
    return adminFailed('users read', error);
  }
};

export const POST: APIRoute = async ({ request, url, clientAddress }) => {
  const context = await adminGuard(request, url, clientAddress);
  if ('response' in context) return context.response;
  const body = await readSmallJson(request, 2_000);
  const address = typeof body?.address === 'string' ? body.address.toLowerCase() : '';
  if (!body || typeof body.action !== 'string' || !ACTIONS.has(body.action) || !ADDRESS.test(address)) return perpsJson({ error: 'Invalid request.' }, 400);
  try {
    const refused = await adminStepUpRefusal(context, request, 'admin.user');
    if (refused) return refused;
    const { store } = context;
    const account = await store.account(address);
    if (!account) return perpsJson({ error: 'No account with that address.' }, 404);
    let detail: Record<string, unknown> = {};
    if (body.action === 'sign-out-everywhere') {
      detail = { sessions: await signOutEverywhere(perpsStore(), address) };
    } else if (body.action === 'revoke-auto') {
      const wallets = await perpsStore().accountWallets(address).catch(() => []);
      const all = [...new Set([address, ...wallets.map((w) => w.address)])];
      let keys = 0;
      for (const wallet of all) keys += await context.api.turnOffAuto(wallet);
      detail = { keys };
      if (keys) await perpsStore().addEvent({ address, kind: 'auto_key_off', detail: { by: 'support' }, source: 'server' }).catch(() => undefined);
    } else if (body.action === 'clear-username') {
      detail = { cleared: await store.clearUsername(address), was: account.username };
    } else {
      detail = { hidden: await store.hideProfile(address) };
    }
    await store.audit({ adminDid: context.account.did, action: `user.${body.action}`, account: address, detail });
    return perpsJson({ ok: true, ...detail });
  } catch (error) {
    return adminFailed('users write', error);
  }
};
