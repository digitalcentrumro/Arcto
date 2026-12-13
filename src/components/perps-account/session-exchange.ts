import { PERPS_ACCOUNT_API, type MfaMethod } from './account-context';

/**
 * F13 perps accounts, client side of the session exchange (docs/perps-accounts-design-2026-12-05.md §4.3, §4.4).
 * Pure helpers (fetch and Privy are passed in) so tests can drive every answer the server may give.
 *
 * Server shapes (P3-SV, design §4.4):
 * - GET  session → { authenticated, address, wallet, username, mfaOn, expiresAt }
 * - POST session { accessToken, identityToken } → { address, username, suggested?, mfaOn, expiresAt }
 *        409 { retry: true } = no created wallet yet; 401 { revoked: true } = signed out everywhere.
 * - DELETE session → sign out this device.
 * - GET me → { …, suggested, … }; POST mfa {on} → re-reads Privy (dev without the secret trusts `on`).
 * Errors: JSON { error: 'one short line' }.
 */

export type Address = `0x${string}`;

export type ServerSession = {
  /** The account (its main wallet). */
  address: Address;
  /** Phase 6a: the wallet the session works with; null when the server has none valid (pick again). */
  wallet: Address | null;
  username: string | null;
  suggested: string | null;
  mfaOn: boolean;
  expiresAt: string | null;
};

export type ExchangeOutcome =
  | { kind: 'ok'; session: ServerSession }
  | { kind: 'revoked' }
  | { kind: 'error'; message: string; status?: number };

export type SessionRead =
  | { kind: 'signed-in'; session: ServerSession }
  | { kind: 'signed-out' }
  | { kind: 'revoked' }
  | { kind: 'error'; message: string };

type FetchLike = (input: string, init?: RequestInit) => Promise<Pick<Response, 'ok' | 'status' | 'json'>>;

export const MESSAGES = {
  failed: 'Sign-in failed. Try again.',
  noToken: 'Sign-in expired. Sign in again.',
  noWallet: 'Your wallet is still being made. Try again.',
  revoked: 'Signed out. Sign in again.',
  offline: 'No connection. Try again.',
  notSetUp: 'Sign-in is not set up.',
} as const;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const str = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);

export const sameAddress = (a: string | null | undefined, b: string | null | undefined) =>
  Boolean(a && b && a.toLowerCase() === b.toLowerCase());

/** A session body from GET or POST, or null when it doesn't name a valid address. */
export function parseSession(body: unknown): ServerSession | null {
  if (!body || typeof body !== 'object') return null;
  const value = body as Record<string, unknown>;
  if (value.authenticated === false) return null;
  const address = str(value.address);
  if (!address || !ADDRESS.test(address)) return null;
  return {
    address: address.toLowerCase() as Address,
    // An older answer without `wallet` means the main wallet; an invalid one means none.
    wallet: value.wallet === undefined ? address.toLowerCase() as Address : typeof value.wallet === 'string' && ADDRESS.test(value.wallet) ? value.wallet.toLowerCase() as Address : null,
    username: str(value.username),
    suggested: str(value.suggested),
    mfaOn: value.mfaOn === true,
    expiresAt: str(value.expiresAt),
  };
}

/** The server's own one-line error, else ours. */
export function errorLine(body: unknown, fallback: string): string {
  const message = body && typeof body === 'object' ? str((body as { error?: unknown }).error) : null;
  return message && message.length <= 120 && !message.includes('\n') ? message : fallback;
}

async function readJson(response: Pick<Response, 'json'>): Promise<unknown> {
  try { return await response.json(); } catch { return null; }
}

