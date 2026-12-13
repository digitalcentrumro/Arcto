import { useEffect, useState } from 'react';
import { ArrowRight, Share, SquarePlus } from 'lucide-react';
import { markSeen, seenOnce } from './AppSheet';
import { Button } from './ui/Button';
import { Icon } from './ui/Icon';
import { Sheet } from './ui/Sheet';
import { usePhone } from '../lib/use-phone';
import { track } from '../lib/analytics';
import { BRAND } from '../lib/brand';

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> };

/**
 * One bottom sheet on a phone opened with ?install=1: "Add to Home Screen" (audit I4, 26 Nov). Android and Chrome get
 * the browser's own install dialog; iPhone shows Safari's two steps as icons. Shown once, never when already installed.
 */
export default function InstallNudge() {
  const phone = usePhone();
  const [open, setOpen] = useState(false);
  const [deferred, setDeferred] = useState<InstallEvent | null>(null);
  const [ios, setIos] = useState(false);

  useEffect(() => {
    const standalone = window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
    // Arrived from the desktop's "Continue on your phone" QR (?install=1): offer Add to Home Screen straight away, even if
    // it was shown before, then drop the flag from the address so a reload doesn't ask again.
    const url = new URL(window.location.href);
    const fromQr = url.searchParams.get('install') === '1';
    if (fromQr) { url.searchParams.delete('install'); window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash); }
    if (standalone || (!fromQr && seenOnce('install-nudge'))) return;
    setIos(/iphone|ipad|ipod/i.test(navigator.userAgent));
    let qrTimer = 0;
    if (fromQr && window.matchMedia('(max-width: 760px)').matches) { track('install_from_qr'); qrTimer = window.setTimeout(() => setOpen(true), 1500); }
    const onPrompt = (event: Event) => setDeferred(event as InstallEvent);
    window.addEventListener('beforeinstallprompt', onPrompt);
    return () => { window.clearTimeout(qrTimer); window.removeEventListener('beforeinstallprompt', onPrompt); };
  }, []);

  // Android without the install event (already installed, or a browser that can't): nothing useful to show.
  if (!open || !phone || (!ios && !deferred)) return null;
  const close = () => { markSeen('install-nudge'); setOpen(false); };
  const install = async () => {
    if (!deferred) return;
    try {
      await deferred.prompt();
      const choice = await deferred.userChoice;
      if (choice.outcome === 'accepted') track('app_installed');
    } catch { /* the chip already used this install event */ }
    close();
  };

  return (
    <Sheet open onOpenChange={(next) => { if (!next) close(); }} title="Add to Home Screen" description={`Open ${BRAND.name} in one tap, like an app`} size="sm" className="install-nudge"
      footer={ios ? undefined : <Button variant="primary" size="lg" block onClick={() => void install()}>Install</Button>}>
      {ios && (
        <ul className="install-nudge-steps" aria-label="In Safari: tap Share, then Add to Home Screen">
          <li><Icon icon={Share} size="lg" tone="accent" />Share</li>
          <li className="arrow" aria-hidden="true"><Icon icon={ArrowRight} size="sm" tone="muted" /></li>
          <li><Icon icon={SquarePlus} size="lg" tone="accent" />Add to Home Screen</li>
        </ul>
      )}
    </Sheet>
  );
}
