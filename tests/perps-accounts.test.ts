import { beforeEach, describe, expect, it, vi } from 'vitest';

// Never a real database: every rule runs on the in-memory store.
vi.mock('../src/server/db', () => ({ database: () => null, ensureDatabaseSchema: async () => undefined, normalizeAccountAddress: (a: string) => a.toLowerCase() }));

const {
  changeUsername, checkUsernameAvailable, cleanEventDetail, deviceLabel, exchangeSession, hashToken, isPerpsRequest, memoryPerpsStore,
  mfaDevTrust, mfaOnForAction, perpsSessionCookies, perpsSessionToken, readSmallJson, renewedExpiry, revokeSessions, sessionPublicId,
  signInMethodsFrom, suggestedUsername, syncMfa, PERPS_ACCOUNT_SCHEMA_SQL, PERPS_SESSION_COOKIE, PERPS_SESSION_COOKIE_SECURE, PERPS_SESSION_SECONDS,
} = await import('../src/server/perps-accounts');
const { PrivyUnavailable } = await import('../src/server/privy-api');
type Identity = import('../src/server/privy-auth').PrivyIdentity;

const DAY = 86_400_000;
const DID = 'did:privy:user1';
const ADDR = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';

const wallet = (address: string, client = 'privy') => ({ address, namespace: 'eip155' as const, embedded: client === 'privy', walletClient: client, index: 0 });
const identity = (over: Partial<Identity> = {}): Identity => ({
  userId: DID, sessionId: 'sid-1', issuedAt: Math.floor(Date.now() / 1000), wallets: [wallet(ADDR)], methods: ['email', 'wallet'], ...over,
});
let store: ReturnType<typeof memoryPerpsStore>;
const deps = (over: Record<string, unknown> = {}) => ({
  store, privyUser: async () => undefined, isSanctioned: async () => false, device: 'Chrome on Windows', country: 'DE', ...over,
});

beforeEach(() => { store = memoryPerpsStore(); });

