import { coinsAgainst, wrongSideMessage, type HlOpenOrder } from './engine/ownership';
import { makeCloid, newGroupId } from './engine/tags';
import { postPositions } from './engine-client';
import { hlNetwork } from './network';
import type { ModeId } from './registry';

/**
 * Calls and Packs place their orders outside the F3 engine (older code path). This gives them the engine's rules so the
 * rest of the app treats their trades like every other mode's (phase 1 shares, docs/phase1-shares-design.md):
 *  - claim-first on the server's share table: each claim says its side ('up' | 'down'); the server refuses only a claim
 *    against the coin's open trade (or its waiting opening orders): "You're Up on BTC. Pick Up, or close it first."
 *    Another product holding the coin the same way is fine: the trade gets one more share;
 *  - every opening order carries the mode's tagged cloid (mode + group + leg, bound to the account), so the fills say
 *    whose share grew and a reconcile proves the trade is the app's.
 * Adds to a call reuse the coin's Calls group (one Calls group per coin: the open share's group, else the one remembered
 * in this browser), so the server sees one call, not a second plan.
 */
export type TaggedOpen = {
  groupId: string;
  /** cloid per leg index. */
  cloids: Array<`0x${string}`>;
  /** Frees the claims whose orders never went through (call after a failed send). Never throws. */
  release: (legs?: number[]) => Promise<void>;
};

/** One opening leg: its coin and the trade's direction ('up' = long). `marginUsd` / `leverage` (optional, display
 *  only): what the user puts in and the leverage the share acts like (after any isolated margin top-up), stored on the
 *  share with the claim so the page shows the share's own numbers, not its pro-rata part of the coin's trade. */
export type TaggedLeg = { coin: string; side: 'up' | 'down'; marginUsd?: number; leverage?: number; /** An "Over time" TWAP claim (the server checks it against the Space's loss-limit room). */ twap?: boolean };

/** A leg's own money for its claim: each number only when it is usable (positive, finite; leverage 1× or more). */
export function claimMoneyOf(leg: Pick<TaggedLeg, 'marginUsd' | 'leverage'>): { marginUsd?: number; leverage?: number } {
  const margin = typeof leg.marginUsd === 'number' && Number.isFinite(leg.marginUsd) && leg.marginUsd > 0 ? Math.round(leg.marginUsd * 100) / 100 : null;
  const leverage = typeof leg.leverage === 'number' && Number.isFinite(leg.leverage) && leg.leverage >= 1 ? leg.leverage : null;
  return { ...(margin ? { marginUsd: margin } : {}), ...(leverage ? { leverage } : {}) };
}

/** A claim refused because it goes against the coin's open trade. Its message is the one line the page shows ("You're Up
 *  on BTC. Pick Up, or close it first."). (The name is kept from the one-coin-one-mode days.) */
export class CoinInUseError extends Error { override name = 'CoinInUseError'; }

const groupKey = (mode: ModeId, address: string, coin: string) => `arcto:group:${mode}:${address.toLowerCase()}:${coin}`;

/** The group of this coin's open call in this browser (Calls adds), else a new one. */
export function callGroupFor(mode: ModeId, address: string, coin: string, adding: boolean): string {
  try {
    const saved = adding ? localStorage.getItem(groupKey(mode, address, coin)) : null;
    if (saved && /^[0-9a-f]{14}$/.test(saved)) return saved;
  } catch { /* storage off: a new group */ }
  const fresh = newGroupId();
  try { localStorage.setItem(groupKey(mode, address, coin), fresh); } catch { /* fine */ }
  return fresh;
}

/** Remembers `groupId` as this coin's Calls group in this browser (an add found the open share's group). */
export function rememberCallGroup(mode: ModeId, address: string, coin: string, groupId: string) {
  if (!/^[0-9a-f]{14}$/.test(groupId)) return;
  try { localStorage.setItem(groupKey(mode, address, coin), groupId); } catch { /* fine */ }
}

/**
 * Before any claim: the first leg that goes against its coin's open trade or waiting opening orders, as the one line to
 * show (engine/ownership.ts coinsAgainst), or null. `positions`: signed sizes per coin (the live feed's held sizes).
 */
export function againstTrade(legs: readonly TaggedLeg[], positions: ReadonlyArray<{ coin: string; size: number }>, openOrders: readonly HlOpenOrder[] = []): string | null {
  return coinsAgainst(legs, positions.filter((p) => p.size !== 0 && Number.isFinite(p.size)), openOrders)[0]?.message ?? null;
}

/**
 * Claims the legs' shares for `mode` before any order is sent (each claim with its side). Throws CoinInUseError (nothing
 * kept: whatever the server took is released) when the server refuses one: the trade on that coin points the other way.
 */
export async function claimTaggedOpen(mode: ModeId, address: string, legs: readonly TaggedLeg[], groupId: string = newGroupId()): Promise<TaggedOpen> {
  const network = hlNetwork().name;
  const cloids = legs.map((_, leg) => makeCloid({ mode, groupId, leg, address }));
  const claims = legs.map((leg, index) => ({ coin: leg.coin, cloid: cloids[index], side: leg.side, ...claimMoneyOf(leg), ...(leg.twap ? { twap: true } : {}) }));
  const answer = await postPositions<{ refused?: Array<{ coin: string; ownerMode?: ModeId | 'other'; reason?: string; side?: 'up' | 'down'; message?: string }> }>(network, { action: 'claim', claims });
  const release = async (indexes?: number[]) => {
    const list = (indexes ?? legs.map((_, leg) => leg)).map((leg) => cloids[leg]).filter(Boolean);
    if (list.length) await postPositions(network, { action: 'release', cloids: list }).catch(() => undefined);
  };
  const refused = Array.isArray(answer?.refused) ? answer.refused : [];
  if (refused.length) {
    await release();
    const first = refused[0];
    // The server's own line first ("You're Up on BTC…" or "Cancel the open orders on BTC first.").
    if (typeof first.message === 'string' && first.message.trim()) throw new CoinInUseError(first.message.trim());
    const ours = legs.find((leg) => leg.coin === first.coin)?.side ?? 'up';
    // The trade on the coin points the other way (the server may say which way; else it is the opposite of ours).
    const trade = first.side === 'up' || first.side === 'down' ? first.side : ours === 'up' ? 'down' : 'up';
    throw new CoinInUseError(wrongSideMessage(first.coin, trade));
  }
  return { groupId, cloids, release };
}
