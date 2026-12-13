import type { ReactNode } from 'react';
import { Sheet } from './ui/Sheet';

/**
 * The app's older pop-up API, kept for its callers (Deposit, Withdraw, Move, confirmations, pickers): mounted = open,
 * `onClose` closes. It is now a thin adapter over the UI kit's Sheet (components/ui/Sheet.tsx): the centred Arcto
 * window, desktop only. New code: use <Sheet open onOpenChange …> directly (it also animates out).
 */
export default function AppSheet({ title, onClose, children, className = '' }: { title: string; onClose: () => void; children: ReactNode; className?: string }) {
  return (
    <Sheet open onOpenChange={(open) => { if (!open) onClose(); }} title={title} className={['app-sheet', className].filter(Boolean).join(' ')}>
      {children}
    </Sheet>
  );
}

/** Remembers that a one-time pop-up was shown (localStorage; private windows simply show it again next visit). */
export function seenOnce(key: string) {
  try { return localStorage.getItem(`arcto:seen:${key}`) === '1'; } catch { return false; }
}
export function markSeen(key: string) {
  try { localStorage.setItem(`arcto:seen:${key}`, '1'); } catch { /* shown again next time */ }
}
