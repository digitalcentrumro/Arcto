import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Activity, ArrowRight, ChevronRight, Crosshair, Gauge, History, PlusCircle } from 'lucide-react';
import { modeById, type MarketMode, type ModeId } from '../../../lib/markets/registry';
import { placeOf, type PlaceId } from '../../../lib/markets/places';
import { GlassIcon, Icon } from '../../ui';
import { PLACE_ICONS } from '../place-icons';
import { ORDERED_PLACES, PLACE_LINE, PREVIEW_SIZE, modeGlyph, waysIn } from './parts';
import { inApp } from './shared';
import FitStage from './FitStage';
import { ProductPreview, preloadPreviews } from './product-previews';
import '../../../styles/markets-explorer.css';

/**
 * Explore Arcto (owner, 8 Dec 2026: the Markets page as the way into everything the app does; "a preview for each
 * feature … including chart, trading panel, everything"). One card of a fixed size, three columns: the six places; the
 * features of the one you point at; and a large preview of the feature you point at, built from the product's own
 * components with live or example data (product-previews.tsx) and fitted to the panel. You can play with a preview, but
 * only the two Open buttons go to a product (owner, 9 Dec 2026): pointing at or clicking a place or a feature only shows it. The
 * last place you looked at is kept for
 * the visit; the features you used last sit in the head.
 */
const SEEN_KEY = 'arcto:explorer-place';
/** How long the pointer rests on a row before its preview loads: long enough that sweeping across the list on the way
 *  elsewhere loads nothing (owner, 9 Dec 2026: the previews must not weigh on the page). */
const INTENT_MS = 140;

