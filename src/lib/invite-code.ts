import { BRAND } from './brand';

/**
 * Invites can be the generated code (ARCTO-1A2B3C4D5E, every referrer has one for good) or, once someone has a public
 * profile, their username (gabriel or @gabriel). Both point to the same referral account, so links shared with the
 * code keep working after a username is set, and everyone already invited stays credited.
 */
export const INVITE_CODE = new RegExp(`^${BRAND.invitePrefix}-[A-F0-9]{10}$`);

/** Same shape as a profile handle: 3–20 of a–z, 0–9 and _, with at least one letter (see server/profiles.ts). */
const HANDLE = /^[a-z0-9_]{3,20}$/;

/** The hex part of an invite code ("ARCTO-1A2B3C4D5E" → "1A2B3C4D5E"), or null. */
export function inviteHex(code: unknown): string | null {
  const value = String(code ?? '').trim().toUpperCase();
  return INVITE_CODE.test(value) ? value.slice(value.indexOf('-') + 1) : null;
}

/** A new invite code for this hex part ("ARCTO-1A2B3C4D5E"). */
export const inviteCodeFromHex = (hex: string) => `${BRAND.invitePrefix}-${hex.toUpperCase()}`;

/** The stored spelling of a code, for database lookups: ["ARCTO-1A2B3C4D5E"]. Empty if not a code. */
export function inviteCodeVariants(code: unknown): string[] {
  const hex = inviteHex(code);
  return hex ? [inviteCodeFromHex(hex)] : [];
}

/** True when two codes are the same invite (any letter case). */
export const sameInvite = (a: unknown, b: unknown) => {
  const hex = inviteHex(a);
  return hex !== null && hex === inviteHex(b);
};

/**
 * The invite in a link or typed by hand, normalised: a code in its ARCTO- form, or the username
 * lower-cased without @.
 */
export function normalizeInvite(raw: unknown): string | null {
  const value = String(raw ?? '').trim();
  if (!value) return null;
  const hex = inviteHex(value);
  if (hex) return inviteCodeFromHex(hex);
  const handle = value.replace(/^@/, '').toLowerCase();
  return HANDLE.test(handle) && /[a-z]/.test(handle) ? handle : null;
}

/** An invite code (ARCTO-), upper case. */
export const isInviteCode = (value: string) => INVITE_CODE.test(value);

/** The value to put in ?ref= for a referrer: their username when they have one, else their code (as stored). */
export function inviteParam(profile: { referralId?: unknown; handle?: unknown } | null | undefined): string | null {
  const handle = typeof profile?.handle === 'string' ? normalizeInvite(profile.handle) : null;
  if (handle && !isInviteCode(handle)) return handle;
  const id = typeof profile?.referralId === 'string' ? profile.referralId : '';
  return INVITE_CODE.test(id) ? id : null;
}
