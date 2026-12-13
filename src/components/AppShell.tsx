import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ErrorBoundary from './ErrorBoundary';
import { onAutoKeyChange } from '../lib/auto-key-event';
import { isAccountQuery, useLiveEvents } from '../lib/live-events';
import { onPingRulesChange } from './markets/modes/ping/api';
import ToastProvider, { useToast } from './ToastProvider';
import { AppHeader, useTheme } from './AppHeader';
import LandingNav from './LandingNav';
import AppFooter from './AppFooter';
import ConsentBanner from './ConsentBanner';
import InstallNudge from './InstallNudge';
import FeedbackWatchers from './FeedbackWatchers';
import PushPanel from './PushPanel';
import { LogoMark } from './brand/ArctoLogo';
import AmbientSky, { nextSkyMode, useSkyMode, type SkyMode } from './scenes/AmbientSky';

const SKY_WORD: Record<SkyMode, string> = { live: 'Moving', still: 'Still', off: 'Off' };
import { PerpsAccountProvider } from './perps-account/PerpsAccountProvider';
import { PortfolioMoneyProvider } from './perps-account/PortfolioMoney';
import { usePerpsAccount } from './perps-account/account-context';
import { SignUpGate } from './perps-account/SignUp';
import { Usd, WalletsMenu } from './perps-account/WalletsMenu';
import { isPerpsAppPath, navigatePerps, PERPS_NAV_EVENT } from './markets/modes';
import { initAnalytics } from '../lib/analytics';
import { readConsent } from '../lib/consent';
import { syncPushSubscription } from '../lib/push-sync';
import { normalizeInvite } from '../lib/invite-code';
import { turnstileToken } from '../lib/turnstile';
import { playSound } from '../lib/sound';
import { BRAND } from '../lib/brand';
import { useLiveBalances } from '../lib/perps-account/live-balances';
import HeaderBalance from './HeaderBalance';
import NotificationBell from './NotificationBell';
import { TierBadge, TierMark, useTier } from './TierBadge';
import { useAutoTradingSetup, useMoneyReady, useTradingSetup } from './perps-account/use-trading-setup';
import { useAppVersionReload } from '../lib/app-version';
import { useTriggerSweep } from '../lib/markets/use-trigger-sweep';
import { TRADE_PATH } from '../lib/markets/trade-path';
import { BASKETS_PATH } from '../lib/markets/baskets-path';
import { AUTOMATE_PATH } from '../lib/markets/automate-path';
import { EARN_PATH } from '../lib/markets/earn-path';
import { SOCIAL_PATH } from '../lib/markets/social-path';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowLeftRight, ArrowUp, ChevronDown, ChevronRight, History, KeyRound, LogOut, Mountain, Plus, UserRound } from 'lucide-react';
import { buttonClass } from './ui/Button';
import { Icon } from './ui/Icon';
import { Orb } from './ui/Orb';
import AvatarGlyph from './identity/AvatarGlyph';
import { useMyPublicProfile } from './identity/profile-store';
import { MENU_CLASS, menuKeyNav } from './ui/Menu';
import { useMotionPreset } from '../lib/motion';
import '../styles/app-shell.css';
// The presentation site's brand in the app (header, aurora, type, footer): scoped to <html data-site='app'>.
import '../styles/app-brand.css';
import { HISTORY_PATH } from '../lib/markets/history-path';
import AssistantLauncher from './assistant/AssistantLauncher';

/**
 * The app site's shell (app.arcto.markets; lib/site.ts 'app', plan §17; removal manifest §2.1: replaces SwapWorkspace).
 * ErrorBoundary > ToastProvider > QueryClient > PerpsAccountProvider (the ONE Privy provider: email or Google, one
 * created EVM wallet per account) > header + PerpsSite (hub at "/", modes at "/<slug>", /account) + footer, the sign-up
 * screen (SignUpGate), Add money / Withdraw (DepositSheet / WithdrawSheet: the recipient is always the session's own
 * address, read by the sheets from usePerpsAccount, never typed), and what the old shell did for every page: the cookie
 * choice, the Terms update bar, invite links (?ref=), the theme, analytics, push re-sync and in-app links.
 * Mounted client:only by pages/[...page].astro on the app site; Web3Providers (wagmi, the swaps Privy app) never mounts here.
 */