const JSON_INIT: RequestInit = { credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' } };

/** GET session (also renews the cookie on the server). */
export async function readSession(fetchImpl: FetchLike): Promise<SessionRead> {
  let response;
  try { response = await fetchImpl(PERPS_ACCOUNT_API.session, { ...JSON_INIT, method: 'GET' }); } catch { return { kind: 'error', message: MESSAGES.offline }; }
  const body = await readJson(response);
  if (response.status === 401 && (body as { revoked?: unknown } | null)?.revoked === true) return { kind: 'revoked' };
  if (!response.ok) return response.status === 401 ? { kind: 'signed-out' } : { kind: 'error', message: errorLine(body, MESSAGES.failed) };
  const session = parseSession(body);
  return session ? { kind: 'signed-in', session } : { kind: 'signed-out' };
}

export async function postSession(fetchImpl: FetchLike, tokens: { accessToken: string; identityToken: string | null }) {
  let response;
  try {
    response = await fetchImpl(PERPS_ACCOUNT_API.session, { ...JSON_INIT, method: 'POST', body: JSON.stringify(tokens) });
  } catch { return { status: 0, body: null as unknown }; }
  return { status: response.ok ? 200 : response.status, body: await readJson(response) };
}

export type ExchangeAnswer = 'ok' | 'retry' | 'revoked' | 'error';

/** What one POST answer means. */
export function classifyExchange(status: number, body: unknown): ExchangeAnswer {
  const flags = (body && typeof body === 'object' ? body : {}) as { retry?: unknown; revoked?: unknown };
  if (status === 200) return parseSession(body) ? 'ok' : 'error';
  if (status === 409 && flags.retry === true) return 'retry';
  if (status === 401 && flags.revoked === true) return 'revoked';
  return 'error';
}

export type ExchangeDeps = {
  fetchImpl: FetchLike;
  /** Fresh Privy tokens (access token required; identity token may be null, the server then asks Privy's API). */
  getTokens: () => Promise<{ accessToken: string | null; identityToken: string | null }>;
  /** Resolves true once Privy lists the created wallet (false on timeout). */
  waitForWallet: () => Promise<boolean>;
  /** Re-reads Privy's user, which also renews the identity token (so it names the new wallet). */
  refreshUser: () => Promise<unknown>;
};

/**
 * POST the tokens; on 409 {retry:true} wait for the created wallet, refresh the identity token and try exactly once more.
 * 401 {revoked:true} → 'revoked' (the caller ends the Privy login).
 */
export async function exchangeSession(deps: ExchangeDeps): Promise<ExchangeOutcome> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { accessToken, identityToken } = await deps.getTokens().catch(() => ({ accessToken: null, identityToken: null }));
    if (!accessToken) return { kind: 'error', message: MESSAGES.noToken };
    const { status, body } = await postSession(deps.fetchImpl, { accessToken, identityToken });
    const answer = classifyExchange(status, body);
    if (answer === 'ok') return { kind: 'ok', session: parseSession(body)! };
    if (answer === 'revoked') return { kind: 'revoked' };
    if (answer === 'retry' && attempt === 0) {
      await deps.waitForWallet();
      await deps.refreshUser().catch(() => undefined);
      continue;
    }
    if (answer === 'retry') return { kind: 'error', message: errorLine(body, MESSAGES.noWallet), status };
    return { kind: 'error', message: status === 0 ? MESSAGES.offline : errorLine(body, MESSAGES.failed), status };
  }
  return { kind: 'error', message: MESSAGES.failed };
}

export async function deleteSession(fetchImpl: FetchLike) {
  try { await fetchImpl(PERPS_ACCOUNT_API.session, { ...JSON_INIT, method: 'DELETE' }); } catch { /* the cookie expires by itself */ }
}

/** GET me → the suggested username for the sign-up screen (null when the route has none or fails). */
export async function readSuggestedUsername(fetchImpl: FetchLike): Promise<string | null> {
  try {
    const response = await fetchImpl(PERPS_ACCOUNT_API.me, { ...JSON_INIT, method: 'GET' });
    if (!response.ok) return null;
    return str(((await readJson(response)) as { suggested?: unknown } | null)?.suggested);
  } catch { return null; }
}

/** POST mfa: the server re-reads Privy and stores mfa_on (dev without the app secret trusts `on`). */
export async function syncMfa(fetchImpl: FetchLike, on: boolean): Promise<boolean> {
  try {
    const response = await fetchImpl(PERPS_ACCOUNT_API.mfa, { ...JSON_INIT, method: 'POST', body: JSON.stringify({ on }) });
    return response.ok;
  } catch { return false; }
}

/* ---------- Privy user / wallets (structural types: tests don't load Privy) ---------- */

type LinkedLike = { type?: string; address?: string; chainType?: string; walletClientType?: string; connectorType?: string; walletIndex?: number | null; imported?: boolean };
type UserLike = {
  email?: { address?: string } | null;
  google?: { email?: string } | null;
  linkedAccounts?: LinkedLike[];
  mfaMethods?: string[];
} | null | undefined;
type WalletLike = { address: string; walletClientType?: string; chainType?: string; imported?: boolean; walletIndex?: number | null };