/** True while the element is on screen. The preview runs only then: scrolled away, it stops (nothing polls or animates). */
function useOnScreen<T extends Element>(ref: { current: T | null }) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver === 'undefined') { setOn(true); return undefined; }
    const observer = new IntersectionObserver(([entry]) => setOn(entry.isIntersecting), { rootMargin: '120px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);
  return on;
}

/** Waits for a quiet moment after the page loads (the hub's own data first), then says go. */
function useIdle(enabled: boolean) {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    if (!enabled || idle) return undefined;
    const w = window as Window & { requestIdleCallback?: (run: () => void, options?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
    if (w.requestIdleCallback) { const id = w.requestIdleCallback(() => setIdle(true), { timeout: 1500 }); return () => w.cancelIdleCallback?.(id); }
    const id = window.setTimeout(() => setIdle(true), 300);
    return () => window.clearTimeout(id);
  }, [enabled, idle]);
  return idle;
}

/** Phones (owner, 9 Dec 2026: "keep it simple on mobile, but still look good"): no preview; a feature opens on tap. */
const PHONE = '(max-width: 640px)';
const watchPhone = (change: () => void) => { const media = window.matchMedia(PHONE); media.addEventListener('change', change); return () => media.removeEventListener('change', change); };
const usePhone = () => useSyncExternalStore(watchPhone, () => window.matchMedia(PHONE).matches, () => false);

function readSeen(): PlaceId {
  try {
    const saved = window.sessionStorage.getItem(SEEN_KEY);
    return ORDERED_PLACES.some((place) => place.id === saved) ? (saved as PlaceId) : 'trade';
  } catch { return 'trade'; }
}

/** Positions has no features of its own: what you find there instead. */
const POSITIONS_POINTS = [
  { icon: Activity, title: 'Live result', line: 'Every trade’s result as it moves.' },
  { icon: Gauge, title: 'Room to liquidation', line: 'How far each trade is from its end.' },
  { icon: Crosshair, title: 'Target and stop', line: 'Set or change them on the row.' },
  { icon: PlusCircle, title: 'Add margin or close', line: 'One tap, from the same row.' },
] as const;

export default function Explorer({ recent = [], onNavigate }: { recent?: readonly ModeId[]; onNavigate?: (href: string) => void }) {
  const [active, setActive] = useState<PlaceId>(() => (typeof window === 'undefined' ? 'trade' : readSeen()));
  const [way, setWay] = useState<ModeId | null>(null);
  const phone = usePhone();
  const intent = useRef<number | null>(null);
  const shot = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(shot);
  const ready = useIdle(onScreen);
  const place = ORDERED_PLACES.find((entry) => entry.id === active) ?? ORDERED_PLACES[0];
  const ways = waysIn(place.id);
  const shownMode: MarketMode | null = (way && ways.find((mode) => mode.id === way)) || ways[0] || null;
  const previewId: ModeId | 'positions' = shownMode?.id ?? 'positions';
  const href = shownMode?.home ?? place.path;
  const lastUsed = useMemo(() => recent.map((id) => modeById(id)).filter((mode): mode is MarketMode => Boolean(mode)).slice(0, 4), [recent]);

  useEffect(() => { try { window.sessionStorage.setItem(SEEN_KEY, active); } catch { /* this view only */ } }, [active]);
  useEffect(() => () => { if (intent.current) window.clearTimeout(intent.current); }, []);

  // Pointing: a short intent delay, so sweeping across on the way elsewhere doesn't flicker the preview.
  const after = (run: () => void) => {
    if (intent.current) window.clearTimeout(intent.current);
    intent.current = window.setTimeout(run, INTENT_MS);
  };
  const cancel = () => { if (intent.current) window.clearTimeout(intent.current); };
  const choosePlace = (id: PlaceId) => { setActive(id); setWay(null); };
  // The place in view's previews start downloading before a feature is picked.
  useEffect(() => { if (!phone) preloadPreviews(active); }, [active, phone]);

  return (
    <section className="ex" aria-labelledby="ex-title">
      <header className="ex-head">
        <div>
          <h2 id="ex-title">Explore Arcto</h2>
          <p>{phone ? 'Every place and feature. Tap one to open it.' : 'Every place and feature, as it looks inside. Point or tap to preview, then open it.'}</p>
        </div>
        {lastUsed.length > 0 && (
          <nav className="ex-recent" aria-label="Jump back in">
            <span className="ex-recent-label"><Icon icon={History} size="sm" />Jump back in</span>
            <span className="ex-recent-list">
              {lastUsed.map((mode) => {
                const home = placeOf(mode)?.id ?? 'trade';
                // The feature's place under its name ("Harvest · Earn"); not when they're the same word (Trade).
                const where = ORDERED_PLACES.find((entry) => entry.id === home)?.name;
                const body = (
                  <>
                    <GlassIcon icon={modeGlyph(mode)} hue={home} size="xs" />
                    <span className="ex-recent-text"><b>{mode.name}</b>{where && where !== mode.name && <small>{where}</small>}</span>
                  </>
                );
                return phone
                  ? <a key={mode.id} href={mode.home} data-hue={home} onClick={inApp(mode.home, onNavigate)}>{body}</a>
                  : <button type="button" key={mode.id} data-hue={home} onMouseEnter={() => preloadPreviews(home)} onClick={() => { setActive(home); setWay(mode.id); }}>{body}</button>;
              })}
            </span>
          </nav>
        )}
      </header>

      <div className="ex-body" data-hue={place.id}>
        <nav className="ex-rail" aria-label="Places">
          {ORDERED_PLACES.map((entry) => {
            const on = entry.id === active;
            const count = waysIn(entry.id).length;
            return (
              <button type="button" key={entry.id} data-hue={entry.id} className={`ex-place${on ? ' is-on' : ''}`} aria-pressed={on}
                onMouseEnter={() => { preloadPreviews(entry.id); after(() => choosePlace(entry.id)); }} onMouseLeave={cancel} onClick={() => { cancel(); if (!on) choosePlace(entry.id); }}>
                <GlassIcon icon={PLACE_ICONS[entry.id]} hue={entry.id} size="sm" />
                <span className="ex-place-text"><b>{entry.name}</b><small>{count ? `${count} feature${count === 1 ? '' : 's'}` : 'Your open trades'}</small></span>
                <Icon icon={ChevronRight} size="sm" className="ex-go" />
              </button>
            );
          })}
        </nav>

        <div className="ex-list">
          <div className="ex-list-head">
            <h3>{place.name}</h3>
            <p>{PLACE_LINE[place.id]}</p>
          </div>
          <ul className="ex-ways" aria-label={`Inside ${place.name}`}>
            {ways.map((mode) => {
              const on = mode.id === shownMode?.id;
              const body = (
                <>
                  <GlassIcon icon={modeGlyph(mode)} hue={place.id} size="sm" variant={on && !phone ? 'solid' : 'soft'} />
                  <span className="ex-way-text"><b>{mode.name}</b><small>{mode.tagline}</small></span>
                  {phone && <Icon icon={ChevronRight} size="sm" className="ex-way-go" />}
                </>
              );
              return (
                <li key={mode.id}>
                  {phone ? (
                    <a href={mode.home} onClick={inApp(mode.home, onNavigate)}>{body}</a>
                  ) : (
                    <button type="button" className={on ? 'is-on' : undefined} aria-pressed={on}
                      onMouseEnter={() => after(() => setWay(mode.id))} onMouseLeave={cancel} onClick={() => { cancel(); setWay(mode.id); }}>
                      {body}
                    </button>
                  )}
                </li>
              );
            })}
            {!ways.length && POSITIONS_POINTS.map((point) => (
              <li key={point.title} className="ex-point">
                <GlassIcon icon={point.icon} hue={place.id} size="sm" variant="soft" />
                <span className="ex-way-text"><b>{point.title}</b><small>{point.line}</small></span>
              </li>
            ))}
          </ul>
          <a className="ex-open" href={place.path} onClick={inApp(place.path, onNavigate)}>
            Open {place.name}<Icon icon={ArrowRight} size="sm" />
          </a>
        </div>

        {!phone && (
        <div className="ex-shot" data-hue={place.id} ref={shot}>
          {/* The product itself, live and interactive, fitted into the panel (product-previews.tsx). */}
          {/* A preview is to play with: no link inside it goes anywhere (only the Open buttons do). */}
          <div className="ex-shot-view" key={previewId} onClickCapture={(event) => { if ((event.target as Element).closest('a[href]')) event.preventDefault(); }}>
            {onScreen && ready
              ? <FitStage width={PREVIEW_SIZE.width} height={PREVIEW_SIZE.height}><ProductPreview mode={previewId} /></FitStage>
              : <div className="ex-shot-rest" aria-hidden="true" />}
          </div>
          <div className="ex-shot-cap">
            <span><b>{shownMode?.name ?? place.name}</b><small>{shownMode?.tagline ?? PLACE_LINE[place.id]}</small></span>
            <a className="ex-shot-go" href={href} onClick={inApp(href, onNavigate)}>Open {shownMode?.name ?? place.name}<Icon icon={ArrowRight} size="sm" /></a>
          </div>
        </div>
        )}
      </div>
    </section>
  );
}
