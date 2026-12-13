import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { track } from '../../../lib/analytics';
import { pageTitle } from '../../../lib/brand';
import { refreshFills } from '../../../lib/fills-store';
import { trackMode } from '../../../lib/markets/analytics';
import { modeById, modeMeta } from '../../../lib/markets/registry';
import { modeAt } from '../../../lib/markets/places';
import { arctoOrigins } from '../../../lib/site';
import { TRADE_META, TRADE_PATH, isTradePath } from '../../../lib/markets/trade-path';
import { BASKETS_META, BASKETS_PATH, isBasketsPath } from '../../../lib/markets/baskets-path';
import { AUTOMATE_META, AUTOMATE_PATH, isAutomatePath } from '../../../lib/markets/automate-path';
import { EARN_META, EARN_PATH, isEarnPath } from '../../../lib/markets/earn-path';
import { SOCIAL_META, SOCIAL_PATH, isSocialPath } from '../../../lib/markets/social-path';
import { HISTORY_META, HISTORY_PATH, isHistoryPath } from '../../../lib/markets/history-path';
import { usePerpsAccount } from '../../perps-account/account-context';
import MarketsHub from '../MarketsHub';
import { StageSkeleton, TicketSkeleton } from '../ModeShell';
import { MODE_PAGES, navigatePerps, PERPS_NAV_EVENT, perpsSitePage, readRecentModes, type ModePageProps } from './index';

const SecurityPage = lazy(() => import('../../perps-account/SecurityPage'));
const PositionsCenter = lazy(() => import('../../positions/PositionsCenter'));
const TradePage = lazy(() => import('../../trade/TradePage'));
const BasketsPage = lazy(() => import('../../baskets/BasketsPage'));
const AutomatePage = lazy(() => import('../../automate/AutomatePage'));
const EarnPage = lazy(() => import('../../earn/EarnPage'));
const SocialPage = lazy(() => import('../../social/SocialPage'));
const ProfilePage = lazy(() => import('../../identity/ProfilePage'));
const HistoryPage = lazy(() => import('../../history/HistoryPage'));
// Admin (docs/ASSISTANT-PLAN.md, Phase 3): the server only serves /admin to the admin (pages/admin.astro).
const AdminPage = lazy(() => import('../../admin/AdminPage'));

/** Each page's meta (as the server writes it for the first load, [...page].astro). */
const HUB_META = { title: 'Markets', description: 'Every way to trade on Hyperliquid, in plain dollars.' };
const ACCOUNT_META = { title: 'Account', description: 'Your Arcto sign-in, two-factor, Spaces and devices.' };
/** The account page (plan §17: app.arcto.markets/account). */
export const ACCOUNT_PATH = '/account';
const isAccountPath = (path: string) => (path.toLowerCase().replace(/\/+$/, '') || '/') === ACCOUNT_PATH;
const POSITIONS_META = { title: 'Positions', description: 'Every open trade: profit, risk and quick controls.' };
/** The positions control center (every product's positions in one place). */
export const POSITIONS_PATH = '/positions';
const isPositionsPath = (path: string) => (path.toLowerCase().replace(/\/+$/, '') || '/') === POSITIONS_PATH;
const ADMIN_META = { title: 'Admin', description: 'Arcto admin.' };
const ADMIN_PATH = '/admin';
const isAdminPath = (path: string) => (path.toLowerCase().replace(/\/+$/, '') || '/') === ADMIN_PATH;

const readLocation = () => ({ path: window.location.pathname, search: window.location.search });

/** Title, description and canonical for the page in view (the app moves between them without a reload). */
function setPageMeta(meta: { title: string; description: string }, path: string) {
  const title = pageTitle(meta.title);
  document.title = title;
  document.querySelector('meta[name="description"]')?.setAttribute('content', meta.description);
  document.querySelector('meta[property="og:title"]')?.setAttribute('content', title);
  document.querySelector('meta[property="og:description"]')?.setAttribute('content', meta.description);
  const canonical = `${arctoOrigins(window.location).app}${path}`;
  document.querySelector('meta[property="og:url"]')?.setAttribute('content', canonical);
  document.querySelector('link[rel="canonical"]')?.setAttribute('href', canonical);
}

/**
 * No trades yet (plan §3 "Start here"): signed out, or the account has no fills. Reads the same fills cache as the
 * trading pages (React Query key ['arcto', 'hl-history', user]); while it loads, or if it fails, "Start here" shows.
 */
