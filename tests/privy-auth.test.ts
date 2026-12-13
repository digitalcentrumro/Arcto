import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from 'jose';
import { embeddedEvmAddress, isEmbeddedEvmOf, linkedFromClaims, privyIdentity, privyAppId, PrivyUnavailable as KeysUnavailable } from '../src/server/privy-auth';
import { parseMfaMethods, privyMfaOn, privyServerConfigured, privyUser, PrivyUnavailable, setPrivyFetchForTests } from '../src/server/privy-api';

const PERPS_APP = 'cmx5ktl4y00ep0gkzwgvy5fq4';
const SWAPS_APP = 'cmx5kuhnm017k0hgw1zywjxou';
const DID = 'did:privy:abc123';
const EMBEDDED = '0x1111111111111111111111111111111111111111';
const EXTERNAL = '0x2222222222222222222222222222222222222222';

let keys: JWTVerifyGetKey;
let privateKey: CryptoKey;
let otherKey: CryptoKey;

beforeAll(async () => {
  const pair = await generateKeyPair('ES256', { extractable: true });
  privateKey = pair.privateKey as CryptoKey;
  const jwk = await exportJWK(pair.publicKey);
  keys = createLocalJWKSet({ keys: [{ ...jwk, kid: 'k1', alg: 'ES256' }] });
  otherKey = (await generateKeyPair('ES256')).privateKey as CryptoKey;
});

type Claims = Record<string, unknown>;
async function token(claims: Claims, options: { aud?: string; sub?: string; exp?: string | number; key?: CryptoKey; iss?: string; iat?: number | null } = {}) {
  const jwt = new SignJWT(claims)
    .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
    .setIssuer(options.iss ?? 'privy.io')
    .setAudience(options.aud ?? PERPS_APP)
    .setSubject(options.sub ?? DID)
    .setExpirationTime(options.exp ?? '1h');
  if (options.iat !== null) jwt.setIssuedAt(options.iat);
  return jwt.sign(options.key ?? privateKey);
}
const access = (o: Parameters<typeof token>[1] = {}) => token({ sid: 'sess-1' }, o);
const linked = [
  { type: 'email', address: 'a@b.c' },
  { type: 'wallet', address: EXTERNAL, chain_type: 'ethereum', wallet_client_type: 'metamask' },
  { type: 'wallet', address: EMBEDDED.toUpperCase().replace('0X', '0x'), chain_type: 'ethereum', wallet_client_type: 'privy', wallet_index: 0 },
  { type: 'wallet', address: 'So11111111111111111111111111111111111111112', chain_type: 'solana', wallet_client_type: 'privy' },
];
const identity = (o: Parameters<typeof token>[1] = {}, accounts: unknown = JSON.stringify(linked)) => token({ linked_accounts: accounts }, o);
const opts = () => ({ appId: PERPS_APP, keys });

