import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { X } from 'lucide-react';
import { Icon } from './Icon';
import { motionProps } from '../../lib/motion';
import { cx } from './cx';

/**
 * Every pop-up window (Radix Dialog): a centred window on the desktop, the "Privy-style" window of the app (owner,
 * 26 Nov) in Arcto's look: --bg-raised, hairline ring, card corners, the page behind blurred (not dimmed black).
 * Title (display face) + one line of description, the body, a footer for the actions (one solid accent button).
 * Enter: 8px rise + fade; exit: a quick fade (motion presets; plain fade with reduced motion).
 *
 *   <Sheet open={open} onOpenChange={setOpen} title="Deposit" description="Arrives as USDC"
 *     footer={<Button variant="primary" block>Deposit</Button>}>…</Sheet>
 *
 * Behaviour notes (why it is not Radix's modal mode): the app opens Privy's own windows (sign-in, wallet signatures,
 * two-factor) on top of a Sheet. Radix's modal mode would block pointer events and steal focus from them and close the
 * Sheet on any click inside them. So the Sheet is visually modal (scrim, aria-modal, page scroll locked by ui.css, Tab
 * cycles inside it) but only the scrim, the ✕ and Escape close it. `dismissible={false}` turns all three off (a step
 * that must finish or be cancelled with its own button).
 *
 * Focus: on open it goes to the element marked `data-autofocus`, else to the window itself (no ring on the ✕).
 */
export type SheetSize = 'sm' | 'md' | 'lg' | 'wide';

export type SheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  /** sm 380 · md 440 (default) · lg 560 · wide (up to 1180, the account dashboard). */
  size?: SheetSize;
  /** Title alignment: centred (default, short windows) or start (forms, lists). */
  align?: 'center' | 'start';
  /** Hide the title visually (it is still the window's accessible name). */
  hideTitle?: boolean;
  dismissible?: boolean;
  /** Something that opens the Sheet (rendered in place, wired as the Dialog trigger). */
  trigger?: ReactNode;
  className?: string;
  bodyClassName?: string;
  /** Extra attributes on the window (data-* for page CSS). */
  windowProps?: Record<`data-${string}`, string | boolean | undefined>;
};

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), iframe';

/** Tab / Shift+Tab wrap around inside the window (the focus trap Radix's non-modal mode leaves out). */
export function cycleFocus(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'Tab') return;
  const root = event.currentTarget;
  const items = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((element) => element.offsetParent !== null || element === document.activeElement);
  if (!items.length) { event.preventDefault(); return; }
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  if (event.shiftKey && (active === first || active === root)) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus(); }
}

export function sheetClass(size: SheetSize = 'md', align: 'center' | 'start' = 'center', className?: string) {
  return cx('ui-sheet', `ui-sheet-${size}`, align === 'start' && 'is-start', className);
}

/** The window's inside: header (title, description, ✕), body, footer. Needs a Dialog root around it. */
export function SheetFrame({ title, description, children, footer, hideTitle, dismissible = true, bodyClassName }: Pick<SheetProps, 'title' | 'description' | 'children' | 'footer' | 'hideTitle' | 'dismissible' | 'bodyClassName'>) {
  return (
    <>
      <header className={cx('ui-sheet-head', hideTitle && 'is-hidden')}>
        <Dialog.Title className={cx('ui-sheet-title', hideTitle && 'ui-sr')}>{title}</Dialog.Title>
        {description != null && <Dialog.Description className="ui-sheet-desc">{description}</Dialog.Description>}
        {dismissible && (
          <Dialog.Close className="ui-sheet-close ui-iconbutton ui-iconbutton-md" aria-label="Close">
            <Icon icon={X} size="lg" />
          </Dialog.Close>
        )}
      </header>
      {children != null && <div className={cx('ui-sheet-body', bodyClassName)}>{children}</div>}
      {footer != null && <footer className="ui-sheet-foot">{footer}</footer>}
    </>
  );
}

export function Sheet({ open, onOpenChange, title, description, children, footer, size = 'md', align = 'center', hideTitle, dismissible = true, trigger, className, bodyClassName, windowProps }: SheetProps) {
  const reduced = useReducedMotion();
  const windowRef = useRef<HTMLDivElement>(null);
  const close = () => { if (dismissible) onOpenChange(false); };
  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (next || dismissible) onOpenChange(next); }} modal={false}>
      {trigger != null && <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>}
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount key="ui-sheet">
            <div className="ui-sheet-layer">
              <motion.div className="ui-sheet-scrim" aria-hidden="true" onClick={close} {...motionProps('fade', reduced)} />
              <Dialog.Content
                forceMount
                asChild
                aria-modal="true"
                // No description: drop Radix's aria-describedby (it would point at nothing).
                {...(description == null ? { 'aria-describedby': undefined } : {})}
                onOpenAutoFocus={(event) => {
                  event.preventDefault();
                  const target = windowRef.current?.querySelector<HTMLElement>('[data-autofocus]') ?? windowRef.current;
                  target?.focus({ preventScroll: true });
                }}
                // Clicks and focus outside (Privy's windows, toasts) never close it; the scrim does (above).
                onPointerDownOutside={(event) => event.preventDefault()}
                onFocusOutside={(event) => event.preventDefault()}
                onInteractOutside={(event) => event.preventDefault()}
                onEscapeKeyDown={(event) => { if (!dismissible) event.preventDefault(); }}
              >
                <motion.div ref={windowRef} tabIndex={-1} className={sheetClass(size, align, className)} onKeyDown={cycleFocus} {...windowProps} {...motionProps('window', reduced)}>
                  <SheetFrame title={title} description={description} footer={footer} hideTitle={hideTitle} dismissible={dismissible} bodyClassName={bodyClassName}>
                    {children}
                  </SheetFrame>
                </motion.div>
              </Dialog.Content>
            </div>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}
