import { memo, useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { TrendDown, TrendUp } from '@phosphor-icons/react';
import { GlassIcon } from './ui';

/**
 * The movers bar (owner, 4 Dec 2026; v3 "Polar": a floating glass strip): fixed to the bottom of the Trade pages. Left half "Best performers",
 * right half "Worst performers", each a slow scrolling line of assets with their 24-hour change. Every asset is a
 * button: Swap loads it as the Buy token, Perps opens its market. The line is repeated as often as the bar is wide, so
 * it never runs out and shows a gap (owner, 4 Dec 2026). It stops while the pointer is on it; with
 * reduced motion it doesn't move and scrolls by hand. While it is shown the page gets room at the bottom for it
 * (data-movers on <html>), so the footer is never hidden behind it. It stays visible until the footer comes into view
 * (useFooterAside).
 */
export type Mover = { key: string; symbol: string; change: number; icon?: ReactNode; title?: string };

const pct = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value) >= 100 ? Math.round(Math.abs(value)) : Math.abs(value).toFixed(1)}%`;

/** A letter in a circle, for an asset without a picture (or whose picture fails to load). */
export function MoverLetter({ symbol }: { symbol: string }) {
  return <i className="movers-letter" aria-hidden="true">{symbol.replace(/[^a-z0-9]/gi, '').slice(0, 1).toUpperCase() || '?'}</i>;
}

function SideView({ label, tone, items, onPick, empty }: { label: string; tone: 'up' | 'down'; items: Mover[]; onPick: (key: string) => void; /** Shown when there is nothing on this side (the other side loaded). */ empty?: string }) {
  const track = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLSpanElement>(null);
  // Copies of the line: enough to cover the bar's width plus one more, so sliding by one copy never shows an end.
  const [copies, setCopies] = useState(3);
  useEffect(() => {
    const box = track.current;
    const run = first.current;
    if (!box || !run || typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => { const width = run.offsetWidth; if (width > 0) setCopies(Math.min(40, Math.max(2, Math.ceil(box.offsetWidth / width) + 1))); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(run);
    return () => observer.disconnect();
    // The observer follows every size change of the line itself; it is set up again only when the line appears.
  }, [items.length > 0]);
  // One copy slides past in about 3.2 s an item, so a long line doesn't race and a short one doesn't crawl.
  const duration = `${Math.max(12, items.length * 3.2)}s`;
  const run = (copy: number) => (
    <span key={copy} ref={copy === 0 ? first : undefined} className="movers-run" aria-hidden={copy > 0 || undefined}>
      {items.map((item) => (
        <button key={`${copy}-${item.key}`} type="button" tabIndex={copy > 0 ? -1 : undefined} title={item.title} onClick={() => onPick(item.key)}>
          {item.icon}
          <b>{item.symbol}</b>
          <span className={`movers-pct num is-${tone}`}>{pct(item.change)}</span>
        </button>
      ))}
    </span>
  );
  return (
    <div className={`movers-side is-${tone}`}>
      <span className="movers-label">
        <GlassIcon icon={tone === 'up' ? TrendUp : TrendDown} hue={tone === 'up' ? 'var(--up)' : 'var(--down)'} variant="soft" size="xs" className="movers-mark" />
        {label}
      </span>
      <div className="movers-track" ref={track} style={{ '--movers-dur': duration, '--movers-n': copies } as CSSProperties}>
        {items.length ? <div className="movers-belt">{Array.from({ length: copies }, (_, copy) => run(copy))}</div> : <span className="movers-empty">{empty ?? 'Loading…'}</span>}
      </div>
    </div>
  );
}

/** What a side shows: a new list with the same words (every price tick on Trade) draws nothing again. */
const sideText = (items: Mover[]) => items.map((item) => `${item.key}|${item.symbol}|${pct(item.change)}|${item.title ?? ''}`).join(';');
const Side = memo(SideView, (a, b) => a.label === b.label && a.tone === b.tone && a.empty === b.empty && a.onPick === b.onPick
  && (a.items === b.items || sideText(a.items) === sideText(b.items)));

/** Nothing up today (the other side loaded, so it isn't still loading). */
export const BEST_EMPTY = 'Nothing up today';
/** Nothing down today. */
export const WORST_EMPTY = 'Nothing down today';

/**
 * The bar stays on screen while you read the page and steps aside only for the footer (owner, 7 Dec 2026: "constantly
 * visible while the user is above the footer; when the footer becomes visible it disappears, and appears again when he
 * scrolls up"). The earlier rules (hide while scrolling down, hide whenever a control passed under it) made it vanish
 * all the time. Watches the site footer (AppFooter `footer.af`) as it comes and goes; no footer, never hidden.
 */
function useFooterAside() {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    let observer: IntersectionObserver | null = null;
    let watched: Element | null = null;
    const watch = () => {
      const footer = document.querySelector('footer.af');
      if (footer === watched) return;
      observer?.disconnect();
      watched = footer;
      if (!footer) { setHidden(false); return; }
      observer = new IntersectionObserver(([entry]) => setHidden(Boolean(entry?.isIntersecting)), { threshold: 0 });
      observer.observe(footer);
    };
    watch();
    // The footer can mount after the bar (page islands hydrate in any order) or be replaced on navigation.
    // At most one look per frame (live pages change the DOM many times a second).
    let frame = 0;
    const mutations = new MutationObserver(() => { if (!frame) frame = window.requestAnimationFrame(() => { frame = 0; watch(); }); });
    mutations.observe(document.body, { childList: true, subtree: true });
    return () => { mutations.disconnect(); observer?.disconnect(); if (frame) window.cancelAnimationFrame(frame); };
  }, []);
  return hidden;
}

export default function MoversBar({ best, worst, onPick, label = 'Market movers' }: {
  best: Mover[]; worst: Mover[]; onPick: (key: string) => void; label?: string;
}) {
  const [mounted, setMounted] = useState(false);
  const hidden = useFooterAside();
  // One stable handler for both sides (the page passes a new one every render), so they redraw only when their words do.
  const pick = useRef(onPick);
  pick.current = onPick;
  const onPickStable = useCallback((key: string) => pick.current(key), []);
  useEffect(() => {
    setMounted(true);
    document.documentElement.dataset.movers = '';
    return () => { delete document.documentElement.dataset.movers; };
  }, []);
  return (
    <>
      {mounted && createPortal(
        <nav className="movers" aria-label={label} data-hidden={hidden || undefined}>
          <Side label="Best performers" tone="up" items={best} onPick={onPickStable} empty={worst.length ? BEST_EMPTY : undefined} />
          <Side label="Worst performers" tone="down" items={worst} onPick={onPickStable} empty={best.length ? WORST_EMPTY : undefined} />
        </nav>,
        document.body,
      )}
    </>
  );
}
