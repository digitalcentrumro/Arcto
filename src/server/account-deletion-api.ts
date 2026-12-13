import { configuredOrigins } from '../lib/site';
import { hlNetwork } from '../lib/markets/network';
import { adminStore, signOutEverywhere, spaceSnapshot } from './admin';
import { database } from './db';
import { hlInfo } from './markets-positions';
import { sendUserEmail } from './notify';
import { PERPS_MODEL, PERPS_NAMESPACE, perpsStore } from './perps-accounts';
import { privyDeleteUser } from './privy-api';
import { primaryVerifiedEmail } from './privy-email';
import { turnOffServerKey } from './server-key';
import { openTicket, supportReply, userReply } from './support';
import { supportDeps } from './support-api';
import { deletionStore, openGiftsOf, type DeletionDeps } from './account-deletion';

/**
 * Wiring for account deletion (rules in server/account-deletion.ts): Hyperliquid, Privy, the ticket, email and the
 * database. Tests replace any piece with setDeletionDepsForTests.
 */
async function spacesOf(account: string) {
  const wallets = await perpsStore().accountWallets(account).catch(() => []);
  return [
    { wallet: account, name: wallets.find((w) => w.address === account)?.name ?? 'Main', main: true },
    ...wallets.filter((w) => w.address !== account).map((w) => ({ wallet: w.address, name: w.name, main: false })),
  ];
}

function live(): Omit<DeletionDeps, 'store'> {
  const network = hlNetwork().name;
  const support = () => { const deps = supportDeps(); if (!deps) throw new Error('Support storage unavailable'); return deps; };
  return {
    now: Date.now,
    spaces: spacesOf,
    snapshot: (space) => spaceSnapshot(space, (body) => hlInfo(network, body)),
    openGifts: openGiftsOf,
    ticket: {
      open: async (account, subject, message) => {
        const result = await openTicket(account, { category: 'deletion', subject, body: message, diagnostics: { page: '/account' } }, support());
        return result.ok ? result.ticket.id : null;
      },
      tell: async (ticketId, message, close) => { await supportReply(ticketId, message, close ? 'resolved' : 'waiting_on_you', support()); },
      userNote: async (account, ticketId, message) => { await userReply(account, ticketId, message, support()); },
    },
    remove: {
      emailOf: (did) => primaryVerifiedEmail(did),
      signOut: async (account) => { await signOutEverywhere(perpsStore(), account); },
      // The stored keys are destroyed whatever the kill switch says (every network); only cancelling orders needs it on.
      autoOff: async (wallets) => { for (const wallet of wallets) await turnOffServerKey(wallet, 'account-deleted', { allNetworks: true }); },
      privyUser: async (did) => { if (!(await privyDeleteUser(did))) throw new Error('Privy is not configured: the Privy user can’t be deleted.'); },
      account: async (account) => {
        const db = database();
        if (!db) throw new Error('Database is not configured.');
        await db.query(`DELETE FROM arcto_accounts WHERE address=$1 AND namespace=$2 AND model=$3`, [account, PERPS_NAMESPACE, PERPS_MODEL]);
      },
      farewell: async (email) => {
        await sendUserEmail(email, 'Your Arcto account was deleted', [
          'Your Arcto account has been deleted, as you asked. You’re signed out everywhere and Arcto no longer keeps your account.',
          'Money is never moved by deleting: anything left at your wallet addresses on Hyperliquid can only be used with the key you backed up.',
        ], { href: configuredOrigins().main, label: 'Arcto' });
      },
    },
    audit: async (entry) => {
      await adminStore()?.audit({ adminDid: entry.by, action: entry.action, account: entry.account, detail: entry.detail });
    },
  };
}

let override: Partial<DeletionDeps> | null = null;
export function setDeletionDepsForTests(deps: Partial<DeletionDeps> | null) { override = deps; }

/** The deletion rules' dependencies, or null without a store (routes answer 503; the job skips). */
export function deletionDeps(): DeletionDeps | null {
  const store = override?.store ?? deletionStore();
  if (!store) return null;
  return { ...live(), ...(override ?? {}), store };
}

/** The daily pass (server/retention.ts runs it under its daily lock, before the clean-up). */
export async function runDeletionsDaily() {
  const deps = deletionDeps();
  if (!deps) return null;
  return import('./account-deletion').then(({ runDueDeletions }) => runDueDeletions(deps));
}
