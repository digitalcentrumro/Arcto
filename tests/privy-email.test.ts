import { afterEach, describe, expect, it } from 'vitest';
import { privyUser, setPrivyFetchForTests, verifiedEmailsFrom } from '../src/server/privy-api';
import {
  hasVerifiedEmail, normalizeEmail, primaryVerifiedEmail, PrivyUnavailable, setPrivyEmailLookupForTests, verifiedEmails,
} from '../src/server/privy-email';

afterEach(() => {
  setPrivyEmailLookupForTests(null);
  setPrivyFetchForTests(null);
  delete process.env.PRIVY_APP_SECRET_PERPS;
  delete process.env.PUBLIC_PRIVY_APP_ID_PERPS;
});

describe('verifiedEmailsFrom', () => {
  it('reads email and Google logins, email first, lower-case, once each', () => {
    expect(verifiedEmailsFrom([
      { type: 'google_oauth', email: 'Me@Gmail.com', subject: '1' },
      { type: 'wallet', address: '0xabc' },
      { type: 'email', address: ' Owner@Arcto.Markets ' },
      { type: 'google_oauth', email: 'owner@arcto.markets' },
    ])).toEqual(['owner@arcto.markets', 'me@gmail.com']);
  });

  it('accepts the identity token form (a JSON string) and ignores junk', () => {
    expect(verifiedEmailsFrom(JSON.stringify([{ type: 'email', address: 'a@b.co' }]))).toEqual(['a@b.co']);
    expect(verifiedEmailsFrom('not json')).toEqual([]);
    expect(verifiedEmailsFrom(null)).toEqual([]);
    expect(verifiedEmailsFrom([{ type: 'email', address: 'no-at-sign' }, { type: 'email' }, null, 'x'])).toEqual([]);
    // A wallet address is never read as an email.
    expect(verifiedEmailsFrom([{ type: 'wallet', address: 'a@b.co' }])).toEqual([]);
  });
});

describe('privyUser emails', () => {
  it('come back from Privy REST', async () => {
    process.env.PRIVY_APP_SECRET_PERPS = 'secret';
    process.env.PUBLIC_PRIVY_APP_ID_PERPS = 'app';
    setPrivyFetchForTests(async () => Response.json({ id: 'did:privy:u1', linked_accounts: [{ type: 'email', address: 'x@y.io' }], mfa_methods: [] }));
    expect((await privyUser('did:privy:u1'))?.emails).toEqual(['x@y.io']);
  });
});

describe('privy-email', () => {
  it('normalizes one address only', () => {
    expect(normalizeEmail('  Owner@Example.COM ')).toBe('owner@example.com');
    expect(normalizeEmail('a@b.co,c@d.co')).toBe('');
    expect(normalizeEmail('')).toBe('');
    expect(normalizeEmail(undefined)).toBe('');
  });

  it('matches the expected address against verified ones', async () => {
    setPrivyEmailLookupForTests(async () => ['owner@arcto.markets', 'me@gmail.com']);
    expect(await hasVerifiedEmail('did:privy:u1', 'OWNER@arcto.markets')).toBe(true);
    expect(await hasVerifiedEmail('did:privy:u1', 'me@gmail.com')).toBe(true);
    expect(await hasVerifiedEmail('did:privy:u1', 'other@arcto.markets')).toBe(false);
    expect(await hasVerifiedEmail('did:privy:u1', '')).toBe(false);
    expect(await hasVerifiedEmail('did:privy:u1', undefined)).toBe(false);
    expect(await primaryVerifiedEmail('did:privy:u1')).toBe('owner@arcto.markets');
  });

  it('caches for a few minutes, then asks again', async () => {
    let calls = 0;
    setPrivyEmailLookupForTests(async () => { calls += 1; return [`v${calls}@x.io`]; });
    expect(await verifiedEmails('did:privy:u2', 0)).toEqual(['v1@x.io']);
    expect(await verifiedEmails('did:privy:u2', 60_000)).toEqual(['v1@x.io']);
    expect(await verifiedEmails('did:privy:u2', 6 * 60_000)).toEqual(['v2@x.io']);
    expect(calls).toBe(2);
  });

  it('no Privy secret (local dev): no emails, never a match', async () => {
    setPrivyEmailLookupForTests(async () => undefined);
    expect(await primaryVerifiedEmail('did:privy:u3')).toBeNull();
    expect(await hasVerifiedEmail('did:privy:u3', 'owner@arcto.markets')).toBe(false);
  });

  it('fails closed when Privy is down', async () => {
    setPrivyEmailLookupForTests(async () => { throw new PrivyUnavailable(); });
    await expect(hasVerifiedEmail('did:privy:u4', 'owner@arcto.markets')).rejects.toBeInstanceOf(PrivyUnavailable);
  });
});