describe('privy-auth: token checks against the perps app', () => {
  it('accepts a valid access token and reads the embedded wallet from the identity token', async () => {
    const id = await privyIdentity(await access(), await identity(), opts());
    expect(id).not.toBeNull();
    expect(id!.userId).toBe(DID);
    expect(id!.sessionId).toBe('sess-1');
    expect(id!.issuedAt).toBeGreaterThan(0);
    expect(embeddedEvmAddress(id!.wallets)).toBe(EMBEDDED);
    expect(id!.methods).toContain('email');
  });

  it('accepts an access token alone (wallets unknown)', async () => {
    const id = await privyIdentity(await access(), undefined, opts());
    expect(id?.wallets).toBeNull();
  });

  it('refuses a token for another app (swaps app id as audience)', async () => {
    expect(await privyIdentity(await access({ aud: SWAPS_APP }), undefined, opts())).toBeNull();
    expect(await privyIdentity(await access(), await identity({ aud: SWAPS_APP }), opts())).toBeNull();
  });

  it('refuses an identity token used as the access token, and an access token used as the identity token', async () => {
    expect(await privyIdentity(await identity(), undefined, opts())).toBeNull();
    expect(await privyIdentity(await access(), await access(), opts())).toBeNull();
  });

  it('refuses a mismatched sub between the two tokens', async () => {
    expect(await privyIdentity(await access(), await identity({ sub: 'did:privy:someone-else' }), opts())).toBeNull();
  });

  it('refuses expired tokens, wrong issuer, wrong key and non-Privy subjects', async () => {
    const past = Math.floor(Date.now() / 1000) - 120;
    expect(await privyIdentity(await access({ exp: past }), undefined, opts())).toBeNull();
    expect(await privyIdentity(await access({ iss: 'evil.io' }), undefined, opts())).toBeNull();
    expect(await privyIdentity(await access({ key: otherKey }), undefined, opts())).toBeNull();
    expect(await privyIdentity(await access({ sub: 'user-1' }), undefined, opts())).toBeNull();
    expect(await privyIdentity('not.a.token', undefined, opts())).toBeNull();
    expect(await privyIdentity(12, undefined, opts())).toBeNull();
  });

  it('needs iat, and refuses tokens older than the max age even when exp is later (access 2 h, identity 24 h)', async () => {
    expect(await privyIdentity(await access({ iat: null }), undefined, opts())).toBeNull();
    const now = Math.floor(Date.now() / 1000);
    expect(await privyIdentity(await access({ iat: now - 3 * 3600, exp: now + 3600 }), undefined, opts())).toBeNull();
    expect(await privyIdentity(await access({ iat: now - 3600, exp: now + 3600 }), undefined, opts())).not.toBeNull();
    expect(await privyIdentity(await access(), await identity({ iat: now - 25 * 3600, exp: now + 3600 }), opts())).toBeNull();
    expect(await privyIdentity(await access(), await identity({ iat: now - 20 * 3600, exp: now + 3600 }), opts())).not.toBeNull();
    // 30 s clock tolerance.
    expect(await privyIdentity(await access({ exp: now - 10 }), undefined, opts())).not.toBeNull();
  });

  it('a key set that can’t be read is "unavailable" (503), not "bad token" (401)', async () => {
    const t = await access();
    const network = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof keys;
    await expect(privyIdentity(t, undefined, { appId: PERPS_APP, keys: network })).rejects.toBeInstanceOf(KeysUnavailable);
    const { errors } = await import('jose');
    const timeout = (async () => { throw new errors.JWKSTimeout(); }) as unknown as typeof keys;
    await expect(privyIdentity(t, undefined, { appId: PERPS_APP, keys: timeout })).rejects.toBeInstanceOf(KeysUnavailable);
    const non200 = (async () => { throw new errors.JOSEError('Expected 200 OK from the JSON Web Key Set HTTP response'); }) as unknown as typeof keys;
    await expect(privyIdentity(t, undefined, { appId: PERPS_APP, keys: non200 })).rejects.toBeInstanceOf(KeysUnavailable);
    const noKey = (async () => { throw new errors.JWKSNoMatchingKey(); }) as unknown as typeof keys;
    expect(await privyIdentity(t, undefined, { appId: PERPS_APP, keys: noKey })).toBeNull();
    expect(PrivyUnavailable).toBe(KeysUnavailable);
  });

  it('refuses an access token without a session id', async () => {
    expect(await privyIdentity(await token({}), undefined, opts())).toBeNull();
  });

  it('parses linked_accounts given as a JSON string or as an array', async () => {
    const fromArray = await privyIdentity(await access(), await identity({}, linked), opts());
    expect(embeddedEvmAddress(fromArray!.wallets)).toBe(EMBEDDED);
    expect(linkedFromClaims({ linked_accounts: 'not json' })).toBeNull();
  });

  it('accepts the created wallets of newer Privy apps (privy-v2) and never an imported key', () => {
    const v2 = linkedFromClaims({ linked_accounts: [{ type: 'wallet', address: EMBEDDED, chain_type: 'ethereum', wallet_client_type: 'privy-v2', wallet_index: 0 }] });
    expect(embeddedEvmAddress(v2!.wallets)).toBe(EMBEDDED);
    const imported = linkedFromClaims({ linked_accounts: [{ type: 'wallet', address: EMBEDDED, chain_type: 'ethereum', wallet_client_type: 'privy', imported: true }] });
    expect(embeddedEvmAddress(imported!.wallets)).toBeNull();
    // Phase 6 review #6: Privy's connector type for an imported key counts the same as `imported: true`.
    const connector = linkedFromClaims({ linked_accounts: [
      { type: 'wallet', address: EMBEDDED, chain_type: 'ethereum', wallet_client_type: 'privy', wallet_index: 0, connector_type: 'embedded_imported' },
      { type: 'wallet', address: EXTERNAL, chain_type: 'ethereum', wallet_client_type: 'privy-v2', walletIndex: 1, connectorType: 'embedded_imported' },
    ] });
    expect(connector!.wallets.map((w) => w.embedded)).toEqual([false, false]);
    expect(embeddedEvmAddress(connector!.wallets)).toBeNull();
    expect(isEmbeddedEvmOf(connector!.wallets, EMBEDDED)).toBe(false);
    const plain = linkedFromClaims({ linked_accounts: [{ type: 'wallet', address: EMBEDDED, chain_type: 'ethereum', wallet_client_type: 'privy', connector_type: 'embedded' }] });
    expect(embeddedEvmAddress(plain!.wallets)).toBe(EMBEDDED);
  });

  it('a wallet without wallet_index is never taken for index 0 (phase 6 review #2)', () => {
    const mixed = linkedFromClaims({ linked_accounts: [
      { type: 'wallet', address: EXTERNAL, chain_type: 'ethereum', wallet_client_type: 'privy' }, // no index, listed first
      { type: 'wallet', address: EMBEDDED, chain_type: 'ethereum', wallet_client_type: 'privy', wallet_index: 0 },
    ] });
    expect(embeddedEvmAddress(mixed!.wallets)).toBe(EMBEDDED);
    const none = linkedFromClaims({ linked_accounts: [
      { type: 'wallet', address: EMBEDDED, chain_type: 'ethereum', wallet_client_type: 'privy' },
      { type: 'wallet', address: EXTERNAL, chain_type: 'ethereum', wallet_client_type: 'privy' },
    ] });
    expect(embeddedEvmAddress(none!.wallets)).toBe(EMBEDDED); // none indexed: the first listed
    expect(isEmbeddedEvmOf(mixed!.wallets, EXTERNAL.toUpperCase().replace('0X', '0x'))).toBe(true);
  });

  it('counts only Privy embedded Ethereum wallets', () => {
    const only = linkedFromClaims({ linked_accounts: linked });
    expect(embeddedEvmAddress(only!.wallets)).toBe(EMBEDDED);
    const noEmbedded = linkedFromClaims({ linked_accounts: [linked[1], linked[3]] });
    expect(embeddedEvmAddress(noEmbedded!.wallets)).toBeNull();
    const two = linkedFromClaims({ linked_accounts: [
      { type: 'wallet', address: EXTERNAL, chain_type: 'ethereum', wallet_client_type: 'privy', wallet_index: 1 },
      { type: 'wallet', address: EMBEDDED, chain_type: 'ethereum', wallet_client_type: 'privy', wallet_index: 0 },
    ] });
    expect(embeddedEvmAddress(two!.wallets)).toBe(EMBEDDED);
  });

  it('has no fallback to the old app id', () => {
    const before = process.env.PUBLIC_PRIVY_APP_ID_PERPS;
    process.env.PUBLIC_PRIVY_APP_ID_PERPS = '';
    try { expect(privyAppId('perps')).toBe(''); } finally { if (before === undefined) delete process.env.PUBLIC_PRIVY_APP_ID_PERPS; else process.env.PUBLIC_PRIVY_APP_ID_PERPS = before; }
  });
});