const isCreated = (wallet: { walletClientType?: string; chainType?: string; imported?: boolean }) =>
  (wallet.walletClientType === 'privy' || wallet.walletClientType === 'privy-v2') && (wallet.chainType ?? 'ethereum') === 'ethereum' && wallet.imported !== true;
const byIndex = (a: { walletIndex?: number | null }, b: { walletIndex?: number | null }) => (a.walletIndex ?? 0) - (b.walletIndex ?? 0);

/** A wallet Privy created for the account (EVM, not imported): `prefer` when it is one, else the lowest index (the main one). */
export function pickEmbeddedWallet<T extends WalletLike>(wallets: readonly T[], prefer?: string | null): T | null {
  const created = wallets.filter(isCreated).sort(byIndex);
  return created.find((wallet) => sameAddress(wallet.address, prefer)) ?? created[0] ?? null;
}

/** Every wallet Privy created for the account (EVM, not imported), index order, from the Privy user. */
export function embeddedAddressesOf(user: UserLike): Address[] {
  return (user?.linkedAccounts ?? []).filter((account) => account.type === 'wallet' && isCreated(account) && account.address && ADDRESS.test(account.address))
    .sort(byIndex).map((account) => account.address!.toLowerCase() as Address);
}

/** The main created wallet's address from the Privy user (lowest index; available before useWallets lists it). */
export function embeddedAddressOf(user: UserLike): Address | null {
  const wallet = (user?.linkedAccounts ?? []).filter((account) => account.type === 'wallet' && isCreated(account)).sort(byIndex)[0];
  return wallet?.address && ADDRESS.test(wallet.address) ? wallet.address.toLowerCase() as Address : null;
}

/** 2FA methods we offer (SMS is never used on perps). */
export function mfaMethodsOf(user: UserLike): MfaMethod[] {
  const methods = user?.mfaMethods ?? [];
  return (['totp', 'passkey'] as const).filter((method) => methods.includes(method));
}

/** Email, else the Google account's email; we never store it. */
export function signInLabelOf(user: UserLike): string | null {
  return str(user?.email?.address) ?? str(user?.google?.email);
}

/* ---------- Small waits ---------- */

/** Polls `check` every `everyMs` until it is true (→ true) or `timeoutMs` passes (→ false). */
export function waitUntil(check: () => boolean, timeoutMs: number, everyMs = 200): Promise<boolean> {
  return new Promise((resolve) => {
    if (check()) return resolve(true);
    const started = Date.now();
    const timer = setInterval(() => {
      if (check()) { clearInterval(timer); resolve(true); }
      else if (Date.now() - started >= timeoutMs) { clearInterval(timer); resolve(false); }
    }, everyMs);
  });
}

/**
 * Waits for one of Privy's windows (2FA enrollment, the key export) to finish: the action's promise settles, or the window
 * opened and then closed (Privy's enrollment and export promises never settle when the user closes the window: found by
 * the live suite, 8 Dec 2026, on Remove a Space). Says how it ended: 'settled' (the promise, either way), 'closed' (opened,
 * then closed), or 'not-opened' (nothing within `openWithinMs`). The caller re-reads what it needs to see what happened.
 */
export type PrivyWindowEnd = 'settled' | 'closed' | 'not-opened';
export async function waitForPrivyWindow(action: Promise<unknown>, isOpen: () => boolean, opts: { openWithinMs?: number; maxMs?: number; everyMs?: number } = {}): Promise<PrivyWindowEnd> {
  const { openWithinMs = 3000, maxMs = 10 * 60_000, everyMs = 200 } = opts;
  let settled = false;
  const done = action.then(() => { settled = true; }, () => { settled = true; }).then(() => 'settled' as const);
  const closed = (async (): Promise<PrivyWindowEnd> => {
    const opened = await waitUntil(() => settled || isOpen(), openWithinMs, everyMs);
    if (settled) return 'settled';
    if (!opened) return 'not-opened';
    await waitUntil(() => settled || !isOpen(), maxMs, everyMs);
    return settled ? 'settled' : 'closed';
  })();
  return Promise.race([done, closed]);
}
