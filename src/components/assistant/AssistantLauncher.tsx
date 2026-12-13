import { lazy, Suspense, useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';
import type { Turn } from './assistant-client';
import '../../styles/assistant.css';

const AssistantPanel = lazy(() => import('./AssistantPanel'));

/**
 * Arcto Assistant's button, bottom-left on every page of both sites (docs/ASSISTANT-PLAN.md, Phase 2). Tiny on purpose:
 * the chat itself (AssistantPanel) loads on the first click. On the website's presentation page it appears once the
 * hero has scrolled away; it steps aside while the cookie choice (same corner) is open.
 *
 *   site      'app' (sign-in possible here) or 'main' (the website and the docs: always signed out)
 *   signedIn  app only: the Arcto session is there
 *   onNavigate app only: in-app links move without a reload
 */
export default function AssistantLauncher({ site, signedIn = false, onNavigate, afterHero }: {
  site: 'app' | 'main'; signedIn?: boolean; onNavigate?: (href: string) => void;
  /** A CSS selector of the hero: hidden while it is on screen (the presentation page). */
  afterHero?: string;
}) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [heroGone, setHeroGone] = useState(!afterHero);
  const [consentOpen, setConsentOpen] = useState(false);
  const [handoff, setHandoff] = useState<Turn[] | null>(null);

  // The hero: shown only after it has left the screen.
  useEffect(() => {
    if (!afterHero) return;
    let observer: IntersectionObserver | null = null;
    const watch = () => {
      const hero = document.querySelector(afterHero);
      if (!hero) { setHeroGone(true); return true; }
      observer = new IntersectionObserver(([entry]) => setHeroGone(!entry.isIntersecting), { threshold: 0 });
      observer.observe(hero);
      return true;
    };
    // The page may render the hero a moment after us.
    const timer = window.setTimeout(watch, 300);
    return () => { window.clearTimeout(timer); observer?.disconnect(); };
  }, [afterHero]);

  // The cookie choice sits in the same corner: wait until it is answered.
  useEffect(() => {
    const check = () => setConsentOpen(Boolean(document.querySelector('.cb')));
    check();
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  // Website → app: ?assistant=<code> carries the conversation over once (server: /api/assistant/handoff).
  useEffect(() => {
    if (site !== 'app') return;
    const url = new URL(window.location.href);
    const code = url.searchParams.get('assistant');
    if (!code) return;
    url.searchParams.delete('assistant');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    fetch(`/api/assistant/handoff?code=${encodeURIComponent(code)}`, { credentials: 'same-origin' })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { messages?: Turn[] } | null) => { if (body?.messages?.length) { setHandoff(body.messages); setLoaded(true); setOpen(true); } })
      .catch(() => undefined);
  }, [site]);

  const shown = open || (heroGone && !consentOpen);
  return (
    <>
      {!open && (
        <button type="button" className={`asst-launcher${shown ? '' : ' is-hidden'}`} data-site={site} aria-label="Ask Arcto Assistant" aria-hidden={!shown}
          tabIndex={shown ? 0 : -1} onClick={() => { setLoaded(true); setOpen(true); }}>
          <Sparkles size={18} aria-hidden="true" />
          <span>Ask Arcto</span>
        </button>
      )}
      {loaded && (
        <Suspense fallback={null}>
          <AssistantPanel open={open} site={site} signedIn={signedIn} onNavigate={onNavigate} onClose={() => setOpen(false)} handoff={handoff} />
        </Suspense>
      )}
    </>
  );
}