describe('privy-api: REST user', () => {
  const saved = { id: process.env.PUBLIC_PRIVY_APP_ID_PERPS, secret: process.env.PRIVY_APP_SECRET_PERPS };
  afterEach(() => {
    setPrivyFetchForTests(null);
    if (saved.id === undefined) delete process.env.PUBLIC_PRIVY_APP_ID_PERPS; else process.env.PUBLIC_PRIVY_APP_ID_PERPS = saved.id;
    if (saved.secret === undefined) delete process.env.PRIVY_APP_SECRET_PERPS; else process.env.PRIVY_APP_SECRET_PERPS = saved.secret;
  });
  const configure = () => { process.env.PUBLIC_PRIVY_APP_ID_PERPS = PERPS_APP; process.env.PRIVY_APP_SECRET_PERPS = 'test-secret'; };

  it('is undefined without the secret (dev)', async () => {
    process.env.PUBLIC_PRIVY_APP_ID_PERPS = PERPS_APP;
    process.env.PRIVY_APP_SECRET_PERPS = '';
    expect(privyServerConfigured()).toBe(false);
    expect(await privyUser(DID)).toBeUndefined();
    expect(await privyMfaOn(DID)).toBeUndefined();
  });

  it('reads the embedded wallet and 2FA methods with Basic auth', async () => {
    configure();
    let seen: { url: string; auth: string | null; app: string | null } | null = null;
    setPrivyFetchForTests((async (url: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      seen = { url: String(url), auth: headers.get('authorization'), app: headers.get('privy-app-id') };
      return Response.json({ id: DID, linked_accounts: linked, mfa_methods: [{ type: 'totp', verified_at: 1 }] });
    }) as typeof fetch);
    const user = await privyUser(DID);
    expect(user).toMatchObject({ embeddedWallet: EMBEDDED, mfaMethods: ['totp'], methods: ['email', 'wallet'] });
    expect(user?.wallets?.filter((w) => w.embedded && w.namespace === 'eip155').map((w) => w.address)).toEqual([EMBEDDED]);
    expect(seen!.url).toBe(`https://auth.privy.io/api/v1/users/${encodeURIComponent(DID)}`);
    expect(seen!.auth).toBe(`Basic ${Buffer.from(`${PERPS_APP}:test-secret`).toString('base64')}`);
    expect(seen!.app).toBe(PERPS_APP);
    expect(await privyMfaOn(DID)).toBe(true);
  });

  it('throws PrivyUnavailable when Privy is down or answers for someone else', async () => {
    configure();
    setPrivyFetchForTests((async () => new Response('nope', { status: 500 })) as typeof fetch);
    await expect(privyUser(DID)).rejects.toBeInstanceOf(PrivyUnavailable);
    setPrivyFetchForTests((async () => { throw new Error('network'); }) as typeof fetch);
    await expect(privyMfaOn(DID)).rejects.toBeInstanceOf(PrivyUnavailable);
    setPrivyFetchForTests((async () => Response.json({ id: 'did:privy:other', linked_accounts: [] })) as typeof fetch);
    await expect(privyUser(DID)).rejects.toBeInstanceOf(PrivyUnavailable);
  });

  it('parses 2FA methods as objects or strings and ignores unknown ones', () => {
    expect(parseMfaMethods([{ type: 'passkey' }, 'totp', { type: 'fax' }, null])).toEqual(['passkey', 'totp']);
    expect(parseMfaMethods(undefined)).toEqual([]);
  });
});