describe('sign-in exchange', () => {
  it('creates a new account on the embedded wallet and a 7-day session', async () => {
    const result = await exchangeSession(identity(), deps());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.created).toBe(true);
    expect(result.account.address).toBe(ADDR);
    expect(result.account.security.signInMethods).toEqual(['email']);
    expect(result.suggested).toMatch(/^[a-z]+_[a-z]+\d+$/);
    expect(result.expiresAt.getTime() - Date.now()).toBeGreaterThan(PERPS_SESSION_SECONDS * 1000 - 5_000);
    expect(store.sessionRows).toHaveLength(1);
    expect(store.sessionRows[0]).toMatchObject({ address: ADDR, did: DID, sid: 'sid-1', tokenHash: hashToken(result.token) });
    expect(store.eventLog.map((e) => e.kind)).toEqual(['signin_new_device']);
  });

  it('same DID → same account and address; a known device logs no new-device event', async () => {
    await exchangeSession(identity(), deps());
    const again = await exchangeSession(identity(), deps());
    expect(again.ok && again.created).toBe(false);
    expect(again.ok && again.account.address).toBe(ADDR);
    expect(store.accounts).toHaveLength(1);
    expect(store.eventLog.filter((e) => e.kind === 'signin_new_device')).toHaveLength(1);
  });

  it('replaces the session the request already carried', async () => {
    const first = await exchangeSession(identity(), deps());
    if (!first.ok) throw new Error('first sign-in failed');
    await exchangeSession(identity(), deps({ previousTokenHash: hashToken(first.token) }));
    expect(store.sessionRows).toHaveLength(1);
  });

  it('refuses a DID whose verified wallet differs from the stored one, and logs it', async () => {
    await exchangeSession(identity(), deps());
    const notifyOwner = vi.fn(async () => true);
    const result = await exchangeSession(identity({ wallets: [wallet(OTHER)] }), deps({ notifyOwner }));
    expect(result).toMatchObject({ ok: false, status: 409 });
    expect(store.eventLog.at(-1)).toMatchObject({ kind: 'wallet_mismatch', address: ADDR });
    expect(notifyOwner).toHaveBeenCalled();
  });

  it('an existing account keeps its stored wallet whatever the wallet indexes say (phase 6 review #2)', async () => {
    const indexed = (address: string, index: number | null, embedded = true) => ({ address, namespace: 'eip155' as const, embedded, walletClient: 'privy', index });
    // New account: lowest index; a wallet without an index is never taken for index 0.
    const first = await exchangeSession(identity({ wallets: [indexed(OTHER, null), indexed(ADDR, 0)] }), deps());
    expect(first.ok && first.created && first.account.address).toBe(ADDR);
    // Later tokens list another wallet first or with a lower index, or the stored one without an index: still the stored one.
    for (const wallets of [[indexed(OTHER, 0), indexed(ADDR, 1)], [indexed(OTHER, 0), indexed(ADDR, null)], [indexed(ADDR, null)]]) {
      const again = await exchangeSession(identity({ wallets }), deps());
      expect(again.ok && !again.created && again.account.address).toBe(ADDR);
    }
    // Via Privy REST (no identity token) the full wallet list is used too.
    const viaRest = await exchangeSession(identity({ wallets: null, methods: null }), deps({
      privyUser: async () => ({ embeddedWallet: OTHER, wallets: [indexed(OTHER, 0), indexed(ADDR, 3)], mfaMethods: [], methods: [] }),
    }));
    expect(viaRest.ok && viaRest.account.address).toBe(ADDR);
    // Not listed as a created wallet (imported / external / gone): refused as a mismatch, never switched.
    expect(await exchangeSession(identity({ wallets: [indexed(OTHER, 0), indexed(ADDR, 1, false)] }), deps())).toMatchObject({ ok: false, status: 409 });
    expect(store.eventLog.at(-1)).toMatchObject({ kind: 'wallet_mismatch', address: ADDR });
    expect(store.accounts).toHaveLength(1);
  });

  it('refuses an address that another DID (or an old account) owns', async () => {
    await exchangeSession(identity({ userId: 'did:privy:other' }), deps());
    expect(await exchangeSession(identity(), deps())).toMatchObject({ ok: false, status: 409 });
  });

  it('no embedded wallet yet → 409 retry; external wallets never count', async () => {
    expect(await exchangeSession(identity({ wallets: [] }), deps())).toMatchObject({ ok: false, status: 409, retry: true });
    expect(await exchangeSession(identity({ wallets: [wallet(OTHER, 'metamask')] }), deps())).toMatchObject({ ok: false, status: 409, retry: true });
    expect(store.accounts).toHaveLength(0);
  });

  it('without an identity token, reads the wallet from Privy REST; 503 without the secret; Privy down propagates', async () => {
    expect(await exchangeSession(identity({ wallets: null, methods: null }), deps())).toMatchObject({ ok: false, status: 503 });
    const viaRest = await exchangeSession(identity({ wallets: null, methods: null }), deps({
      privyUser: async () => ({ embeddedWallet: ADDR, mfaMethods: ['totp'], methods: ['google_oauth'] }),
    }));
    expect(viaRest.ok && viaRest.account).toMatchObject({ address: ADDR, mfaOn: true });
    await expect(exchangeSession(identity({ userId: 'did:privy:x', wallets: null }), deps({ privyUser: async () => { throw new PrivyUnavailable(); } })))
      .rejects.toBeInstanceOf(PrivyUnavailable);
  });

  it('ignores any address the client sent (only the verified identity is an input)', async () => {
    const result = await exchangeSession({ ...identity(), address: OTHER } as Identity, deps());
    expect(result.ok && result.account.address).toBe(ADDR);
  });

  it('refuses sanctioned wallets (and fails open when screening is down)', async () => {
    expect(await exchangeSession(identity(), deps({ isSanctioned: async () => true }))).toMatchObject({ ok: false, status: 403 });
    expect((await exchangeSession(identity(), deps({ isSanctioned: async () => { throw new Error('down'); } }))).ok).toBe(true);
  });

  it('a token issued before "sign out everywhere" → 401 revoked; a newer token or the exempt device passes', async () => {
    await exchangeSession(identity(), deps());
    const past = Math.floor(Date.now() / 1000) - 3600;
    await store.applyRevocation(ADDR, { revokeSids: [], moveEpoch: true, exemptSid: null });
    expect(await exchangeSession(identity({ issuedAt: past, sessionId: 'sid-2' }), deps())).toMatchObject({ ok: false, status: 401, revoked: true });
    expect((await exchangeSession(identity({ issuedAt: Math.floor(Date.now() / 1000) + 5, sessionId: 'sid-3' }), deps())).ok).toBe(true);
    await store.setSecurity(ADDR, { epochExemptSid: 'sid-4' });
    expect((await exchangeSession(identity({ issuedAt: past, sessionId: 'sid-4' }), deps())).ok).toBe(true);
  });
});

