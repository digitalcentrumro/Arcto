import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { basketHref, marketHref, searchHub, type HubMarket } from '../../lib/markets/hub-ui';
import { modeHome, type ModeId } from '../../lib/markets/registry';
import type { PlaceId } from '../../lib/markets/places';
import type { BucketIconId } from '../../lib/perps-app/buckets';
import { ArrowDown, ArrowUp, CornerDownLeft, Search } from 'lucide-react';
import { CoinIcon } from '../PerpsMarketPicker';
import BucketIcon from '../perps-app/buckets/BucketIcon';
import { GlassIcon, Icon } from '../ui';
import { MODE_GLYPHS, PLACE_ICONS, placeInside } from './place-icons';
import { placeOf } from '../../lib/markets/places';
import { modeById } from '../../lib/markets/registry';

export type HubSearchProps = {
  /** The live modes (registry HUB_MODE_IDS): only these are found. */
  enabled: readonly ModeId[];
  markets: readonly HubMarket[];
  onNavigate?: (href: string) => void;
};

type Option = {
  key: string; href: string; kind: 'place' | 'mode' | 'market' | 'basket'; title: string; note: string;
  place?: PlaceId; mode?: ModeId; symbol?: string; bucket?: BucketIconId;
};

const go = (href: string, onNavigate?: (href: string) => void) => (onNavigate ? onNavigate(href) : window.location.assign(href));
/** One-tap searches under the field (they fill it and open the results). */
const TRY = ['BTC', 'Gold', 'AI', 'Earn'] as const;
const shortSymbol = (symbol: string) => symbol.replace(/^[a-z]+:/i, '');
/** A mode's tile takes its place's hue (History for Logbook and Tax pack). */
const modeHue = (id: ModeId) => { const mode = modeById(id); return (mode && placeOf(mode)?.id) || 'history'; };

/**
 * Hub search (plan §3; v3 "Polar": a command bar): finds places, ways to trade, markets and ready-made baskets — "BTC",
 * "gold", "AI", "earn". A combobox: arrows move, Enter opens, Escape closes, "/" focuses it from anywhere on the page.
 * A few one-tap searches sit under the field.
 */
