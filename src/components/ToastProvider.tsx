import { playSound, type SoundName } from '../lib/sound';
import { localizeUtcText } from '../lib/time';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Toaster, toast as sonner } from 'sonner';
import { CircleAlert, CircleCheck, Info } from 'lucide-react';

export type ToastKind = 'success' | 'error' | 'info';
type ToastItem = { id: number; message: string; kind: ToastKind };
/** sound: the cue to play (default: success/error by kind, none for info); false = silent. */
type ToastContextValue = (message: string, kind?: ToastKind, sound?: SoundName | false) => void;

const TOAST_EVENT = 'arcto:toast';
/** A toast from anywhere (plain functions, libraries): the provider picks it up. */
export function toast(message: string, kind: ToastKind = 'info', sound?: SoundName | false) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(TOAST_EVENT, { detail: { message, kind, sound } }));
}

const ToastContext = createContext<ToastContextValue | null>(null);
/** How long a message stays; the time-left line under it runs for the same time. */
const TOAST_MS = 6000;

export function useToast() {
  const notify = useContext(ToastContext);
  if (!notify) throw new Error('useToast must be used within ToastProvider.');
  return notify;
}

export default function ToastProvider({ children }: { children: ReactNode }) {
  const layer = useRef<HTMLDivElement>(null);
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  useEffect(() => {
    const read = () => setTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
    read();
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);

  // Modal dialogs (<dialog>.showModal()) sit in the browser's top layer, above any z-index. The toaster lives in a
  // manual popover, re-shown on each new toast, so it stays above a dialog opened later.
  const lift = useCallback(() => {
    const element = layer.current as (HTMLDivElement & { showPopover?: () => void; hidePopover?: () => void }) | null;
    if (!element?.showPopover) return;
    try {
      if (element.matches(':popover-open')) element.hidePopover?.();
      element.showPopover();
    } catch { /* popover unsupported: z-index only */ }
  }, []);

  // No repeats (owner, 26 Nov): the same text is shown once while it could still be on screen (its 6 s plus a second),
  // whatever its kind, and at most 3 new toasts appear in any 5-second window. Two stay visible at a time (sonner
  // visibleToasts), so the corner never fills up.
  const recent = useRef(new Map<string, number>());
  const burst = useRef<number[]>([]);
  const notify = useCallback<ToastContextValue>((message, kind = 'info', sound) => {
    // A server message with a UTC reset ("Resets 00:00 UTC.") gets the reader's own clock (lib/time.ts).
    const cleanMessage = localizeUtcText(message.trim());
    if (!cleanMessage) return;
    const now = Date.now();
    const key = cleanMessage.toLowerCase();
    if (now - (recent.current.get(key) ?? 0) < TOAST_MS + 1_000) return;
    burst.current = burst.current.filter((at) => now - at < 5_000);
    if (burst.current.length >= 3) return;
    burst.current.push(now);
    recent.current.set(key, now);
    if (recent.current.size > 50) for (const [stored, at] of recent.current) if (now - at >= TOAST_MS + 1_000) recent.current.delete(stored);
    // Copy confirmations ("Link copied.", "Address copied.") get the soft Copy cue rather than the general one.
    if (sound) playSound(sound);
    else if (sound !== false && kind === 'success' && /copied/i.test(cleanMessage)) playSound('copy');
    else if (sound !== false && kind !== 'info') playSound(kind);
    lift();
    if (kind === 'success') sonner.success(cleanMessage);
    else if (kind === 'error') sonner.error(cleanMessage, { duration: TOAST_MS + 2_000 });
    else sonner(cleanMessage);
  }, [lift]);

  // Toasts sent with toast() from outside React, and the connection going away or coming back.
  useEffect(() => {
    const onToast = (event: Event) => {
      const detail = (event as CustomEvent<{ message: string; kind?: ToastKind; sound?: SoundName | false }>).detail;
      if (detail?.message) notify(detail.message, detail.kind, detail.sound);
    };
    const onOffline = () => notify('You’re offline. Prices pause until you’re back.', 'error', 'offline');
    const onOnline = () => notify('Back online.', 'success', 'online');
    window.addEventListener(TOAST_EVENT, onToast);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => { window.removeEventListener(TOAST_EVENT, onToast); window.removeEventListener('offline', onOffline); window.removeEventListener('online', onOnline); };
  }, [notify]);

  return (
    <ToastContext.Provider value={notify}>
      {children}
      {/* sonner (v3): stacked cards top right under the header; hover spreads them, swipe or ✕ dismisses. */}
      <div ref={layer} className="ui-toast-layer" popover="manual">
        <Toaster
          theme={theme}
          position="top-right"
          offset={{ top: 84, right: 24 }}
          visibleToasts={2}
          duration={TOAST_MS}
          closeButton
          gap={10}
          icons={{ success: <CircleCheck size={18} />, error: <CircleAlert size={18} />, info: <Info size={18} /> }}
          toastOptions={{ unstyled: true, classNames: { toast: 'ui-sonner', title: 'ui-sonner-title', icon: 'ui-sonner-icon', closeButton: 'ui-sonner-close', success: 'is-success', error: 'is-error', default: 'is-info' } }}
        />
      </div>
    </ToastContext.Provider>
  );
}
