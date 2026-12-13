import { createHash, randomBytes } from 'node:crypto';
import { database, ensureDatabaseSchema } from './db';
import { takeClientRateLimitToken, takeGlobalRateLimitToken, takeRateLimitToken } from './rate-limit';
import { arctoSiteForRequest, isLocalHostname } from '../lib/site';
import { BRAND } from '../lib/brand';
import { isProductionEnv } from '../lib/markets/registry';
import { checkUsername, nextUsernameChangeAt, suggestUsername } from '../lib/usernames';
import { embeddedEvmAddress, isEmbeddedEvmOf, type PrivyIdentity } from './privy-auth';
import type { PrivyUserInfo } from './privy-api';
import { ACCOUNT_WALLETS_TABLE_SQL } from './account-wallets-table';

/**
 * F13 perps accounts: the store (docs/perps-accounts-design-2026-12-05.md §4.1–§4.5, §4.12).
 *
 * One account per Privy user of the perps app; its address is the Privy embedded EVM wallet, read only from verified
 * Privy data (never from the client). Reuses arcto_accounts (rows with model 'perps-v1' only) and arcto_wallet_sessions
 * (rows with site 'perps' only); adds arcto_username_history and arcto_account_events. Schema changes are additive and
 * idempotent (ensurePerpsAccountSchema), here and not in db.ts.
 *
 * Every rule lives in plain functions over a PerpsStore, so tests run them on an in-memory store; pgPerpsStore is the
 * Postgres one. Nothing in this file runs SQL unless a perps request has already passed the checks that lead to it (a
 * perps session cookie, or a verified Privy token).
 */
export const PERPS_MODEL = 'perps-v1';
export const PERPS_SITE = 'perps';
export const PERPS_NAMESPACE = 'eip155';
/** The session cookie on http (local dev). On https it is the "__Host-" form (PERPS_SESSION_COOKIE_SECURE). */
export const PERPS_SESSION_COOKIE = `${BRAND.cookiePrefix}perps_session`;
/** "__Host-": the browser only accepts it Secure, Path=/ and without Domain, so no other subdomain can plant one. */
export const PERPS_SESSION_COOKIE_SECURE = `__Host-${PERPS_SESSION_COOKIE}`;
export const PERPS_SESSION_DAYS = 7;
export const PERPS_SESSION_SECONDS = PERPS_SESSION_DAYS * 86_400;
/** A session is renewed (sliding 7 days) for at most 30 days after it was made; then Privy sign-in is exchanged again. */
export const PERPS_SESSION_MAX_DAYS = 30;
const DAY_MS = 86_400_000;
const REVOKED_SIDS_KEPT = 100;
const SEEN_SIDS_KEPT = 50;
export const EVENTS_SHOWN = 50;

/* ---------- Site ---------- */

/**
 * True when the request is for the perps site: the perps host (perps.arcto.markets, or the configured perps origin),
 * or a local host with ?site=perps or the local site cookie (lib/site.ts, S1's three-site routing).
 */
export function isPerpsRequest(url: URL, request: Request): boolean {
  return arctoSiteForRequest(url, request.headers.get('cookie')).site === 'app';
}

/* ---------- Types ---------- */

export type PerpsSecurity = {
  /** Privy session ids refused at sign-in (sessions signed out from the Security page). */
  revokedSids?: string[];
  /** The device that pressed "sign out other devices" keeps working past the epoch. */
  epochExemptSid?: string | null;
  /** Privy session ids that signed in lately (newest last), all revoked by "sign out other devices / everywhere". */
  seenSids?: string[];
  mfaMethods?: Array<'totp' | 'passkey'>;
  signInMethods?: Array<'email' | 'google'>;
};

export type PerpsAccountRow = {
  address: string;
  did: string;
  username: string | null;
  usernameChangedAt: Date | null;
  mfaOn: boolean;
  mfaCheckedAt: Date | null;
  sessionEpoch: Date | null;
  security: PerpsSecurity;
  createdAt: Date;
};

export type PerpsSessionRow = {
  tokenHash: string;
  address: string;
  did: string;
  sid: string | null;
  device: string | null;
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date;
  /**
   * Phase 6a: the wallet this session works with (arcto_wallet_sessions.active_wallet). null = the account's main wallet
   * (its address). Read with `activeWalletOk`: false when the stored wallet is no longer registered to the account, and
   * then no wallet counts (sessionWallet() fails closed).
   */
  activeWallet?: string | null;
  activeWalletOk?: boolean;
};

/** Phase 6a: one wallet of an account (arcto_account_wallets). Index 0 = the main wallet (the account's address). */
export type AccountWalletRow = { account: string; address: string; index: number; name: string; createdAt: Date };
/** At most this many wallets per account, the main one included (docs/phase6-wallets-design.md). */
export const MAX_ACCOUNT_WALLETS = 5;

export type PerpsEventKind =
  | 'signin_new_device' | 'mfa_on' | 'mfa_off' | 'username_set' | 'username_changed' | 'sessions_revoked'
  | 'withdraw_started' | 'export_opened' | 'auto_key_on' | 'auto_key_off' | 'wallet_mismatch' | 'wallet_created' | 'wallet_selected' | 'wallet_removed'
  | 'code_prefs_changed';
export type PerpsEvent = {
  address: string; kind: PerpsEventKind; detail?: Record<string, unknown> | null; source: 'server' | 'client';
  device?: string | null; country?: string | null; createdAt?: Date;
};

export class UsernameTaken extends Error { constructor() { super('username taken'); this.name = 'UsernameTaken'; } }

