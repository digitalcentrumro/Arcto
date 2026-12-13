import type { PrivyIdentity, PrivyWallet } from './privy-auth';
import {
  MAX_ACCOUNT_WALLETS, sessionWalletOf, type AccountWalletRow, type PerpsAccountRow, type PerpsSessionRow, type PerpsStore,
} from './perps-accounts';

/**
 * Phase 6a: several wallets per account (docs/phase6-wallets-design.md, "Model" + "6a"). The rules behind
 * /api/perps-account/wallets, over a PerpsStore so tests run them on the in-memory store.
 *
 * - The account key stays the main wallet (index 0, the sign-in wallet). Its row in arcto_account_wallets is made lazily.
 * - A wallet is registered only when a verified Privy identity token of this account's user (same DID) lists it as an
 *   embedded EVM wallet with wallet_index > 0. A client-sent address alone never counts.
 * - A wallet is selected only when it is registered to this account AND (for any wallet but the main one) the verified
 *   identity token still lists it. Selecting the main wallet needs no token (it is the account itself).
 * At most MAX_ACCOUNT_WALLETS per account, the main one included.
 */

export const MAIN_WALLET_NAME = 'Main';
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export type WalletView = { address: string; index: number; name: string; active: boolean; main: boolean };
export type WalletResult =
  | { ok: true; wallets: WalletView[]; active: string }
  | { ok: false; status: 400 | 401 | 403 | 404 | 409; error: string };
type Context = { device?: string | null; country?: string | null };

/** A wallet name: 1–20 letters, digits, spaces and . _ ' -; spaces tidied. null when it isn't one. */
export function cleanWalletName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const name = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!name || name.length > 20 || !/^[\p{L}\p{N} ._'-]+$/u.test(name)) return null;
  return name;
}

/** A lower-case EVM address, or null. */
export const cleanAddress = (raw: unknown) => (typeof raw === 'string' && ADDRESS.test(raw) ? raw.toLowerCase() : null);

/** The account's wallets; the main one's row is created on first use (index 0, "Main"). */
export async function ensureMainWallet(store: PerpsStore, account: Pick<PerpsAccountRow, 'address'>): Promise<AccountWalletRow[]> {
  let rows = await store.accountWallets(account.address);
  if (!rows.some((row) => row.address === account.address)) {
    await store.addAccountWallet({ account: account.address, address: account.address, index: 0, name: MAIN_WALLET_NAME });
    rows = await store.accountWallets(account.address);
  }
  return rows;
}

function view(rows: readonly AccountWalletRow[], account: string, active: string | null): WalletView[] {
  const main = rows.find((row) => row.address === account);
  const ordered = [...(main ? [main] : []), ...rows.filter((row) => row.address !== account)];
  return ordered.map((row) => ({ address: row.address, index: row.address === account ? 0 : row.index, name: row.name, active: row.address === active, main: row.address === account }));
}

/** GET: the account's wallets and which one this session works with. */
export async function listWallets(store: PerpsStore, account: PerpsAccountRow, session: PerpsSessionRow): Promise<WalletResult> {
  const rows = await ensureMainWallet(store, account);
  const active = sessionWalletOf(session);
  if (!active) return { ok: false, status: 401, error: 'Sign in first.' };
  return { ok: true, wallets: view(rows, account.address, active), active };
}

/**
 * The embedded EVM wallet `address` of this account's Privy user, from a VERIFIED identity (privyIdentity): same DID,
 * an identity token was given (wallets not null), the wallet is Privy-created (not imported, not external). null otherwise.
 */
export function ownedEmbeddedWallet(identity: PrivyIdentity | null, account: Pick<PerpsAccountRow, 'did' | 'security'>, address: string): PrivyWallet | null {
  if (!identity || identity.userId !== account.did || !identity.wallets) return null;
  if (account.security?.revokedSids?.includes(identity.sessionId)) return null;
  return identity.wallets.find((wallet) => wallet.namespace === 'eip155' && wallet.embedded && wallet.address === address) ?? null;
}

/**
 * The user's wallets straight from Privy's server API (privy-api.ts privyUser), for when the identity token is behind:
 * right after Privy makes a wallet, the token the browser holds may not list it yet (or list it without its
 * wallet_index). undefined when the server can't ask Privy (no app secret); throws PrivyUnavailable when Privy is down.
 */
