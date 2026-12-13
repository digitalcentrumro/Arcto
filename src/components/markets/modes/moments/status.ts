/**
 * Moments: a card's badge from the server's status (server/markets-moments.ts). `failed` covers two cases there: the open
 * was refused (nothing traded; openedAt is still set, as the worker claims the moment before it sends the order), or the
 * trade opened and every close attempt failed (closeAttempts > 0, usually openedSz set) — that trade is STILL open.
 * Pure: tests/moments-status.test.ts.
 */
export type MomentBadgeInput = { status: string; openedSz?: number | null; closeAttempts?: number | null };

/** A `failed` moment whose trade opened and couldn't be closed (still open in Positions). */
export const closeFailed = (m: MomentBadgeInput) =>
  m.status === 'failed' && ((Number(m.closeAttempts) || 0) > 0 || (m.openedSz != null && Number(m.openedSz) !== 0));

/** A `failed` moment that never opened (nothing was traded). */
export const openFailed = (m: MomentBadgeInput) => m.status === 'failed' && !closeFailed(m);

const LABELS: Record<string, string> = { scheduled: 'Scheduled', open: 'Open', done: 'Done', cancelled: 'Cancelled', missed: 'Missed', failed: 'Didn’t open' };

export function momentStatusLabel(m: MomentBadgeInput): string {
  if (closeFailed(m)) return 'Couldn’t close';
  return LABELS[m.status] ?? m.status;
}
