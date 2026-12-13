import { privyUser, PrivyUnavailable } from './privy-api';

/**
 * A user's verified sign-in email, read from Privy when it is needed and never written down by us
 * (docs/ASSISTANT-PLAN.md, Phase 0). Arcto keeps no email column: the sign-in email lives at Privy, which verified it
 * (one-time code, or Google OAuth). Two callers need it:
 *  - the operator check (Phase 3): the signed-in user's verified email equals ADMIN_EMAIL;
 *  - a support ticket (Phase 1): its contact address is copied onto the ticket when the user opens it.
 *
 * Answers are kept in memory for a few minutes so a page of operator requests doesn't ask Privy each time. A user who
 * changes their email at Privy is seen within that window.
 */
const TTL_MS = 5 * 60_000;
const MAX_ENTRIES = 500;
const cache = new Map<string, { emails: string[]; at: number }>();

type Lookup = (did: string) => Promise<string[] | undefined>;
let lookup: Lookup = async (did) => (await privyUser(did))?.emails;

/** Tests: replace the Privy lookup (and clear the cache). */
export function setPrivyEmailLookupForTests(next: Lookup | null) {
  lookup = next ?? (async (did) => (await privyUser(did))?.emails);
  cache.clear();
}

/** "  Owner@Example.COM " → "owner@example.com"; '' for anything that isn't one address. */
export function normalizeEmail(value: string | null | undefined): string {
  const email = (value ?? '').trim().toLowerCase();
  return /^[^\s@,;]{1,64}@[^\s@,;]{1,190}\.[a-z]{2,24}$/.test(email) ? email : '';
}

/**
 * Every verified email of a Privy user (email login first, then Google). [] when Privy isn't configured (local dev) or
 * the user has none. Throws PrivyUnavailable when Privy is configured and didn't answer: callers fail closed.
 */
export async function verifiedEmails(did: string, now = Date.now()): Promise<string[]> {
  const hit = cache.get(did);
  if (hit && now - hit.at < TTL_MS) return hit.emails;
  const emails = (await lookup(did)) ?? [];
  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
  cache.set(did, { emails, at: now });
  return emails;
}

/** The address to write to (a ticket's contact email): the first verified one, or null. */
export async function primaryVerifiedEmail(did: string): Promise<string | null> {
  return (await verifiedEmails(did))[0] ?? null;
}

/** True when `expected` is one of the user's verified emails. False for an empty or malformed `expected`. */
export async function hasVerifiedEmail(did: string, expected: string | null | undefined): Promise<boolean> {
  const want = normalizeEmail(expected);
  if (!want) return false;
  return (await verifiedEmails(did)).includes(want);
}

/** Forget a user's cached emails (after they change it, or sign out everywhere). */
export const forgetVerifiedEmails = (did: string) => { cache.delete(did); };

export { PrivyUnavailable };
