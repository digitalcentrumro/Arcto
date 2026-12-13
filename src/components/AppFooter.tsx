import { useEffect, useRef, useState, type CSSProperties } from 'react';
import HeroScene, { useHtmlTheme } from './scenes/HeroScene';
import { BUILD_SECONDS } from './scenes/arctic-renderer';
import { openConsentSettings } from '../lib/consent';
import { siteUrl } from '../lib/site';
import { BRAND } from '../lib/brand';
import { Logo } from './brand/ArctoLogo';

/**
 * The footer of both sites (plan §17). Docs and Status live on the main site: on the app
 * they are links to its origin (locally: this server with ?site=main); on the main site they stay paths. The app's own
 * pages (Markets, Account) link to the app.
 *
 * v3 "Polar" (6 Dec 2026): it sits over the mountains of the sky behind the page (transparent, a hairline on top):
 * the logo and one line; Products (two columns) and Learn more; then the copyright, the audited rails and the
 * social links on one quiet line. Styles: landing.css (".af"), both sites.
 *
 * It builds itself (owner, 9 Dec 2026): the first time it comes into view, the mountains rise on both sides (Cream Day;
 * the night sky stays as it is), the logo draws in, the columns rise one after another; a small train runs along the
 * "audited rails"; the bug walks on the spot, the envelope jiggles, the X turns. All CSS, started only when the footer is
 * on screen and paused whenever it is not (data-live); nothing moves with reduced motion.
 */

/**
 * The mountains (Cream Day): the hero's own Arctic Day range, without the sun, rising from the ground out of a haze of
 * dust the first time the footer shows (owner, 9 Dec 2026: "build themselves from the ground up, from dust to
 * mountains"). The scene draws frames only during that rise (BUILD_SECONDS), then stops on the finished range; masked to
 * the sides and faded into the page so no edge shows. The night sky behind the footer stays as it is.
 */
function FooterRange() {
  const [ready, setReady] = useState(false);
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!ready) return undefined;
    const timer = window.setTimeout(() => setDone(true), (BUILD_SECONDS + 0.4) * 1000);
    return () => window.clearTimeout(timer);
  }, [ready]);
  return (
    <div className="af-range" data-ready={ready || undefined} aria-hidden="true">
      <HeroScene className="af-scene" theme="light" plain build fps={30} active={!done} intensity={1} seedTime={140} maxPixels={1_200_000} onReady={setReady} />
    </div>
  );
}

/** The train under "Built on audited rails": rails and sleepers, poles and the overhead wire, and a short train. */
function Rails() {
  return (
    <span className="af-rail" aria-hidden="true">
      <span className="af-rail-run">
        <svg className="af-train" viewBox="0 0 64 15" width="64" height="15" focusable="false">
          <path className="af-train-pan" d="M49 4.2 53 1.2h4" />
          <rect className="af-train-car" x="1" y="4.5" width="18" height="7.5" rx="2.2" />
          <rect className="af-train-car" x="21" y="4.5" width="18" height="7.5" rx="2.2" />
          <path className="af-train-loco" d="M41 4.5h13.5c5 0 8.5 3 8.5 6.2V12H41Z" />
          <g className="af-train-win">
            <rect x="4" y="6.2" width="3.4" height="2.4" rx=".6" /><rect x="9.3" y="6.2" width="3.4" height="2.4" rx=".6" /><rect x="14.6" y="6.2" width="3" height="2.4" rx=".6" />
            <rect x="24" y="6.2" width="3.4" height="2.4" rx=".6" /><rect x="29.3" y="6.2" width="3.4" height="2.4" rx=".6" /><rect x="34.6" y="6.2" width="3" height="2.4" rx=".6" />
            <path d="M56 6.2h1.6c2 .5 3.4 1.6 3.9 2.6H56Z" />
          </g>
          <g className="af-train-wheels"><circle cx="5" cy="13" r="1.3" /><circle cx="15" cy="13" r="1.3" /><circle cx="25" cy="13" r="1.3" /><circle cx="35" cy="13" r="1.3" /><circle cx="45" cy="13" r="1.3" /><circle cx="58" cy="13" r="1.3" /></g>
        </svg>
      </span>
    </span>
  );
}

/** The order an item rises in (CSS --i). */
const rise = (i: number) => ({ '--i': i }) as CSSProperties;

/**
 * Starts the build the first time the footer is on screen and keeps the loops running only while it is. With reduced
 * motion nothing waits or moves; without IntersectionObserver everything shows at once.
 */
