import { ExchangeClient, HttpTransport } from '@nktkas/hyperliquid';
import { hlHttpTransportOptions } from './markets/network';
import type { WalletClient } from 'viem';
import { serverKeyMessage, type ServerKeyChange } from './server-key-message';
import { stepUpHeaders, type StepUpProof } from './step-up';
import { announceAutoKeyChange } from './auto-key-event';

/**
 * Browser side of Auto trading (server/server-key.ts, /api/server-key). Shown only when PUBLIC_SERVER_KEY_ENABLED=true;
 * the server also needs ARCTO_SERVER_KEY_ENABLED=true and SERVER_KEY_SECRET.
 */
export const serverKeyShown = () => String((import.meta.env as Record<string, string | undefined>).PUBLIC_SERVER_KEY_ENABLED ?? '').trim() === 'true';

export type ServerKeyStatus =
  | { available: boolean; active: false }
  | { available: true; active: true; agentAddress: string; limits: { maxTradeUsd: number; maxDayUsd: number }; validUntil: number; daysLeft?: number; usedDayUsd: number; recent: Array<{ action: string; purpose: string | null; usd: number; ok: boolean; at: string }> };

/** The server's refusal (server/server-key.ts prepareServerKey) while mainnet is locked; the page says it before any code. */
export const AUTO_TESTNET_ONLY = 'Auto trading is testnet-only for now.';
/** Same rule as the server: a key can be turned on on testnet, or on mainnet once engine-client ENGINE_MAINNET_ALLOWED is on. */
export const autoKeyNetworkAllowed = (network: { isTestnet: boolean }, mainnetAllowed: boolean) => network.isTestnet === true || mainnetAllowed === true;

export type AutoAction = 'on' | 'off' | 'limits' | 'renew';
/**
 * What an Auto trading button asks for first (components/perps-app/AutoTrading.tsx). On a locked network, turning on or
 * renewing stops at the testnet-only line BEFORE any code or signature. Otherwise turning on or renewing needs the step-up
 * 'auto.on', raising a limit 'auto.limits'; turning off and lowering limits need nothing.
 */
export function autoFirstStep(kind: AutoAction, networkOk: boolean, limitsUp: boolean): { refuse: string } | { stepUp: 'auto.on' | 'auto.limits' | null } {
  const fresh = kind === 'on' || kind === 'renew';
  if (fresh && !networkOk) return { refuse: AUTO_TESTNET_ONLY };
  if (fresh) return { stepUp: 'auto.on' };
  return { stepUp: kind === 'limits' && limitsUp ? 'auto.limits' : null };
}
/**
 * Would a trade of `sizeUsd` (its full size: amount × leverage, as the server counts it in limitProblem) be refused by
 * the Auto key's "Most per trade"? Never when no limit is known (Auto trading off). Moments' ticket warns with it before
 * scheduling (live suite, 8 Dec 2026: a $25 moment at 2× was refused at open time under a $25 limit, with no warning).
 */
export const overTradeLimit = (sizeUsd: number, maxTradeUsd: number | null | undefined) =>
  maxTradeUsd != null && Number.isFinite(maxTradeUsd) && Number.isFinite(sizeUsd) && sizeUsd > maxTradeUsd + 0.005;
/** The Auto key shows a renew offer from this many days before it ends (server: serverKeyStatus daysLeft). */
export const RENEW_FROM_DAYS = 7;

export const TRADE_LIMITS = [25, 50, 100, 250] as const;
export const DAY_LIMITS = [100, 250, 500, 1000] as const;
export const KEY_DAYS = [30, 90, 180] as const;

async function call<T>(body: Record<string, unknown>, proof?: StepUpProof | null): Promise<T> {
  const response = await fetch('/api/server-key', { method: 'POST', headers: { 'content-type': 'application/json', ...stepUpHeaders(proof) }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Try again.'), { needsProof: Boolean(data.needsProof) });
  return data as T;
}

export async function loadServerKey(user: string): Promise<ServerKeyStatus> {
  const response = await fetch(`/api/server-key?address=${encodeURIComponent(user)}`, { cache: 'no-store' });
  if (!response.ok) return { available: false, active: false };
  return response.json();
}

/**
 * Turn on: the server makes a key, the wallet approves it on Hyperliquid (one signature), the server checks it. `proof`:
 * the step-up 'auto.on' (account.stepUp), sent with prepare and every confirm; the server uses it up once the key is on.
 */
export async function turnOnServerKey(walletClient: WalletClient, user: string, limits: { maxTradeUsd: number; maxDayUsd: number }, days: number, proof: StepUpProof) {
  const prepared = await call<{ agentAddress: `0x${string}`; agentName: string }>({ action: 'prepare', address: user, limits, days }, proof);
  // The build's network: a testnet build approves the Auto key on testnet, never on the user's mainnet account.
  const exchange = new ExchangeClient({ transport: new HttpTransport(hlHttpTransportOptions()), wallet: walletClient as never });
  await exchange.approveAgent({ agentAddress: prepared.agentAddress, agentName: prepared.agentName });
  // Hyperliquid shows a new approval within a second or two.
  for (let attempt = 0; attempt < 6; attempt++) {
    const confirmed = await call<{ active: boolean; reason?: string }>({ action: 'confirm', address: user, agentAddress: prepared.agentAddress }, proof);
    if (confirmed.active) { announceAutoKeyChange(); return true; }
    await new Promise((resolve) => setTimeout(resolve, 1200));
  }
  throw new Error('Hyperliquid hasn’t shown the approval yet. Try again in a minute.');
}

/**
 * Limits or Turn off. Uses the wallet session when it is this wallet; otherwise asks for one signature. Raising a limit
 * also needs `proof` (the step-up 'auto.limits'); lowering and turning off don't.
 */
export async function changeServerKey(walletClient: WalletClient, user: string, change: ServerKeyChange, proof?: StepUpProof | null) {
  const body = { address: user, action: change.action, ...(change.action === 'limits' ? { limits: { maxTradeUsd: change.maxTradeUsd, maxDayUsd: change.maxDayUsd } } : {}) };
  let result: unknown;
  try {
    result = await call(body, proof);
  } catch (error) {
    if (!(error as { needsProof?: boolean }).needsProof) throw error;
    const time = new Date().toISOString();
    const signature = await walletClient.signMessage({ account: user as `0x${string}`, message: serverKeyMessage(user, change, time) });
    result = await call({ ...body, time, signature }, proof);
  }
  announceAutoKeyChange();
  return result;
}