describe('sign out (Security page)', () => {
  async function devices() {
    const a = await exchangeSession(identity({ sessionId: 'sid-a' }), deps());
    const b = await exchangeSession(identity({ sessionId: 'sid-b' }), deps());
    const c = await exchangeSession(identity({ sessionId: 'sid-c' }), deps());
    if (!a.ok || !b.ok || !c.ok) throw new Error('sign-in failed');
    const current = (await store.sessionByHash(hashToken(a.token), new Date()))!;
    return { a, b, c, current };
  }

  it('revoke-others keeps this device, refuses the others’ Privy sessions, and moves the epoch', async () => {
    const { current } = await devices();
    const result = await revokeSessions(store, current, 'revoke-others', null);
    expect(result).toMatchObject({ ok: true, revoked: 2, signedOutHere: false });
    expect(store.sessionRows.map((s) => s.sid)).toEqual(['sid-a']);
    expect(store.accounts[0].sessionEpoch).not.toBeNull();
    // A signed-out device can't silently sign in again, even with a fresh token from Privy.
    const future = Math.floor(Date.now() / 1000) + 60;
    expect(await exchangeSession(identity({ sessionId: 'sid-b', issuedAt: future }), deps())).toMatchObject({ ok: false, revoked: true });
    expect((await exchangeSession(identity({ sessionId: 'sid-a', issuedAt: Math.floor(Date.now() / 1000) - 100 }), deps())).ok).toBe(true);
    expect(store.eventLog.at(-1)?.kind === 'sessions_revoked' || store.eventLog.some((e) => e.kind === 'sessions_revoked')).toBe(true);
  });

  it('every use of a session checks revocation: revoked sid, made before the epoch (unless exempt), 30-day cap', async () => {
    const { a, b, c } = await devices();
    const live = (token: string, now = new Date()) => store.sessionByHash(hashToken(token), now);
    expect(await live(b.token)).not.toBeNull();
    await store.applyRevocation(ADDR, { revokeSids: ['sid-b'], moveEpoch: false, exemptSid: null });
    expect(await live(b.token)).toBeNull();
    await new Promise((r) => setTimeout(r, 5));
    await store.applyRevocation(ADDR, { revokeSids: [], moveEpoch: true, exemptSid: 'sid-a' });
    expect(await live(a.token)).not.toBeNull();
    expect(await live(c.token)).toBeNull();
    // 30 days after sign-in a session is over, whatever its expiry says.
    const row = store.sessionRows.find((s) => s.tokenHash === hashToken(a.token))!;
    row.expiresAt = new Date(Date.now() + 40 * DAY);
    expect(await live(a.token, new Date(Date.now() + 31 * DAY))).toBeNull();
  });

  it('revoke-others also revokes Privy sids seen lately without a live session', async () => {
    const { current } = await devices();
    // sid-old signed in before; its session is gone, but Privy may still hold that login.
    await store.noteSeenSid(ADDR, 'sid-old');
    await revokeSessions(store, current, 'revoke-others', null);
    const account = (await store.accountByDid(DID))!;
    expect(account.security.revokedSids).toEqual(expect.arrayContaining(['sid-b', 'sid-c', 'sid-old']));
    expect(account.security.revokedSids).not.toContain('sid-a');
    expect(account.security.epochExemptSid).toBe('sid-a');
    expect(await exchangeSession(identity({ sessionId: 'sid-old' }), deps())).toMatchObject({ ok: false, revoked: true });
    expect(await store.sessionByHash(current.tokenHash, new Date())).not.toBeNull();
  });

  it('keeps the revoked and seen lists bounded and without duplicates', async () => {
    await exchangeSession(identity(), deps());
    for (let i = 0; i < 120; i++) await store.applyRevocation(ADDR, { revokeSids: [`s${i}`, `s${i}`], moveEpoch: false, exemptSid: null });
    for (let i = 0; i < 60; i++) await store.noteSeenSid(ADDR, `n${i % 55}`);
    const account = (await store.accountByDid(DID))!;
    expect(account.security.revokedSids).toHaveLength(100);
    expect(account.security.revokedSids?.at(-1)).toBe('s119');
    expect(new Set(account.security.seenSids).size).toBe(account.security.seenSids?.length);
    expect(account.security.seenSids!.length).toBeLessThanOrEqual(50);
  });

  it('revoke one by id; revoke-all signs this device out too', async () => {
    const { b, current } = await devices();
    const id = sessionPublicId(hashToken(b.token));
    expect(await revokeSessions(store, current, 'revoke', id)).toMatchObject({ ok: true, revoked: 1, signedOutHere: false });
    expect(await revokeSessions(store, current, 'revoke', 'ffffffffffffffff')).toMatchObject({ ok: false, status: 404 });
    expect(await revokeSessions(store, current, 'revoke', 'bad')).toMatchObject({ ok: false, status: 400 });
    expect(await revokeSessions(store, current, 'revoke-all', null)).toMatchObject({ ok: true, revoked: 2, signedOutHere: true });
    expect(store.sessionRows).toHaveLength(0);
  });
});

