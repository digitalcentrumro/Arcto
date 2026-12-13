import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { QueryClient, QueryClientContext, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import {
  PrivyProvider,
  getIdentityToken,
  useCreateWallet,
  useExportWallet,
  useIdentityToken,
  useLinkAccount,
  useMfa,
  useMfaEnrollment,
  useModalStatus,
  usePrivy,
  useSignMessage,
  useUser,
  useWallets,
} from '@privy-io/react-auth';
import { createWalletClient, custom, type WalletClient } from 'viem';
import { BRAND } from '../../lib/brand';
import { detachPingDevice } from '../markets/modes/ping/api';
import { PERPS_ACCOUNT_API, PerpsAccountContext, type PerpsAccount, type WalletAnswer } from './account-context';
import { requestStepUp } from './step-up-client';
import { stepUpHeaders, stepUpMessage, type StepUpAction, type StepUpProof } from '../../lib/step-up';
import { codeSkipped, parseCodePrefs, relaxes, type CodeAction, type CodePrefs } from '../../lib/code-prefs';
import {
  guardOAuthReturnScroll,
  perpsPrivyAppId,
  perpsPrivyConfig,
  PERPS_SIGNING_CHAIN,
  PERPS_SIGNING_CHAIN_HEX,
  themeFromDocument,
  type PerpsTheme,
} from './privy-perps-config';
import {
  deleteSession,
  embeddedAddressOf,
  embeddedAddressesOf,
  exchangeSession,
  mfaMethodsOf,
  MESSAGES,
  pickEmbeddedWallet,
  readSession,
  readSuggestedUsername,
  sameAddress,
  signInLabelOf,
  syncMfa,
  waitForPrivyWindow,
  waitUntil,
  type ServerSession,
} from './session-exchange';
import {
  newWalletAddress, readLastWallet, readWallets, registerWallet, renameWallet as renameWalletCall, removeWallet as removeWalletCall, selectWallet, withFreshTokens, writeLastWallet,
  WALLET_MESSAGES, type Tokens, type WalletList,
} from './wallets-client';

/**
 * F13 perps accounts, work unit U4 (docs/perps-accounts-design-2026-12-05.md §1, §4.3, §4.5, §4.9): the PERPS site's own
 * Privy app (email or Google; the created EVM wallets, each its own Hyperliquid account) and our server session on top
 * of it. Phase 6a (docs/phase6-wallets-design.md): up to 5 wallets per account; `address` is the wallet the server
 * session works with, `accountAddress` the main (sign-in) wallet. Creating, switching and renaming go through
 * /api/perps-account/wallets, which checks Privy's signed identity token itself.
 * Fills PerpsAccountContext; every perps screen reads it with usePerpsAccount(). Mount on the perps site only, and never
 * inside Web3Providers (that is the swaps app's PrivyProvider; two Privy providers must not nest).
 */

guardOAuthReturnScroll();

const appId = perpsPrivyAppId({
  PUBLIC_PRIVY_APP_ID_PERPS: import.meta.env.PUBLIC_PRIVY_APP_ID_PERPS,
  PUBLIC_PRIVY_APP_ID: import.meta.env.PUBLIC_PRIVY_APP_ID,
});

/** Privy's logout rejected: the session cookie is gone but Privy still holds the user. */
const SIGN_OUT_FAILED = 'Sign-out didn’t finish. Try again';

/** How long a tab may sit before coming back to it re-reads (and so renews) the session. */
const RENEW_AFTER_MS = 6 * 60 * 60_000;

// Same retry rule as the swaps providers: never retry a 4xx (429 included), other failures twice.
function shouldRetry(failureCount: number, error: unknown) {
  const err = error as { status?: number; cause?: { status?: number }; message?: string } | null;
  const status = err?.status ?? err?.cause?.status;
  if (status && status >= 400 && status < 500) return false;
  if (/429|rate.?limit|capacity reached|too many requests/i.test(String(err?.message ?? ''))) return false;
  return failureCount < 2;
}
let ownClient: QueryClient | null = null;
const ownQueryClient = () => (ownClient ??= new QueryClient({ defaultOptions: { queries: { retry: shouldRetry } } }));

const noop = () => {};
const base: PerpsAccount = {
  ready: false,
  signedIn: false,
  address: null,
  accountAddress: null,
  wallets: [],
  walletName: null,
  createWallet: async () => ({ ok: false, error: 'Sign in first.' }),
  switchWallet: async () => ({ ok: false, error: 'Sign in first.' }),
  renameWallet: async () => ({ ok: false, error: 'Sign in first.' }),
  removeWallet: async () => ({ ok: false, error: 'Sign in first.' }),
  username: null,
  suggestedUsername: null,
  mfaOn: false,
  mfaMethods: [],
  signInLabel: null,
  login: noop,
  logout: async () => {},
  walletClient: async () => { throw new Error('Sign in first.'); },
  requireMfa: async () => false,
  codePrefs: null,
  requireMfaFor: async () => false,
  saveCodePrefs: async () => ({ ok: false, error: 'Sign in first.' }),
  stepUp: async () => null,
  exportWallet: async () => {},
  refresh: async () => {},
  error: null,
};

/** html[data-theme], live; a `theme` prop wins. */
function useDocumentTheme(override?: PerpsTheme): PerpsTheme {
  const [theme, setTheme] = useState<PerpsTheme>(() => themeFromDocument(typeof document === 'undefined' ? undefined : document));
  useEffect(() => {
    if (override || typeof document === 'undefined') return;
    const update = () => setTheme(themeFromDocument(document));
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, [override]);
  return override ?? theme;
}

export type PerpsAccountProviderProps = {
  children: ReactNode;
  /** Forces Privy's light/dark look; by default it follows html[data-theme] live. */
  theme?: PerpsTheme;
  /** A QueryClient to provide. Default: the one already above this provider, else the provider's own. */
  queryClient?: QueryClient;
};

export function PerpsAccountProvider({ children, theme, queryClient }: PerpsAccountProviderProps) {
  const outer = useContext(QueryClientContext);
  const client = queryClient ?? outer ?? ownQueryClient();
  const resolvedTheme = useDocumentTheme(theme);
  const [origin] = useState(() => (typeof window === 'undefined' ? BRAND.origin : window.location.origin));
  const config = useMemo(() => perpsPrivyConfig(resolvedTheme, origin), [resolvedTheme, origin]);
  const browser = typeof window !== 'undefined';

  let inner: ReactNode;
  if (!browser) inner = <PerpsAccountContext.Provider value={base}>{children}</PerpsAccountContext.Provider>;
  else if (!appId) inner = <PerpsAccountContext.Provider value={notSetUp}>{children}</PerpsAccountContext.Provider>;
  else inner = <PrivyProvider appId={appId} config={config}><PerpsAccountSession>{children}</PerpsAccountSession></PrivyProvider>;

  return client === outer ? inner : <QueryClientProvider client={client}>{inner}</QueryClientProvider>;
}

/** No Privy app id: the page works signed out and says sign-in is off. */
const notSetUp: PerpsAccount = { ...base, ready: true, error: MESSAGES.notSetUp };

function PerpsAccountSession({ children }: { children: ReactNode }) {
  const { ready: privyReady, authenticated, user, login: privyLogin, logout: privyLogout, getAccessToken, updateEmail: privyUpdateEmail } = usePrivy();
  const { wallets } = useWallets();
  const { refreshUser } = useUser();
  const { identityToken } = useIdentityToken();
  const { showMfaEnrollmentModal } = useMfaEnrollment();
  const { promptMfa } = useMfa();
  const { isOpen: privyWindowOpen } = useModalStatus();
  const { exportWallet: privyExportWallet } = useExportWallet();
  const { createWallet } = useCreateWallet();
  const { signMessage } = useSignMessage();
  const queryClient = useQueryClient();
  /** Privy users we already asked to create the wallet for (once each, per page load). */
  const walletAsked = useRef<Set<string>>(new Set());

  const [session, setSession] = useState<ServerSession | null>(null);
  const [checked, setChecked] = useState(false);
  const [exchanging, setExchanging] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  /** Privy's logout failed: no silent re-exchange until the user acts (login, refresh or sign out again). */
  const [logoutFailed, setLogoutFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [suggested, setSuggested] = useState<string | null>(null);
  /** Phase 6a: the account's wallets and the session's wallet, as the server answered last. */
  const [walletList, setWalletList] = useState<WalletList | null>(null);
  /** Bumped by login()/refresh() to allow one more exchange for the same Privy user. */
  const [nonce, setNonce] = useState(0);

  const embeddedAddress = embeddedAddressOf(user) ?? (pickEmbeddedWallet(wallets)?.address.toLowerCase() as `0x${string}` | undefined) ?? null;
  const sessionMatches = Boolean(session && (!embeddedAddress || sameAddress(session.address, embeddedAddress)));
  const signedIn = privyReady && authenticated && sessionMatches && !signingOut;
  const accountAddress = signedIn && session ? session.address : null;
  // The session's wallet: the server's last answer (wallet list, else the session read). None valid: no address (fails closed).
  const listForAccount = walletList && session && walletList.wallets.some((wallet) => wallet.main && sameAddress(wallet.address, session.address)) ? walletList : null;
  const activeWallet = listForAccount?.active ?? session?.wallet ?? null;
  const address = signedIn && activeWallet ? activeWallet : null;
  const walletName = address ? listForAccount?.wallets.find((wallet) => sameAddress(wallet.address, address))?.name ?? (sameAddress(address, accountAddress) ? 'Main' : null) : null;
  const mfaMethods = useMemo(() => mfaMethodsOf(user), [user]);

  // Async code reads the latest Privy state through this ref (wallets appear, windows open and close, after an await).
  const live = useRef({ user, wallets, authenticated, identityToken, privyWindowOpen, promptMfa, signMessage, address, accountAddress, walletList: listForAccount });
  useEffect(() => {
    live.current = { user, wallets, authenticated, identityToken, privyWindowOpen, promptMfa, signMessage, address, accountAddress, walletList: listForAccount };
  });
  const privyLogoutRef = useRef(privyLogout);
  useEffect(() => { privyLogoutRef.current = privyLogout; }, [privyLogout]);

  const lastRead = useRef(0);
  const fetchSuggestion = useCallback((next: ServerSession) => {
    if (next.username || next.suggested) return;
    void readSuggestedUsername(fetch).then((name) => { if (name) setSuggested(name); });
  }, []);

  /** GET session: who the cookie says is signed in (also renews it). */
  const loadSession = useCallback(async () => {
    const read = await readSession(fetch);
    lastRead.current = Date.now();
    if (read.kind === 'signed-in') { setSession(read.session); fetchSuggestion(read.session); }
    else if (read.kind === 'signed-out') setSession(null);
    else if (read.kind === 'revoked') {
      setSession(null);
      setError(MESSAGES.revoked);
      await privyLogoutRef.current().catch(() => undefined);
    }
    // 'error' (offline, server down): keep what we had.
    setChecked(true);
  }, [fetchSuggestion]);

  useEffect(() => { void loadSession(); }, [loadSession]);

  // Coming back to a tab left open for hours: re-read (renews the 7-day cookie, or re-exchanges below when it is gone).
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible' && live.current.authenticated && Date.now() - lastRead.current > RENEW_AFTER_MS) void loadSession();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [loadSession]);

  // Privy says signed out but our cookie is still there (signed out in another tab, Privy storage cleared): end it.
  useEffect(() => {
    if (!privyReady || !checked || authenticated || signingOut || !session) return;
    setSession(null);
    void deleteSession(fetch);
  }, [privyReady, checked, authenticated, signingOut, session]);

  // Signed in to Privy without a matching session: exchange the tokens (new sign-in, cookie gone, another account).
  const attempted = useRef<string | null>(null);
  useEffect(() => {
    if (!privyReady || !checked || !authenticated || !user || signingOut || logoutFailed || exchanging || sessionMatches) return;
    const key = `${user.id}|${session?.address ?? ''}|${nonce}`;
    if (attempted.current === key) return;
    attempted.current = key;
    void (async () => {
      setExchanging(true);
      setError(null);
      try {
        // A new account's wallet is still being made: give Privy a moment so the first exchange already names it.
        const hasWallet = () => Boolean(embeddedAddressOf(live.current.user) || pickEmbeddedWallet(live.current.wallets));
        if (!(await waitUntil(hasWallet, 15_000)) && !walletAsked.current.has(user.id)) {
          // Privy's own creation at sign-up can be cut short (e.g. its rate limit) and is never retried: ask once.
          walletAsked.current.add(user.id);
          await createWallet().catch(() => undefined); // "already has a wallet" is fine: the wait below sees it
          await waitUntil(hasWallet, 20_000);
        }
        const outcome = await exchangeSession({
          fetchImpl: fetch,
          getTokens: async () => ({
            accessToken: await getAccessToken(),
            identityToken: (await getIdentityToken().catch(() => null)) ?? live.current.identityToken,
          }),
          waitForWallet: () => waitUntil(() => Boolean(pickEmbeddedWallet(live.current.wallets)), 20_000),
          refreshUser,
        });
        if (outcome.kind === 'ok') {
          const known = embeddedAddressOf(live.current.user);
          if (known && !sameAddress(known, outcome.session.address)) setError(MESSAGES.failed);
          setSession(outcome.session);
          lastRead.current = Date.now();
          fetchSuggestion(outcome.session);
        } else if (outcome.kind === 'revoked') {
          setSession(null);
          setError(MESSAGES.revoked);
          await privyLogoutRef.current().catch(() => undefined);
        } else {
          setError(outcome.message);
        }
      } finally {
        setExchanging(false);
      }
    })();
  }, [privyReady, checked, authenticated, user, signingOut, logoutFailed, exchanging, sessionMatches, session?.address, nonce, getAccessToken, refreshUser, fetchSuggestion, createWallet]);

  // Keep the server's 2FA flag in step with Privy (enrolled or removed in Privy's window): POST mfa, then re-read.
  const mfaSynced = useRef<string | null>(null);
  useEffect(() => {
    if (!signedIn || !user || !session) return;
    const on = mfaMethods.length > 0;
    if (on === session.mfaOn) { mfaSynced.current = null; return; }
    const key = `${session.address}|${on}`;
    if (mfaSynced.current === key) return;
    mfaSynced.current = key;
    void syncMfa(fetch, on).then((ok) => { if (ok) void loadSession(); });
  }, [signedIn, user, session, mfaMethods, loadSession]);

  const login = useCallback(() => {
    setError(null);
    setLogoutFailed(false);
    attempted.current = null;
    if (live.current.authenticated) setNonce((n) => n + 1); // already in Privy: just exchange again
    else privyLogin();
  }, [privyLogin]);

  const logout = useCallback(async () => {
    // Ping: this browser's push device leaves the account while the session still exists (best effort, capped wait).
    const pingDetached = detachPingDevice(fetch, undefined, live.current.accountAddress).catch(() => undefined);
    setSigningOut(true);
    setSession(null);
    setError(null);
    setSuggested(null);
    setWalletList(null);
    setLogoutFailed(false);
    let failed = false;
    try {
      await pingDetached;
      await deleteSession(fetch);
      try { await privyLogoutRef.current(); } catch { failed = true; }
    } finally {
      attempted.current = null;
      // Privy still holds the user: say so, and keep the exchange effect from quietly signing back in.
      if (failed) { setLogoutFailed(true); setError(SIGN_OUT_FAILED); }
      setSigningOut(false);
    }
  }, []);

  /* ---------- Phase 6a: wallets ---------- */

  /** Fresh Privy tokens for the wallets API (the server checks the identity token lists the wallet). */
  const freshTokens = useCallback(async (): Promise<Tokens> => ({
    accessToken: await getAccessToken().catch(() => null),
    identityToken: (await getIdentityToken().catch(() => null)) ?? live.current.identityToken ?? null,
  }), [getAccessToken]);

  /** A server answer about wallets: kept, remembered for the next sign-in, and every server view re-read. */
  const applyList = useCallback((list: WalletList, switched: boolean) => {
    setWalletList(list);
    setSession((current) => (current ? { ...current, wallet: list.active } : current));
    const account = list.wallets.find((wallet) => wallet.main)?.address;
    if (account) writeLastWallet(account, list.active);
    if (switched) void queryClient.invalidateQueries();
  }, [queryClient]);

  const switchWallet = useCallback(async (target: string): Promise<WalletAnswer> => {
    const account = live.current.accountAddress;
    if (!account) return { ok: false, error: 'Sign in first.' };
    const wanted = target.toLowerCase();
    const result = sameAddress(wanted, account)
      ? await selectWallet(fetch, wanted, null)
      : await withFreshTokens((tokens) => selectWallet(fetch, wanted, tokens), { getTokens: freshTokens, refreshUser });
    if (!result.ok) return { ok: false, error: result.error };
    applyList(result.list, true);
    return { ok: true, address: result.list.active };
  }, [applyList, freshTokens, refreshUser]);

  const creating = useRef(false);
  const createAccountWallet = useCallback(async (name?: string): Promise<WalletAnswer> => {
    if (!live.current.accountAddress) return { ok: false, error: 'Sign in first.' };
    if (creating.current) return { ok: false, error: 'Wait a moment.' };
    if ((live.current.walletList?.wallets.length ?? 1) >= 5) return { ok: false, error: WALLET_MESSAGES.full };
    creating.current = true;
    try {
      const before = [...embeddedAddressesOf(live.current.user), ...live.current.wallets.map((wallet) => wallet.address)];
      let created: { address?: string } | null = null;
      try { created = await createWallet({ createAdditional: true }); } catch { return { ok: false, error: WALLET_MESSAGES.notMade }; }
      // Privy's user (and its identity token) must list the new wallet before the server will take it.
      const fresh = await refreshUser().catch(() => null);
      const address = newWalletAddress(created, before, embeddedAddressesOf(fresh ?? live.current.user));
      if (!address) return { ok: false, error: WALLET_MESSAGES.notMade };
      const registered = await withFreshTokens((tokens) => registerWallet(fetch, address, name, tokens), { getTokens: freshTokens, refreshUser });
      if (!registered.ok) return { ok: false, error: registered.error };
      applyList(registered.list, false);
      // Switch to it; trading set-up then runs for it on its own (useAutoTradingSetup, once per wallet per browser).
      return await switchWallet(address);
    } finally {
      creating.current = false;
    }
  }, [createWallet, refreshUser, freshTokens, applyList, switchWallet]);

  const renameAccountWallet = useCallback(async (target: string, name: string): Promise<WalletAnswer> => {
    if (!live.current.accountAddress) return { ok: false, error: 'Sign in first.' };
    const result = await renameWalletCall(fetch, target.toLowerCase(), name);
    if (!result.ok) return { ok: false, error: result.error };
    applyList(result.list, false);
    return { ok: true, address: result.list.active };
  }, [applyList]);

  const removeAccountWallet = useCallback(async (target: string, confirm: string): Promise<WalletAnswer> => {
    if (!live.current.accountAddress) return { ok: false, error: 'Sign in first.' };
    const result = await removeWalletCall(fetch, target.toLowerCase(), confirm);
    if (!result.ok) return { ok: false, error: result.error };
    applyList(result.list, false);
    return { ok: true, address: result.list.active };
  }, [applyList]);

  // The wallet list, once per signed-in account; then this browser's last wallet comes back (or the main one when the
  // session's chosen wallet is no longer valid).
  const restored = useRef<string | null>(null);
  useEffect(() => {
    if (!signedIn || !accountAddress) { restored.current = null; return; }
    if (restored.current === accountAddress) return;
    restored.current = accountAddress;
    void (async () => {
      const read = await readWallets(fetch);
      if (!read.ok) {
        if (read.status === 401 && session && session.wallet === null) await switchWallet(accountAddress);
        return;
      }
      applyList(read.list, false);
      const last = readLastWallet(accountAddress);
      if (sameAddress(read.list.active, accountAddress) && last && !sameAddress(last, accountAddress) && read.list.wallets.some((wallet) => sameAddress(wallet.address, last))) {
        await switchWallet(last);
      }
    })();
  }, [signedIn, accountAddress, session, applyList, switchWallet]);

  const walletClient = useCallback(async (): Promise<WalletClient> => {
    const account = live.current.address;
    if (!account) throw new Error('Sign in first.');
    await waitUntil(() => Boolean(pickEmbeddedWallet(live.current.wallets, account)), 10_000);
    const wallet = pickEmbeddedWallet(live.current.wallets, account);
    if (!wallet || !sameAddress(wallet.address, account)) throw new Error('Space not ready. Try again.');
    const provider = await wallet.getEthereumProvider();
    // Hyperliquid's user actions sign with chain id 0xa4b1; typed data still signs if the switch is refused.
    try { await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: PERPS_SIGNING_CHAIN_HEX }] }); } catch { /* signs on any chain */ }
    return createWalletClient({ account, chain: PERPS_SIGNING_CHAIN, transport: custom(provider) }) as unknown as WalletClient;
  }, []);

  const loadSessionRef = useRef(loadSession);
  useEffect(() => { loadSessionRef.current = loadSession; }, [loadSession]);

  /** §4.5: 2FA on (Privy's enrollment window when it is off), then a fresh code. False when the user cancels. */
  const requireMfa = useCallback(async () => {
    if (!live.current.address) return false;
    if (!mfaMethodsOf(live.current.user).length) {
      await waitForPrivyWindow(showMfaEnrollmentModal(), () => live.current.privyWindowOpen, { openWithinMs: 5000 });
      const fresh = await refreshUser().catch(() => null);
      if (!mfaMethodsOf(fresh ?? live.current.user).length) return false;
      if (await syncMfa(fetch, true)) void loadSessionRef.current();
    }
    try {
      await live.current.promptMfa();
      return true;
    } catch {
      return false;
    }
  }, [showMfaEnrollmentModal, refreshUser]);

  /**
   * Step-up (lib/step-up.ts): 2FA on and a fresh code (requireMfa), then a one-time nonce from the server, signed by the
   * account's own embedded wallet (the main one, whichever Space is in use) with Privy's signMessage, which shows `reason`.
   * Null when the user cancels; throws when the nonce can't be had.
   */
  const stepUp = useCallback(async (action: StepUpAction, reason: string): Promise<StepUpProof | null> => {
    const account = live.current.accountAddress;
    if (!account) return null;
    if (!(await requireMfa())) return null;
    const challenge = await requestStepUp(fetch, action);
    // Only the account's own embedded wallet: Privy signs with the created wallet at this address, never an external one.
    if (!sameAddress(pickEmbeddedWallet(live.current.wallets, account)?.address, account)) throw new Error('Your wallet isn’t ready. Try again.');
    try {
      const { signature } = await live.current.signMessage(
        { message: stepUpMessage({ action, account, nonce: challenge.nonce, expiresAt: challenge.expiresAt }) },
        { address: account, uiOptions: { showWalletUIs: true, title: 'Confirm it’s you', description: reason, buttonText: 'Confirm' } },
      );
      return { nonce: challenge.nonce, signature };
    } catch {
      return null;
    }
  }, [requireMfa]);

  // Which optional actions ask for the code (lib/code-prefs.ts): read once per signed-in account; unknown = ask.
  const [codePrefs, setCodePrefs] = useState<CodePrefs | null>(null);
  const codePrefsRef = useRef<CodePrefs | null>(null);
  useEffect(() => { codePrefsRef.current = codePrefs; }, [codePrefs]);
  useEffect(() => {
    setCodePrefs(null);
    if (!signedIn || !accountAddress) return undefined;
    let stopped = false;
    fetch(PERPS_ACCOUNT_API.codePrefs, { credentials: 'same-origin' })
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => { if (!stopped && body?.prefs) setCodePrefs(parseCodePrefs(body.prefs)); })
      .catch(() => undefined);
    return () => { stopped = true; };
  }, [signedIn, accountAddress]);

  const requireMfaFor = useCallback(async (action: CodeAction) => {
    if (!live.current.address) return false;
    // A switched-off code only counts while two-factor is still on: with two-factor removed (in Privy, outside these
    // settings) the switch is hidden, so it must not silently leave the action without any check (audit, 8 Dec 2026).
    if (codeSkipped(codePrefsRef.current, action, () => mfaMethodsOf(live.current.user).length > 0)) return true;
    return requireMfa();
  }, [requireMfa]);

  // Account › Security: Privy's windows for sign-in methods and two-factor (audit 8 Dec 2026: the buttons existed but were
  // never wired, so the docs promised controls nobody could reach). Each change re-reads the account afterwards.
  const { linkEmail, linkGoogle } = useLinkAccount({ onSuccess: () => { void refreshUser().catch(() => undefined); void loadSessionRef.current(); } });
  const manageMfa = useCallback(async () => {
    await waitForPrivyWindow(showMfaEnrollmentModal(), () => live.current.privyWindowOpen, { openWithinMs: 5000 });
    const fresh = await refreshUser().catch(() => null);
    if (await syncMfa(fetch, mfaMethodsOf(fresh ?? live.current.user).length > 0)) void loadSessionRef.current();
  }, [showMfaEnrollmentModal, refreshUser]);
  const changeEmail = useCallback(() => { privyUpdateEmail(); }, [privyUpdateEmail]);
  const manageSignIn = useMemo(() => ({ linkEmail, linkGoogle, changeEmail, manageMfa }), [linkEmail, linkGoogle, changeEmail, manageMfa]);

  const saveCodePrefs = useCallback(async (next: CodePrefs): Promise<{ ok: true } | { ok: false; error: string }> => {
    const current = codePrefsRef.current ?? parseCodePrefs({});
    let proof: StepUpProof | null = null;
    if (relaxes(current, next)) {
      try { proof = await stepUp('security.relax', 'Ask for the two-step code less often'); }
      catch (cause) { return { ok: false, error: cause instanceof Error ? cause.message : 'Couldn’t confirm it’s you. Try again.' }; }
      if (!proof) return { ok: false, error: 'Cancelled.' };
    }
    try {
      const response = await fetch(PERPS_ACCOUNT_API.codePrefs, {
        method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', ...stepUpHeaders(proof) }, body: JSON.stringify({ prefs: next }),
      });
      const body = await response.json().catch(() => null) as { prefs?: unknown; error?: string } | null;
      if (!response.ok || !body?.prefs) return { ok: false, error: body?.error || 'Couldn’t save that. Try again.' };
      setCodePrefs(parseCodePrefs(body.prefs));
      return { ok: true };
    } catch {
      return { ok: false, error: 'Couldn’t save that. Try again.' };
    }
  }, [stepUp]);

  /** Hard guard (§4.9): never opens Privy's export window without a 2FA method on the Privy user. */
  const exportWallet = useCallback(async (target?: string) => {
    const current = live.current.address;
    if (!current) throw new Error('Sign in first.');
    // Only one of this account's own Spaces (Privy also refuses any wallet that isn't the user's).
    const account = target ? live.current.walletList?.wallets.find((wallet) => sameAddress(wallet.address, target))?.address : current;
    if (!account) throw new Error('Unknown Space.');
    if (!mfaMethodsOf(live.current.user).length) {
      // Just enrolled (requireMfa): the user object may not have re-rendered yet, so ask Privy once.
      const fresh = await refreshUser().catch(() => null);
      if (!mfaMethodsOf(fresh).length) throw new Error('Turn on two-factor first.');
    }
    // Privy's export promise never settles when its window is closed (✕ or Escape), so waiting on it alone left Remove a
    // Space and Backup stuck on a spinner (live suite, 8 Dec 2026): done once the window opened and closed. Its code
    // step is inside the same window. A refusal still throws; a window that never opened is an error too.
    let failure: unknown = null;
    const shown = privyExportWallet({ address: account }).catch((cause: unknown) => { failure = cause ?? new Error('Backup didn’t open.'); });
    const end = await waitForPrivyWindow(shown, () => live.current.privyWindowOpen, { openWithinMs: 15_000 });
    if (failure) throw failure;
    if (end === 'not-opened') throw new Error('Backup didn’t open.');
  }, [privyExportWallet, refreshUser]);

  const refresh = useCallback(async () => {
    attempted.current = null;
    setLogoutFailed(false);
    if (live.current.authenticated) await refreshUser().catch(() => undefined);
    await loadSession();
    setNonce((n) => n + 1);
  }, [refreshUser, loadSession]);

  const ready = privyReady && checked && !signingOut && (!authenticated || sessionMatches || (!exchanging && error !== null));

  const value = useMemo<PerpsAccount>(() => ({
    ready,
    signedIn,
    address,
    accountAddress,
    wallets: signedIn ? listForAccount?.wallets ?? [] : [],
    walletName,
    createWallet: createAccountWallet,
    switchWallet,
    renameWallet: renameAccountWallet,
    removeWallet: removeAccountWallet,
    username: signedIn ? session?.username ?? null : null,
    suggestedUsername: signedIn ? session?.suggested ?? suggested : null,
    mfaOn: signedIn ? (user ? mfaMethods.length > 0 : session?.mfaOn ?? false) : false,
    mfaMethods: signedIn ? mfaMethods : [],
    signInLabel: signedIn ? signInLabelOf(user) : null,
    login,
    logout,
    walletClient,
    requireMfa,
    stepUp,
    codePrefs: signedIn ? codePrefs : null,
    requireMfaFor,
    saveCodePrefs,
    exportWallet,
    refresh,
    manageSignIn: signedIn ? manageSignIn : undefined,
    error,
  }), [manageSignIn, ready, signedIn, address, accountAddress, listForAccount, walletName, createAccountWallet, switchWallet, renameAccountWallet, removeAccountWallet, session, suggested, user, mfaMethods, login, logout, walletClient, requireMfa, stepUp, codePrefs, requireMfaFor, saveCodePrefs, exportWallet, refresh, error]);

  return <PerpsAccountContext.Provider value={value}>{children}</PerpsAccountContext.Provider>;
}

export default PerpsAccountProvider;
