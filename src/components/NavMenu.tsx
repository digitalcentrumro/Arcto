import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { ModeId } from '../lib/markets/registry';
import ModeGlyph from './markets/previews/ModeGlyph';
import { GlassIcon } from './ui/GlassIcon';
import { PLACE_ICONS } from './ui/place-icons';
import { MODE_GLYPHS } from './markets/place-icons';
import { useReducedMotion } from 'motion/react';
import NavPill from './NavPill';
import '../styles/app-nav.css';

/**
 * A menu of the app's header nav (v2: only Me ▾ = History · Account): a text button that opens a menu of
 * links (glyph + name + tagline, each a plain link: AppShell opens it without a reload). Disclosure pattern: the button says
 * aria-expanded and names the menu with aria-controls. Opens on click and on hover (closes a moment after the pointer
 * leaves); Enter/Space toggle, ArrowDown opens on the first mode, arrows move, Escape closes and returns focus, Tab
 * leaves. One calm surface (styles/app-nav.css): the header's glass, a hairline, a soft shadow; no boxes, no pills.
 */
export type NavMenuLink = {
  key: string;
  label: string;
  href: string;
  /** The path this link stands for ("/history"): marked when you're on it. */
  path?: string;
  mode?: ModeId;
  /** A page's own mark when it is not a mode (the Trade screen, Baskets, Automate, History, the account). */
  glyph?: 'markets' | 'trade' | 'baskets' | 'automate' | 'history' | 'account';
  tagline?: string;
  /** With `mode`: draw the mode's glyph as a glass tile in this place's hue (Earn ▾, Social ▾). */
  hue?: string;
};






/** How long the menu stays after the pointer leaves (ms): time to cross from the button to the menu. */
const CLOSE_DELAY = 180;

type OpenedBy = 'hover' | 'click' | 'key';

/** Which group's menu is open (one at a time), with the hover close delay. */
export function useNavMenus() {
  const [open, setOpen] = useState<string | null>(null);
  const openedBy = useRef<OpenedBy | null>(null);
  const timer = useRef<number | null>(null);
  const cancelClose = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const show = useCallback((key: string, by: OpenedBy) => {
    cancelClose();
    openedBy.current = by;
    setOpen(key);
  }, [cancelClose]);
  const close = useCallback(() => {
    cancelClose();
    openedBy.current = null;
    setOpen(null);
  }, [cancelClose]);
  const closeSoon = useCallback(() => {
    cancelClose();
    timer.current = window.setTimeout(() => { timer.current = null; openedBy.current = null; setOpen(null); }, CLOSE_DELAY);
  }, [cancelClose]);
  useEffect(() => cancelClose, [cancelClose]);
  return { open, openedBy, show, close, closeSoon, cancelClose };
}

export type NavMenus = ReturnType<typeof useNavMenus>;

const isPlainMouse = (event: ReactPointerEvent) => event.pointerType === 'mouse';