/** Everything the rules need from storage. */
export interface PerpsStore {
  accountByDid(did: string): Promise<PerpsAccountRow | null>;
  /** Any arcto_accounts row on this EVM address, whatever its model (old rows included). */
  addressOwner(address: string): Promise<{ did: string | null; model: string } | null>;
  /** Inserts a perps account; null when the address or the DID is already taken. */
  createAccount(address: string, did: string): Promise<PerpsAccountRow | null>;
  /** True when someone other than `address` has the name, or held it within the release window. */
  usernameUnavailable(username: string, address: string, now: Date): Promise<boolean>;
  /**
   * Sets the name. `countsAsChange` = a change (not the first pick): sets username_changed_at and records the released
   * name. False when the cooldown no longer allows it (a concurrent change won); throws UsernameTaken on a unique clash.
   */
  setUsername(address: string, username: string, previous: string | null, countsAsChange: boolean, now: Date): Promise<boolean>;
  setMfa(address: string, on: boolean, methods: Array<'totp' | 'passkey'>, now: Date): Promise<void>;
  setSecurity(address: string, patch: Partial<PerpsSecurity>): Promise<void>;
  /**
   * One atomic change: appends `revokeSids` to security.revokedSids (deduplicated, newest 100 kept) and, with
   * `moveEpoch`, sets session_epoch to the database's now() and epochExemptSid to `exemptSid`.
   */
  applyRevocation(address: string, change: { revokeSids: string[]; moveEpoch: boolean; exemptSid: string | null }): Promise<void>;
  /** Appends a Privy session id to security.seenSids (deduplicated, newest 50 kept), atomically. */
  noteSeenSid(address: string, sid: string): Promise<void>;
  addEvent(event: PerpsEvent): Promise<void>;
  events(address: string, limit: number): Promise<Required<Omit<PerpsEvent, 'address'>>[]>;
  createSession(session: Omit<PerpsSessionRow, 'createdAt' | 'lastUsedAt'>): Promise<void>;
  /**
   * A live perps session: unexpired, at most 30 days old, its account still exists with the same address, it was made
   * at or after the account's session epoch (unless its Privy sid is the exempt one), and its sid isn't revoked.
   */
  sessionByHash(tokenHash: string, now: Date): Promise<PerpsSessionRow | null>;
  renewSession(tokenHash: string, expiresAt: Date, now: Date): Promise<void>;
  sessions(address: string, now: Date): Promise<PerpsSessionRow[]>;
  /** Deletes sessions of `address`: one (by hash), all but one, or all. Returns the Privy sids of the deleted rows. */
  deleteSessions(address: string, filter: { only?: string; except?: string }): Promise<string[]>;
  deleteSessionByHash(tokenHash: string): Promise<void>;
  sidSeen(address: string, sid: string): Promise<boolean>;
  /* Phase 6a: several wallets per account. */
  /** The account's registered wallets, index order (the main row only once created). */
  accountWallets(account: string): Promise<AccountWalletRow[]>;
  /**
   * Registers a wallet, atomically: 'full' when the account already has MAX_ACCOUNT_WALLETS, 'taken' when the address is
   * registered (to this or any other account).
   */
  addAccountWallet(row: Omit<AccountWalletRow, 'createdAt'>): Promise<'ok' | 'full' | 'taken'>;
  /** Renames one of the account's wallets; false when it isn't registered to the account. */
  renameAccountWallet(account: string, wallet: string, name: string): Promise<boolean>;
  /**
   * Removes one of the account's wallets (never the main one) and points every session that worked with it back to the
   * main wallet. false when it isn't registered to the account.
   */
  removeAccountWallet(account: string, wallet: string): Promise<boolean>;
  /** The session's wallet: null = the main wallet. Only for a session of `account`. */
  setSessionWallet(tokenHash: string, account: string, wallet: string | null): Promise<void>;
}

/* ---------- Tokens, cookies, devices ---------- */

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
export const newSessionToken = () => randomBytes(32).toString('base64url');
export const validSessionToken = (token: string) => /^[A-Za-z0-9_-]{30,100}$/.test(token);
/** The short id the Security page shows for a session (never the token or its full hash). */
export const sessionPublicId = (tokenHash: string) => tokenHash.slice(0, 16);

/** The cookie name for this URL: "__Host-arcto_perps_session" on https, "arcto_perps_session" on http (local dev). */
export const perpsCookieName = (url: URL) => (url.protocol === 'https:' ? PERPS_SESSION_COOKIE_SECURE : PERPS_SESSION_COOKIE);

/**
 * The last copy of the perps cookie in a Cookie header, or ''. On https only the "__Host-" name counts (a plain-named
 * cookie could have been set for the parent domain by another subdomain); on http the plain name.
 */
export function perpsSessionToken(request: Request, url?: URL): string {
  let place = url;
  if (!place) { try { place = new URL(request.url); } catch { return ''; } }
  const name = perpsCookieName(place);
  const header = request.headers.get('cookie');
  return header?.split(';').map((part) => part.trim())
    .filter((part) => part.startsWith(`${name}=`)).at(-1)?.slice(name.length + 1) || '';
}

/** Expiry when renewing: 7 days from now, but never past 30 days after the session was made. */
export const renewedExpiry = (createdAt: Date, now: Date) =>
  new Date(Math.min(now.getTime() + PERPS_SESSION_SECONDS * 1000, createdAt.getTime() + PERPS_SESSION_MAX_DAYS * DAY_MS));

/** "Chrome on Windows": a coarse device label (no version numbers, nothing identifying). */
export function deviceLabel(userAgent: string | null | undefined): string {
  const ua = userAgent ?? '';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows'
    : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'unknown device';
  return `${browser} on ${os}`;
}

/** Sign-in methods from Privy's linked account types (perps: email and Google only). */
export function signInMethodsFrom(types: readonly string[] | null | undefined): Array<'email' | 'google'> {
  const out: Array<'email' | 'google'> = [];
  if (types?.includes('email')) out.push('email');
  if (types?.includes('google_oauth') || types?.includes('google')) out.push('google');
  return out;
}

/* ---------- Usernames ---------- */

/** A suggestion for the sign-up screen that nobody has (stable per address). */
export async function suggestedUsername(store: PerpsStore, address: string, now = new Date()): Promise<string | null> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const name = suggestUsername(address, attempt);
    if (checkUsername(name).ok && !(await store.usernameUnavailable(name, address, now))) return name;
  }
  return null;
}

export type UsernameResult =
  | { ok: true; username: string; canChangeUsernameAt: string | null }
  | { ok: false; status: 400 | 409 | 429; error: string; nextAt?: string };

/** When this account may change its name next (ISO), null = now. No name yet = free. */
export function canChangeUsernameAt(account: Pick<PerpsAccountRow, 'username' | 'usernameChangedAt'>, now = Date.now()): string | null {
  if (!account.username) return null;
  return nextUsernameChangeAt(account.usernameChangedAt, now)?.toISOString() ?? null;
}

/** Availability for the live check under the field. */
export async function checkUsernameAvailable(store: PerpsStore, account: PerpsAccountRow, raw: unknown, now = new Date()) {
  const check = checkUsername(raw);
  if (!check.ok) return { available: false, username: String(raw ?? '').trim().toLowerCase().slice(0, 40), error: check.error };
  if (account.username === check.username) return { available: true, username: check.username };
  const taken = await store.usernameUnavailable(check.username, account.address, now);
  return taken ? { available: false, username: check.username, error: 'That username is taken.' } : { available: true, username: check.username };
}

/** Picks or changes the account's username (§4.2). */
export async function changeUsername(store: PerpsStore, account: PerpsAccountRow, raw: unknown, context: { device?: string | null; country?: string | null } = {}, now = new Date()): Promise<UsernameResult> {
  const check = checkUsername(raw);
  if (!check.ok) return { ok: false, status: 400, error: check.error };
  const name = check.username;
  if (account.username === name) return { ok: true, username: name, canChangeUsernameAt: canChangeUsernameAt(account, now.getTime()) };
  const nextAt = account.username ? nextUsernameChangeAt(account.usernameChangedAt, now.getTime()) : null;
  if (nextAt) return { ok: false, status: 429, error: `You can change your username again on ${nextAt.toISOString().slice(0, 10)}.`, nextAt: nextAt.toISOString() };
  if (await store.usernameUnavailable(name, account.address, now)) return { ok: false, status: 409, error: 'That username is taken.' };
  const isChange = Boolean(account.username);
  let saved: boolean;
  try {
    saved = await store.setUsername(account.address, name, account.username, isChange, now);
  } catch (error) {
    if (error instanceof UsernameTaken) return { ok: false, status: 409, error: 'That username is taken.' };
    throw error;
  }
  if (!saved) return { ok: false, status: 429, error: 'Your username was just changed. Try again later.' };
  await store.addEvent({ address: account.address, kind: isChange ? 'username_changed' : 'username_set', detail: isChange ? { from: account.username, to: name } : { to: name }, source: 'server', device: context.device ?? null, country: context.country ?? null }).catch(() => undefined);
  const after = { username: name, usernameChangedAt: isChange ? now : account.usernameChangedAt };
  return { ok: true, username: name, canChangeUsernameAt: canChangeUsernameAt(after, now.getTime()) };
}

