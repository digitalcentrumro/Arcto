/**
 * Builder fee claim (server only). Arcto's Hyperliquid builder fees accrue on the builder account as unclaimed
 * rewards; once a day they are claimed (Hyperliquid `claimRewards`) into that account's balance, where they stay (no
 * cashback, no Perps Rewards wallet, no bridge to Base). Nothing is withdrawn or sent anywhere.
 *
 * Signer: BUILDER_PRIVATE_KEY (server only; never logged): the builder account's key, since a claim credits the signer.
 * Refuses unless PUBLIC_HL_BUILDER_ADDRESS is set and the key's address is that builder. No builder is built in: a build
 * without PUBLIC_HL_BUILDER_ADDRESS charges no builder fee and never claims.
 * BUILDER_CLAIM_ENABLED=false turns it off. Each claim (or failure) is one line in the server log (no Telegram since 4 Dec 2026). (The old weekly move's table arcto_builder_moves stays, unused.)
 */
import { tryLock } from './redis';
import { isDraining } from './shutdown';
import { hlHttpTransportOptions, hlNetwork, type HlNetwork } from '../lib/markets/network';

/** Claims under this are left for the next day. */
export const MIN_CLAIM_USD = 1;
const DAY_MS = 86_400_000;

const env = (name: string) => (process.env[name] || '').trim();
const isAddress = (value: string) => /^0x[0-9a-f]{40}$/.test(value);
const usd = (value: number) => `$${(Number(value) || 0).toFixed(2)}`;

export type ClaimConfig = { enabled: boolean; builderAddress: string; keyAddress: string | null; keyProblem: string | null };

/** Why the claim must not run, else null (pure). The builder must be set and the key must be the builder's. */
export function claimGuard(config: ClaimConfig) {
  const builder = config.builderAddress.toLowerCase();
  if (!config.enabled) return 'BUILDER_CLAIM_ENABLED is false.';
  if (!isAddress(builder)) return 'PUBLIC_HL_BUILDER_ADDRESS is not set.';
  if (!config.keyAddress) return config.keyProblem ?? 'BUILDER_PRIVATE_KEY is not set.';
  if (config.keyAddress.toLowerCase() !== builder) return `The claim key gives ${config.keyAddress.toLowerCase()}, not the builder ${builder}: set BUILDER_PRIVATE_KEY to the builder wallet's key.`;
  return null;
}

/** Whether a claim is worth doing now (pure): enough unclaimed, and not claimed in the last ~day. */
export function claimDue(unclaimedUsd: number, lastClaimMs: number | null, nowMs: number) {
  if (!(unclaimedUsd >= MIN_CLAIM_USD)) return false;
  return lastClaimMs == null || nowMs - lastClaimMs >= DAY_MS - 60 * 60_000;
}

const PRIVATE_KEY = /^(0x)?[0-9a-fA-F]{64}$/;
/** The viem account of the claim key (BUILDER_PRIVATE_KEY). Errors name the variable, never its value. */
async function builderAccount() {
  const name = 'BUILDER_PRIVATE_KEY';
  const raw = env(name);
  if (!raw) throw new Error('BUILDER_PRIVATE_KEY is not set.');
  if (!PRIVATE_KEY.test(raw)) throw new Error(`${name} is not a valid private key (64 hex characters).`);
  const { privateKeyToAccount } = await import('viem/accounts');
  try {
    return privateKeyToAccount((raw.startsWith('0x') ? raw : `0x${raw}`) as `0x${string}`);
  } catch {
    throw new Error(`${name} is not a valid private key.`);
  }
}

async function claimConfig(): Promise<ClaimConfig> {
  let keyAddress: string | null = null;
  let keyProblem: string | null = null;
  try { keyAddress = (await builderAccount()).address.toLowerCase(); } catch (error) { keyProblem = error instanceof Error ? error.message : 'BUILDER_PRIVATE_KEY is not usable.'; }
  return {
    enabled: env('BUILDER_CLAIM_ENABLED') !== 'false',
    builderAddress: env('PUBLIC_HL_BUILDER_ADDRESS').toLowerCase(),
    keyAddress, keyProblem,
  };
}

