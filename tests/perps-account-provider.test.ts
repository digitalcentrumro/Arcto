import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { PERPS_ACCOUNT_API } from '../src/components/perps-account/account-context';
import {
  perpsAppearance,
  perpsPrivyAppId,
  perpsPrivyConfig,
  PERPS_SIGNING_CHAIN_HEX,
  themeFromDocument,
} from '../src/components/perps-account/privy-perps-config';
import {
  classifyExchange,
  embeddedAddressOf,
  errorLine,
  exchangeSession,
  MESSAGES,
  mfaMethodsOf,
  parseSession,
  pickEmbeddedWallet,
  readSession,
  signInLabelOf,
  syncMfa,
  waitForPrivyWindow,
  waitUntil,
} from '../src/components/perps-account/session-exchange';

const ADDR = '0xAbCdEf0123456789aBCdEf0123456789AbCdEf01';
const addr = ADDR.toLowerCase();
const sessionBody = { address: ADDR, username: null, suggested: 'frost_orca42', mfaOn: false, expiresAt: '2026-12-12T00:00:00Z' };

type Call = { url: string; init?: RequestInit };
function fakeFetch(answers: Array<{ status: number; body?: unknown } | Error>) {
  const calls: Call[] = [];
  const impl = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const next = answers.shift();
    if (!next) throw new Error('no more answers');
    if (next instanceof Error) throw next;
    return { ok: next.status >= 200 && next.status < 300, status: next.status, json: async () => next.body };
  });
  return { impl, calls };
}

describe('perps Privy config', () => {
  it('uses the perps app id, else the old one', () => {
    expect(perpsPrivyAppId({ PUBLIC_PRIVY_APP_ID_PERPS: ' perps ', PUBLIC_PRIVY_APP_ID: 'old' })).toBe('perps');
    expect(perpsPrivyAppId({ PUBLIC_PRIVY_APP_ID: 'old' })).toBe('old');
    expect(perpsPrivyAppId({})).toBe('');
  });

  it('signs in with email or Google only and makes one EVM wallet', () => {
    const config = perpsPrivyConfig('dark', 'https://perps.example');
    expect(config.loginMethods).toEqual(['email', 'google']);
    expect(config.embeddedWallets?.ethereum?.createOnLogin).toBe('all-users');
    expect(config.embeddedWallets?.solana?.createOnLogin).toBe('off');
    expect(config.embeddedWallets?.showWalletUIs).toBe(false);
    expect(config.externalWallets).toBeUndefined();
    expect(config.walletConnectCloudProjectId).toBeUndefined();
    expect(config.mfa?.noPromptOnMfaRequired).toBe(false);
    expect(config.defaultChain?.id).toBe(42161);
    expect(PERPS_SIGNING_CHAIN_HEX).toBe('0xa4b1');
  });

  it('links no Terms or Privacy page (open source: there are none)', () => {
    const config = perpsPrivyConfig('light', 'http://localhost:4321');
    expect(config.legal).toBeUndefined();
  });

  it('uses the Arcto look per theme', () => {
    expect(perpsAppearance('dark', 'https://x.test')).toMatchObject({ accentColor: '#2F6BFF', logo: 'https://x.test/icons/logo-400.png', theme: '#262624' });
    expect(perpsAppearance('light', 'https://x.test')).toMatchObject({ accentColor: '#2F6BFF', logo: 'https://x.test/icons/logo-400-day.png', theme: 'light' });
  });

  it('reads the theme from html[data-theme]', () => {
    const doc = (theme?: string) => ({ documentElement: { dataset: theme ? { theme } : {} } }) as unknown as Document;
    expect(themeFromDocument(doc('light'))).toBe('light');
    expect(themeFromDocument(doc('dark'))).toBe('dark');
    expect(themeFromDocument(doc())).toBe('dark');
    expect(themeFromDocument(undefined)).toBe('dark');
  });
});