/* ---------- Sign-in exchange (§4.3) ---------- */

export type ExchangeDeps = {
  store: PerpsStore;
  /** Privy's REST user (undefined without the secret; throws PrivyUnavailable when Privy is down). */
  privyUser: (did: string) => Promise<PrivyUserInfo | undefined>;
  isSanctioned: (address: string) => Promise<boolean>;
  notifyOwner?: (subject: string, fields: Array<[string, string]>) => Promise<unknown>;
  /** The session cookie the request already carries (replaced by the new one). */
  previousTokenHash?: string | null;
  device: string | null;
  country: string | null;
  now?: Date;
};

export type ExchangeResult =
  | { ok: true; token: string; account: PerpsAccountRow; created: boolean; expiresAt: Date; suggested: string | null }
  | { ok: false; status: 401 | 403 | 409 | 503; error: string; retry?: boolean; revoked?: boolean };

/**
 * Turns a verified Privy identity into an account session. The address is the embedded wallet from the verified
 * identity token or Privy's REST user; anything the client says about addresses is never read here.
 */
export async function exchangeSession(identity: PrivyIdentity, deps: ExchangeDeps): Promise<ExchangeResult> {
  const { store } = deps;
  const now = deps.now ?? new Date();
  let wallets = identity.wallets;
  let methods = identity.methods;
  let rest: PrivyUserInfo | undefined;
  if (wallets === null) {
    // No identity token: ask Privy's server API (needs the app secret).
    rest = await deps.privyUser(identity.userId);
    if (rest === undefined) return { ok: false, status: 503, error: 'Sign-in isn’t fully set up yet. Try again later.' };
    wallets = rest.wallets ?? (rest.embeddedWallet ? [{ address: rest.embeddedWallet, namespace: 'eip155', embedded: true, walletClient: null, index: null }] : []);
    methods = rest.methods;
  }

  let account = await store.accountByDid(identity.userId);
  let created = false;
  // Phase 6 review #2: with several Privy wallets, an EXISTING account keeps its stored address whenever Privy lists it
  // as one of this DID's created (not imported) EVM wallets, whatever its wallet_index. Only a new account takes the
  // lowest index.
  const address = account && isEmbeddedEvmOf(wallets, account.address) ? account.address : embeddedEvmAddress(wallets);
  // Privy makes the wallet right after sign-up; the client retries once its wallet list shows it.
  if (!address) return { ok: false, status: 409, error: 'Your wallet is still being created. Try again.', retry: true };
  if (account && account.address !== address) {
    await store.addEvent({ address: account.address, kind: 'wallet_mismatch', detail: { seen: address }, source: 'server', device: deps.device, country: deps.country }).catch(() => undefined);
    void deps.notifyOwner?.('Perps sign-in refused: wallet mismatch', [['Account', account.address], ['Privy wallet', address]])?.catch?.(() => undefined);
    return { ok: false, status: 409, error: 'This account’s wallet doesn’t match. Contact support.' };
  }
  if (account) {
    const security = account.security ?? {};
    if (security.revokedSids?.includes(identity.sessionId)) return { ok: false, status: 401, error: 'This device was signed out. Sign in again.', revoked: true };
    const epoch = account.sessionEpoch?.getTime() ?? 0;
    if (epoch && identity.issuedAt * 1000 < epoch && security.epochExemptSid !== identity.sessionId) {
      return { ok: false, status: 401, error: 'This device was signed out. Sign in again.', revoked: true };
    }
  } else {
    const owner = await store.addressOwner(address);
    if (owner && owner.did !== identity.userId) return { ok: false, status: 409, error: 'This wallet belongs to another account.' };
    account = await store.createAccount(address, identity.userId);
    if (!account) {
      // A parallel sign-in of the same user may have just made it.
      account = await store.accountByDid(identity.userId);
      if (!account || account.address !== address) return { ok: false, status: 409, error: 'This wallet belongs to another account.' };
    } else created = true;
  }

  // Sanctions screening as for wallet sign-in: fails open when screening is down (payouts re-screen).
  if (await deps.isSanctioned(address).catch(() => false)) {
    void deps.notifyOwner?.('Perps sign-in blocked: sanctioned wallet', [['Address', address]])?.catch?.(() => undefined);
    return { ok: false, status: 403, error: `This account can’t be used with ${BRAND.name}.` };
  }

  const signIn = signInMethodsFrom(methods);
  if (signIn.length && signIn.join() !== (account.security?.signInMethods ?? []).join()) {
    await store.setSecurity(address, { signInMethods: signIn }).catch(() => undefined);
    account = { ...account, security: { ...account.security, signInMethods: signIn } };
  }
  if (rest) {
    const mfa = rest.mfaMethods.filter((m): m is 'totp' | 'passkey' => m === 'totp' || m === 'passkey');
    if ((mfa.length > 0) !== account.mfaOn) {
      await store.setMfa(address, mfa.length > 0, mfa, now).catch(() => undefined);
      account = { ...account, mfaOn: mfa.length > 0, mfaCheckedAt: now };
    }
  }

  const newDevice = !(await store.sidSeen(address, identity.sessionId).catch(() => true));
  if (deps.previousTokenHash) await store.deleteSessionByHash(deps.previousTokenHash).catch(() => undefined);
  const token = newSessionToken();
  const expiresAt = new Date(now.getTime() + PERPS_SESSION_SECONDS * 1000);
  await store.createSession({ tokenHash: hashToken(token), address, did: identity.userId, sid: identity.sessionId, device: deps.device, expiresAt });
  await store.noteSeenSid(address, identity.sessionId).catch(() => undefined);
  if (newDevice) await store.addEvent({ address, kind: 'signin_new_device', detail: null, source: 'server', device: deps.device, country: deps.country }).catch(() => undefined);
  const suggested = account.username ? null : await suggestedUsername(store, address, now).catch(() => null);
  return { ok: true, token, account, created, expiresAt, suggested };
}

/* ---------- Sign out (§4.3) ---------- */

/**
 * "revoke" one session (by public id), "revoke-others" (keep the caller), "revoke-all". The Privy sids of the removed
 * sessions are refused from then on (at sign-in and at every use of a session). others/all also revoke every Privy sid
 * the account signed in with lately (security.seenSids) except the caller's (others), and move the epoch: sessions made
 * and tokens issued before it stop working (except the caller's sid for revoke-others). This can't end the Privy login
 * on those devices; they just can't use Arcto with it any more.
 */
