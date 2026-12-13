import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';

/**
 * Who someone is on Privy, checked by our server (F13 perps accounts, docs/perps-accounts-design-2026-12-05.md §1.4, §4.3).
 * Restored from account model v2 (commit 5ef305f) with one change: the Privy app is chosen per site. Only the perps site
 * has accounts, so tokens are checked against PUBLIC_PRIVY_APP_ID_PERPS (JWKS URL and audience); a token from the swaps
 * app (or the old app) never passes.
 *
 * Privy signs its access and identity tokens (ES256) with the app's key, published at
 * https://auth.privy.io/api/v1/apps/<app id>/jwks.json. The access token proves the Privy user (`sub`) and its session
 * (`sid`); the identity token (identity tokens with user data on in the dashboard) also lists the user's linked
 * accounts, each verified by Privy. Neither may stand in for the other.
 */
const env = (name: string) => (process.env[name] ?? (import.meta.env as Record<string, string | undefined> | undefined)?.[name] ?? '').trim();

export type PrivySite = 'perps';

/** Privy (its key set or its server API) didn't answer: refuse with 503, never trust the client instead. */
export class PrivyUnavailable extends Error {
  constructor() { super('Privy unavailable'); this.name = 'PrivyUnavailable'; }
}

/**
 * Token age limits on top of exp (S6). Privy's access tokens live about 1 hour, so 2 h covers clock drift and refresh;
 * identity tokens are refreshed with them but their exact lifetime isn't documented in the installed SDK (verify),
 * so 24 h. Both need sub, iat and exp; 30 s clock tolerance.
 */
export const ACCESS_TOKEN_MAX_AGE = '2h';
export const IDENTITY_TOKEN_MAX_AGE = '24h';
const CLOCK_TOLERANCE_S = 30;

/** Errors that mean "Privy's key set couldn't be read" (timeout, network, bad response), not "bad token". */
function keySetUnavailable(error: unknown) {
  if (!(error instanceof errors.JOSEError)) return true; // fetch failed (network), or anything unexpected
  if (error instanceof errors.JWKSTimeout || error instanceof errors.JWKSInvalid) return true;
  return (error as { code?: string }).code === 'ERR_JOSE_GENERIC'; // non-200 or unparsable key set response
}
const APP_ID_ENV: Record<PrivySite, string> = { perps: 'PUBLIC_PRIVY_APP_ID_PERPS' };

/** The Privy app id for a site ('' when not configured). No fallback to PUBLIC_PRIVY_APP_ID: that is another app. */
export const privyAppId = (site: PrivySite = 'perps') => env(APP_ID_ENV[site]);

const remote = new Map<string, JWTVerifyGetKey>();
function remoteKeys(appId: string): JWTVerifyGetKey {
  let keys = remote.get(appId);
  if (!keys) {
    keys = createRemoteJWKSet(new URL(`https://auth.privy.io/api/v1/apps/${encodeURIComponent(appId)}/jwks.json`), { cooldownDuration: 60_000, cacheMaxAge: 6 * 3600_000, timeoutDuration: 5_000 });
    remote.set(appId, keys);
  }
  return keys;
}

/** Overrides for tests: a local JWKS and app id instead of Privy's. */
export type VerifyOptions = { site?: PrivySite; appId?: string; keys?: JWTVerifyGetKey };

async function verify(token: unknown, kind: 'access' | 'identity', options: VerifyOptions): Promise<JWTPayload | null> {
  if (typeof token !== 'string' || token.length > 8_000 || token.split('.').length !== 3) return null;
  const appId = options.appId ?? privyAppId(options.site);
  if (!appId) return null;
  try {
    const { payload } = await jwtVerify(token, options.keys ?? remoteKeys(appId), {
      issuer: 'privy.io', audience: appId, algorithms: ['ES256'], requiredClaims: ['sub', 'iat', 'exp'],
      clockTolerance: CLOCK_TOLERANCE_S, maxTokenAge: kind === 'access' ? ACCESS_TOKEN_MAX_AGE : IDENTITY_TOKEN_MAX_AGE,
    });
    if (typeof payload.sub !== 'string' || !payload.sub.startsWith('did:privy:')) return null;
    // An access token carries the Privy session id and no user data; an identity token carries the linked accounts.
    // Neither passes for the other (PICO-052 review #4).
    const sid = (payload as { sid?: unknown }).sid;
    const linked = (payload as { linked_accounts?: unknown }).linked_accounts;
    if (kind === 'access' && (typeof sid !== 'string' || !sid || linked !== undefined)) return null;
    if (kind === 'identity' && linked === undefined) return null;
    return payload;
  } catch (error) {
    if (keySetUnavailable(error)) throw new PrivyUnavailable();
    return null;
  }
}

export type PrivyWallet = { address: string; namespace: 'eip155' | 'solana'; embedded: boolean; walletClient: string | null; index: number | null };
export type PrivyIdentity = {
  /** did:privy:… */
  userId: string;
  /** Privy's session id (one per device sign-in). */
  sessionId: string;
  /** Seconds since 1970 when Privy issued the access token. */
  issuedAt: number;
  /** From the identity token only; null when no identity token was given. */
  wallets: PrivyWallet[] | null;
  /** Linked account types ('email', 'google_oauth', 'wallet', …) from the identity token; null without one. */
  methods: string[] | null;
};