const PerpsSite = lazy(() => import('./markets/modes/PerpsSite'));
const DepositSheet = lazy(() => import('./perps-account/DepositSheet'));
const WithdrawSheet = lazy(() => import('./perps-account/WithdrawSheet'));
const MoveSheet = lazy(() => import('./perps-account/MoveSheet'));

// Never retry a 4xx (429 included), other failures twice (same rule as PerpsAccountProvider's own client).
function shouldRetry(failureCount: number, error: unknown) {
  const err = error as { status?: number; cause?: { status?: number }; message?: string } | null;
  const status = err?.status ?? err?.cause?.status;
  if (status && status >= 400 && status < 500) return false;
  if (/429|rate.?limit|capacity reached|too many requests/i.test(String(err?.message ?? ''))) return false;
  return failureCount < 2;
}
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: shouldRetry, refetchOnWindowFocus: false } } });

/** Invite links (?ref=ARCTO-…): kept in this browser until an account is signed in, then applied to it once. */
const PENDING_REF_KEY = 'arcto:pending-referral';
const ACCOUNT_PATH = '/account';
type Money = 'deposit' | 'withdraw' | 'move' | null;

const cleanPath = (path: string) => path.toLowerCase().replace(/\/+$/, '') || '/';
const shortAddress = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

/** Desktop: a page opens at its top, and so does every scrolled panel inside it. */
function resetScroll() {
  window.scrollTo({ top: 0, behavior: 'instant' });
  for (const element of document.querySelectorAll<HTMLElement>('main *')) if (element.scrollTop > 0) element.scrollTop = 0;
}

export default function AppShell() {
  return (
    <ErrorBoundary area="app">
      <ToastProvider>
        <QueryClientProvider client={queryClient}>
          <PerpsAccountProvider queryClient={queryClient}>
            <PortfolioMoneyProvider><Shell /></PortfolioMoneyProvider>
          </PerpsAccountProvider>
        </QueryClientProvider>
      </ToastProvider>
    </ErrorBoundary>
  );
}