describe('usernames on the store', () => {
  async function account() {
    const r = await exchangeSession(identity(), deps());
    if (!r.ok) throw new Error('sign-in failed');
    return () => store.accountByDid(DID).then((a) => a!);
  }

  it('first pick, then one free change, then a 30-day cooldown', async () => {
    const get = await account();
    const t0 = new Date();
    expect(await changeUsername(store, await get(), 'Frost_Orca', {}, t0)).toMatchObject({ ok: true, username: 'frost_orca', canChangeUsernameAt: null });
    expect(store.eventLog.at(-1)?.kind).toBe('username_set');
    const t1 = new Date(t0.getTime() + 1000);
    const changed = await changeUsername(store, await get(), 'frost_orca2', {}, t1);
    expect(changed).toMatchObject({ ok: true, username: 'frost_orca2' });
    expect(changed.ok && changed.canChangeUsernameAt).toBe(new Date(t1.getTime() + 30 * DAY).toISOString());
    expect(store.eventLog.at(-1)?.kind).toBe('username_changed');
    const tooSoon = await changeUsername(store, await get(), 'frost_orca3', {}, new Date(t1.getTime() + 5 * DAY));
    expect(tooSoon).toMatchObject({ ok: false, status: 429 });
    expect(tooSoon.ok === false && tooSoon.nextAt).toBe(new Date(t1.getTime() + 30 * DAY).toISOString());
    expect(await changeUsername(store, await get(), 'frost_orca3', {}, new Date(t1.getTime() + 31 * DAY))).toMatchObject({ ok: true });
  });

  it('400 on a broken rule or a reserved word; same name is a no-op', async () => {
    const get = await account();
    expect(await changeUsername(store, await get(), 'ab')).toMatchObject({ ok: false, status: 400 });
    expect(await changeUsername(store, await get(), 'calls')).toMatchObject({ ok: false, status: 400 });
    await changeUsername(store, await get(), 'valid_name');
    expect(await changeUsername(store, await get(), 'VALID_NAME')).toMatchObject({ ok: true, username: 'valid_name' });
  });

  it('unique without regard to case → 409, and a released name is held 30 days for its old owner only', async () => {
    const get = await account();
    await changeUsername(store, await get(), 'polar_fox');
    await exchangeSession(identity({ userId: 'did:privy:two', wallets: [wallet(OTHER)], sessionId: 'sid-z' }), deps());
    const other = async () => (await store.accountByDid('did:privy:two'))!;
    expect(await changeUsername(store, await other(), 'POLAR_FOX')).toMatchObject({ ok: false, status: 409 });
    expect(await checkUsernameAvailable(store, await other(), 'polar_fox')).toMatchObject({ available: false });
    const t = new Date();
    await changeUsername(store, await get(), 'polar_fox2', {}, t);
    expect(await changeUsername(store, await other(), 'polar_fox', {}, new Date(t.getTime() + 10 * DAY))).toMatchObject({ ok: false, status: 409 });
    expect(await changeUsername(store, await other(), 'polar_fox', {}, new Date(t.getTime() + 31 * DAY))).toMatchObject({ ok: true });
  });

  it('a concurrent claim that hits the unique index → 409', async () => {
    const get = await account();
    store.failNextSetUsername = true;
    expect(await changeUsername(store, await get(), 'quiet_owl')).toMatchObject({ ok: false, status: 409 });
  });

  it('suggests a free name', async () => {
    await account();
    const name = await suggestedUsername(store, ADDR);
    expect(name).toMatch(/^[a-z]+_[a-z]+\d+$/);
  });
});