export type LookupWallets = (did: string) => Promise<PrivyWallet[] | undefined>;

/**
 * `ownedEmbeddedWallet`, and when the identity token doesn't show the wallet (with an index above 0 if `needIndex`),
 * the same check on the user's wallets from Privy's server API. That fallback still needs a verified access token of
 * this account's Privy user on a session that wasn't revoked: the client's word alone never counts.
 */
export async function verifiedEmbeddedWallet(
  identity: PrivyIdentity | null, account: Pick<PerpsAccountRow, 'did' | 'security'>, address: string, needIndex: boolean, lookup?: LookupWallets,
): Promise<PrivyWallet | null> {
  const fromToken = ownedEmbeddedWallet(identity, account, address);
  const usable = (wallet: PrivyWallet | null) => Boolean(wallet && (!needIndex || (wallet.index !== null && wallet.index > 0)));
  if (usable(fromToken) || !lookup || !identity || identity.userId !== account.did) return fromToken;
  if (account.security?.revokedSids?.includes(identity.sessionId)) return null;
  const wallets = await lookup(account.did);
  if (!wallets) return fromToken;
  return wallets.find((wallet) => wallet.namespace === 'eip155' && wallet.embedded && wallet.address === address) ?? null;
}

export type RegisterDeps = { store: PerpsStore; isSanctioned: (address: string) => Promise<boolean>; context?: Context; lookupWallets?: LookupWallets };

/** POST register {address, name}: a wallet Privy just made for this account (index > 0) joins it. */
export async function registerWallet(account: PerpsAccountRow, session: PerpsSessionRow, identity: PrivyIdentity | null, body: { address?: unknown; name?: unknown }, deps: RegisterDeps): Promise<WalletResult> {
  const { store } = deps;
  const address = cleanAddress(body.address);
  if (!address) return { ok: false, status: 400, error: 'Invalid wallet.' };
  const name = body.name === undefined || body.name === null || body.name === '' ? null : cleanWalletName(body.name);
  if (body.name !== undefined && body.name !== null && body.name !== '' && !name) return { ok: false, status: 400, error: 'Use up to 20 letters or numbers.' };
  if (address === account.address) return listWallets(store, account, session);
  const wallet = await verifiedEmbeddedWallet(identity, account, address, true, deps.lookupWallets);
  if (!wallet || wallet.index === null || wallet.index <= 0) return { ok: false, status: 403, error: 'This wallet isn’t yours.' };
  // A wallet that is some account's sign-in wallet never joins another one.
  const owner = await store.addressOwner(address);
  if (owner) return { ok: false, status: 403, error: 'This wallet isn’t yours.' };
  if (await deps.isSanctioned(address).catch(() => false)) return { ok: false, status: 403, error: 'This wallet can’t be used.' };
  const rows = await ensureMainWallet(store, account);
  if (rows.some((row) => row.address === address)) return listWallets(store, account, session);
  const added = await store.addAccountWallet({ account: account.address, address, index: wallet.index, name: name ?? `Space ${rows.length + 1}` });
  if (added === 'full') return { ok: false, status: 409, error: `${MAX_ACCOUNT_WALLETS} Spaces at most.` };
  if (added === 'taken') {
    const again = await store.accountWallets(account.address);
    if (!again.some((row) => row.address === address)) return { ok: false, status: 403, error: 'This wallet isn’t yours.' };
    return listWallets(store, account, session);
  }
  await store.addEvent({ address: account.address, kind: 'wallet_created', detail: { wallet: address, index: wallet.index }, source: 'server', device: deps.context?.device ?? null, country: deps.context?.country ?? null }).catch(() => undefined);
  return listWallets(store, account, session);
}