function useFooterBuild() {
  const ref = useRef<HTMLElement>(null);
  const [built, setBuilt] = useState(false);
  useEffect(() => {
    const footer = ref.current;
    if (!footer) return undefined;
    if (typeof IntersectionObserver === 'undefined') { setBuilt(true); return undefined; }
    // Reduced motion: nothing waits or moves, but the mountains are still drawn only once the footer is seen.
    const still = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    // Held back until it is seen. The pages fill in after the footer mounts (it starts near the top of a still-empty
    // page), so it is watched only once the page has settled: a footer still in view then (a short page) builds at once.
    if (!still) footer.dataset.build = 'wait';
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry) return;
      if (entry.isIntersecting) {
        setBuilt(true);
        if (!still) { footer.dataset.in = ''; footer.dataset.live = ''; }
      }
      else delete footer.dataset.live;
    }, { threshold: 0.15 });
    let started = false;
    const start = () => { if (!started) { started = true; observer.observe(footer); } };
    const settle = () => window.setTimeout(start, 900);
    let timer: number | undefined;
    if (document.readyState === 'complete') timer = settle();
    else window.addEventListener('load', () => { timer = settle(); }, { once: true });
    // Never held back for long: a slow page still shows its footer.
    const fallback = window.setTimeout(start, 4000);
    return () => { window.clearTimeout(timer); window.clearTimeout(fallback); observer.disconnect(); delete footer.dataset.live; };
  }, []);
  return { ref, built };
}
export default function AppFooter({ onHome }: { onHome?: () => void }) {
  const main = (path: string) => siteUrl('main', path);
  const app = (path: string) => siteUrl('app', path);
  const { ref, built } = useFooterBuild();
  const theme = useHtmlTheme();
  return (
    <footer className="af" ref={ref}>
      {built && theme === 'light' && <FooterRange />}
      <div className="af-wrap">
        <div className="af-top">
          <div className="af-brand">
            <a className="af-logo arcto-home" href="/" onClick={(event) => { if (!onHome) return; event.preventDefault(); onHome(); }} aria-label={`${BRAND.fullName} home`}>
              <Logo product={BRAND.product} size={24} decorative />
            </a>
            <p className="af-rise" style={rise(4)}>Perps on Hyperliquid, in plain dollars. Your account’s wallet is yours alone.</p>
          </div>

          {/* Owner, 8 Dec 2026: the products in two columns, then Learn more; no status pill, no About page. */}
          <nav className="af-col af-col-products" aria-label="Products">
            <h2 className="af-rise" style={rise(2)}>Products</h2>
            <div className="af-col-grid">
              <a className="af-rise" style={rise(3)} href={app('/trade')}>Trade</a>
              <a className="af-rise" style={rise(4)} href={app('/baskets')}>Baskets</a>
              <a className="af-rise" style={rise(4)} href={app('/positions')}>Positions</a>
              <a className="af-rise" style={rise(5)} href={app('/automate')}>Automate</a>
              <a className="af-rise" style={rise(5)} href={app('/earn')}>Earn</a>
              <a className="af-rise" style={rise(6)} href={app('/social')}>Social</a>
            </div>
          </nav>

          <nav className="af-col" aria-label="Learn more">
            <h2 className="af-rise" style={rise(3)}>Learn more</h2>
            <a className="af-rise" style={rise(4)} href={main('/docs')}>Docs</a>
            <a className="af-rise" style={rise(5)} href={main('/docs/help/faq')}>FAQ</a>
            <a className="af-rise" style={rise(6)} href={main('/uptime')}>Status</a>
            <button type="button" className="af-cookies af-rise" style={rise(7)} onClick={openConsentSettings}>Cookie settings</button>
          </nav>
        </div>

        <div className="af-bottom af-rise" style={rise(8)}>
          <span className="af-copy">© {new Date().getFullYear()} {BRAND.legalName}</span>
          {/* The protocols the app runs on, each linking its own public audits (audit I1, 26 Nov). It holds no funds and has
              no contracts of its own, so these are the ones that matter. */}
          <p className="af-audited">
            <span>Built on audited rails</span>
            <a href="https://hyperliquid.gitbook.io/hyperliquid-docs/audits" target="_blank" rel="noreferrer"><img src="/integrations/hyperliquid.svg" alt="" width="14" height="14" loading="lazy" />Hyperliquid</a>
            <a href="https://docs.relay.link/security/contract-audits" target="_blank" rel="noreferrer"><img src="/integrations/relay-mark.svg" alt="" width="14" height="14" loading="lazy" />Relay</a>
            <a href="https://docs.privy.io/security" target="_blank" rel="noreferrer"><img src="/integrations/privy-mark.svg" alt="" width="14" height="14" loading="lazy" />Privy SOC 2</a>
            <Rails />
          </p>
          <div className="af-social" role="group" aria-label="Social links">
            <a className="icon-button af-x" href={BRAND.social.xUrl} target="_blank" rel="noreferrer" aria-label={`${BRAND.name} on X`} title={`@${BRAND.social.x}`}>
              <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.9 2H22l-6.8 7.8L23.2 22h-6.3l-4.9-7.4L5.5 22H2.3l7.3-8.3L1.9 2h6.5l4.5 6.8L18.9 2Zm-1.1 18h1.7L7.4 3.9H5.6L17.8 20Z" /></svg>
            </a>
          </div>
        </div>
      </div>
    </footer>
  );
}