export default function NavMenu({ id, label, items, active, here, menus, href, compact = false }: {
  /** Stable key of the group ("account"). */
  id: string;
  label: string;
  items: readonly NavMenuLink[];
  /** The page you're on is one of this group's modes. */
  active: boolean;
  /** The current path ("/history"), to mark the page you're on. */
  here: string;
  menus: NavMenus;
  /** The group's own page (Markets ▾, owner 9 Dec 2026): the label is a link there; the menu opens on pointing at it,
   *  and from the keyboard with the down arrow. */
  href?: string;
  /** A small menu: each item's icon and name only. */
  compact?: boolean;
}) {
  const open = menus.open === id;
  const reduced = useReducedMotion();
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement & HTMLAnchorElement>(null);
  const menuId = `app-nav-menu-${id}`;
  const buttonId = `app-nav-button-${id}`;

  const links = () => Array.from(rootRef.current?.querySelectorAll<HTMLAnchorElement>('.app-nav-item') ?? []);
  const focusLink = (index: number) => {
    const list = links();
    if (!list.length) return;
    list[(index + list.length) % list.length]?.focus();
  };

  // Outside click (or tap) and Escape while the menu is open but focus is elsewhere (opened by hover).
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) menus.close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const inside = rootRef.current?.contains(document.activeElement);
      menus.close();
      if (inside) buttonRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onPointer); document.removeEventListener('keydown', onKey); };
  }, [open, menus]);

  const onButtonClick = () => {
    // A click right after the hover opened it keeps it open (and pins it) instead of closing it again.
    if (open && menus.openedBy.current === 'hover') { menus.openedBy.current = 'click'; return; }
    if (open) menus.close();
    else menus.show(id, 'click');
  };

  const onButtonKey = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      menus.show(id, 'key');
      // The menu is drawn (visibility) on the next frame; then focus moves in.
      requestAnimationFrame(() => focusLink(event.key === 'ArrowDown' ? 0 : -1));
    }
  };

  const onMenuKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const list = links();
    const index = list.indexOf(document.activeElement as HTMLAnchorElement);
    if (event.key === 'ArrowDown') { event.preventDefault(); focusLink(index + 1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); focusLink(index - 1); }
    else if (event.key === 'Home') { event.preventDefault(); focusLink(0); }
    else if (event.key === 'End') { event.preventDefault(); focusLink(-1); }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); menus.close(); buttonRef.current?.focus(); }
  };

  return (
    <div
      ref={rootRef}
      className="app-nav-group"
      data-open={open || undefined}
      onPointerEnter={(event) => { if (isPlainMouse(event)) { if (open) menus.cancelClose(); else menus.show(id, 'hover'); } }}
      onPointerLeave={(event) => { if (isPlainMouse(event) && open && menus.openedBy.current === 'hover') menus.closeSoon(); }}
      onBlur={(event) => { if (open && !rootRef.current?.contains(event.relatedTarget as Node | null)) menus.close(); }}
    >
      {href ? (
        <a
          ref={buttonRef}
          id={buttonId}
          href={href}
          className={`app-nav-trigger is-link${active ? ' is-active' : ''}`}
          data-nav-key={`group-${id}`}
          aria-current={here === href ? 'page' : undefined}
          onClick={() => menus.close()}
          onKeyDown={onButtonKey}
        >
          {active && <NavPill reduced={Boolean(reduced)} />}
          <span className="lp-nav-label">{label}</span>
          <svg className="app-nav-chevron" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M3 4.5 6 7.5l3-3" /></svg>
        </a>
      ) : (
        <button
          ref={buttonRef}
          id={buttonId}
          type="button"
          className={`app-nav-trigger${active ? ' is-active' : ''}`}
          data-nav-key={`group-${id}`}
          aria-expanded={open}
          aria-controls={menuId}
          onClick={onButtonClick}
          onKeyDown={onButtonKey}
        >
          {active && <NavPill reduced={Boolean(reduced)} />}
          <span className="lp-nav-label">{label}</span>
          <svg className="app-nav-chevron" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M3 4.5 6 7.5l3-3" /></svg>
        </button>
      )}
      <div id={menuId} className={`app-nav-menu${compact ? ' is-compact' : ''}`} aria-labelledby={buttonId} onKeyDown={onMenuKey}>
        <ul>
          {items.map((item) => {
            const current = Boolean(item.path) && (here === item.path || here.startsWith(`${item.path}/`));
            return (
              <li key={item.key}>
                <a
                  className="app-nav-item"
                  href={item.href}
                  data-nav-key={item.key}
                  aria-current={current ? 'page' : undefined}
                  tabIndex={open ? undefined : -1}
                  onClick={() => menus.close()}
                >
                  {item.mode && item.hue
                    ? <GlassIcon icon={MODE_GLYPHS[item.mode]} hue={item.hue} size={compact ? 'sm' : 'md'} className="app-nav-gicon" />
                    : item.glyph
                    ? <GlassIcon icon={PLACE_ICONS[item.glyph]} hue={item.glyph === 'trade' || item.glyph === 'baskets' || item.glyph === 'automate' || item.glyph === 'history' || item.glyph === 'account' ? item.glyph : undefined} size={compact ? 'sm' : 'md'} className="app-nav-gicon" />
                    : item.mode ? <ModeGlyph mode={item.mode} size={compact ? 18 : 28} className="app-nav-glyph" /> : null}
                  <span className="app-nav-name">{item.label}</span>
                  {item.tagline && !compact && <span className="app-nav-tagline">{item.tagline}</span>}
                </a>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