describe('session answers', () => {
  it('parses a session and lower-cases the address', () => {
    expect(parseSession(sessionBody)).toEqual({ address: addr, wallet: addr, username: null, suggested: 'frost_orca42', mfaOn: false, expiresAt: '2026-12-12T00:00:00Z' });
    expect(parseSession({ authenticated: false, address: ADDR })).toBeNull();
    expect(parseSession({ address: '0x123' })).toBeNull();
    expect(parseSession(null)).toBeNull();
  });

  it('classifies POST answers', () => {
    expect(classifyExchange(200, sessionBody)).toBe('ok');
    expect(classifyExchange(200, {})).toBe('error');
    expect(classifyExchange(409, { retry: true })).toBe('retry');
    expect(classifyExchange(409, { error: 'Taken.' })).toBe('error');
    expect(classifyExchange(401, { revoked: true })).toBe('revoked');
    expect(classifyExchange(401, {})).toBe('error');
  });

  it('keeps server errors to one short line', () => {
    expect(errorLine({ error: 'Not available here.' }, 'x')).toBe('Not available here.');
    expect(errorLine({ error: 'two\nlines' }, 'x')).toBe('x');
    expect(errorLine({ error: 'a'.repeat(200) }, 'x')).toBe('x');
    expect(errorLine(null, 'x')).toBe('x');
  });

  it('reads GET session', async () => {
    expect(await readSession(fakeFetch([{ status: 200, body: { authenticated: true, ...sessionBody } }]).impl)).toMatchObject({ kind: 'signed-in' });
    expect(await readSession(fakeFetch([{ status: 200, body: { authenticated: false } }]).impl)).toEqual({ kind: 'signed-out' });
    expect(await readSession(fakeFetch([{ status: 401, body: { revoked: true } }]).impl)).toEqual({ kind: 'revoked' });
    expect(await readSession(fakeFetch([{ status: 401, body: {} }]).impl)).toEqual({ kind: 'signed-out' });
    expect(await readSession(fakeFetch([new Error('offline')]).impl)).toEqual({ kind: 'error', message: MESSAGES.offline });
  });
});

describe('session exchange', () => {
  const tokens = async () => ({ accessToken: 'at', identityToken: 'it' });

  it('posts both tokens in the body, never an address', async () => {
    const { impl, calls } = fakeFetch([{ status: 200, body: sessionBody }]);
    const outcome = await exchangeSession({ fetchImpl: impl, getTokens: tokens, waitForWallet: async () => true, refreshUser: async () => null });
    expect(outcome).toMatchObject({ kind: 'ok', session: { address: addr } });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(PERPS_ACCOUNT_API.session);
    expect(calls[0].init?.method).toBe('POST');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ accessToken: 'at', identityToken: 'it' });
  });

  it('on 409 retry waits for the wallet, refreshes the user and tries once more', async () => {
    const { impl, calls } = fakeFetch([{ status: 409, body: { retry: true } }, { status: 200, body: sessionBody }]);
    const waitForWallet = vi.fn(async () => true);
    const refreshUser = vi.fn(async () => null);
    const outcome = await exchangeSession({ fetchImpl: impl, getTokens: tokens, waitForWallet, refreshUser });
    expect(outcome.kind).toBe('ok');
    expect(calls).toHaveLength(2);
    expect(waitForWallet).toHaveBeenCalledOnce();
    expect(refreshUser).toHaveBeenCalledOnce();
  });

  it('stops after the second 409', async () => {
    const { impl, calls } = fakeFetch([{ status: 409, body: { retry: true } }, { status: 409, body: { retry: true } }]);
    const outcome = await exchangeSession({ fetchImpl: impl, getTokens: tokens, waitForWallet: async () => false, refreshUser: async () => null });
    expect(outcome).toEqual({ kind: 'error', message: MESSAGES.noWallet, status: 409 });
    expect(calls).toHaveLength(2);
  });

  it('reports revoked sessions', async () => {
    const { impl } = fakeFetch([{ status: 401, body: { revoked: true } }]);
    expect(await exchangeSession({ fetchImpl: impl, getTokens: tokens, waitForWallet: async () => true, refreshUser: async () => null })).toEqual({ kind: 'revoked' });
  });

  it('fails without an access token, offline, or on server errors', async () => {
    const none = fakeFetch([]);
    expect(await exchangeSession({ fetchImpl: none.impl, getTokens: async () => ({ accessToken: null, identityToken: null }), waitForWallet: async () => true, refreshUser: async () => null }))
      .toEqual({ kind: 'error', message: MESSAGES.noToken });
    expect(none.calls).toHaveLength(0);
    const offline = fakeFetch([new Error('down')]);
    expect(await exchangeSession({ fetchImpl: offline.impl, getTokens: tokens, waitForWallet: async () => true, refreshUser: async () => null }))
      .toMatchObject({ kind: 'error', message: MESSAGES.offline });
    const sanctioned = fakeFetch([{ status: 403, body: { error: 'Not available for this wallet.' } }]);
    expect(await exchangeSession({ fetchImpl: sanctioned.impl, getTokens: tokens, waitForWallet: async () => true, refreshUser: async () => null }))
      .toEqual({ kind: 'error', message: 'Not available for this wallet.', status: 403 });
  });

  it('syncs 2FA with POST mfa', async () => {
    const { impl, calls } = fakeFetch([{ status: 200, body: {} }]);
    expect(await syncMfa(impl, true)).toBe(true);
    expect(calls[0].url).toBe(PERPS_ACCOUNT_API.mfa);
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ on: true });
  });
});