/** Ports, so tests can pass fakes. */
export type ClaimDeps = {
  config: ClaimConfig;
  unclaimedUsd(user: string): Promise<number>;
  claim(): Promise<void>;
  lastClaimMs(): Promise<number | null>;
  saveClaim(atMs: number): Promise<void>;
  notify(text: string): Promise<void>;
  now(): number;
};
export type ClaimResult = { status: 'refused' | 'skipped' | 'claimed' | 'failed'; amountUsd?: number; reason?: string };

/** One pass: claims the builder fees into the builder account when due. */
export async function runBuilderClaim(deps: ClaimDeps): Promise<ClaimResult> {
  const guard = claimGuard(deps.config);
  if (guard) return { status: 'refused', reason: guard };
  const nowMs = deps.now();
  const unclaimed = await deps.unclaimedUsd(deps.config.builderAddress);
  if (!claimDue(unclaimed, await deps.lastClaimMs(), nowMs)) return { status: 'skipped', amountUsd: unclaimed };
  try {
    await deps.claim();
  } catch (error) {
    const reason = (error instanceof Error ? error.message : 'unknown').split(/\r?\n/)[0].slice(0, 200);
    await deps.notify(`⚠️ Builder fee claim failed (${usd(unclaimed)} unclaimed): ${reason}`).catch(() => undefined);
    return { status: 'failed', amountUsd: unclaimed, reason };
  }
  await deps.saveClaim(nowMs);
  await deps.notify(`✅ Claimed ${usd(unclaimed)} of Hyperliquid builder fees into the builder account.`).catch(() => undefined);
  return { status: 'claimed', amountUsd: unclaimed };
}

const LAST_CLAIM_KEY = 'builder-claim:last';
/** The last run's outcome (Admin › Stats › Health): status, amount, reason, time. */
export const CLAIM_STATUS_KEY = 'builder-claim:status';

/**
 * Pure: the transport and signature chain for the claim on this build's network (lib/markets/network.ts). A testnet
 * build reads and claims on testnet (testnet host, testnet signing source, Arbitrum Sepolia chain id); it never signs
 * a mainnet claim.
 */
export function claimNetwork(network: HlNetwork = hlNetwork()) {
  return { transport: hlHttpTransportOptions(network), signatureChainId: network.signatureChainId };
}

/** The real ports: Hyperliquid with the builder's key, Redis for the last claim time, the server log. */
async function liveDeps(): Promise<ClaimDeps> {
  const config = await claimConfig();
  const [{ ExchangeClient, HttpTransport, InfoClient }, { cacheGet, cacheSet }] = await Promise.all([
    import('@nktkas/hyperliquid'), import('./redis'),
  ]);
  const net = claimNetwork();
  const transport = new HttpTransport(net.transport);
  const info = new InfoClient({ transport });
  return {
    config,
    async unclaimedUsd(user) { return Number((await info.referral({ user: user as `0x${string}` })).unclaimedRewards) || 0; },
    async claim() { await new ExchangeClient({ transport, wallet: await builderAccount(), signatureChainId: net.signatureChainId }).claimRewards(); },
    async lastClaimMs() { const value = await cacheGet<number>(LAST_CLAIM_KEY).catch(() => null); return typeof value === 'number' ? value : null; },
    async saveClaim(atMs) { await cacheSet(LAST_CLAIM_KEY, atMs, 7 * 86_400).catch(() => undefined); },
    async notify(text) { console.info('[builder-claim]', text); },
    now: Date.now,
  };
}

let started = false;
/** Hourly check (one process at a time); claims at most about once a day. Not in local dev. */
export function startBuilderClaimScheduler() {
  if (started || import.meta.env.DEV) return;
  started = true;
  const run = async () => {
    try {
      if (isDraining() || !(await tryLock('builder-claim', 50 * 60))) return;
      const result = await runBuilderClaim(await liveDeps());
      if (result.status === 'refused') console.info('[builder-claim] not run:', result.reason);
      const { cacheSet } = await import('./redis');
      await cacheSet(CLAIM_STATUS_KEY, { ...result, at: Date.now() }, 14 * 86_400).catch(() => undefined);
    } catch (error) {
      console.error('[builder-claim] failed', error instanceof Error ? error.message : 'unknown');
    }
  };
  setTimeout(() => { void run(); }, 180_000).unref?.();
  setInterval(() => { void run(); }, 60 * 60_000).unref?.();
}
