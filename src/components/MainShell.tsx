import { lazy, Suspense, useCallback, useEffect, useState, type ComponentType } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ErrorBoundary from './ErrorBoundary';
import ToastProvider from './ToastProvider';
import { AppHeader, useTheme } from './AppHeader';
import LandingNav from './LandingNav';
import AppFooter from './AppFooter';
import ConsentBanner from './ConsentBanner';
import AmbientSky from './scenes/AmbientSky';
import { LogoMark } from './brand/ArctoLogo';
import { BRAND, pageTitle } from '../lib/brand';
import { siteUrl } from '../lib/site';
import { readConsent } from '../lib/consent';
import { initAnalytics } from '../lib/analytics';
import { useIsDeck } from '../lib/desk';
import AssistantLauncher from './assistant/AssistantLauncher';

/**
 * The main site (arcto.markets; two sites, lib/site.ts, plan §17): the presentation page at "/" and the pages every
 * visitor may need (Terms, Privacy, Cookies, Status, Contact, About; Docs are their own Astro pages). It loads NO wallet
 * code: no Privy, no wagmi, no viem, no Relay (it never imports AppShell or anything under perps-account), and its header
 * has no Sign in of its own: "Open app" goes to the app site.
 */

type MainSiteProps = { appUrl?: string; signInUrl?: string };
// The presentation page (components/site/MainSite.tsx). Looked up with a glob, so this file builds while it is missing;
// then "/" shows a minimal placeholder.
const mainSiteModules = import.meta.glob<{ default: ComponentType<MainSiteProps> }>('./site/MainSite.tsx');
const loadMainSite = mainSiteModules['./site/MainSite.tsx'];
const MainSite = loadMainSite ? lazy(loadMainSite) : null;

const UptimePage = lazy(() => import('./UptimePage'));

export type MainPage = 'home' | 'uptime';

/** Each info page's path and its title / description (as [...page].astro writes them for the first load). */
const MAIN_PAGES: Record<Exclude<MainPage, 'home'>, { path: string; title: string; description: string }> = {
  uptime: { path: '/uptime', title: 'Status', description: `Live status of every part of ${BRAND.name}.` },
};

const queryClient = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false } } });

function pageFromPath(pathname: string): MainPage {
  const path = pathname.toLowerCase().replace(/\/+$/, '') || '/';
  const found = (Object.entries(MAIN_PAGES) as Array<[Exclude<MainPage, 'home'>, { path: string }]>).find(([, page]) => page.path === path);
  return found?.[0] ?? 'home';
}

function Placeholder({ appUrl }: MainSiteProps) {
  return (
    <main className="main-content main-placeholder" style={{ minHeight: '70vh', display: 'grid', placeItems: 'center', textAlign: 'center' }}>
      <div>
        <LogoMark size={48} />
        <h1>{BRAND.fullName}</h1>
        <p>{BRAND.tagline}</p>
        <p><a className="primary-button" href={appUrl}>Open app</a></p>
      </div>
    </main>
  );
}

function MainApp() {
  const [page, setPage] = useState<MainPage>(() => (typeof window === 'undefined' ? 'home' : pageFromPath(window.location.pathname)));
  const [theme, toggleTheme] = useTheme();
  const deck = useIsDeck();
  // The app site (plan §17): "Open app" and "Sign in" go there.
  const appUrl = siteUrl('app', '/');
  const signInUrl = siteUrl('app', '/account');

  /** This site's pages open in place (no reload). */
  const navigate = useCallback((next: MainPage) => {
    const path = next === 'home' ? '/' : MAIN_PAGES[next].path;
    if (window.location.pathname !== path || window.location.search || window.location.hash) window.history.pushState({}, '', path);
    setPage(next);
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, []);

  useEffect(() => { if (readConsent()?.analytics) initAnalytics(); }, []);
  // Every page of this site uses the landing layout (no app window): the shared header (glass pill nav) fixed on top.
  useEffect(() => {
    document.documentElement.toggleAttribute('data-landing', true);
    return () => document.documentElement.removeAttribute('data-landing');
  }, []);
  useEffect(() => {
    const onPop = () => setPage(pageFromPath(window.location.pathname));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  // Links to this site's info pages (footer, legal links in the text) open in place; everything else loads as a page.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!link || (link.target && link.target !== '_self') || link.hasAttribute('download')) return;
      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin || url.search || url.hash) return;
      const next = pageFromPath(url.pathname);
      if (next === 'home' && (url.pathname.replace(/\/+$/, '') || '/') !== '/') return;
      event.preventDefault();
      navigate(next);
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, [navigate]);
  useEffect(() => {
    if (page === 'home') return;
    const metadata = MAIN_PAGES[page];
    document.title = pageTitle(metadata.title);
    document.querySelector('meta[name="description"]')?.setAttribute('content', metadata.description);
  }, [page]);

  if (page === 'home') {
    return (
      <Suspense fallback={<div className="page-lazy-fallback" role="status" aria-label={`Loading ${BRAND.name}`}><LogoMark size={40} className="arcto-lazy-mark" /></div>}>
        {MainSite ? <MainSite appUrl={appUrl} signInUrl={signInUrl} /> : <Placeholder appUrl={appUrl} />}
        <ConsentBanner />
        {/* Arcto Assistant: on the presentation page only once the hero has scrolled away (owner, 7 Dec). */}
        <AssistantLauncher site="main" afterHero=".ms-hero" />
      </Suspense>
    );
  }

  return (
    <div className="app-shell main-shell">
      {/* The presentation's aurora and mountains, calm, behind the info pages (as in the app; scenes/AmbientSky). */}
      <AmbientSky calm />
      <AppHeader
        theme={theme}
        onToggleTheme={toggleTheme}
        nav={<LandingNav site="main" current={MAIN_PAGES[page].path} />}
        actions={<a className="wallet-button" href={appUrl}><span>Open app</span></a>}
        onHome={() => navigate('home')}
      />
      <main id="top" className="main-content">
        <div className={`page-wrap${deck ? '' : ' page-enter'}`} data-floor={page}>
          <ErrorBoundary area="page" resetKey={page}>
            <Suspense fallback={<div className="page-lazy-fallback" role="status" aria-busy="true" aria-label="Loading"><LogoMark size={40} className="arcto-lazy-mark" /></div>}>
              {page === 'uptime' && <UptimePage />}
            </Suspense>
          </ErrorBoundary>
        </div>
      </main>
      <AppFooter onHome={() => navigate('home')} />
      <ConsentBanner />
      <AssistantLauncher site="main" />
    </div>
  );
}

export default function MainShell() {
  return (
    <ErrorBoundary area="app">
      <QueryClientProvider client={queryClient}>
        <ToastProvider><MainApp /></ToastProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