describe('Privy user and wallets', () => {
  const user = {
    email: { address: 'a@b.test' },
    mfaMethods: ['sms', 'passkey', 'totp'],
    linkedAccounts: [
      { type: 'email', address: 'a@b.test' },
      { type: 'wallet', address: '0x1111111111111111111111111111111111111111', chainType: 'ethereum', walletClientType: 'metamask' },
      { type: 'wallet', address: ADDR, chainType: 'ethereum', walletClientType: 'privy', walletIndex: 0 },
      { type: 'wallet', address: '0x2222222222222222222222222222222222222222', chainType: 'ethereum', walletClientType: 'privy', walletIndex: 1 },
    ],
  };

  it('finds the created wallet only (not a brought or imported one)', () => {
    expect(embeddedAddressOf(user)).toBe(addr);
    expect(embeddedAddressOf({ linkedAccounts: [{ type: 'wallet', address: ADDR, walletClientType: 'privy', imported: true }] })).toBeNull();
    // Newer Privy apps (TEE wallets) label the created wallet 'privy-v2'.
    expect(embeddedAddressOf({ linkedAccounts: [{ type: 'wallet', address: ADDR, chainType: 'ethereum', walletClientType: 'privy-v2', walletIndex: 0 }] })).toBe(ADDR.toLowerCase());
    expect(embeddedAddressOf(null)).toBeNull();
    const wallets = [
      { address: '0x1111111111111111111111111111111111111111', walletClientType: 'metamask' },
      { address: '0x2222222222222222222222222222222222222222', walletClientType: 'privy', walletIndex: 1 },
      { address: ADDR, walletClientType: 'privy', walletIndex: 0 },
    ];
    expect(pickEmbeddedWallet(wallets)?.address).toBe(ADDR);
    expect(pickEmbeddedWallet(wallets, '0x2222222222222222222222222222222222222222')?.walletIndex).toBe(1);
    expect(pickEmbeddedWallet([{ address: ADDR, walletClientType: 'metamask' }])).toBeNull();
  });

  it('lists TOTP and passkey 2FA, never SMS', () => {
    expect(mfaMethodsOf(user)).toEqual(['totp', 'passkey']);
    expect(mfaMethodsOf({ mfaMethods: ['sms'] })).toEqual([]);
    expect(mfaMethodsOf(null)).toEqual([]);
  });

  it('labels the sign-in with the email, else the Google email', () => {
    expect(signInLabelOf(user)).toBe('a@b.test');
    expect(signInLabelOf({ google: { email: 'g@b.test' } })).toBe('g@b.test');
    expect(signInLabelOf({})).toBeNull();
  });
});

describe('waits', () => {
  it('waitUntil resolves true when the check passes, false on timeout', async () => {
    let n = 0;
    expect(await waitUntil(() => ++n > 2, 1000, 5)).toBe(true);
    expect(await waitUntil(() => false, 30, 5)).toBe(false);
  });

  it('a Privy window that opens and closes ends the wait even if its promise never settles', async () => {
    let open = false;
    setTimeout(() => { open = true; }, 10);
    setTimeout(() => { open = false; }, 40);
    const started = Date.now();
    await waitForPrivyWindow(new Promise(() => {}), () => open, { openWithinMs: 500, maxMs: 2000, everyMs: 5 });
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('a settled action ends the wait straight away', async () => {
    expect(await waitForPrivyWindow(Promise.reject(new Error('closed')), () => true, { openWithinMs: 500, maxMs: 2000, everyMs: 5 })).toBe('settled');
  });

  it('says how the window ended: closed by the user, or never opened', async () => {
    let open = false;
    setTimeout(() => { open = true; }, 10);
    setTimeout(() => { open = false; }, 40);
    expect(await waitForPrivyWindow(new Promise(() => {}), () => open, { openWithinMs: 500, maxMs: 2000, everyMs: 5 })).toBe('closed');
    expect(await waitForPrivyWindow(new Promise(() => {}), () => false, { openWithinMs: 30, maxMs: 2000, everyMs: 5 })).toBe('not-opened');
  });

  it('the key export ends when Privy’s window closes (its promise never settles on ✕ or Escape; live suite, 8 Dec 2026)', () => {
    const source = readFileSync('src/components/perps-account/PerpsAccountProvider.tsx', 'utf8');
    const exportFn = source.slice(source.indexOf('const exportWallet = useCallback'), source.indexOf('const refresh = useCallback'));
    expect(exportFn).toMatch(/waitForPrivyWindow\(shown, \(\) => live\.current\.privyWindowOpen/);
    expect(exportFn).toMatch(/end === 'not-opened'\) throw/);
    expect(exportFn).not.toMatch(/await privyExportWallet\(/);
  });
});