export async function revokeSessions(store: PerpsStore, current: PerpsSessionRow, action: 'revoke' | 'revoke-others' | 'revoke-all', id: string | null, context: { device?: string | null; country?: string | null } = {}, now = new Date()) {
  const account = await store.accountByDid(current.did);
  if (!account) return { ok: false as const, status: 401 as const, error: 'Sign in again.' };
  let sids: string[] = [];
  let signedOutHere = false;
  if (action === 'revoke') {
    if (!id || !/^[a-f0-9]{16}$/.test(id)) return { ok: false as const, status: 400 as const, error: 'Unknown session.' };
    const target = (await store.sessions(account.address, now)).find((row) => sessionPublicId(row.tokenHash) === id);
    if (!target) return { ok: false as const, status: 404 as const, error: 'Unknown session.' };
    sids = await store.deleteSessions(account.address, { only: target.tokenHash });
    signedOutHere = target.tokenHash === current.tokenHash;
  } else if (action === 'revoke-others') {
    sids = await store.deleteSessions(account.address, { except: current.tokenHash });
  } else {
    sids = await store.deleteSessions(account.address, {});
    signedOutHere = true;
  }
  const keep = action === 'revoke-others' ? current.sid : null;
  const seen = action === 'revoke' ? [] : account.security?.seenSids ?? [];
  const revokeSids = [...new Set([...sids, ...seen])].filter((sid) => sid && sid !== keep);
  await store.applyRevocation(account.address, { revokeSids, moveEpoch: action !== 'revoke', exemptSid: keep });
  await store.addEvent({ address: account.address, kind: 'sessions_revoked', detail: { action, count: sids.length }, source: 'server', device: context.device ?? null, country: context.country ?? null }).catch(() => undefined);
  return { ok: true as const, revoked: sids.length, signedOutHere };
}

/* ---------- 2FA (§4.5) ---------- */

export type MfaDeps = {
  store: PerpsStore;
  privyUser: (did: string) => Promise<PrivyUserInfo | undefined>;
  /** Without the app secret, may the client's word / the stored flag count? Only outside production on a local host. */
  devTrust: boolean;
  now?: Date;
};

/** True only for local development: not production, and a local host (localhost, 127.0.0.1, *.localhost). */
export const mfaDevTrust = (url: URL) => !isProductionEnv() && isLocalHostname(url.hostname);

/**
 * Re-reads the account's 2FA from Privy and stores it; logs mfa_on / mfa_off when it changed. Without the app secret
 * the client's word counts only in local dev (mfaDevTrust); anywhere else it fails closed. PrivyUnavailable propagates.
 */
export async function syncMfa(account: PerpsAccountRow, claimed: { on?: unknown; methods?: unknown }, deps: MfaDeps, context: { device?: string | null; country?: string | null } = {}) {
  const now = deps.now ?? new Date();
  const user = await deps.privyUser(account.did);
  let methods: Array<'totp' | 'passkey'>;
  if (user === undefined) {
    if (!deps.devTrust) return { ok: false as const, status: 503 as const, error: '2FA can’t be checked right now. Try again later.' };
    const claimedMethods = Array.isArray(claimed.methods) ? claimed.methods.filter((m): m is 'totp' | 'passkey' => m === 'totp' || m === 'passkey') : [];
    methods = claimed.on === true ? (claimedMethods.length ? [...new Set(claimedMethods)] : ['totp']) : [];
  } else {
    methods = user.mfaMethods.filter((m): m is 'totp' | 'passkey' => m === 'totp' || m === 'passkey');
  }
  const on = methods.length > 0;
  await deps.store.setMfa(account.address, on, methods, now);
  if (on !== account.mfaOn) await deps.store.addEvent({ address: account.address, kind: on ? 'mfa_on' : 'mfa_off', detail: { methods }, source: 'server', device: context.device ?? null, country: context.country ?? null }).catch(() => undefined);
  return { ok: true as const, on, methods, checkedAt: now.toISOString() };
}

/**
 * Whether 2FA is on for a sensitive server action (the Auto key). With the secret: Privy says so (PrivyUnavailable
 * propagates: refuse). Without it: refused (false) unless local dev (devTrust), which uses the stored flag.
 */
export async function mfaOnForAction(account: PerpsAccountRow, deps: Omit<MfaDeps, 'store' | 'now'>): Promise<boolean> {
  const user = await deps.privyUser(account.did);
  if (user === undefined) return deps.devTrust ? account.mfaOn : false;
  return user.mfaMethods.some((m) => m === 'totp' || m === 'passkey');
}

export const isProduction = () => isProductionEnv();

/* ---------- Client events ---------- */

export const CLIENT_EVENT_KINDS = ['withdraw_started', 'export_opened'] as const;

/** A client event's detail: flat, small, plain values only (history, never trusted for decisions). */
export function cleanEventDetail(raw: unknown): Record<string, string | number | boolean> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>).slice(0, 10)) {
    if (!/^[A-Za-z0-9_]{1,30}$/.test(key)) continue;
    if (typeof value === 'string') out[key] = value.slice(0, 100);
    else if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    else if (typeof value === 'boolean') out[key] = value;
  }
  return Object.keys(out).length ? out : null;
}

/* ---------- Postgres ---------- */

let schemaReady: Promise<void> | undefined;

/** The perps-account schema: additive and idempotent (nothing is dropped or rewritten). */
export const PERPS_ACCOUNT_SCHEMA_SQL = `
  ALTER TABLE arcto_accounts ADD COLUMN IF NOT EXISTS username text;
  ALTER TABLE arcto_accounts ADD COLUMN IF NOT EXISTS username_changed_at timestamptz;
  ALTER TABLE arcto_accounts ADD COLUMN IF NOT EXISTS mfa_on boolean NOT NULL DEFAULT false;
  ALTER TABLE arcto_accounts ADD COLUMN IF NOT EXISTS mfa_checked_at timestamptz;
  CREATE UNIQUE INDEX IF NOT EXISTS arcto_accounts_username_idx ON arcto_accounts (lower(username)) WHERE username IS NOT NULL;
  ALTER TABLE arcto_wallet_sessions ADD COLUMN IF NOT EXISTS site text NOT NULL DEFAULT 'swaps';
  CREATE INDEX IF NOT EXISTS arcto_wallet_sessions_site_address_idx ON arcto_wallet_sessions (address, site);
  CREATE TABLE IF NOT EXISTS arcto_username_history (
    id bigserial PRIMARY KEY, address text NOT NULL, old_username text NOT NULL, new_username text NOT NULL,
    changed_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS arcto_username_history_old_idx ON arcto_username_history (lower(old_username), changed_at);
  CREATE TABLE IF NOT EXISTS arcto_account_events (
    id bigserial PRIMARY KEY, address text NOT NULL, kind text NOT NULL, detail jsonb, source text NOT NULL DEFAULT 'server',
    device text, country text, created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS arcto_account_events_address_idx ON arcto_account_events (address, created_at DESC);
  CREATE INDEX IF NOT EXISTS arcto_account_events_created_idx ON arcto_account_events (created_at);
  ALTER TABLE arcto_wallet_sessions ADD COLUMN IF NOT EXISTS active_wallet text;
  ${ACCOUNT_WALLETS_TABLE_SQL};
`;

export async function ensurePerpsAccountSchema() {
  const db = database();
  if (!db) throw new Error('Database is not configured.');
  schemaReady ??= (async () => {
    await ensureDatabaseSchema();
    await db.query(PERPS_ACCOUNT_SCHEMA_SQL);
  })().catch((error) => { schemaReady = undefined; throw error; });
  return schemaReady;
}

