import { clientIp } from './client-ip';
import { hlInfo, type Network } from './markets-positions';
import { isPerpsRequest, perpsJson, perpsNotFound, perpsRateLimit, tooMany, type PerpsAccountRow, type PerpsSessionRow } from './perps-accounts';
import { adminStepUp, adminStore, requireAdmin, type AdminStore } from './admin';
import { privyUserIdByEmail } from './privy-api';
import { serverKeyEnabled, serverKeyStatus, turnOffServerKey } from './server-key';
import { hlNetwork } from '../lib/markets/network';
import { STEP_UP_AGAIN, type StepUpAction } from '../lib/step-up';

/**
 * Wiring for /api/admin/* (rules in server/admin.ts). Every route starts with `adminGuard`: app site, rate limit, the
 * admin's session. Anything else is a 404. Tests replace the outside pieces with setAdminApiForTests.
 */
export type AdminApi = {
  info: <T>(body: Record<string, unknown>) => Promise<T>;
  network: Network;
  /** Is Auto trading on for this wallet (and until when)? null when the feature is off. */
  autoTrading: (wallet: string) => Promise<{ active: boolean; validUntil: number | null } | null>;
  turnOffAuto: (wallet: string) => Promise<number>;
  didByEmail: (email: string) => Promise<string | null>;
  /** The request's step-up proof for `action`, signed by the admin account's wallet (server/step-up.ts). */
  stepUp: (request: Request, account: string, action: StepUpAction) => Promise<boolean>;
  now: () => number;
};

const live = (): AdminApi => {
  const network = hlNetwork().name;
  return {
    info: (body) => hlInfo(network, body),
    network,
    autoTrading: async (wallet) => {
      if (!serverKeyEnabled()) return null;
      const status = await serverKeyStatus(wallet);
      return { active: status.active, validUntil: status.active ? status.validUntil : null };
    },
    // Destroys the stored key even with the kill switch off (only cancelling its orders needs the switch).
    turnOffAuto: async (wallet) => (await turnOffServerKey(wallet, 'support')).keys,
    didByEmail: (email) => privyUserIdByEmail(email),
    stepUp: adminStepUp,
    now: Date.now,
  };
};
let override: Partial<AdminApi> | null = null;
export function setAdminApiForTests(api: Partial<AdminApi> | null) { override = api; }
export const adminApi = (): AdminApi => ({ ...live(), ...(override ?? {}) });

const POLICY = { globalCapacity: 120, globalPerSecond: 2, clientCapacity: 60, clientPerSecond: 1 };

export type AdminContext = { session: PerpsSessionRow; account: PerpsAccountRow; store: AdminStore; api: AdminApi };

/** The admin, the store and the outside pieces; or the response to send (404 to everyone else, 503 without storage). */
export async function adminGuard(request: Request, url: URL, clientAddress: string): Promise<AdminContext | { response: Response }> {
  if (!isPerpsRequest(url, request)) return { response: perpsNotFound() };
  const wait = perpsRateLimit('admin', clientIp(request, clientAddress), POLICY);
  if (wait) return { response: tooMany(wait) };
  const found = await requireAdmin(request, url);
  if ('response' in found) return found;
  const store = adminStore();
  if (!store) return { response: perpsJson({ error: 'Storage is unavailable.' }, 503) };
  return { ...found, store, api: adminApi() };
}

export const adminFailed = (where: string, error: unknown) => {
  console.error(`[admin] ${where}`, error instanceof Error ? error.message.slice(0, 160) : 'unknown');
  return perpsJson({ error: 'That didn’t work. Try again.' }, 500);
};
export const STALE = STEP_UP_AGAIN;

/** Null when the request carries the step-up for `action`; else the 401 to send. */
export async function adminStepUpRefusal(context: AdminContext, request: Request, action: StepUpAction): Promise<Response | null> {
  return (await context.api.stepUp(request, context.account.address, action)) ? null : perpsJson({ error: STALE, needsStepUp: true }, 401);
}
