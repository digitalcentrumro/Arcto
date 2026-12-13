import { privyAppId, linkedFromClaims, embeddedEvmAddress, PrivyUnavailable, type PrivySite, type PrivyWallet } from './privy-auth';

/**
 * Privy's server API (REST), for what a token can't tell us: the user's 2FA methods, and their embedded wallet when the
 * client sent no identity token (docs/perps-accounts-design-2026-12-05.md §1.4, §4.5). Ported from
 * Arcto/arcto-core/server/privy.ts. Needs the app secret (PRIVY_APP_SECRET_PERPS, server only, never logged).
 *
 * Fail closed: when the secret is set but Privy doesn't answer, callers get PrivyUnavailable and must refuse; they never
 * fall back to trusting the client.
 */
const env = (name: string) => (process.env[name] ?? (import.meta.env as Record<string, string | undefined> | undefined)?.[name] ?? '').trim();
const SECRET_ENV: Record<PrivySite, string> = { perps: 'PRIVY_APP_SECRET_PERPS' };

/** Privy is configured but didn't answer: refuse, never trust the client instead (one class for tokens and REST). */
export { PrivyUnavailable };

/** True when the server can ask Privy itself (app id and secret both set). */
export const privyServerConfigured = (site: PrivySite = 'perps') => Boolean(env(SECRET_ENV[site]) && privyAppId(site));

export type MfaMethodName = 'totp' | 'passkey' | 'sms';
export type PrivyUserInfo = {
  /** The embedded Ethereum wallet (lower-case), or null when Privy hasn't made it yet. */
  embeddedWallet: string | null;
  /** Every linked wallet (as from an identity token), so an existing account's sign-in can find its stored wallet. */
  wallets?: PrivyWallet[];
  /** 2FA methods the user has enrolled. */
  mfaMethods: MfaMethodName[];
  /** Linked account types ('email', 'google_oauth', …). */
  methods: string[];
  /** Email addresses Privy verified for this user (email login first, then Google), lower-case. Never stored by us. */
  emails?: string[];
};

type Fetch = typeof fetch;
let fetcher: Fetch = (...args) => fetch(...args);
/** Tests: replace the network. */
export function setPrivyFetchForTests(next: Fetch | null) { fetcher = next ?? ((...args) => fetch(...args)); }

/** Privy's mfa_methods: objects ({type:'totp', verified_at}) or plain strings, depending on the API version. */
export function parseMfaMethods(raw: unknown): MfaMethodName[] {
  if (!Array.isArray(raw)) return [];
  const out = new Set<MfaMethodName>();
  for (const entry of raw) {
    const type = typeof entry === 'string' ? entry : entry && typeof entry === 'object' ? (entry as { type?: unknown }).type : null;
    if (type === 'totp' || type === 'passkey' || type === 'sms') out.add(type);
  }
  return [...out];
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,24}$/i;

/**
 * The email addresses on a Privy user's linked accounts: an email login (`address`) and a Google login (`email`). Privy
 * only links an email after its one-time code, and a Google account after OAuth, so each one is verified. Email login
 * first, then Google; lower-case, no duplicates, nothing that doesn't look like an address.
 */
export function verifiedEmailsFrom(raw: unknown): string[] {
  if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { return []; } }
  if (!Array.isArray(raw)) return [];
  const pick = (type: string, field: 'address' | 'email') => raw
    .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object' && (entry as { type?: unknown }).type === type)
    .map((entry) => entry[field])
    .filter((value): value is string => typeof value === 'string' && EMAIL.test(value.trim()))
    .map((value) => value.trim().toLowerCase());
  return [...new Set([...pick('email', 'address'), ...pick('google_oauth', 'email')])];
}

/**
 * The Privy user, read from Privy's server API. undefined when the secret isn't configured (local dev); throws
 * PrivyUnavailable when it is configured and Privy didn't answer (or answered something unexpected).
 */
