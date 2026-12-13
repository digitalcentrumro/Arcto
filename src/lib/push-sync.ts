/**
 * Keeps this device's push subscription attached to the signed-in account. The browser keeps a subscription even
 * when the server lost it or the user signed in with another wallet, so the settings looked "on" while nothing
 * was delivered. Called after sign-in; silent and idempotent (the server upserts by endpoint).
 */
const KINDS_KEY = 'arcto:push-kinds';

export async function syncPushSubscription() {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  try {
    const subscription = await navigator.serviceWorker.getRegistration().then((registration) => registration?.pushManager.getSubscription());
    if (!subscription) return;
    let kinds: string[] | null = null;
    try { const saved = JSON.parse(localStorage.getItem(KINDS_KEY) || 'null'); if (Array.isArray(saved)) kinds = saved; } catch { /* defaults */ }
    if (!kinds) kinds = (await fetch('/api/push').then((response) => response.json()).catch(() => ({}))).kinds ?? [];
    await fetch('/api/push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'subscribe', subscription: subscription.toJSON(), kinds }) });
  } catch { /* best effort */ }
}
