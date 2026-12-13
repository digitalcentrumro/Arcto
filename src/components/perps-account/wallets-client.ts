import { PERPS_ACCOUNT_API, type AccountWallet } from './account-context';
import { errorLine, sameAddress, type Address } from './session-exchange';

/**
 * Phase 6a: the client side of /api/perps-account/wallets (docs/phase6-wallets-design.md). Pure helpers (fetch and Privy
 * passed in) so tests drive every answer. The server decides everything: which wallets are the account's (from Privy's
 * signed identity token) and which one the session works with. These helpers only carry the tokens and read the answer.
 */

type FetchLike = (input: string, init?: RequestInit) => Promise<Pick<Response, 'ok' | 'status' | 'json'>>;
export type WalletList = { wallets: AccountWallet[]; active: Address };
export type WalletCall = { ok: true; list: WalletList } | { ok: false; status: number; error: string };

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const JSON_INIT: RequestInit = { credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' } };

export const WALLET_MESSAGES = {
  failed: 'Couldn’t update Spaces. Try again.',
  offline: 'No connection. Try again.',
  notMade: 'Space wasn’t made. Try again.',
  full: '5 Spaces at most.',
} as const;

/** A wallets answer, or null when it isn't one (a bad entry drops the whole answer: never a half list). */
export function parseWallets(body: unknown): WalletList | null {
  if (!body || typeof body !== 'object') return null;
  const value = body as { wallets?: unknown; active?: unknown };
  if (!Array.isArray(value.wallets) || typeof value.active !== 'string' || !ADDRESS.test(value.active)) return null;
  const wallets: AccountWallet[] = [];
  for (const raw of value.wallets) {
    const entry = raw as Record<string, unknown> | null;
    if (!entry || typeof entry.address !== 'string' || !ADDRESS.test(entry.address) || typeof entry.name !== 'string' || !entry.name.trim()) return null;
    wallets.push({ address: entry.address.toLowerCase() as Address, index: Number(entry.index) || 0, name: entry.name.trim().slice(0, 20), main: entry.main === true });
  }
  const active = value.active.toLowerCase() as Address;
  if (!wallets.some((wallet) => wallet.address === active)) return null;
  return { wallets, active };
}

async function send(fetchImpl: FetchLike, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', body?: Record<string, unknown>): Promise<WalletCall> {
  let response;
  try {
    response = await fetchImpl(PERPS_ACCOUNT_API.wallets, { ...JSON_INIT, method, ...(body ? { body: JSON.stringify(body) } : {}) });
  } catch { return { ok: false, status: 0, error: WALLET_MESSAGES.offline }; }
  let json: unknown = null;
  try { json = await response.json(); } catch { json = null; }
  if (!response.ok) return { ok: false, status: response.status, error: errorLine(json, WALLET_MESSAGES.failed) };
  const list = parseWallets(json);
  return list ? { ok: true, list } : { ok: false, status: 500, error: WALLET_MESSAGES.failed };
}

export type Tokens = { accessToken: string | null; identityToken: string | null };

export const readWallets = (fetchImpl: FetchLike) => send(fetchImpl, 'GET');
export const registerWallet = (fetchImpl: FetchLike, address: string, name: string | undefined, tokens: Tokens) =>
  send(fetchImpl, 'POST', { action: 'register', address, ...(name ? { name } : {}), ...tokens });
/** The main wallet needs no tokens; any other is checked against Privy's identity token on the server. */
export const selectWallet = (fetchImpl: FetchLike, address: string, tokens: Tokens | null) =>
  send(fetchImpl, 'POST', { action: 'select', address, ...(tokens ?? {}) });
export const renameWallet = (fetchImpl: FetchLike, address: string, name: string) => send(fetchImpl, 'PATCH', { address, name });
/** Removes a Space: its typed name and the user's word that its wallet is backed up (the server checks both). */
export const removeWallet = (fetchImpl: FetchLike, address: string, confirm: string) => send(fetchImpl, 'DELETE', { address, confirm, backedUp: true });

/** The embedded wallet that wasn't there before (Privy's createWallet answer first, else the new one in the list). */
export function newWalletAddress(created: { address?: string } | null | undefined, before: readonly string[], after: readonly string[]): Address | null {
  if (created?.address && ADDRESS.test(created.address) && !before.some((address) => sameAddress(address, created.address))) return created.address.toLowerCase() as Address;
  const fresh = after.find((address) => ADDRESS.test(address) && !before.some((old) => sameAddress(old, address)));
  return fresh ? fresh.toLowerCase() as Address : null;
}

/** Calls `attempt` with fresh tokens; on a 403 (the identity token didn't list the wallet yet) refreshes Privy's user and tries once more. */
export async function withFreshTokens(attempt: (tokens: Tokens) => Promise<WalletCall>, deps: { getTokens: () => Promise<Tokens>; refreshUser: () => Promise<unknown> }): Promise<WalletCall> {
  const first = await attempt(await deps.getTokens().catch(() => ({ accessToken: null, identityToken: null })));
  if (first.ok || first.status !== 403) return first;
  await deps.refreshUser().catch(() => undefined);
  return attempt(await deps.getTokens().catch(() => ({ accessToken: null, identityToken: null })));
}

/** This browser remembers the account's last wallet, so a new sign-in comes back to it (key per account). */
export const lastWalletKey = (account: string) => `arcto:wallet:${account.toLowerCase()}`;
export function readLastWallet(account: string, storage: Pick<Storage, 'getItem'> | null = typeof localStorage === 'undefined' ? null : localStorage): Address | null {
  try {
    const value = storage?.getItem(lastWalletKey(account)) ?? null;
    return value && ADDRESS.test(value) ? value.toLowerCase() as Address : null;
  } catch { return null; }
}
export function writeLastWallet(account: string, wallet: string, storage: Pick<Storage, 'setItem' | 'removeItem'> | null = typeof localStorage === 'undefined' ? null : localStorage) {
  try {
    if (sameAddress(account, wallet)) storage?.removeItem(lastWalletKey(account));
    else storage?.setItem(lastWalletKey(account), wallet.toLowerCase());
  } catch { /* private mode: the main wallet next time */ }
}
