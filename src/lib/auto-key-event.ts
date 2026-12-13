/**
 * "Auto trading changed" (turned on, off, or new limits), told to every part of the app at once and to the app's other
 * tabs, so Lifeline, Moments, one-tap and the rest show the new state immediately instead of on their next timer
 * (owner, 7 Dec 2026: "should be available as soon as the user activated it").
 */
export const AUTO_KEY_EVENT = 'arcto:auto-key';
const CHANNEL = 'arcto-auto-key';

/** Call after the server confirmed the change. */
export function announceAutoKeyChange() {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(AUTO_KEY_EVENT));
  try { const channel = new BroadcastChannel(CHANNEL); channel.postMessage('changed'); channel.close(); } catch { /* old browser: this tab only */ }
}

/** Runs `handler` whenever Auto trading changes, in this tab or another. Returns the unsubscribe. */
export function onAutoKeyChange(handler: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  window.addEventListener(AUTO_KEY_EVENT, handler);
  let channel: BroadcastChannel | null = null;
  try { channel = new BroadcastChannel(CHANNEL); channel.onmessage = () => handler(); } catch { channel = null; }
  return () => { window.removeEventListener(AUTO_KEY_EVENT, handler); channel?.close(); };
}
