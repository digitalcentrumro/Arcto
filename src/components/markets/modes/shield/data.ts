import { useMemo, useRef } from 'react';
import { HttpTransport } from '@nktkas/hyperliquid';
import { BRAND } from '../../../../lib/brand';
import { createDepsLoader, ENGINE_MAINNET_ALLOWED, type ModeEngine } from '../../../../lib/markets/engine-client';
import { loadFillsSince, sdkInfo } from '../../../../lib/markets/engine/execute';
import type { OrderPlan, PlanResult } from '../../../../lib/markets/engine/types';
import { listedPerps, type SpotMetaAnswer } from '../../../../lib/markets/hedge/coins';
import { readTimePaged, userFundingKey, type UserFundingEntry } from '../../../../lib/markets/hedge/funding';
import type { HedgeRunner } from '../../../../lib/markets/hedge/actions';
import { parseElsewhere } from '../../../../lib/markets/hedge/shield';
import type { SpotFill } from '../../../../lib/markets/hedge/harvest';
import { hlHttpTransportOptions, hlNetwork } from '../../../../lib/markets/network';
import { useLiveAccount } from '../../../../lib/markets/live-account';
import type { Account } from '../../../../lib/hyperliquid';
import { cached } from '../debut/live';

/**
 * Read-only Hyperliquid data for Shield and Harvest (public info API on THIS build's network), cached per visit so the
 * two pages and their rows share one request. Never calls an exchange (order) endpoint; orders go through the engine
 * (perps) and lib/markets/hedge/spot.ts (Harvest's spot leg), both behind the testnet-first guard.
 */

export const NETWORK = hlNetwork();
const info = sdkInfo(new HttpTransport(hlHttpTransportOptions(NETWORK)));

/** Bumped after every Shield/Harvest action: the account reads below skip their cached copy once. */
let version = 0;
export const bumpHedgeData = () => { version += 1; return version; };

/** Spot tokens + pairs (spotMeta, weight 20), 10 minutes. */
export const loadSpotMeta = () => cached(`hedge:${NETWORK.name}:spot-meta`, 10 * 60_000, async () => {
  const answer = await info<SpotMetaAnswer>({ type: 'spotMeta' });
  if (!answer || !Array.isArray(answer.tokens) || !Array.isArray(answer.universe)) throw new Error('spot meta unavailable');
  return answer;
});

/** Main-dex perp meta (weight 20), 10 minutes. */
export const loadPerpMeta = () => cached(`hedge:${NETWORK.name}:perp-meta`, 10 * 60_000, async () => {
  const answer = await info<unknown>({ type: 'meta' });
  listedPerps(answer); // throws on an unreadable answer
  return answer;
});

/** Every mid, perps and spot pairs ("@151"), weight 2, 5 seconds. */
export const loadMids = () => cached(`hedge:${NETWORK.name}:mids`, 5_000, async () => {
  const answer = await info<Record<string, string>>({ type: 'allMids' });
  if (!answer || typeof answer !== 'object') throw new Error('mids unavailable');
  return new Map(Object.entries(answer).map(([coin, px]) => [coin, Number(px)] as [string, number]).filter(([, px]) => px > 0));
});

export type SpotState = { balances: Array<{ coin: string; token: number; total: string; hold?: string }> };

/**
 * Shield's and Harvest's account: perps (free money, positions) and spot balances from the live account feed
 * (lib/markets/live-account.ts), never polled here. Same shape the pages had from their old reads.
 */
export function useHedgeAccount(address: `0x${string}` | null) {
  const live = useLiveAccount(address);
  // Token balances only (outcome-market entries carry no token index).
  const spot = useMemo((): { data: SpotState | null } => ({
    data: live.spotBalances ? { balances: live.spotBalances.flatMap((b) => ('token' in b && typeof b.token === 'number' ? [{ coin: b.coin, token: b.token, total: b.total, hold: b.hold }] : [])) } : null,
  }), [live.spotBalances]);
  const account = useMemo((): { data: Account | null } => ({ data: live.account }), [live.account]);
  return { live, spot, account };
}

