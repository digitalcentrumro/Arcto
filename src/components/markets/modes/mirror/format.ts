import { fmtPct, fmtUsd } from '../../../../lib/markets/hub-ui';
import { dayTimeZoned } from '../../../../lib/time';
import { DEPOSIT_MIN_LINE, type AmountCheck, type VaultRow } from '../../../../lib/markets/vaults';

/** Number formats and fixed lines for Mirror (pure: tests/mirror-ui.test.ts). */

/** The one static risk line (plan §4.1 Mirror, decided wording, ≤ 12 words). */
export const MIRROR_RISK = 'Past results don’t promise future ones.';

const MINUS = '−';

/** "$1.2M", "$340K", "$950", "−$12K". */
export function compactUsd(value: number): string {
  if (!Number.isFinite(value)) return '–';
  const abs = Math.abs(value);
  const sign = value < 0 ? MINUS : '';
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(abs >= 1e10 ? 0 : 1)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(abs >= 1e7 ? 0 : 1)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(abs >= 1e4 ? 0 : 1)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

/** "12 d", "8 mo", "2.4 y". */
export function fmtAge(days: number): string {
  if (!Number.isFinite(days) || days < 0) return '–';
  if (days < 60) return `${Math.max(1, Math.floor(days))} d`;
  if (days < 365) return `${Math.floor(days / 30.4)} mo`;
  return `${(days / 365).toFixed(1)} y`;
}

/** A fraction as a whole percent: 0.54 → "54%"; under 1% → "<1%". */
export function fmtShare(fraction: number): string {
  if (!Number.isFinite(fraction)) return '–';
  if (fraction > 0 && fraction < 0.01) return '<1%';
  return `${Math.round(fraction * 100)}%`;
}

/** All-time return as a signed percent (fraction in). */
export const fmtReturn = (fraction: number) => fmtPct(fraction * 100, Math.abs(fraction) >= 10 ? 0 : 1);

/** Max drop as "−18%". */
export const fmtDrop = (fraction: number) => (Number.isFinite(fraction) ? (fraction > 0 ? `${MINUS}${fmtShare(fraction)}` : '0%') : '–');

/** Followers: "42", "100+" when Hyperliquid's list is full. */
export const fmtFollowers = (row: Pick<VaultRow, 'followers' | 'followersCapped'>) => (row.followersCapped ? `${row.followers}+` : String(row.followers));

/** Leader's cut: "10% of profit" or "None". */
export const fmtProfitShare = (fraction: number) => (fraction > 0 ? `${fmtShare(fraction)} of profit` : 'None');

export const fmtLockup = (days: number) => `${days} day${days === 1 ? '' : 's'}`;

/** A lock's end in the reader's own time zone, with its name: "Sun 6 Dec, 14:05 EET" (lib/time.ts). */
export const fmtWhen = (ms: number) => (Number.isFinite(ms) ? dayTimeZoned(ms) : '–');

/** One short line for an amount the button can't take. */
export function amountHint(check: AmountCheck, isDeposit: boolean): string | null {
  if (check.ok) return null;
  switch (check.reason) {
    case 'below-min': return DEPOSIT_MIN_LINE;
    case 'too-much': return isDeposit ? null : 'More than you hold here';
    case 'over-cap': return `Up to ${fmtUsd(1_000_000)} at a time`;
    case 'unknown-balance': return 'Balance unavailable';
    default: return null;
  }
}
