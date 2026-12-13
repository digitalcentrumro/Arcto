import { useEffect, useState } from 'react';
import { toast } from '../../../ToastProvider';
import { playSound } from '../../../../lib/sound';
import { Zap, X } from 'lucide-react';
import { Button, IconButton, Segmented } from '../../../ui';
import { errorText, socialFetch } from '../social-api';
import type { PingAlert } from './rules';
import { onAutoKeyChange } from '../../../../lib/auto-key-event';

/** Ping one-tap (P3): place an alert's call with the Auto trading key after a confirm tap (fresh trade alerts only). */
export const TAP_MAX_AGE_MS = 15 * 60_000;
export const USD = [25, 50, 100];

export function useOneTap(signedIn: boolean, address: string | null) {
  const [active, setActive] = useState(false);
  useEffect(() => {
    if (!signedIn) { setActive(false); return undefined; }
    let live = true;
    const read = () => socialFetch<{ active: boolean }>('/api/markets/ping/tap').then((r) => { if (live) setActive(r.active); }).catch(() => { if (live) setActive(false); });
    void read();
    // Auto trading turned on (or off) elsewhere: the button follows at once (auto-key event), when the tab comes back,
    // and every 30 s at the latest — not only after a reload (owner, 7 Dec 2026).
    const onShow = () => { if (document.visibilityState === 'visible') void read(); };
    const id = window.setInterval(onShow, 30_000);
    document.addEventListener('visibilitychange', onShow);
    const off = onAutoKeyChange(() => { void read(); });
    return () => { live = false; window.clearInterval(id); document.removeEventListener('visibilitychange', onShow); off(); };
  }, [signedIn, address]);
  return active;
}

export function OneTap({ alert, now }: { alert: PingAlert; now: number }) {
  const [open, setOpen] = useState(false);
  const [side, setSide] = useState<'up' | 'down'>('up');
  const [usd, setUsd] = useState(25);
  const [busy, setBusy] = useState(false);
  const trade = alert.buttons.some((b) => b.label === 'Up') && alert.buttons.some((b) => b.label === 'Down');
  if (!trade || now - alert.at > TAP_MAX_AGE_MS) return null;
  if (!open) return <Button variant="quiet" size="sm" icon={Zap} onClick={() => setOpen(true)}>Trade now</Button>;
  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await socialFetch('/api/markets/ping/tap', { method: 'POST', body: { alertId: alert.id, side, usd } });
      playSound('success'); toast(`${side === 'up' ? 'Up' : 'Down'} $${usd} placed`, 'success'); setOpen(false);
    } catch (error) { toast(errorText(error), 'error'); } finally { setBusy(false); }
  };
  return (
    <span className="au-tap" role="group" aria-label="Trade now">
      <Segmented label="Side" size="sm" value={side} onValueChange={setSide}
        options={[{ value: 'up', label: 'Up', tone: 'up' }, { value: 'down', label: 'Down', tone: 'down' }]} />
      <Segmented label="Amount" size="sm" value={String(usd)} onValueChange={(next) => setUsd(Number(next))}
        options={USD.map((n) => ({ value: String(n), label: `$${n}` }))} />
      <span className="au-dim num">2×</span>
      <Button variant="quiet" size="sm" loading={busy} onClick={() => { void confirm(); }}>Confirm</Button>
      <IconButton icon={X} size="sm" label="Cancel" onClick={() => setOpen(false)} />
    </span>
  );
}