type LinkedAccount = {
  type?: string; address?: string; chain_type?: string; chainType?: string;
  wallet_client_type?: string; walletClientType?: string; wallet_index?: number; walletIndex?: number; imported?: boolean;
  connector_type?: string; connectorType?: string;
};

/** Privy's connector type for a key the user imported into an embedded wallet: never the account's (phase 6 review #6). */
export const IMPORTED_CONNECTOR = 'embedded_imported';

/** Linked accounts from an identity token or Privy's REST user (Privy sends them as a JSON string in the token). */
export function linkedFromClaims(payload: { linked_accounts?: unknown } | JWTPayload): { wallets: PrivyWallet[]; methods: string[] } | null {
  let raw = (payload as { linked_accounts?: unknown }).linked_accounts;
  if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { return null; } }
  if (!Array.isArray(raw)) return null;
  const wallets: PrivyWallet[] = [];
  const methods = new Set<string>();
  for (const entry of raw as LinkedAccount[]) {
    if (!entry || typeof entry !== 'object' || typeof entry.type !== 'string') continue;
    methods.add(entry.type);
    if (entry.type !== 'wallet' || typeof entry.address !== 'string') continue;
    const chain = entry.chain_type ?? entry.chainType;
    const client = entry.wallet_client_type ?? entry.walletClientType ?? null;
    // An imported key is never the account's wallet (same rule as the browser side): neither `imported: true` nor the
    // connector type 'embedded_imported' (phase 6 review #6), at sign-in, register and select alike.
    const connector = entry.connector_type ?? entry.connectorType;
    const embedded = isEmbeddedClient(client) && entry.imported !== true && connector !== IMPORTED_CONNECTOR;
    const rawIndex = entry.wallet_index ?? entry.walletIndex;
    const index = typeof rawIndex === 'number' && Number.isFinite(rawIndex) ? rawIndex : null;
    if (chain === 'ethereum' && /^0x[0-9a-fA-F]{40}$/.test(entry.address)) wallets.push({ address: entry.address.toLowerCase(), namespace: 'eip155', embedded, walletClient: client, index });
    else if (chain === 'solana' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(entry.address)) wallets.push({ address: entry.address, namespace: 'solana', embedded, walletClient: client, index });
  }
  return { wallets, methods: [...methods] };
}

/** Wallets Privy creates for the account: 'privy' (older apps) and 'privy-v2' (TEE wallets, newer apps such as Arcto's). */
export const EMBEDDED_WALLET_CLIENTS: readonly string[] = ['privy', 'privy-v2'];
export const isEmbeddedClient = (client: string | null | undefined) => Boolean(client && EMBEDDED_WALLET_CLIENTS.includes(client));

/**
 * The wallet a NEW account is made on: the Privy embedded (wallet_client_type 'privy' or 'privy-v2') Ethereum wallet, the
 * first one Privy made (lowest wallet_index). A wallet without an index sorts after every indexed one (it is never taken
 * for index 0 when another wallet has index 0); among wallets without one, the first listed. Every other linked wallet
 * is ignored. Null when there is none yet. An EXISTING account keeps its stored address (isEmbeddedEvmOf).
 */
export function embeddedEvmAddress(wallets: readonly PrivyWallet[] | null | undefined): string | null {
  const embedded = (wallets ?? []).filter((wallet) => wallet.namespace === 'eip155' && wallet.embedded);
  embedded.sort((a, b) => (a.index ?? Number.POSITIVE_INFINITY) - (b.index ?? Number.POSITIVE_INFINITY) || 0);
  return embedded[0]?.address ?? null;
}

/** True when `address` is one of these Privy-made (not imported, not external) EVM wallets, whatever its wallet_index. */
export const isEmbeddedEvmOf = (wallets: readonly PrivyWallet[] | null | undefined, address: string) =>
  (wallets ?? []).some((wallet) => wallet.namespace === 'eip155' && wallet.embedded && wallet.address === address.toLowerCase());

/**
 * The Privy user behind a request's tokens. The access token is required; an identity token for the same user adds the
 * linked accounts. Null when the access token doesn't check out, or when the identity token is invalid or belongs to
 * someone else (PICO-052 review #2: a mismatch fails the whole check rather than being ignored). Throws
 * PrivyUnavailable when Privy's key set can't be read (the route answers 503, not 401).
 */
export async function privyIdentity(accessToken: unknown, identityToken?: unknown, options: VerifyOptions = {}): Promise<PrivyIdentity | null> {
  const access = await verify(accessToken, 'access', options);
  if (!access) return null;
  let linked: ReturnType<typeof linkedFromClaims> = null;
  if (identityToken !== undefined && identityToken !== null && identityToken !== '') {
    const identity = await verify(identityToken, 'identity', options);
    if (!identity || identity.sub !== access.sub) return null;
    linked = linkedFromClaims(identity);
    if (!linked) return null;
  }
  return {
    userId: String(access.sub),
    sessionId: String((access as { sid?: unknown }).sid),
    issuedAt: Number(access.iat) || 0,
    wallets: linked?.wallets ?? null,
    methods: linked?.methods ?? null,
  };
}

/** True when Privy issued the token within `seconds`. */
export const isFresh = (identity: Pick<PrivyIdentity, 'issuedAt'>, seconds = 600, now = Date.now()) => identity.issuedAt > 0 && now / 1000 - identity.issuedAt <= seconds;