type Row = Record<string, unknown>;
const toDate = (value: unknown) => (value == null ? null : new Date(value as string));
const ACCOUNT_COLUMNS = `address, privy_user_id, username, username_changed_at, mfa_on, mfa_checked_at, session_epoch, security, created_at`;
const accountFrom = (row: Row): PerpsAccountRow => ({
  address: String(row.address),
  did: String(row.privy_user_id),
  username: row.username == null ? null : String(row.username),
  usernameChangedAt: toDate(row.username_changed_at),
  mfaOn: Boolean(row.mfa_on),
  mfaCheckedAt: toDate(row.mfa_checked_at),
  sessionEpoch: toDate(row.session_epoch),
  security: (row.security && typeof row.security === 'object' ? row.security : {}) as PerpsSecurity,
  createdAt: toDate(row.created_at) ?? new Date(0),
});
const sessionFrom = (row: Row): PerpsSessionRow => ({
  tokenHash: String(row.token_hash),
  address: String(row.address),
  did: String(row.privy_user_id),
  sid: row.privy_session_id == null ? null : String(row.privy_session_id),
  device: row.device == null ? null : String(row.device),
  createdAt: toDate(row.created_at) ?? new Date(0),
  lastUsedAt: toDate(row.last_used_at),
  expiresAt: toDate(row.expires_at) ?? new Date(0),
  activeWallet: row.active_wallet == null ? null : String(row.active_wallet),
  activeWalletOk: row.active_wallet_ok === undefined ? row.active_wallet == null : row.active_wallet_ok === true,
});
const walletFrom = (row: Row): AccountWalletRow => ({
  account: String(row.account_address), address: String(row.wallet_address), index: Number(row.wallet_index) || 0,
  name: String(row.name), createdAt: toDate(row.created_at) ?? new Date(0),
});