function useNewcomer() {
  const account = usePerpsAccount();
  const user = account.signedIn && account.address && /^0x[0-9a-fA-F]{40}$/.test(account.address) ? account.address : null;
  const history = useQuery({ queryKey: ['arcto', 'hl-history', user], queryFn: () => refreshFills(user!), enabled: Boolean(user), staleTime: 10_000 });
  return !user || !history.data?.length;
}

/** The Markets hub on the perps site's "/", with its analytics (hub_view, hub_card_open, hub_search). */
function HubPage({ onNavigate }: { onNavigate: (href: string) => void }) {
  const newcomer = useNewcomer();
  const forYou = useMemo(() => ({ recent: readRecentModes() }), []);
  // Where the last click or key came from: the search field, or a card / link.
  const source = useRef<'search' | 'card'>('card');
  const mark = (target: EventTarget | null) => { source.current = (target as Element | null)?.closest?.('.mk-search') ? 'search' : 'card'; };
  useEffect(() => { track('hub_view', { newcomer }); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const go = useCallback((href: string) => {
    const url = new URL(href, window.location.href);
    // Phase 5: cards open a place's tab (/earn?tab=mirror); the mode is the one that tab shows.
    const mode = modeAt(url.pathname, url.search);
    const props = { market: url.searchParams.get('market') ?? undefined };
    if (source.current === 'search') {
      if (mode) trackMode(mode.id, 'hub_search', { ...props, kind: props.market ? 'market' : 'mode' });
      else track('hub_search', props);
    } else if (mode) trackMode(mode.id, 'hub_card_open', props);
    else track('hub_card_open', { ...props, path: url.pathname });
    source.current = 'card';
    onNavigate(href);
  }, [onNavigate]);

  return (
    <div className="pzm-hub" onClickCapture={(event) => mark(event.target)} onKeyDownCapture={(event) => mark(event.target)}>
      <MarketsHub newcomer={newcomer} forYou={forYou} onNavigate={go} />
    </div>
  );
}

function ModeFallback() {
  return (
    <div className="mk mk-shell" aria-busy="true">
      <div className="mk-shell-body" style={{ paddingTop: 120 }}>
        <section className="mk-stage"><StageSkeleton /></section>
        <aside className="mk-ticket"><TicketSkeleton /></aside>
      </div>
    </div>
  );
}

/**
 * The app site's pages (lib/site.ts 'app'; mounted by components/AppShell.tsx): "/account" is the account page, "/" the
 * Markets hub and "/<slug>" a mode page (modes/index.ts; every built mode, no switches). Moving between them never
 * reloads the app.
 */
export default function PerpsSite({ onDeposit, onWithdraw, accountAlerts }: Omit<ModePageProps, 'onNavigate'> & {
  /** The account page's Alerts row (push on this device), from the shell. */
  accountAlerts?: ReactNode;
}) {
  const [location, setLocation] = useState(readLocation);
  useEffect(() => {
    const update = () => setLocation(readLocation());
    window.addEventListener('popstate', update);
    window.addEventListener(PERPS_NAV_EVENT, update);
    return () => { window.removeEventListener('popstate', update); window.removeEventListener(PERPS_NAV_EVENT, update); };
  }, []);
  const account = isAccountPath(location.path);
  const positions = isPositionsPath(location.path);
  // The Trade screen (phase 2): one page per coin, /trade?market=BTC.
  const trade = isTradePath(location.path);
  // Baskets (phase 3; round 3): Ready-made · Build your own, /baskets?tab=. A vs B is on Trade (?what=versus).
  const baskets = isBasketsPath(location.path);
  // Automate (phase 4): Autopilot · Moments · Protect · Alerts · Lifeline, /automate?tab=.
  const automate = isAutomatePath(location.path);
  // Phase 5: Earn (Harvest · Mirror) and Social (Crews · Showdown · Climb · Treat · On air · Clips), /earn|social?tab=.
  const earn = isEarnPath(location.path);
  const social = isSocialPath(location.path);
  // v2: History (Logbook + Tax pack), /history?tab=trades|calendar|insights|tax.
  const history = isHistoryPath(location.path);
  const admin = isAdminPath(location.path);
  const place = account || positions || history || trade || baskets || automate || earn || social;
  // A page of its own address (a place, or Admin): never moved or replaced.
  const own = place || admin;
  const page = perpsSitePage(location.path, location.search);

  // Phase 5: an old address (/calls?market=…, /mirror?vault=…, "/" with a shared call) → its place, every param and the
  // #hash (Treat's gift key) kept, without a new history entry. The server does the same on a first load (301).
  const moved = place || page.kind !== 'moved' ? undefined : `${page.to}${window.location.hash}`;
  useEffect(() => { if (moved) navigatePerps(moved, { replace: true }); }, [moved]);
  // The address of a page shown under another name (an unknown path → "/").
  const replace = own || page.kind === 'profile' || page.kind === 'moved' ? undefined : page.replace;
  useEffect(() => { if (replace) navigatePerps(replace, { replace: true }); }, [replace]);

  const pageKey = admin ? 'admin' : account ? 'account' : positions ? 'positions' : history ? 'history' : trade ? 'trade' : baskets ? 'baskets' : automate ? 'automate' : earn ? 'earn' : social ? 'social'
    : page.kind === 'mode' ? page.mode : page.kind === 'profile' ? `p/${page.name}` : page.kind;
  useEffect(() => {
    if (page.kind === 'moved' && !own) return;
    const path = admin ? ADMIN_PATH : account ? ACCOUNT_PATH : positions ? POSITIONS_PATH : history ? HISTORY_PATH : trade ? TRADE_PATH : baskets ? BASKETS_PATH : automate ? AUTOMATE_PATH : earn ? EARN_PATH : social ? SOCIAL_PATH
      : replace ? new URL(replace, window.location.href).pathname : (location.path.replace(/\/+$/, '') || '/');
    setPageMeta(admin ? ADMIN_META : account ? ACCOUNT_META : positions ? POSITIONS_META : history ? HISTORY_META : trade ? TRADE_META : baskets ? BASKETS_META : automate ? AUTOMATE_META : earn ? EARN_META : social ? SOCIAL_META
      : page.kind === 'mode' ? modeMeta(modeById(page.mode)!)
      : page.kind === 'profile' ? { title: `@${page.name}`, description: 'Public results' } : HUB_META, path);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageKey]);

  const onNavigate = useCallback((href: string) => {
    navigatePerps(href);
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, []);

  if (admin) {
    return (
      <Suspense fallback={null}>
        <div className="app-account-page"><AdminPage key="admin" /></div>
      </Suspense>
    );
  }
  if (account) {
    return (
      <Suspense fallback={null}>
        <div className="app-account-page"><SecurityPage key="account" alerts={accountAlerts} /></div>
      </Suspense>
    );
  }
  if (positions) {
    return (
      <Suspense fallback={null}>
        <PositionsCenter key="positions" onNavigate={onNavigate} />
      </Suspense>
    );
  }
  if (history) {
    return (
      <Suspense fallback={null}>
        <HistoryPage key={`history${location.search}`} onNavigate={onNavigate} />
      </Suspense>
    );
  }
  // A place page reads its address once (tab, market, ticket); an in-app move to another address of the same place (a
  // card, an alert button, an old link) opens it fresh. Its own tab and market picks only replace the address (no remount).
  if (trade) {
    return (
      <Suspense fallback={<ModeFallback />}>
        <TradePage key={`trade${location.search}`} onNavigate={onNavigate} onDeposit={onDeposit} onWithdraw={onWithdraw} />
      </Suspense>
    );
  }
  if (baskets) {
    return (
      <Suspense fallback={<ModeFallback />}>
        <BasketsPage key={`baskets${location.search}`} onNavigate={onNavigate} onDeposit={onDeposit} onWithdraw={onWithdraw} />
      </Suspense>
    );
  }
  if (automate) {
    return (
      <Suspense fallback={<ModeFallback />}>
        <AutomatePage key={`automate${location.search}`} onNavigate={onNavigate} onDeposit={onDeposit} onWithdraw={onWithdraw} />
      </Suspense>
    );
  }
  if (earn) {
    return (
      <Suspense fallback={<ModeFallback />}>
        <EarnPage key={`earn${location.search}`} onNavigate={onNavigate} onDeposit={onDeposit} onWithdraw={onWithdraw} />
      </Suspense>
    );
  }
  if (social) {
    return (
      <Suspense fallback={<ModeFallback />}>
        <SocialPage key={`social${location.search}`} onNavigate={onNavigate} onDeposit={onDeposit} onWithdraw={onWithdraw} />
      </Suspense>
    );
  }
  if (page.kind === 'moved') return <ModeFallback />;
  if (page.kind === 'hub') return <HubPage key="hub" onNavigate={onNavigate} />;
  if (page.kind === 'profile') {
    return <Suspense fallback={null}><ProfilePage key={page.name} name={page.name} onNavigate={onNavigate} /></Suspense>;
  }
  const Page = MODE_PAGES[page.mode]!;
  return (
    <Suspense fallback={<ModeFallback />}>
      <Page key={`${location.path}${location.search}`} onNavigate={onNavigate} onDeposit={onDeposit} onWithdraw={onWithdraw} />
    </Suspense>
  );
}
