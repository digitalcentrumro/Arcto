import { visitorRegion } from './geo';
import { privyUser } from './privy-api';
import { hlInfo, type Network } from './markets-positions';
import { deviceLabel, mfaDevTrust, mfaOnForAction, perpsStore, type PerpsAccountRow } from './perps-accounts';
import { limitView, safetyStore, sendAlert, type AddDeps, type LimitView, type SafetyStore } from './safety';
import { hlNetwork } from '../lib/markets/network';
import { moneyOutMessages } from './withdraw-alerts';

/**
 * Wiring for /api/perps-account/safety* (rules in server/safety.ts). Tests replace the pieces that reach outside
 * (Privy, Hyperliquid, push) with setSafetyApiForTests.
 */

export type SafetyApi = {
  mfaOn: (account: PerpsAccountRow, url: URL) => Promise<boolean>;
  ledgerWithdrawn: (wallets: string[]) => Promise<boolean>;
  alert: (account: string, title: string, lines: string[]) => Promise<unknown>;
  /** Today's loss in a Space on this build's network (Hyperliquid). */
  info: <T>(body: Record<string, unknown>) => Promise<T>;
  network: Network;
  now: () => number;
};

/**
 * Any money that left these wallets in Hyperliquid's ledger, on mainnet and testnet: a withdrawal, a send (usdSend is
 * recorded as internalTransfer) or sub-account transfer to anyone but these wallets, or a vault deposit (the same rules
 * as the withdrawal alerts). Throws when a ledger can't be read.
 */
async function anyWithdrawal(wallets: string[]): Promise<boolean> {
  const own = new Set(wallets.map((wallet) => wallet.toLowerCase()));
  for (const network of ['mainnet', 'testnet'] as const) {
    for (const user of wallets) {
      const ledger = await hlInfo<Array<{ time: number; delta?: Record<string, unknown> }>>(network, { type: 'userNonFundingLedgerUpdates', user, startTime: 0 });
      if (!Array.isArray(ledger)) throw new Error('hyperliquid ledger: unexpected answer');
      if (moneyOutMessages(ledger, user, own).length) return true;
    }
  }
  return false;
}

const live = (): SafetyApi => {
  const network = hlNetwork().name;
  return {
    mfaOn: (account, url) => mfaOnForAction(account, { privyUser: (did) => privyUser(did, 'perps'), devTrust: mfaDevTrust(url) }),
    ledgerWithdrawn: anyWithdrawal,
    alert: (account, title, lines) => sendAlert(account, title, lines),
    info: (body) => hlInfo(network, body),
    network,
    now: Date.now,
  };
};

let override: Partial<SafetyApi> | null = null;
export function setSafetyApiForTests(api: Partial<SafetyApi> | null) { override = api; }
export const safetyApi = (): SafetyApi => ({ ...live(), ...(override ?? {}) });

/** The store, or null → the route answers 503 (fail closed: no add, no limit change without storage). */
export const safetyStoreOrNull = (): SafetyStore | null => safetyStore();

export const requestContext = (request: Request) => ({ device: deviceLabel(request.headers.get('user-agent')), country: visitorRegion(request).country || null });

export function addDeps(store: SafetyStore, url: URL): AddDeps {
  const api = safetyApi();
  return {
    store, events: perpsStore(), mfaOn: (account) => api.mfaOn(account, url), ledgerWithdrawn: api.ledgerWithdrawn, alert: api.alert, now: api.now,
    sanctioned: (address) => import('./sanctions').then(({ isSanctioned }) => isSanctioned(address)),
  };
}

/** Every Space of the account (main first) with its limit. */
export async function spacesWithLimits(store: SafetyStore, account: PerpsAccountRow, now: number): Promise<Array<LimitView & { name: string; main: boolean }>> {
  const wallets = await perpsStore().accountWallets(account.address);
  const main = wallets.find((row) => row.address === account.address);
  const list = [{ address: account.address, name: main?.name ?? 'Main' }, ...wallets.filter((row) => row.address !== account.address).map((row) => ({ address: row.address, name: row.name }))];
  const limits = await store.lossLimits(account.address);
  return list.map((wallet) => ({ ...limitView(wallet.address, limits.find((row) => row.wallet === wallet.address) ?? null, now), name: wallet.name, main: wallet.address === account.address }));
}
