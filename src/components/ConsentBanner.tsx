import { useEffect, useState } from 'react';
import { initAnalytics, stopAnalytics } from '../lib/analytics';
import { CONSENT_OPEN_EVENT, readConsent, saveConsent } from '../lib/consent';
import { X } from 'lucide-react';
import { Button } from './ui/Button';
import { IconButton } from './ui/IconButton';

/**
 * First-visit privacy choice. Analytics stays off until the visitor accepts (there is no session replay);
 * everything the app needs to work runs either way. Reopened from "Cookie settings" in the footer.
 * v3 "Polar" (6 Dec 2026): a small glass card in the bottom-left corner (landing.css ".cb"): a title, one short line,
 * the links, "Essential only" as quiet text and "Allow analytics" as the card's one solid pill.
 */
export default function ConsentBanner() {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState<boolean | null>(null);

  useEffect(() => {
    const saved = readConsent();
    setCurrent(saved?.analytics ?? null);
    if (!saved) setOpen(true);
    const reopen = () => { setCurrent(readConsent()?.analytics ?? null); setOpen(true); };
    window.addEventListener(CONSENT_OPEN_EVENT, reopen);
    return () => window.removeEventListener(CONSENT_OPEN_EVENT, reopen);
  }, []);

  function choose(analytics: boolean) {
    saveConsent(analytics);
    if (analytics) initAnalytics(); else stopAnalytics();
    setCurrent(analytics);
    setOpen(false);
  }

  if (!open) return null;
  return (
    <section className="cb" role="dialog" aria-modal="false" aria-labelledby="consent-title" aria-describedby="consent-text">
      <div className="cb-head">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3 5 6v5.5c0 4.3 3 7.6 7 9.5 4-1.9 7-5.2 7-9.5V6l-7-3Z" /><path d="m9 12 2.2 2.2L15.5 10" /></svg>
        <span id="consent-title">Your privacy</span>
        {current !== null && <IconButton icon={X} label="Close" size="sm" className="cb-close" onClick={() => setOpen(false)} />}
      </div>
      <p className="cb-text" id="consent-text">No ads, no tracking cookies. Allow privacy-friendly analytics to help us fix bugs?</p>
      <p className="cb-links">
        {current !== null && <small className="cb-current">Now: {current ? 'analytics on' : 'essential only'}</small>}
      </p>
      <div className="cb-actions">
        <Button variant="quiet" onClick={() => choose(false)}>Essential only</Button>
        <Button variant="primary" onClick={() => choose(true)}>Allow analytics</Button>
      </div>
    </section>
  );
}