/** The Postgres store. Every call makes sure the schema exists first. */
export function pgPerpsStore(): PerpsStore {
  const pool = () => {
    const db = database();
    if (!db) throw new Error('Database is not configured.');
    return db;
  };
  const q = async (sql: string, params: unknown[] = []) => { await ensurePerpsAccountSchema(); return pool().query(sql, params); };
  return {
    async accountByDid(did) {
      const { rows } = await q(`SELECT ${ACCOUNT_COLUMNS} FROM arcto_accounts WHERE privy_user_id=$1 AND model=$2 AND namespace=$3`, [did, PERPS_MODEL, PERPS_NAMESPACE]);
      return rows[0] ? accountFrom(rows[0]) : null;
    },
    async addressOwner(address) {
      const { rows } = await q('SELECT privy_user_id, model FROM arcto_accounts WHERE address=$1 AND namespace=$2', [address, PERPS_NAMESPACE]);
      return rows[0] ? { did: rows[0].privy_user_id == null ? null : String(rows[0].privy_user_id), model: String(rows[0].model) } : null;
    },
    async createAccount(address, did) {
      const { rows } = await q(`INSERT INTO arcto_accounts (address, namespace, privy_user_id, model) VALUES ($1,$2,$3,$4)
        ON CONFLICT DO NOTHING RETURNING ${ACCOUNT_COLUMNS}`, [address, PERPS_NAMESPACE, did, PERPS_MODEL]);
      return rows[0] ? accountFrom(rows[0]) : null;
    },
    async usernameUnavailable(username, address, now) {
      const { rows } = await q(`SELECT 1 FROM arcto_accounts WHERE lower(username)=$1 AND NOT (address=$2 AND namespace=$3)
        UNION ALL SELECT 1 FROM arcto_username_history WHERE lower(old_username)=$1 AND address<>$2 AND changed_at > $4::timestamptz - interval '30 days'
        LIMIT 1`, [username.toLowerCase(), address, PERPS_NAMESPACE, now.toISOString()]);
      return rows.length > 0;
    },
    async setUsername(address, username, previous, countsAsChange, now) {
      await ensurePerpsAccountSchema();
      const client = await pool().connect();
      try {
        await client.query('BEGIN');
        // The cooldown is in the WHERE, so two changes at once can't both pass it.
        const updated = await client.query(`UPDATE arcto_accounts SET username=$1, updated_at=now(),
            username_changed_at = CASE WHEN $5::boolean THEN $4::timestamptz ELSE username_changed_at END
          WHERE address=$2 AND namespace=$3 AND model='${PERPS_MODEL}'
            AND (username IS NULL OR username_changed_at IS NULL OR username_changed_at <= $4::timestamptz - interval '30 days')
            AND username IS NOT DISTINCT FROM $6`, [username, address, PERPS_NAMESPACE, now.toISOString(), countsAsChange, previous]);
        if (!updated.rowCount) { await client.query('ROLLBACK'); return false; }
        if (countsAsChange && previous) {
          await client.query('INSERT INTO arcto_username_history (address, old_username, new_username, changed_at) VALUES ($1,$2,$3,$4)', [address, previous, username, now.toISOString()]);
        }
        await client.query('COMMIT');
        return true;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        if ((error as { code?: string }).code === '23505') throw new UsernameTaken();
        throw error;
      } finally {
        client.release();
      }
    },
    async setMfa(address, on, methods, now) {
      await q(`UPDATE arcto_accounts SET mfa_on=$1, mfa_checked_at=$2, security = security || jsonb_build_object('mfaMethods', $3::jsonb), updated_at=now()
        WHERE address=$4 AND namespace=$5 AND model='${PERPS_MODEL}'`, [on, now.toISOString(), JSON.stringify(methods), address, PERPS_NAMESPACE]);
    },
    async setSecurity(address, patch) {
      await q(`UPDATE arcto_accounts SET security = security || $1::jsonb, updated_at=now() WHERE address=$2 AND namespace=$3 AND model='${PERPS_MODEL}'`,
        [JSON.stringify(patch), address, PERPS_NAMESPACE]);
    },
    async applyRevocation(address, change) {
      // One UPDATE: the revoked list is appended in SQL (never read-modify-write), the epoch is the database's now().
      await q(`UPDATE arcto_accounts SET
          session_epoch = CASE WHEN $4::boolean THEN now() ELSE session_epoch END,
          security = jsonb_set(
            CASE WHEN $4::boolean THEN security || jsonb_build_object('epochExemptSid', $5::text) ELSE security END,
            '{revokedSids}',
            (SELECT coalesce(jsonb_agg(sid ORDER BY pos), '[]'::jsonb) FROM (
              SELECT sid, max(pos) AS pos
              FROM jsonb_array_elements_text(coalesce(security->'revokedSids', '[]'::jsonb) || $3::jsonb) WITH ORDINALITY AS t(sid, pos)
              WHERE sid IS DISTINCT FROM $5::text
              GROUP BY sid ORDER BY max(pos) DESC LIMIT ${REVOKED_SIDS_KEPT}) kept)),
          updated_at = now()
        WHERE address=$1 AND namespace=$2 AND model='${PERPS_MODEL}'`,
        [address, PERPS_NAMESPACE, JSON.stringify(change.revokeSids), change.moveEpoch, change.exemptSid]);
    },
    async noteSeenSid(address, sid) {
      await q(`UPDATE arcto_accounts SET security = jsonb_set(security, '{seenSids}',
          (SELECT coalesce(jsonb_agg(seen ORDER BY pos), '[]'::jsonb) FROM (
            SELECT seen, max(pos) AS pos
            FROM jsonb_array_elements_text(coalesce(security->'seenSids', '[]'::jsonb) || jsonb_build_array($3::text)) WITH ORDINALITY AS t(seen, pos)
            GROUP BY seen ORDER BY max(pos) DESC LIMIT ${SEEN_SIDS_KEPT}) kept))
        WHERE address=$1 AND namespace=$2 AND model='${PERPS_MODEL}'`, [address, PERPS_NAMESPACE, sid]);
    },
    async addEvent(event) {
      await q('INSERT INTO arcto_account_events (address, kind, detail, source, device, country) VALUES ($1,$2,$3,$4,$5,$6)',
        [event.address, event.kind, event.detail ? JSON.stringify(event.detail) : null, event.source, event.device?.slice(0, 60) ?? null, event.country?.slice(0, 2) || null]);
    },
    async events(address, limit) {
      const { rows } = await q('SELECT kind, detail, source, device, country, created_at FROM arcto_account_events WHERE address=$1 ORDER BY created_at DESC, id DESC LIMIT $2', [address, limit]);
      return rows.map((row) => ({
        kind: row.kind as PerpsEventKind, detail: (row.detail ?? null) as Record<string, unknown> | null, source: row.source === 'client' ? 'client' : 'server',
        device: row.device ?? null, country: row.country ?? null, createdAt: new Date(row.created_at),
      }));
    },
    async createSession(session) {
      await q(`INSERT INTO arcto_wallet_sessions (token_hash, address, namespace, expires_at, last_used_at, privy_user_id, privy_session_id, device, site)
        VALUES ($1,$2,$3,$4,now(),$5,$6,$7,$8)`, [session.tokenHash, session.address, PERPS_NAMESPACE, session.expiresAt.toISOString(), session.did, session.sid, session.device?.slice(0, 60) ?? null, PERPS_SITE]);
    },
    async sessionByHash(tokenHash, now) {
      // active_wallet_ok: the session's wallet (phase 6a) is still one of the account's registered wallets.
      const { rows } = await q(`SELECT s.token_hash, s.address, s.privy_user_id, s.privy_session_id, s.device, s.created_at, s.last_used_at, s.expires_at,
          s.active_wallet, (s.active_wallet IS NULL OR EXISTS (SELECT 1 FROM arcto_account_wallets w
            WHERE w.account_address = s.address AND w.wallet_address = s.active_wallet)) AS active_wallet_ok
        FROM arcto_wallet_sessions s JOIN arcto_accounts a ON a.privy_user_id = s.privy_user_id AND a.address = s.address AND a.namespace = s.namespace AND a.model = '${PERPS_MODEL}'
        WHERE s.token_hash=$1 AND s.site='${PERPS_SITE}' AND s.expires_at > $2::timestamptz
          AND s.created_at > $2::timestamptz - interval '${PERPS_SESSION_MAX_DAYS} days'
          AND (a.session_epoch IS NULL OR s.created_at >= a.session_epoch OR s.privy_session_id = a.security->>'epochExemptSid')
          AND NOT (coalesce(a.security->'revokedSids', '[]'::jsonb) ? coalesce(s.privy_session_id, ''))`, [tokenHash, now.toISOString()]);
      return rows[0] ? sessionFrom(rows[0]) : null;
    },
    async renewSession(tokenHash, expiresAt, now) {
      await q(`UPDATE arcto_wallet_sessions SET expires_at=$1, last_used_at=$2 WHERE token_hash=$3 AND site='${PERPS_SITE}'`, [expiresAt.toISOString(), now.toISOString(), tokenHash]);
    },
    async sessions(address, now) {
      const { rows } = await q(`SELECT token_hash, address, privy_user_id, privy_session_id, device, created_at, last_used_at, expires_at FROM arcto_wallet_sessions
        WHERE address=$1 AND namespace=$2 AND site='${PERPS_SITE}' AND expires_at > $3::timestamptz ORDER BY coalesce(last_used_at, created_at) DESC LIMIT 50`, [address, PERPS_NAMESPACE, now.toISOString()]);
      return rows.map(sessionFrom);
    },
    async deleteSessions(address, filter) {
      const params: unknown[] = [address, PERPS_NAMESPACE];
      let extra = '';
      if (filter.only) { params.push(filter.only); extra = ` AND token_hash=$${params.length}`; }
      else if (filter.except) { params.push(filter.except); extra = ` AND token_hash<>$${params.length}`; }
      const { rows } = await q(`DELETE FROM arcto_wallet_sessions WHERE address=$1 AND namespace=$2 AND site='${PERPS_SITE}'${extra} RETURNING privy_session_id`, params);
      return rows.map((row) => row.privy_session_id).filter((sid): sid is string => typeof sid === 'string' && sid.length > 0);
    },
    async deleteSessionByHash(tokenHash) {
      await q(`DELETE FROM arcto_wallet_sessions WHERE token_hash=$1 AND site='${PERPS_SITE}'`, [tokenHash]);
    },
    async sidSeen(address, sid) {
      const { rowCount } = await q(`SELECT 1 FROM arcto_wallet_sessions WHERE address=$1 AND site='${PERPS_SITE}' AND privy_session_id=$2 LIMIT 1`, [address, sid]);
      return Boolean(rowCount);
    },
    async accountWallets(account) {
      const { rows } = await q(`SELECT account_address, wallet_address, wallet_index, name, created_at FROM arcto_account_wallets
        WHERE account_address=$1 ORDER BY wallet_index, created_at LIMIT ${MAX_ACCOUNT_WALLETS * 2}`, [account]);
      return rows.map(walletFrom);
    },
    async addAccountWallet(row) {
      await ensurePerpsAccountSchema();
      const client = await pool().connect();
      try {
        await client.query('BEGIN');
        // One registration per account at a time: the count and the insert can't race past the limit.
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`arcto-wallets:${row.account}`]);
        const taken = await client.query('SELECT 1 FROM arcto_account_wallets WHERE wallet_address=$1', [row.address]);
        if (taken.rowCount) { await client.query('ROLLBACK'); return 'taken'; }
        const count = await client.query('SELECT count(*)::int AS n FROM arcto_account_wallets WHERE account_address=$1', [row.account]);
        if (Number(count.rows[0]?.n ?? 0) >= MAX_ACCOUNT_WALLETS) { await client.query('ROLLBACK'); return 'full'; }
        const inserted = await client.query(`INSERT INTO arcto_account_wallets (account_address, wallet_address, wallet_index, name)
          VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [row.account, row.address, row.index, row.name]);
        await client.query('COMMIT');
        return inserted.rowCount ? 'ok' : 'taken';
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        if ((error as { code?: string }).code === '23505') return 'taken';
        throw error;
      } finally {
        client.release();
      }
    },
    async renameAccountWallet(account, wallet, name) {
      const { rowCount } = await q('UPDATE arcto_account_wallets SET name=$3 WHERE account_address=$1 AND wallet_address=$2', [account, wallet, name]);
      return Boolean(rowCount);
    },
    async removeAccountWallet(account, wallet) {
      if (wallet === account) return false;
      const { rowCount } = await q('DELETE FROM arcto_account_wallets WHERE account_address=$1 AND wallet_address=$2', [account, wallet]);
      if (rowCount) await q(`UPDATE arcto_wallet_sessions SET active_wallet=NULL WHERE address=$1 AND active_wallet=$2 AND site='${PERPS_SITE}'`, [account, wallet]);
      return Boolean(rowCount);
    },
    async setSessionWallet(tokenHash, account, wallet) {
      await q(`UPDATE arcto_wallet_sessions SET active_wallet=$3 WHERE token_hash=$1 AND address=$2 AND site='${PERPS_SITE}'`, [tokenHash, account, wallet]);
    },
  };
}

let override: PerpsStore | null = null;
let pgStore: PerpsStore | null = null;
/** The store routes use (Postgres unless a test swapped it). */
export function perpsStore(): PerpsStore {
  if (override) return override;
  pgStore ??= pgPerpsStore();
  return pgStore;
}
/** Tests: use an in-memory store. */
export function setPerpsStoreForTests(store: PerpsStore | null) { override = store; }

/** True when an account store can work at all (a database is configured, or a test store is set). */
export const perpsStoreAvailable = () => Boolean(override || database());

/* ---------- The request's session ---------- */

/**
 * The perps session behind this request: only on the perps site, only from the perps cookie, only rows with
 * site='perps' whose account still exists. No cookie = no database call at all.
 */
export async function perpsSession(request: Request, url = new URL(request.url), now = new Date()): Promise<PerpsSessionRow | null> {
  if (!isPerpsRequest(url, request)) return null;
  const token = perpsSessionToken(request, url);
  if (!validSessionToken(token) || !perpsStoreAvailable()) return null;
  return perpsStore().sessionByHash(hashToken(token), now);
}

/**
 * Set-Cookie lines for the perps session: host-only (no Domain), HttpOnly, SameSite=Strict, Path=/; on https Secure
 * and named "__Host-arcto_perps_session". Empty token = clear (both names, so a dev cookie never lingers).
 */
export function perpsSessionCookies(url: URL, token: string, maxAge = PERPS_SESSION_SECONDS): string[] {
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  const attrs = `HttpOnly; SameSite=Strict; Path=/`;
  if (!token) {
    const names = url.protocol === 'https:' ? [PERPS_SESSION_COOKIE_SECURE, PERPS_SESSION_COOKIE] : [PERPS_SESSION_COOKIE];
    return names.map((name) => `${name}=; ${attrs}; Max-Age=0${secure}`);
  }
  return [`${perpsCookieName(url)}=${encodeURIComponent(token)}; ${attrs}; Max-Age=${Math.max(0, Math.floor(maxAge))}${secure}`];
}

export const sessionExpiryFrom = (now: Date) => new Date(now.getTime() + PERPS_SESSION_DAYS * DAY_MS);

/* ---------- Route helpers (/api/perps-account/*) ---------- */

/** JSON with Cache-Control: no-store; extra Set-Cookie lines when given. */
export function perpsJson(body: unknown, status = 200, cookies: string[] = []): Response {
  const headers = new Headers({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  for (const line of cookies) headers.append('Set-Cookie', line);
  return new Response(body === null ? null : JSON.stringify(body), { status, headers });
}

/** Every /api/perps-account/* route answers 404 off the perps site. */
export const perpsNotFound = () => perpsJson({ error: 'Not found.' }, 404);

export type RatePolicy = { globalCapacity: number; globalPerSecond: number; clientCapacity: number; clientPerSecond: number };

/** A small JSON object body (≤ maxBytes, Content-Type application/json), or null when it isn't one. */
export async function readSmallJson(request: Request, maxBytes = 16_000): Promise<Record<string, unknown> | null> {
  if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) return null;
  const length = Number(request.headers.get('content-length') || 0);
  if (length > maxBytes) return null;
  let text: string;
  try { text = await request.text(); } catch { return null; }
  if (text.length > maxBytes) return null;
  if (!text.trim()) return {};
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

/** The signed-in account for a perps route, or the error response to send. */
export async function requirePerpsAccount(request: Request, url: URL): Promise<{ session: PerpsSessionRow; account: PerpsAccountRow } | { response: Response }> {
  const session = await perpsSession(request, url);
  if (!session) return { response: perpsJson({ error: 'Sign in first.' }, 401) };
  const account = await perpsStore().accountByDid(session.did);
  if (!account || account.address !== session.address) return { response: perpsJson({ error: 'Sign in first.' }, 401) };
  return { session, account };
}

/**
 * Phase 6a: the wallet a session works with. Its registered active wallet, else (none chosen) the account's main wallet;
 * null when the stored wallet is no longer one of the account's (fails closed: no wallet at all, never another one).
 */
export function sessionWalletOf(session: Pick<PerpsSessionRow, 'address' | 'activeWallet' | 'activeWalletOk'>): string | null {
  if (session.activeWallet == null) return session.address;
  return session.activeWalletOk === true && /^0x[0-9a-f]{40}$/.test(session.activeWallet) ? session.activeWallet : null;
}

/** The signed-in account and the session's wallet (sessionWalletOf) for a per-WALLET perps route, or the error response. */
export async function requirePerpsWallet(request: Request, url: URL): Promise<{ session: PerpsSessionRow; account: PerpsAccountRow; wallet: string } | { response: Response }> {
  const found = await requirePerpsAccount(request, url);
  if ('response' in found) return found;
  const wallet = sessionWalletOf(found.session);
  if (!wallet) return { response: perpsJson({ error: 'Sign in first.' }, 401) };
  return { ...found, wallet };
}

/**
 * Per-IP (and shared) limit, then per-account when an account is known. Returns the seconds to wait, 0 = go.
 * In-memory buckets only (server/rate-limit.ts); nothing here touches Redis.
 */
export function perpsRateLimit(service: string, ip: string, policy: RatePolicy): number {
  return takeRateLimitToken(`perps-account-${service}`, ip, policy).retryAfterSeconds;
}

/**
 * Per-IP only, for routes that check a token or a session next (sign-in, security and safety writes): the shared bucket
 * is taken by perpsVerifiedRateLimit once that check passed, so junk requests from many addresses can't use up the small
 * shared limit and lock real users out.
 */
export function perpsIpRateLimit(service: string, ip: string, policy: RatePolicy): number {
  return takeClientRateLimitToken(`perps-account-${service}`, ip, { capacity: policy.clientCapacity, refillPerSecond: policy.clientPerSecond });
}

/** After perpsIpRateLimit and a verified token or session: the per-account limit, then the shared one. */
export function perpsVerifiedRateLimit(service: string, account: string, policy: RatePolicy): number {
  const wait = perpsAccountRateLimit(service, account, policy);
  if (wait) return wait;
  return takeGlobalRateLimitToken(`perps-account-${service}`, { capacity: policy.globalCapacity, refillPerSecond: policy.globalPerSecond });
}

/** The per-account limit only (after perpsRateLimit has taken the IP and shared tokens once). */
export function perpsAccountRateLimit(service: string, account: string, policy: RatePolicy): number {
  return takeClientRateLimitToken(`perps-account-${service}-account`, account, { capacity: policy.clientCapacity, refillPerSecond: policy.clientPerSecond });
}

export const tooMany = (seconds: number) => {
  const response = perpsJson({ error: 'Please wait a moment.' }, 429);
  response.headers.set('Retry-After', String(seconds));
  return response;
};

/* ---------- In-memory store (tests) ---------- */

/** The same rules as pgPerpsStore, in memory: for unit tests (never used by routes unless a test sets it). */
export function memoryPerpsStore() {
  const accounts: Array<PerpsAccountRow & { model: string }> = [];
  const history: Array<{ address: string; old: string; changedAt: Date }> = [];
  const events: PerpsEvent[] = [];
  const sessionRows: PerpsSessionRow[] = [];
  const walletRows: AccountWalletRow[] = [];
  const byAddress = (address: string) => accounts.find((row) => row.address === address && row.model === PERPS_MODEL);
  const store: PerpsStore & { accounts: typeof accounts; eventLog: typeof events; sessionRows: typeof sessionRows; walletRows: typeof walletRows; history: typeof history; failNextSetUsername?: boolean } = {
    accounts, eventLog: events, sessionRows, walletRows, history,
    async accountByDid(did) { const row = accounts.find((a) => a.did === did && a.model === PERPS_MODEL); return row ? { ...row } : null; },
    async addressOwner(address) { const row = accounts.find((a) => a.address === address); return row ? { did: row.did, model: row.model } : null; },
    async createAccount(address, did) {
      if (accounts.some((a) => a.address === address || a.did === did)) return null;
      const row = { address, did, username: null, usernameChangedAt: null, mfaOn: false, mfaCheckedAt: null, sessionEpoch: null, security: {}, createdAt: new Date(), model: PERPS_MODEL };
      accounts.push(row);
      return { ...row };
    },
    async usernameUnavailable(username, address, now) {
      const name = username.toLowerCase();
      return accounts.some((a) => a.username?.toLowerCase() === name && a.address !== address)
        || history.some((h) => h.old.toLowerCase() === name && h.address !== address && now.getTime() - h.changedAt.getTime() < 30 * DAY_MS);
    },
    async setUsername(address, username, previous, countsAsChange, now) {
      if (store.failNextSetUsername) { store.failNextSetUsername = false; throw new UsernameTaken(); }
      const row = byAddress(address);
      if (!row || row.username !== previous) return false;
      if (row.username && row.usernameChangedAt && row.usernameChangedAt.getTime() > now.getTime() - 30 * DAY_MS) return false;
      if (accounts.some((a) => a !== row && a.username?.toLowerCase() === username.toLowerCase())) throw new UsernameTaken();
      row.username = username;
      if (countsAsChange) { row.usernameChangedAt = now; if (previous) history.push({ address, old: previous, changedAt: now }); }
      return true;
    },
    async setMfa(address, on, methods, now) { const row = byAddress(address); if (row) { row.mfaOn = on; row.mfaCheckedAt = now; row.security = { ...row.security, mfaMethods: methods }; } },
    async setSecurity(address, patch) { const row = byAddress(address); if (row) row.security = { ...row.security, ...patch }; },
    async applyRevocation(address, change) {
      const row = byAddress(address);
      if (!row) return;
      if (change.moveEpoch) { row.sessionEpoch = new Date(); row.security = { ...row.security, epochExemptSid: change.exemptSid }; }
      const list = [...(row.security.revokedSids ?? []), ...change.revokeSids].filter((sid) => sid !== change.exemptSid);
      row.security = { ...row.security, revokedSids: [...new Set(list.reverse())].reverse().slice(-REVOKED_SIDS_KEPT) };
    },
    async noteSeenSid(address, sid) {
      const row = byAddress(address);
      if (!row) return;
      const list = [...(row.security.seenSids ?? []).filter((seen) => seen !== sid), sid];
      row.security = { ...row.security, seenSids: list.slice(-SEEN_SIDS_KEPT) };
    },
    async addEvent(event) { events.push({ ...event, createdAt: event.createdAt ?? new Date() }); },
    async events(address, limit) {
      return events.filter((e) => e.address === address).reverse().slice(0, limit)
        .map((e) => ({ kind: e.kind, detail: e.detail ?? null, source: e.source, device: e.device ?? null, country: e.country ?? null, createdAt: e.createdAt ?? new Date() }));
    },
    async createSession(session) { sessionRows.push({ ...session, createdAt: new Date(), lastUsedAt: new Date() }); },
    async sessionByHash(tokenHash, now) {
      const row = sessionRows.find((s) => s.tokenHash === tokenHash && s.expiresAt > now && s.createdAt.getTime() > now.getTime() - PERPS_SESSION_MAX_DAYS * DAY_MS);
      if (!row) return null;
      const account = accounts.find((a) => a.did === row.did && a.address === row.address && a.model === PERPS_MODEL);
      if (!account) return null;
      const epochOk = !account.sessionEpoch || row.createdAt >= account.sessionEpoch || (row.sid !== null && row.sid === account.security.epochExemptSid);
      if (!epochOk || account.security.revokedSids?.includes(row.sid ?? '')) return null;
      const activeWallet = row.activeWallet ?? null;
      const activeWalletOk = activeWallet === null || walletRows.some((w) => w.account === row.address && w.address === activeWallet);
      return { ...row, activeWallet, activeWalletOk };
    },
    async renewSession(tokenHash, expiresAt, now) { const row = sessionRows.find((s) => s.tokenHash === tokenHash); if (row) { row.expiresAt = expiresAt; row.lastUsedAt = now; } },
    async sessions(address, now) { return sessionRows.filter((s) => s.address === address && s.expiresAt > now).map((s) => ({ ...s })); },
    async deleteSessions(address, filter) {
      const gone = sessionRows.filter((s) => s.address === address && (filter.only ? s.tokenHash === filter.only : filter.except ? s.tokenHash !== filter.except : true));
      for (const row of gone) sessionRows.splice(sessionRows.indexOf(row), 1);
      return gone.map((s) => s.sid).filter((sid): sid is string => Boolean(sid));
    },
    async deleteSessionByHash(tokenHash) { const i = sessionRows.findIndex((s) => s.tokenHash === tokenHash); if (i >= 0) sessionRows.splice(i, 1); },
    async sidSeen(address, sid) { return sessionRows.some((s) => s.address === address && s.sid === sid); },
    async accountWallets(account) {
      return walletRows.filter((w) => w.account === account).sort((a, b) => a.index - b.index || a.createdAt.getTime() - b.createdAt.getTime()).map((w) => ({ ...w }));
    },
    async addAccountWallet(row) {
      if (walletRows.some((w) => w.address === row.address)) return 'taken';
      if (walletRows.filter((w) => w.account === row.account).length >= MAX_ACCOUNT_WALLETS) return 'full';
      walletRows.push({ ...row, createdAt: new Date() });
      return 'ok';
    },
    async renameAccountWallet(account, wallet, name) {
      const row = walletRows.find((w) => w.account === account && w.address === wallet);
      if (row) row.name = name;
      return Boolean(row);
    },
    async removeAccountWallet(account, wallet) {
      const i = wallet === account ? -1 : walletRows.findIndex((w) => w.account === account && w.address === wallet);
      if (i < 0) return false;
      walletRows.splice(i, 1);
      for (const s of sessionRows) if (s.address === account && s.activeWallet === wallet) s.activeWallet = null;
      return true;
    },
    async setSessionWallet(tokenHash, account, wallet) {
      const row = sessionRows.find((s) => s.tokenHash === tokenHash && s.address === account);
      if (row) row.activeWallet = wallet;
    },
  };
  return store;
}