function Shell() {
  const account = usePerpsAccount();
  const notify = useToast();
  const [theme, toggleTheme] = useTheme();
  const [money, setMoney] = useState<Money>(null);
  const [path, setPath] = useState(() => cleanPath(window.location.pathname));
  const onAccountPage = path === ACCOUNT_PATH;

  // One look (owner, 4 Dec 2026): every app page uses the landing layout (no app window, ring or spine).
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute('data-landing', true);
    return () => document.documentElement.removeAttribute('data-landing');
  }, []);
  // Analytics only after the visitor accepts it in the cookie choice (ConsentBanner starts it on accept).
  useEffect(() => { if (readConsent()?.analytics) initAnalytics(); }, []);
  // Re-attach this device's push subscription to the signed-in account (lib/push-sync.ts).
  useEffect(() => { if (account.signedIn && account.address) void syncPushSubscription(); }, [account.signedIn, account.address]);
  // Instant everywhere (owner, 7 Dec 2026): Auto trading changed (this tab or another) → every view that shows it reads
  // again now (Lifeline on Trade, its ticket toggle, Moments, Autopilot, copy, one-tap), not on its own timer.
  useEffect(() => onAutoKeyChange(() => { void queryClient.invalidateQueries({ predicate: (query) => isAccountQuery(query.queryKey) }); }), []);
  // The live channel from our server (rescues, moments, copied trades, alerts, share rows): views re-read on the event.
  useLiveEvents(queryClient, account.signedIn, account.address);
  // Alert rules changed on the Alerts tab → the Trade page's Alert switch follows at once (one cache key for both).
  useEffect(() => onPingRulesChange(() => { void queryClient.invalidateQueries({ queryKey: ['arcto', 'ping-rules'] }); }), []);
  // Back to the tab: the account's server-side views (rules, Auto trading) read again, not on their next timer.
  useEffect(() => {
    const USER_STATE = new Set(['lifeline', 'moments', 'autopilot', 'mirror-copy', 'social-follow']);
    const onShow = () => {
      if (document.visibilityState !== 'visible') return;
      void queryClient.invalidateQueries({ predicate: (query) => {
        const [head, sub] = query.queryKey as unknown[];
        return USER_STATE.has(String(head)) || (head === 'arcto' && (sub === 'server-key' || sub === 'ping-rules'));
      } });
    };
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
  }, []);
  // After a deploy, open tabs reload at a quiet moment (lib/app-version.ts).
  useAppVersionReload();
  // Targets/stops of one share never act on another share: the trigger sweep, once for the app, while this browser holds
  // the account's trading key (lib/markets/use-trigger-sweep.ts).
  useTriggerSweep(account.signedIn ? account.address ?? null : null);

  // The address the app shows (the hub and modes move without a reload).
  useEffect(() => {
    const update = () => setPath(cleanPath(window.location.pathname));
    window.addEventListener(PERPS_NAV_EVENT, update);
    window.addEventListener('popstate', update);
    if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';
    return () => { window.removeEventListener(PERPS_NAV_EVENT, update); window.removeEventListener('popstate', update); };
  }, []);

  /** Opens an app page without a reload. */
  const go = useCallback((href: string) => {
    navigatePerps(href);
    requestAnimationFrame(resetScroll);
  }, []);

  // Links to app pages anywhere in the page (nav, footer, cards) open without a reload: the hub and the mode pages with a
  // page (queries too: ?market=), "/" and the account. Links to the main site (its origin, or locally ?site=) load.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!link || (link.target && link.target !== '_self') || link.hasAttribute('download')) return;
      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin || url.searchParams.has('site')) return;
      const target = cleanPath(url.pathname);
      const inApp = target === '/' || target === ACCOUNT_PATH || target === '/positions' || target === AUTOMATE_PATH || target === BASKETS_PATH || target === TRADE_PATH || target === EARN_PATH || target === SOCIAL_PATH || isPerpsAppPath(url.pathname);
      if (!inApp) return;
      event.preventDefault();
      go(`${url.pathname}${url.search}${url.hash}`);
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, [go]);

  // Invite links: ?ref= is the inviter's code (ARCTO-…, or an old PICO-…). Kept until an account signs in.
  const [pendingRef, setPendingRef] = useState<string | null>(null);
  useEffect(() => {
    const code = normalizeInvite(new URLSearchParams(window.location.search).get('ref'));
    let stored: string | null = null;
    try {
      if (code) window.localStorage.setItem(PENDING_REF_KEY, code);
      stored = window.localStorage.getItem(PENDING_REF_KEY);
    } catch { stored = code; }
    setPendingRef(normalizeInvite(stored));
  }, []);
  useEffect(() => {
    if (!account.signedIn || !account.address || !pendingRef) return;
    let active = true;
    void (async () => {
      try {
        const response = await fetch('/api/referrals', {
          method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'attribute', referralId: pendingRef, turnstileToken: await turnstileToken('referral') }),
        });
        const result = await response.json().catch(() => ({}));
        if (!active) return;
        if (response.ok && !result.alreadyAttributed) notify('Invite applied', 'success');
        // 403 is the bot check failing (a blocked script, a slow network), not a bad code: keep it for the next visit.
        const retryLater = response.status === 429 || response.status === 503 || response.status === 403;
        if (!response.ok && !retryLater) notify(result.error || 'Couldn’t apply the invite.', 'info');
        if (!retryLater) {
          try { window.localStorage.removeItem(PENDING_REF_KEY); } catch { /* nothing stored */ }
          setPendingRef(null);
        }
      } catch { /* network error: try again on the next visit */ }
    })();
    return () => { active = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account.signedIn, account.address, pendingRef]);

  // Add money from a link (?deposit=1, or the old ?deposit=perps): opens the deposit sheet once, then drops the flag.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const flag = params.get('deposit');
    if (flag !== '1' && flag !== 'perps') return;
    params.delete('deposit');
    const rest = params.toString();
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`);
    setMoney('deposit');
  }, []);

  const openDeposit = useCallback(() => setMoney('deposit'), []);
  const openWithdraw = useCallback(() => setMoney('withdraw'), []);
  const openMove = useCallback(() => setMoney('move'), []);
  const closeMoney = useCallback(() => setMoney(null), []);

  const signIn = useCallback(() => {
    playSound('tap');
    if (account.error && !account.signedIn) notify(account.error, 'info');
    account.login();
  }, [account, notify]);

  const signOut = useCallback(async () => {
    await account.logout();
    if (cleanPath(window.location.pathname) === ACCOUNT_PATH) go('/');
  }, [account, go]);

  const alerts = useMemo(() => <PushPanel signedIn={account.signedIn} onSignIn={signIn} />, [account.signedIn, signIn]);

  return (
    <div className="app-shell" data-page={path === '/' ? 'hub' : path.slice(1).split('/')[0]}>
      {/* The presentation's aurora and mountains behind every page; calmer on working pages (scenes/AmbientSky). */}
      <AmbientSky calm={path !== '/'} />
      <AppHeader
        sky
        theme={theme}
        onToggleTheme={toggleTheme}
        nav={<LandingNav site="app" navEvents={[PERPS_NAV_EVENT]} />}
        actions={<><HeaderBalance onDeposit={openDeposit} onWithdraw={openWithdraw} onMove={openMove} onOpen={go} /><AccountControl onSignIn={signIn} onOpen={go} onDeposit={openDeposit} onWithdraw={openWithdraw} onMove={openMove} onSignOut={signOut} /><NotificationBell onOpen={go} /></>}
        onHome={() => go('/')}
      />
      <InstallNudge />
      <main id="top" className="main-content">
        <div className="page-wrap" data-floor={onAccountPage ? 'account' : 'perps'}>
          <ErrorBoundary area="page" resetKey={onAccountPage ? 'account' : 'perps'}>
            <Suspense fallback={<div className="page-lazy-fallback" role="status" aria-busy="true" aria-label="Loading"><LogoMark size={40} className="arcto-lazy-mark" /></div>}>
              <PerpsSite onDeposit={openDeposit} onWithdraw={openWithdraw} accountAlerts={alerts} />
            </Suspense>
          </ErrorBoundary>
        </div>
      </main>
      <AppFooter onHome={() => go('/')} />
      {/* The one sign-up screen after the first sign-in (username, location); "Not now" signs out. */}
      <SignUpGate open={account.ready && account.signedIn && !account.username} />
      {money && (
        <Suspense fallback={null}>
          {money === 'deposit' ? <DepositSheet onClose={closeMoney} /> : money === 'move' ? <MoveSheet onClose={closeMoney} /> : <WithdrawSheet onClose={closeMoney} />}
        </Suspense>
      )}
      {/* Deposits arriving (Hyperliquid ledger) and friends who joined with your link: toasts. */}
      <FeedbackWatchers account={account.signedIn ? account.address : null} evmAddress={account.signedIn ? account.address : null} />
      <ConsentBanner />
      {/* Arcto Assistant, bottom-left (docs/ASSISTANT-PLAN.md, Phase 2). */}
      <AssistantLauncher site="app" signedIn={account.ready && account.signedIn} onNavigate={go} />
    </div>
  );
}

const usd = (value: number) => `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * The account's money while the menu is open, from the live account feed (lib/perps-account/live-balances.ts loads it on
 * demand: no SDK in the shell's first load). Unified accounts trade with spot USDC; a default account's spot USDC is
 * shown apart (set-up makes the account unified, lib/hyperliquid.ts).
 */
