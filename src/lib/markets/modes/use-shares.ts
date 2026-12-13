import { useMemo } from 'react';
import type { HlFill } from '../engine/ownership';
import type { ModePosition } from '../engine/types';
import { useLiveAccount } from '../live-account';
import type { ModeId } from '../registry';
import { againstLine, modeShares, pickShare, type AccountPositionLike, type HeldShare, type OrderLike } from './shares';

const NO_POSITIONS: AccountPositionLike[] = [];

export type ModeShares = {
  /** Every share this mode holds (one per coin + group). */
  list: HeldShare[];
  /** The mode's share on a coin (grouped modes: exactly that group). */
  of(coin: string, groupId?: string | null): HeldShare | null;
  /** "You're Up on BTC. Pick Up, or close it first." for legs against a coin's trade or waiting orders; null = fine. */
  against(legs: ReadonlyArray<{ coin: string; side: 'up' | 'down' }>): string | null;
  /** The account's positions (whole trades, one per coin). */
  positions: readonly AccountPositionLike[];
};

/**
 * A mode page's own shares from the live account feed (one websocket per tab: lib/markets/live-account.ts) and the
 * table rows the page already has (useModeEngine().positions). Display and pre-checks only: orders go through the
 * engine, which sizes every close to the share itself.
 */
export function useModeShares(address: string | null | undefined, mode: ModeId, rows: readonly ModePosition[] | undefined): ModeShares {
  const live = useLiveAccount(address);
  const positions = (live.account?.positions as AccountPositionLike[] | undefined) ?? NO_POSITIONS;
  const { fills, openOrders } = live;
  return useMemo(() => {
    const list = address ? modeShares({ rows, positions, fills: fills as unknown as HlFill[], address }, mode) : [];
    return {
      list,
      of: (coin, groupId) => pickShare(list, coin, mode, groupId),
      against: (legs) => againstLine(legs, positions, (openOrders ?? []) as unknown as OrderLike[]),
      positions,
    };
  }, [address, mode, rows, positions, fills, openOrders]);
}