/** POST select {address}: this session works with that wallet from now on (the main one needs no token). */
export async function selectWallet(account: PerpsAccountRow, session: PerpsSessionRow, identity: PrivyIdentity | null, body: { address?: unknown }, deps: { store: PerpsStore; context?: Context; lookupWallets?: LookupWallets }): Promise<WalletResult> {
  const { store } = deps;
  const address = cleanAddress(body.address);
  if (!address) return { ok: false, status: 400, error: 'Invalid wallet.' };
  const rows = await ensureMainWallet(store, account);
  if (address !== account.address) {
    if (!rows.some((row) => row.address === address)) return { ok: false, status: 403, error: 'This wallet isn’t yours.' };
    if (!(await verifiedEmbeddedWallet(identity, account, address, false, deps.lookupWallets))) return { ok: false, status: 403, error: 'This wallet isn’t yours.' };
  }
  const next = address === account.address ? null : address;
  const before = sessionWalletOf(session);
  await store.setSessionWallet(session.tokenHash, account.address, next);
  if (before !== address) {
    await store.addEvent({ address: account.address, kind: 'wallet_selected', detail: { wallet: address }, source: 'server', device: deps.context?.device ?? null, country: deps.context?.country ?? null }).catch(() => undefined);
  }
  return listWallets(store, account, { ...session, activeWallet: next, activeWalletOk: true });
}

export type RemoveDeps = {
  store: PerpsStore;
  /** What the wallet still has open on Hyperliquid (every dex the app shows). Throws when it can't be read. */
  openOnHyperliquid: (wallet: string) => Promise<{ positions: number; orders: number }>;
  /** Turns off the wallet's Auto trading (its rules and copies stop, the orders it placed are cancelled). */
  stopAuto: (wallet: string) => Promise<void>;
  context?: Context;
};

/**
 * DELETE {address, confirm, backedUp}: removes one of the account's Spaces (owner, 7 Dec 2026). The wallet itself stays
 * the user's at Privy, so what it holds can only be reached with its backup afterwards; the page asks for the backup
 * first and `backedUp: true` says it was saved. Refused for the main Space, the Space this session works in, a wrong
 * typed name (`confirm`), and while the Space has open trades or orders. Its Auto trading is turned off, so nothing keeps
 * trading in a Space nobody can see.
 */
export async function removeWallet(account: PerpsAccountRow, session: PerpsSessionRow, body: { address?: unknown; confirm?: unknown; backedUp?: unknown }, deps: RemoveDeps): Promise<WalletResult> {
  const { store } = deps;
  const address = cleanAddress(body.address);
  if (!address) return { ok: false, status: 400, error: 'Invalid wallet.' };
  if (address === account.address) return { ok: false, status: 409, error: 'Main can’t be removed.' };
  const rows = await ensureMainWallet(store, account);
  const row = rows.find((entry) => entry.address === address);
  if (!row) return { ok: false, status: 404, error: 'Unknown Space.' };
  if (sessionWalletOf(session) === address) return { ok: false, status: 409, error: 'Switch to another Space first.' };
  if (body.backedUp !== true) return { ok: false, status: 400, error: 'Back up its wallet first.' };
  if (typeof body.confirm !== 'string' || body.confirm.trim() !== row.name) return { ok: false, status: 400, error: `Type ${row.name} to confirm.` };
  const open = await deps.openOnHyperliquid(address);
  if (open.positions > 0 || open.orders > 0) return { ok: false, status: 409, error: 'Close its trades and orders first.' };
  await deps.stopAuto(address);
  if (!(await store.removeAccountWallet(account.address, address))) return { ok: false, status: 404, error: 'Unknown Space.' };
  await store.addEvent({ address: account.address, kind: 'wallet_removed', detail: { wallet: address, index: row.index }, source: 'server', device: deps.context?.device ?? null, country: deps.context?.country ?? null }).catch(() => undefined);
  return listWallets(store, account, session);
}

/** PATCH {address, name}: renames one of the account's wallets. */
export async function renameWallet(account: PerpsAccountRow, session: PerpsSessionRow, body: { address?: unknown; name?: unknown }, deps: { store: PerpsStore }): Promise<WalletResult> {
  const { store } = deps;
  const address = cleanAddress(body.address);
  if (!address) return { ok: false, status: 400, error: 'Invalid wallet.' };
  const name = cleanWalletName(body.name);
  if (!name) return { ok: false, status: 400, error: 'Use up to 20 letters or numbers.' };
  const rows = await ensureMainWallet(store, account);
  if (!rows.some((row) => row.address === address)) return { ok: false, status: 404, error: 'Unknown Space.' };
  if (!(await store.renameAccountWallet(account.address, address, name))) return { ok: false, status: 404, error: 'Unknown Space.' };
  return listWallets(store, account, session);
}