describe('2FA', () => {
  async function account() {
    await exchangeSession(identity(), deps());
    return (await store.accountByDid(DID))!;
  }
  const rest = (mfaMethods: Array<'totp' | 'passkey'>) => async () => ({ embeddedWallet: ADDR, mfaMethods, methods: [] });

  it('without the secret: fails closed (503) unless local dev; local dev trusts the body', async () => {
    const a = await account();
    expect(await syncMfa(a, { on: true }, { store, privyUser: async () => undefined, devTrust: false })).toMatchObject({ ok: false, status: 503 });
    expect(await syncMfa(a, { on: true, methods: ['passkey', 'sms'] }, { store, privyUser: async () => undefined, devTrust: true })).toMatchObject({ ok: true, on: true, methods: ['passkey'] });
    expect(store.eventLog.at(-1)?.kind).toBe('mfa_on');
  });

  it('reads Privy REST, logs on/off only on change; Privy down propagates', async () => {
    let a = await account();
    await syncMfa(a, {}, { store, privyUser: rest(['totp']), devTrust: false });
    a = (await store.accountByDid(DID))!;
    expect(a.mfaOn).toBe(true);
    await syncMfa(a, { on: false }, { store, privyUser: rest(['totp']), devTrust: false });
    expect(store.eventLog.filter((e) => e.kind === 'mfa_on')).toHaveLength(1);
    a = (await store.accountByDid(DID))!;
    await syncMfa(a, {}, { store, privyUser: rest([]), devTrust: false });
    expect(store.eventLog.at(-1)?.kind).toBe('mfa_off');
    await expect(syncMfa(a, {}, { store, privyUser: async () => { throw new PrivyUnavailable(); }, devTrust: false })).rejects.toBeInstanceOf(PrivyUnavailable);
  });

  it('for the Auto key: Privy decides; without the secret it refuses unless local dev, which uses the stored flag', async () => {
    const a = await account();
    expect(await mfaOnForAction(a, { privyUser: rest(['passkey']), devTrust: false })).toBe(true);
    expect(await mfaOnForAction(a, { privyUser: rest([]), devTrust: true })).toBe(false);
    expect(await mfaOnForAction({ ...a, mfaOn: true }, { privyUser: async () => undefined, devTrust: false })).toBe(false);
    expect(await mfaOnForAction({ ...a, mfaOn: true }, { privyUser: async () => undefined, devTrust: true })).toBe(true);
  });
});