export default function HubSearch({ enabled, markets, onNavigate }: HubSearchProps) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const listId = useId();
  const reduce = useReducedMotion();

  const options = useMemo<Option[]>(() => {
    const found = searchHub(query, enabled, markets, { places: 2, modes: 4, markets: 5, baskets: 3 });
    const places = found.places.map((place): Option => ({ key: `p-${place.id}`, href: place.path, kind: 'place', title: place.name, note: placeInside(place), place: place.id }));
    const modes = found.modes.map((mode): Option => ({ key: `m-${mode.id}`, href: modeHome(mode), kind: 'mode', title: mode.name, note: mode.tagline, mode: mode.id }));
    const list = found.markets.flatMap((market): Option[] => {
      const href = marketHref(market.symbol, enabled);
      return href ? [{ key: `k-${market.symbol}`, href, kind: 'market', title: shortSymbol(market.symbol), note: market.name, symbol: market.symbol }] : [];
    });
    const baskets = found.baskets.map((bucket): Option => ({ key: `b-${bucket.id}`, href: basketHref(bucket.id), kind: 'basket', title: bucket.name, note: bucket.line, bucket: bucket.icon }));
    return [...places, ...modes, ...list, ...baskets];
  }, [query, enabled, markets]);

  useEffect(() => { setActive(0); }, [query]);

  // "/" from anywhere (not while typing elsewhere) focuses the search.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented || event.isComposing) return;
      // Not while a dialog (sheet, sign-in, menu) is open over the page.
      if (document.querySelector('[aria-modal="true"]')) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      event.preventDefault();
      input.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // A click outside closes the results.
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  const showing = open && query.trim().length > 0;
  const groups: Array<{ label: string; items: Option[] }> = [
    { label: 'Places', items: options.filter((option) => option.kind === 'place' || option.kind === 'mode') },
    { label: 'Markets', items: options.filter((option) => option.kind === 'market') },
    { label: 'Baskets', items: options.filter((option) => option.kind === 'basket') },
  ];
  const optionId = (index: number) => `${listId}-o${index}`;

  const row = (option: Option, index: number) => (
    <li
      key={option.key}
      id={optionId(index)}
      role="option"
      aria-selected={index === active}
      className={`mk-search-option${index === active ? ' is-active' : ''}`}
      onPointerMove={() => setActive(index)}
      onPointerDown={(event) => event.preventDefault()}
      onClick={() => { setOpen(false); go(option.href, onNavigate); }}
    >
      <span className={`mk-search-icon is-${option.kind}`} aria-hidden="true">
        {option.kind === 'place' && option.place ? <GlassIcon icon={PLACE_ICONS[option.place]} hue={option.place} size="md" />
          : option.kind === 'mode' && option.mode ? <GlassIcon icon={MODE_GLYPHS[option.mode]} hue={modeHue(option.mode)} variant="soft" size="md" />
          : option.kind === 'basket' && option.bucket ? <BucketIcon icon={option.bucket} size={22} tile />
          : <CoinIcon coin={option.symbol ?? option.title} size={30} />}
      </span>
      <span className="mk-search-text">
        <span className="mk-search-title">{option.title}</span>
        {option.note && option.note !== option.title && <span className="mk-search-note">{option.note}</span>}
      </span>
      <Icon icon={CornerDownLeft} size="sm" className="mk-search-enter" />
    </li>
  );

  return (
    <div
      className="mk-search"
      ref={root}
      onBlur={(event) => { if (!root.current?.contains(event.relatedTarget as Node | null)) setOpen(false); }}
    >
      <label className="mk-search-field">
        <Icon icon={Search} size="lg" className="mk-search-glass" />
        <span className="ui-sr">Search places, markets and baskets</span>
        <input
          ref={input}
          className="mk-search-input"
          type="search"
          role="combobox"
          aria-expanded={showing}
          aria-controls={showing ? listId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={showing && options.length ? optionId(active) : undefined}
          placeholder="BTC, gold, AI basket, earn"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => { setQuery(event.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); setActive((value) => Math.min(value + 1, Math.max(options.length - 1, 0))); }
            else if (event.key === 'ArrowUp') { event.preventDefault(); setActive((value) => Math.max(value - 1, 0)); }
            else if (event.key === 'Enter' && showing && options[active]) { event.preventDefault(); setOpen(false); go(options[active].href, onNavigate); }
            else if (event.key === 'Escape') { if (query) setQuery(''); else input.current?.blur(); setOpen(false); }
          }}
        />
        <kbd className="mk-search-kbd" aria-hidden="true">/</kbd>
      </label>
      <div className="mk-search-try">
        <span className="mk-search-try-label">Try</span>
        {TRY.map((term) => (
          <button
            key={term}
            type="button"
            className="mk-search-chip"
            onClick={() => { setQuery(term); setOpen(true); input.current?.focus(); }}
          >
            {term}
          </button>
        ))}
      </div>
      <AnimatePresence>
        {showing && (
          <motion.div
            className="mk-search-pop"
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: -4 }}
            transition={{ type: 'spring', stiffness: 520, damping: 40, mass: 0.7 }}
          >
            <div id={listId} role="listbox" aria-label="Results">
              {groups.filter((group) => group.items.length > 0).map((group) => (
                <ul key={group.label} role="group" aria-label={group.label}>
                  <li role="presentation" aria-hidden="true" className="mk-search-group">{group.label}</li>
                  {group.items.map((option) => row(option, options.indexOf(option)))}
                </ul>
              ))}
            </div>
            {!options.length && <p className="mk-search-none" role="status">No match for “{query.trim()}”</p>}
            <p className="mk-search-keys" aria-hidden="true">
              <span><kbd><Icon icon={ArrowUp} size={12} /></kbd><kbd><Icon icon={ArrowDown} size={12} /></kbd> Move</span>
              <span><kbd><Icon icon={CornerDownLeft} size={12} /></kbd> Open</span>
              <span><kbd>esc</kbd> Close</span>
            </p>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
