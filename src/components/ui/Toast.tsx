import type { CSSProperties, Ref } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { CircleAlert, CircleCheck, Info, X, type LucideIcon } from 'lucide-react';
import { Icon } from './Icon';
import { motionProps } from '../../lib/motion';
import { cx } from './cx';

/**
 * The toast's look (the API, the rules and the timing stay in components/ToastProvider.tsx: `toast()` and `useToast()`).
 * A small card at the top right under the header: tone icon, one line, ✕, and a 1px time-left line along the bottom
 * edge. Slides in from the right, out to the right (fade only with reduced motion). Click anywhere to dismiss.
 */
export type ToastTone = 'success' | 'error' | 'info';
export type ToastViewItem = { id: number; message: string; kind: ToastTone };

const TONE_ICON: Record<ToastTone, LucideIcon> = { success: CircleCheck, error: CircleAlert, info: Info };

export function ToastCard({ item, durationMs, onDismiss }: { item: ToastViewItem; durationMs: number; onDismiss: (id: number) => void }) {
  const reduced = useReducedMotion();
  return (
    <motion.div
      layout={reduced ? false : 'position'}
      className={cx('ui-toast', `is-${item.kind}`)}
      role={item.kind === 'error' ? 'alert' : 'status'}
      style={{ '--toast-ms': `${durationMs}ms` } as CSSProperties}
      onClick={() => onDismiss(item.id)}
      {...motionProps('toast', reduced)}
    >
      <Icon icon={TONE_ICON[item.kind]} size="lg" className="ui-toast-icon" />
      <span className="ui-toast-text">{item.message}</span>
      <button type="button" className="ui-iconbutton ui-iconbutton-sm ui-toast-close" aria-label="Dismiss notification"
        onClick={(event) => { event.stopPropagation(); onDismiss(item.id); }}>
        <Icon icon={X} size="sm" />
      </button>
      <span className="ui-toast-time" aria-hidden="true" />
    </motion.div>
  );
}

/** The stack (newest first). `popover="manual"` puts it in the browser's top layer, above modal <dialog>s. */
export function ToastStack({ items, durationMs, onDismiss, stackRef, onExitComplete }: {
  items: ToastViewItem[];
  durationMs: number;
  onDismiss: (id: number) => void;
  stackRef?: Ref<HTMLDivElement>;
  onExitComplete?: () => void;
}) {
  return (
    <div ref={stackRef} className="ui-toast-stack" popover="manual" aria-live="polite" aria-relevant="additions removals">
      <AnimatePresence initial={false} onExitComplete={onExitComplete}>
        {[...items].reverse().map((item) => <ToastCard key={item.id} item={item} durationMs={durationMs} onDismiss={onDismiss} />)}
      </AnimatePresence>
    </div>
  );
}
