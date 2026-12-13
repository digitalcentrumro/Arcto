import { useEffect, useState } from 'react';
import { BellRing, ChartLine, Users } from 'lucide-react';
import { useToast } from './ToastProvider';
import { BRAND } from '../lib/brand';
import { automateHref } from '../lib/markets/automate-path';
import { Button } from './ui/Button';
import { Row } from './ui/List';
import { Switch } from './ui/Switch';
import { LiveDot } from './automate/parts';
import '../styles/automate.css';
import '../styles/markets-ping.css';

/**
 * Push notifications (web push) for this device, as rows of the Account page's Alerts card (rendered inside its List):
 * one switch for the device, then one switch per kind while it is on. On iPhone push works once the app is added to the
 * Home Screen (iOS 16.4+). Each device picks its own kinds; the server stores one subscription per device. Market alerts
 * have one home, Automate › Alerts (its own push and Telegram); the last row links there.
 */
const KIND_LABELS: Array<[string, string]> = [
  ['wallet', 'Security and withdrawals'],
];
// No "Perps alerts" row (docs audit, 4 Dec 2026): the new perps app has no switch to turn them on.
const KINDS_KEY = 'arcto:push-kinds';

function urlBase64ToBytes(value: string) {
  const padded = `${value}${'='.repeat((4 - (value.length % 4)) % 4)}`.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded);
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
const isStandalone = () => window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

export default function PushPanel({ signedIn, onSignIn }: { signedIn: boolean; onSignIn: () => void }) {
  const notify = useToast();
  const [supported, setSupported] = useState<boolean | null>(null);
  const [needsInstall, setNeedsInstall] = useState(false);
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [kinds, setKinds] = useState<string[]>(() => KIND_LABELS.map(([kind]) => kind));
  useEffect(() => {
    try { const saved = JSON.parse(localStorage.getItem(KINDS_KEY) || 'null'); if (Array.isArray(saved)) setKinds(saved); } catch { /* defaults */ }
    const hasApi = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    setNeedsInstall(isIos() && !isStandalone());
    setSupported(hasApi);
    if (hasApi) void navigator.serviceWorker.getRegistration().then((reg) => reg?.pushManager.getSubscription()).then((sub) => setSubscribed(Boolean(sub))).catch(() => undefined);
  }, []);

  async function subscribe(nextKinds = kinds) {
    if (!signedIn) { onSignIn(); return; }
    setBusy(true);
    try {
      const config = await fetch('/api/push').then((response) => response.json());
      if (!config.enabled || !config.publicKey) throw new Error('Notifications aren’t available yet.');
      // Asked only after a tap, as browsers (and iOS) require.
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') throw new Error('Notifications are blocked. Allow them in your browser settings.');
      const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;
      const subscription = (await registration.pushManager.getSubscription())
        ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToBytes(config.publicKey) });
      const response = await fetch('/api/push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'subscribe', subscription: subscription.toJSON(), kinds: nextKinds.filter((kind) => KIND_LABELS.some(([known]) => known === kind)) }) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'Couldn’t turn on notifications. Try again.');
      setSubscribed(true);
      return true;
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : 'Couldn’t turn on notifications. Try again.', 'error');
      return false;
    } finally { setBusy(false); }
  }

  async function unsubscribe() {
    setBusy(true);
    try {
      const subscription = await navigator.serviceWorker.getRegistration().then((reg) => reg?.pushManager.getSubscription());
      if (subscription) {
        await fetch('/api/push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'unsubscribe', endpoint: subscription.endpoint }) });
        await subscription.unsubscribe();
      }
      setSubscribed(false);
      notify('Push off for this device', 'success');
    } finally { setBusy(false); }
  }

  async function toggleKind(kind: string, on: boolean) {
    const next = on ? [...new Set([...kinds, kind])] : kinds.filter((item) => item !== kind);
    setKinds(next);
    try { localStorage.setItem(KINDS_KEY, JSON.stringify(next)); } catch { /* kept for this visit */ }
    if (subscribed) await subscribe(next);
  }

  async function test() {
    const response = await fetch('/api/push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'test' }) });
    const result = await response.json().catch(() => ({}));
    notify(response.ok && result.ok ? 'Test sent' : result.error || 'Couldn’t send the test. Try again.', response.ok && result.ok ? 'success' : 'error');
  }

  const turnOn = () => void subscribe().then((ok) => { if (ok) notify('Push on for this device', 'success'); });
  const status = needsInstall
    ? `On iPhone: Share → Add to Home Screen, then open ${BRAND.name} there`
    : supported === false ? 'This browser can’t show notifications'
      : `Alerts even when ${BRAND.name} is closed`;
  return (
    <>
      <Row icon={BellRing} label="Push on this device"
        sub={supported && !needsInstall ? <LiveDot state={subscribed ? 'on' : 'off'}>{subscribed ? `On · ${status}` : status}</LiveDot> : status}
        trailing={supported && !needsInstall ? (
          <span className="push-actions">
            {subscribed && <Button variant="quiet" size="sm" onClick={() => void test()}>Test</Button>}
            <Switch ariaLabel="Push on this device" checked={subscribed} disabled={busy}
              onCheckedChange={(on) => { if (!on) void unsubscribe(); else if (!signedIn) onSignIn(); else turnOn(); }} />
          </span>
        ) : undefined} />
      {supported && !needsInstall && KIND_LABELS.map(([kind, label]) => (
        <Row key={kind} icon={Users} label={label} sub={subscribed ? 'Push' : 'Push, once it’s on'}
          trailing={<Switch ariaLabel={label} checked={kinds.includes(kind)} disabled={busy} onCheckedChange={(on) => void toggleKind(kind, on)} />} />
      ))}
      {/* One home for market alerts (price, move, liquidation, funding): Automate › Alerts. */}
      <Row icon={ChartLine} label="Market alerts" sub="Price, move and liquidation alerts live in Automate" href={automateHref('alerts')} chevron />
    </>
  );
}
