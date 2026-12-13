import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react';
import { BRAND } from '../lib/brand';
import { THEME_KEY, writePref } from '../lib/shared-prefs';
import { Logo } from './brand/ArctoLogo';
import { nextSkyMode, useSkyMode, type SkyMode } from './scenes/AmbientSky';

/**
 * The header of both sites (plan §17; desktop only for now): the Arcto logo, the site's nav (LandingNav), and on the
 * right the theme switch plus the site's own actions (the app: Sign in or the account menu, components/AppShell.tsx;
 * the main site's info pages: Open app). The landing layout (<html data-landing>, styles/landing.css) draws it: transparent
 * over the hero, glass once you scroll. It holds no wallet code, so the main site can use it.
 */
export type Theme = 'dark' | 'light';

/** Arctic Day / Aurora Night colours of the browser bar. */
const THEME_COLOR: Record<Theme, string> = { light: '#F3EEE3', dark: '#1E1E1C' };

/** The page's theme (<html data-theme>, drawn by AppLayout) and a switch that saves it for both sites (lib/shared-prefs). */
export function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'));
  const toggle = useCallback(() => {
    setTheme((current) => {
      const next: Theme = current === 'dark' ? 'light' : 'dark';
      // One frame, no fades: colour transitions are off while the theme flips (both skies are already drawn), then
      // back on two frames later (owner, 7 Dec 2026: switching must be instant on both sites).
      const root = document.documentElement;
      root.dataset.themeSwitch = '';
      requestAnimationFrame(() => requestAnimationFrame(() => { delete root.dataset.themeSwitch; }));
      document.documentElement.dataset.theme = next;
      document.documentElement.classList.replace(current, next);
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[next]);
      writePref(THEME_KEY, next);
      return next;
    });
  }, []);
  return [theme, toggle];
}

type AppHeaderProps = {
  /** The site's nav (LandingNav). */
  nav?: ReactNode;
  theme: Theme;
  onToggleTheme: () => void;
  /** Right side, after the theme switch: Sign in / the account menu (app) or Open app (main). */
  actions?: ReactNode;
  /** The logo: opens this site's home in place (no reload). Without it the logo is a plain link to "/". */
  onHome?: () => void;
  /** The app: a Sky button (Live → Still → Off) for the aurora and mountains behind the pages (scenes/AmbientSky). */
  sky?: boolean;
};

const SKY_LABEL: Record<SkyMode, string> = { live: 'Sky: moving (press for still)', still: 'Sky: still (press to hide)', off: 'Sky: hidden (press to show)' };

/** The header's Sky button: mountains under an aurora arc; the arc fades as the sky is turned down. */
function SkyToggle() {
  const [mode, setMode] = useSkyMode();
  return (
    <button className="icon-button sky-toggle" type="button" data-sky={mode} onClick={() => setMode(nextSkyMode(mode))} aria-label={SKY_LABEL[mode]} title={SKY_LABEL[mode]}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path className="sky-toggle-arc" d="M3.5 10.5C6 5.8 9 4 12 4s6 1.8 8.5 6.5" />
        <path d="m2.5 19.5 5.5-7 3.5 4 2.5-3 7.5 6Z" />
        {mode === 'off' && <path d="M4 4l16 16" />}
      </svg>
    </button>
  );
}

/** Desktop widths where the header is laid out in one row (phones have their own two-row header). */
const DESK_MIN = 861;
/**
 * Logo, nav and actions in one row only when they fit; otherwise the nav gets its own row under them (<html
 * data-nav-stack>, styles/polar.css). Portrait monitors and long Space names (owner, 1 and 7 Dec 2026): the account menu
 * was cut off at the right edge. Measured from the content's own widths, so it switches back when there is room again.
 */
function useNavStack(inner: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const box = inner.current;
    if (!box || typeof ResizeObserver === 'undefined') return undefined;
    const root = document.documentElement;
    const measure = () => {
      if (window.innerWidth < DESK_MIN) { root.removeAttribute('data-nav-stack'); return; }
      const brand = box.querySelector<HTMLElement>('.brand');
      const nav = box.querySelector<HTMLElement>('nav, .lp-nav');
      const actions = box.querySelector<HTMLElement>('.header-actions');
      if (!brand || !nav || !actions) { root.removeAttribute('data-nav-stack'); return; }
      const style = getComputedStyle(box);
      const room = box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const need = brand.scrollWidth + nav.scrollWidth + actions.scrollWidth + 2 * 24 + 8;
      root.toggleAttribute('data-nav-stack', need > room);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    for (const part of box.querySelectorAll('.brand, nav, .lp-nav, .header-actions, .header-tools')) observer.observe(part);
    window.addEventListener('resize', measure);
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); root.removeAttribute('data-nav-stack'); };
  }, [inner]);
}

export function AppHeader({ nav, theme, onToggleTheme, actions, onHome, sky = false }: AppHeaderProps) {
  const innerRef = useRef<HTMLDivElement>(null);
  useNavStack(innerRef);
  const themeLabel = theme === 'dark' ? 'Switch to Cream Day' : 'Switch to Charcoal Night';
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  const home = (event: ReactMouseEvent<HTMLAnchorElement>) => {
    if (!onHome || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onHome();
  };

  return (
    <header className="site-header" data-scrolled={scrolled}>
      <div className="header-inner" ref={innerRef}>
        <a className="brand arcto-home" href="/" onClick={home} aria-label={`${BRAND.fullName} home`}>
          <Logo product={BRAND.product} decorative />
        </a>
        {nav ?? <span aria-hidden="true" />}
        <div className="header-actions">
          <div className="header-tools">
            {/* The theme and sky switches: on the app a small row above the account (owner, 8 Dec 2026; app-shell.css). */}
            <span className="header-switches">
              {sky && <SkyToggle />}
              <button className="icon-button theme-toggle" type="button" onClick={onToggleTheme} aria-label={themeLabel} title={themeLabel}>
                <svg key={theme} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  {theme === 'dark'
                    ? <><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" /></>
                    : <path d="M20.8 14A9 9 0 0 1 10 3.2 9 9 0 1 0 20.8 14Z" />}
                </svg>
              </button>
            </span>
            {actions}
          </div>
        </div>
      </div>
    </header>
  );
}

export default AppHeader;