describe('cookies, site and small helpers', () => {
  it('the perps cookie is host-only, HttpOnly, SameSite=Strict; on https Secure and "__Host-"', () => {
    const [line] = perpsSessionCookies(new URL('https://app.arcto.markets/api/perps-account/session'), 'tok_abc');
    expect(line.startsWith(`${PERPS_SESSION_COOKIE_SECURE}=tok_abc;`)).toBe(true);
    expect(PERPS_SESSION_COOKIE_SECURE).toBe('__Host-arcto_perps_session');
    for (const part of ['HttpOnly', 'SameSite=Strict', 'Secure', 'Path=/', `Max-Age=${PERPS_SESSION_SECONDS}`]) expect(line).toContain(part);
    expect(line).not.toMatch(/Domain=/i);
    const [local] = perpsSessionCookies(new URL('http://localhost:4321/'), 'x');
    expect(local.startsWith(`${PERPS_SESSION_COOKIE}=x;`)).toBe(true);
    expect(local).not.toContain('Secure');
    const cleared = perpsSessionCookies(new URL('https://app.arcto.markets/'), '');
    expect(cleared).toHaveLength(2);
    expect(cleared.every((l) => l.includes('Max-Age=0') && !/Domain=/i.test(l))).toBe(true);
  });

  it('reads the last copy of the right cookie: "__Host-" only on https, the plain name on http', () => {
    const https = (cookie: string) => perpsSessionToken(new Request('https://app.arcto.markets/', { headers: { cookie } }));
    expect(https(`arcto_session=aaa; ${PERPS_SESSION_COOKIE_SECURE}=one; ${PERPS_SESSION_COOKIE_SECURE}=two`)).toBe('two');
    // A plain-named cookie (could be planted for .arcto.markets by another subdomain) is ignored on https.
    expect(https(`${PERPS_SESSION_COOKIE}=planted`)).toBe('');
    expect(https('arcto_session=aaa')).toBe('');
    expect(perpsSessionToken(new Request('http://localhost:4321/', { headers: { cookie: `${PERPS_SESSION_COOKIE}=dev` } }))).toBe('dev');
  });

  it('renews 7 days at a time but never past 30 days after sign-in', () => {
    const now = new Date();
    expect(renewedExpiry(now, now).getTime()).toBe(now.getTime() + PERPS_SESSION_SECONDS * 1000);
    const old = new Date(now.getTime() - 28 * DAY);
    expect(renewedExpiry(old, now).getTime()).toBe(old.getTime() + 30 * DAY);
  });

  it('2FA dev trust only outside production on a local host', () => {
    expect(mfaDevTrust(new URL('http://localhost:4321/'))).toBe(true);
    expect(mfaDevTrust(new URL('https://app.arcto.markets/'))).toBe(false);
    vi.stubEnv('NODE_ENV', 'production');
    try { expect(mfaDevTrust(new URL('http://localhost:4321/'))).toBe(false); } finally { vi.unstubAllEnvs(); }
  });

  it('reads only JSON object bodies', async () => {
    const req = (type: string | null, body = '{"a":1}') => new Request('https://app.arcto.markets/x', { method: 'POST', body, headers: type ? { 'content-type': type } : {} });
    expect(await readSmallJson(req('application/json'))).toEqual({ a: 1 });
    expect(await readSmallJson(req('application/json; charset=utf-8'))).toEqual({ a: 1 });
    expect(await readSmallJson(req('text/plain'))).toBeNull();
    expect(await readSmallJson(req(null))).toBeNull();
    expect(await readSmallJson(req('application/json', '[1]'))).toBeNull();
  });

  it('knows the perps site: perps host, or local with ?site=app or the site cookie', () => {
    const is = (url: string, cookie = '') => isPerpsRequest(new URL(url), new Request(url, { headers: cookie ? { cookie } : {} }));
    expect(is('https://app.arcto.markets/api/perps-account/me')).toBe(true);
    expect(is('https://arcto.markets/api/perps-account/me')).toBe(false);
    expect(is('https://arcto.markets/api/perps-account/me')).toBe(false);
    expect(is('https://arcto.markets/api/perps-account/me?site=app')).toBe(false);
    expect(is('http://localhost:4321/api/perps-account/me?site=app')).toBe(true);
    expect(is('http://localhost:4321/api/perps-account/me', 'arcto_site=app')).toBe(true);
    expect(is('http://localhost:4321/api/perps-account/me?site=main')).toBe(false);
  });

  it('device labels, sign-in methods, event details', () => {
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36')).toBe('Chrome on Windows');
    expect(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1')).toBe('Safari on iOS');
    expect(signInMethodsFrom(['wallet', 'google_oauth', 'email'])).toEqual(['email', 'google']);
    expect(cleanEventDetail({ amount: 12.5, to: '0xabc', nested: { a: 1 }, 'bad key': 1, ok: true })).toEqual({ amount: 12.5, to: '0xabc', ok: true });
    expect(cleanEventDetail([1, 2])).toBeNull();
  });

  it('the schema is additive and idempotent only', () => {
    expect(PERPS_ACCOUNT_SCHEMA_SQL).not.toMatch(/\b(DROP|TRUNCATE|DELETE|UPDATE|RENAME)\b/i);
    for (const line of PERPS_ACCOUNT_SCHEMA_SQL.split(';').map((s) => s.trim()).filter(Boolean)) {
      expect(line).toMatch(/IF NOT EXISTS/);
    }
  });
});
