import { useQuery } from '@tanstack/react-query';
import { socialFetch } from '../markets/modes/social-api';

/**
 * Browser side of Social v2 "Follow a trader" and "Allow copying" (/api/social/follow, /api/social/settings) plus the
 * small pure rules the screens share (results in %, Space choices). Tested in tests/social-follow-ui.test.ts.
 */
export const FOLLOW_API = '/api/social/follow';
export const SETTINGS_API = '/api/social/settings';
/** Social v2 can hold at most this many Spaces (the server's MAX_ACCOUNT_WALLETS). */
export const MAX_SPACES = 5;
export const DEFAULT_BUDGETS = [100, 250, 500, 1000] as const;
export const DEFAULT_LOSS_LIMITS = [10, 20, 30] as const;

export type FollowStatus = 'active' | 'stopping' | 'stopped';
export type FollowRow = { id: string; leader: string; budgetUsd: number; lossLimitPct: number; status: FollowStatus; realizedUsd: number; note: string | null; createdAt: number };
export type FollowEvent = { at: number; coin: string; usd: number; ok: boolean; note: string };
export type FollowState = {
  follows: FollowRow[];
  events: FollowEvent[];
  autoKey: { available: boolean; active: boolean };
  worker: { ok: boolean };
  choices: { budgets: readonly number[]; lossLimits: readonly number[] };
};
export type CopySettings = { allowCopy: boolean; public: boolean; followers: number };

export const FOLLOW_STATUS: Record<FollowStatus, string> = { active: 'Copying', stopping: 'Closing', stopped: 'Stopped' };

/** A follow's result as % of its budget (closed trades of the copy). */
export const followPct = (f: Pick<FollowRow, 'realizedUsd' | 'budgetUsd'>) => (f.budgetUsd > 0 ? (f.realizedUsd / f.budgetUsd) * 100 : null);

/** Running first (copying, then closing), newest first. */
export function sortFollows(rows: readonly FollowRow[]): FollowRow[] {
  const rank = { active: 0, stopping: 1, stopped: 2 } as const;
  return [...rows].sort((a, b) => rank[a.status] - rank[b.status] || b.createdAt - a.createdAt);
}

/** The Space a new copy goes into: a fresh one when there's room (clean results), else the one you're in. */
export const NEW_SPACE = 'new';
export function spaceChoices(wallets: ReadonlyArray<{ address: string; name: string }>): Array<{ id: string; label: string }> {
  const list = wallets.map((w) => ({ id: w.address.toLowerCase(), label: w.name }));
  return wallets.length < MAX_SPACES ? [{ id: NEW_SPACE, label: 'New Space' }, ...list] : list;
}
export function defaultSpace(wallets: ReadonlyArray<{ address: string }>, current: string | null): string {
  if (wallets.length < MAX_SPACES) return NEW_SPACE;
  return (current ?? wallets[0]?.address ?? NEW_SPACE).toLowerCase();
}
/** "Copy frost_orca": a Space name the server accepts (≤ 20 letters, digits, spaces and . _ ' -). */
export const copySpaceName = (leader: string) => `Copy ${leader.replace(/[^\p{L}\p{N} ._'-]/gu, '')}`.slice(0, 20).trim();

export const useFollowState = (address: string | null, opts: { fast?: boolean } = {}) => useQuery({
  queryKey: ['social-follow', address], enabled: Boolean(address), refetchInterval: opts.fast ? 4_000 : 30_000,
  queryFn: () => socialFetch<FollowState>(FOLLOW_API),
});

export const useCopySettings = (enabled: boolean) => useQuery({
  queryKey: ['social-settings'], enabled, staleTime: 30_000,
  queryFn: () => socialFetch<CopySettings>(SETTINGS_API),
});