export async function privyUser(did: string, site: PrivySite = 'perps'): Promise<PrivyUserInfo | undefined> {
  const secret = env(SECRET_ENV[site]);
  const appId = privyAppId(site);
  if (!secret || !appId) return undefined;
  if (!/^did:privy:[A-Za-z0-9_-]{1,100}$/.test(did)) throw new PrivyUnavailable();
  const response = await fetcher(`https://auth.privy.io/api/v1/users/${encodeURIComponent(did)}`, {
    headers: { authorization: `Basic ${Buffer.from(`${appId}:${secret}`).toString('base64')}`, 'privy-app-id': appId },
    signal: AbortSignal.timeout(6_000),
  }).catch(() => null);
  if (!response?.ok) throw new PrivyUnavailable();
  const user = await response.json().catch(() => null) as { id?: unknown; linked_accounts?: unknown; mfa_methods?: unknown } | null;
  if (!user || typeof user !== 'object' || (user.id !== undefined && user.id !== did)) throw new PrivyUnavailable();
  const linked = linkedFromClaims({ linked_accounts: user.linked_accounts ?? [] });
  return {
    embeddedWallet: embeddedEvmAddress(linked?.wallets), wallets: linked?.wallets ?? [], mfaMethods: parseMfaMethods(user.mfa_methods),
    methods: linked?.methods ?? [], emails: verifiedEmailsFrom(user.linked_accounts),
  };
}

/** Whether the user has 2FA on, per Privy. undefined without the secret (dev); PrivyUnavailable when Privy is down. */
export async function privyMfaOn(did: string, site: PrivySite = 'perps'): Promise<boolean | undefined> {
  const user = await privyUser(did, site);
  return user === undefined ? undefined : user.mfaMethods.some((method) => method === 'totp' || method === 'passkey');
}

/**
 * The Privy user id (did) signed in with this email (Admin search, docs/ASSISTANT-PLAN.md Phase 3). null when nobody is,
 * or the secret isn't configured; throws PrivyUnavailable when Privy didn't answer.
 */
export async function privyUserIdByEmail(email: string, site: PrivySite = 'perps'): Promise<string | null> {
  const secret = env(SECRET_ENV[site]);
  const appId = privyAppId(site);
  if (!secret || !appId) return null;
  const response = await fetcher('https://auth.privy.io/api/v1/users/email/address', {
    method: 'POST',
    headers: { authorization: `Basic ${Buffer.from(`${appId}:${secret}`).toString('base64')}`, 'privy-app-id': appId, 'content-type': 'application/json' },
    body: JSON.stringify({ address: email }),
    signal: AbortSignal.timeout(6_000),
  }).catch(() => null);
  if (response?.status === 404) return null;
  if (!response?.ok) throw new PrivyUnavailable();
  const user = await response.json().catch(() => null) as { id?: unknown } | null;
  return typeof user?.id === 'string' && /^did:privy:[A-Za-z0-9_-]{1,100}$/.test(user.id) ? user.id : null;
}

/**
 * Deletes the Privy user (account deletion, docs/ASSISTANT-PLAN.md Phase 4). After this the embedded wallets can only be
 * used with a key the user backed up. true when deleted or already gone; false when the secret isn't configured;
 * throws PrivyUnavailable when Privy refused or didn't answer.
 */
export async function privyDeleteUser(did: string, site: PrivySite = 'perps'): Promise<boolean> {
  const secret = env(SECRET_ENV[site]);
  const appId = privyAppId(site);
  if (!secret || !appId) return false;
  if (!/^did:privy:[A-Za-z0-9_-]{1,100}$/.test(did)) throw new PrivyUnavailable();
  const response = await fetcher(`https://auth.privy.io/api/v1/users/${encodeURIComponent(did)}`, {
    method: 'DELETE',
    headers: { authorization: `Basic ${Buffer.from(`${appId}:${secret}`).toString('base64')}`, 'privy-app-id': appId },
    signal: AbortSignal.timeout(8_000),
  }).catch(() => null);
  if (response && (response.ok || response.status === 404)) return true;
  throw new PrivyUnavailable();
}