/** The account's fills since `since` (paged, fails closed), 60 seconds per start minute. Harvest's spot legs. */
export const loadFills = (address: `0x${string}`, since: number) =>
  cached(`hedge:${NETWORK.name}:fills:${address}:${Math.floor(since / 60_000)}:${version}`, 60_000, async () => (await loadFillsSince(info, address, since)) as unknown as SpotFill[]);

/** The account's balance mode (userAbstraction, weight 2) and whether dex abstraction is on (userDexAbstraction; an
 *  unreadable answer → null, as ensureDexAbstraction treats it), 60 seconds. Harvest's one-time unified-account line. */
export const loadAccountSwitch = (address: `0x${string}`) => cached(`hedge:${NETWORK.name}:abstraction:${address}:${version}`, 60_000, async () => {
  const [mode, dex] = await Promise.all([info<unknown>({ type: 'userAbstraction', user: address }), info<unknown>({ type: 'userDexAbstraction', user: address }).catch(() => null)]);
  if (typeof mode !== 'string' || !mode) throw new Error('account mode unavailable');
  return { mode, dexAbstraction: dex === true };
});

/** Funding paid/charged to the account since `since` (userFunding, paged by 500), 60 seconds. */
export const loadUserFunding = (address: `0x${string}`, since: number) =>
  cached(`hedge:${NETWORK.name}:user-funding:${address}:${Math.floor(since / 60_000)}:${version}`, 60_000, () =>
    readTimePaged<UserFundingEntry>((startTime) => info({ type: 'userFunding', user: address, startTime }), since, { maxPages: 10, key: userFundingKey }));

export type FundingHistoryAnswer = {
  coin: string; network: string; days: Array<{ day: string; t: number; rate: number; hours: number }>; nowRate: number | null; negativeDays: number; hours: number; updatedAt: number;
};
/** 90-day daily funding of a Harvest coin from our server (GET /api/markets/funding), 10 minutes. */
export const loadFundingHistory = (coin: string) => cached(`hedge:${NETWORK.name}:funding:${coin}`, 10 * 60_000, async () => {
  const response = await fetch(`/api/markets/funding?coin=${encodeURIComponent(coin)}&network=${NETWORK.name}`);
  if (!response.ok) throw new Error(`funding ${response.status}`);
  const body = (await response.json()) as FundingHistoryAnswer;
  if (!body || !Array.isArray(body.days)) throw new Error('funding: bad answer');
  return body;
});

/* ---------- "Held elsewhere" (Shield), kept in this browser ---------- */

const elsewhereKey = (address: string) => `${BRAND.storagePrefix}shield-elsewhere:${NETWORK.name}:${address.toLowerCase()}`;
export function readElsewhere(address: string | null): Record<string, number> {
  if (!address) return {};
  try { return parseElsewhere(JSON.parse(localStorage.getItem(elsewhereKey(address)) || '{}')); } catch { return {}; }
}
export function writeElsewhere(address: string, value: Record<string, number>) {
  try { localStorage.setItem(elsewhereKey(address), JSON.stringify(parseElsewhere(value))); } catch { /* this visit only */ }
}

/* ---------- Harvest's runner: engine submit for the perp leg, deps for the spot leg ---------- */

/** The HedgeRunner for Harvest: the page's engine submit (F3, records fills) + a deps loader on the same network and
 *  account (region checked for opening calls, fail closed). */
export function useHedgeRunner(engine: Pick<ModeEngine, 'submit'>, address: `0x${string}` | null): HedgeRunner {
  const addressRef = useRef(address);
  addressRef.current = address;
  const submitRef = useRef(engine.submit);
  submitRef.current = engine.submit;
  return useMemo(() => ({
    deps: createDepsLoader({ address: () => addressRef.current, network: NETWORK }),
    submit: (plan: OrderPlan): Promise<PlanResult> => submitRef.current(plan),
    allowMainnet: ENGINE_MAINNET_ALLOWED,
  }), []);
}