function useMenuBalance(address: string | null) {
  const balances = useLiveBalances(address);
  return useMemo(() => (balances ? { trading: balances.tradingUsd, spotOnly: balances.spotUsdcApart } : null), [balances]);
}

/**
 * The header's right end: "Sign in" (a quiet hairline) when signed out; when signed in, one line: the avatar with its
 * tier medal, the name (+ the Space in use when there are several), opening the account menu: who you are, the tier and
 * the way to the next one, the Space switcher, History, Set up trading (when needed), Account, Sign out. Money lives in
 * the header's Balance (HeaderBalance.tsx); below 900px, where the Balance doesn't fit, the menu keeps the Space's
 * balance and the money actions (app-account-now). One surface, the kit's menu look.
 */
/** Volume left to the next tier, short: $5M, $2.5M, $25K, $950. */
function shortUsd(value: number) {
  const abs = Math.max(0, value);
  const trim = (n: number) => n.toFixed(1).replace(/\.0$/, '');
  if (abs >= 1e6) return `$${trim(abs / 1e6)}M`;
  if (abs >= 1e4) return `$${Math.round(abs / 1e3)}K`;
  if (abs >= 1e3) return `$${trim(abs / 1e3)}K`;
  return `$${Math.round(abs)}`;
}

function AccountControl({ onSignIn, onOpen, onDeposit, onWithdraw, onMove, onSignOut }: {
  onSignIn: () => void;
  onOpen: (href: string) => void;
  onDeposit: () => void;
  onWithdraw: () => void;
  onMove: () => void;
  onSignOut: () => Promise<void>;
}) {
  const account = usePerpsAccount();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => { if (!wrap.current?.contains(event.target as Node)) setOpen(false); };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDown); window.removeEventListener('keydown', onKey); };
  }, [open]);
  useEffect(() => { if (!account.signedIn) setOpen(false); }, [account.signedIn]);
  // Before any early return: hooks must run in the same order on every render (React #310).
  const setup = useTradingSetup();
  // Read while the menu is open, and whenever the account isn't one balance yet (money may sit apart in spot).
  // …and while trading isn't set up yet: the first money in (a deposit, a claimed gift) runs the set-up (useMoneyReady).
  const balance = useMenuBalance(account.signedIn && (open || setup.unified === false || setup.state === 'needed') ? account.address : null);
  useAutoTradingSetup(setup);
  useMoneyReady(setup, balance ? balance.spotOnly : null, balance ? balance.trading + balance.spotOnly : null);
  const toast = useToast();
  const menuMotion = useMotionPreset('menu');
  const [sky, setSky] = useSkyMode();
  // The account's avatar (public-profile settings; one shared store with the Account page).
  const { profile } = useMyPublicProfile(account.signedIn ? account.username ?? account.address : null, account.signedIn);
  // The account's fee tier (Standard · Pro · Elite), on the button and in the menu.
  const tier = useTier(account.signedIn ? account.address : null).data ?? null;

  if (!account.signedIn || !account.address) {
    return (
      <button type="button" className="wallet-button" disabled={!account.ready} aria-busy={!account.ready || undefined} onClick={onSignIn}>
        <span>Sign in</span>
      </button>
    );
  }
  const name = account.username ?? shortAddress(account.address);
  const several = account.wallets.length > 1;
  const space = account.walletName ?? 'Main';
  const pick = (run: () => void) => () => { setOpen(false); playSound('tap'); run(); };
  // The button's avatar carries the tier medal; the menu's doesn't (its tier badge sits right under it).
  const avatar = (size: number, medal = true) => (
    <span className="app-account-face">
      {profile
        ? <AvatarGlyph id={profile.avatar} size={size} />
        : <Orb seed={account.username ?? account.address ?? 'you'} size={size} letter={size >= 32} className="app-account-orb" />}
      {medal && tier && <TierMark tier={tier.tier} />}
    </span>
  );
  return (
    <div className="app-account" ref={wrap}>
      <button type="button" className="wallet-button is-connected app-account-button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((value) => !value)}
        title={several ? `${name} · ${space}` : name}>
        {avatar(30)}
        <span className="app-account-name ui-sr">{name}</span>

        <Icon icon={ChevronDown} size="sm" className="app-account-chevron" />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div key="account-menu" className={`${MENU_CLASS.surface} app-account-menu`} role="menu" aria-label={`${BRAND.name} account`} onKeyDown={menuKeyNav} {...menuMotion}>
            <div className={`${MENU_CLASS.head} app-account-who`}>
              {avatar(40, false)}
              <span className="app-account-id">
                {/* The name opens your public profile (owner, 7 Dec 2026); a private profile opens its settings. */}
                <a className="app-account-profile" role="menuitem" href={profile?.public && profile.path ? profile.path : `${ACCOUNT_PATH}#acct-profile`}
                  onClick={(event) => { event.preventDefault(); setOpen(false); playSound('tap'); onOpen(profile?.public && profile.path ? profile.path : `${ACCOUNT_PATH}#acct-profile`); }}>
                  <strong>{name}</strong>
                  <Icon icon={ChevronRight} size="sm" className="app-account-profile-go" />
                </a>
                <small>{account.signInLabel ?? shortAddress(account.address)}</small>
              </span>
            </div>
            {tier && (
              <div className="app-account-tier">
                <TierBadge tier={tier.tier} size="xs" />
                <span className="app-account-tier-text">
                  {tier.next
                    ? <><span className="num">{shortUsd(tier.next.leftUsd)}</span> more 30-day volume to {tier.next.name}</>
                    : 'Top tier · lowest fees'}
                </span>
                {tier.next && <span className="app-account-tier-bar" aria-hidden="true"><i style={{ transform: `scaleX(${Math.max(0.02, Math.min(1, tier.next.progress))})` }} /></span>}
              </div>
            )}
            <div className="app-account-now">
              <span className="app-account-now-label"><span>{space}</span><span className="num">{shortAddress(account.address)}</span></span>
              {/* All the Space's money: USDC still apart in spot counts here too, it's being made ready (useMoneyReady). */}
              <b className="app-account-now-value"><Usd value={balance ? balance.trading + balance.spotOnly : undefined} /></b>
              <div className="app-account-money">
                <button type="button" role="menuitem" className={buttonClass({ variant: 'primary', size: 'sm' })} onClick={pick(onDeposit)}>
                  <Icon icon={Plus} size="sm" /><span className="ui-button-label">Add money</span>
                </button>
                <button type="button" role="menuitem" className={buttonClass({ variant: 'secondary', size: 'sm' })} onClick={pick(onWithdraw)}>
                  <Icon icon={ArrowUp} size="sm" /><span className="ui-button-label">Withdraw</span>
                </button>
                {several && (
                  <button type="button" role="menuitem" className={buttonClass({ variant: 'secondary', size: 'sm' })} onClick={pick(onMove)}>
                    <Icon icon={ArrowLeftRight} size="sm" /><span className="ui-button-label">Move</span>
                  </button>
                )}
              </div>
            </div>
            {balance && balance.spotOnly > 0 && (
              <p className="app-account-note">{setup.busy
                ? <>Getting {usd(balance.spotOnly)} ready to trade…</>
                : <>{usd(balance.spotOnly)} in {space} can't trade yet · Set up trading below</>}</p>
            )}
            <WalletsMenu onDone={() => setOpen(false)} />
            <div className={MENU_CLASS.separator} role="separator" />
            {/* History, under the Spaces (owner, 7 Dec 2026: the header's Me ▾ is gone). */}
            <button type="button" role="menuitem" className={MENU_CLASS.item} onClick={pick(() => onOpen(HISTORY_PATH))}>
              <Icon icon={History} />History
            </button>
            {(setup.state === 'needed' || (setup.unified === false && Boolean(balance && balance.spotOnly > 0))) && (
              <button type="button" role="menuitem" className={`${MENU_CLASS.item} is-accent`} disabled={setup.busy}
                onClick={pick(() => void (setup.state === 'ready' ? setup.finish() : setup.setUp()).then((ok) => toast(ok ? 'Ready to trade' : (setup.error ?? 'Couldn’t set up trading'), ok ? 'success' : 'error')))}>
                <Icon icon={KeyRound} />
                {setup.busy ? 'Setting up…' : 'Set up trading'}
              </button>
            )}
            <button type="button" role="menuitem" className={MENU_CLASS.item} onClick={pick(() => onOpen(ACCOUNT_PATH))}>
              <Icon icon={UserRound} />Account
            </button>
            {/* Sky effects (header A, owner 8 Dec 2026: the header keeps one theme icon; this lives here). Cycles live → still → off. */}
            <button type="button" role="menuitem" className={MENU_CLASS.item} onClick={() => { setSky(nextSkyMode(sky)); playSound('tick'); }}>
              <Icon icon={Mountain} />Sky effects<span className="app-account-menu-value">{SKY_WORD[sky]}</span>
            </button>
            <button type="button" role="menuitem" className={MENU_CLASS.item} onClick={pick(() => void onSignOut())}>
              <Icon icon={LogOut} />Sign out
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
