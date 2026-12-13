import { useEffect, useRef, useState } from 'react';
import NumberFlow, { type Format, type NumberFlowElement } from '@number-flow/react';
import { useReducedMotion } from 'motion/react';
import { MINUS } from '../../lib/minus';
import { numberFormat } from '../../lib/intl-cache';
import { cx } from './cx';

/**
 * A live figure that rolls from one value to the next (@number-flow/react, odometer style): prices, balances, results.
 * Tabular, accessible (a visually hidden copy of the full value for screen readers and tests), still with reduced motion.
 *
 *   <Figure value={balance} format={{ style: 'currency', currency: 'USD' }} />
 *   <Figure value={change} format={{ style: 'percent', maximumFractionDigits: 2, signDisplay: 'exceptZero' }} tone="auto" />
 *
 * `tone="auto"` colours by sign (up / down) and is never the only signal: pair it with a sign or an arrow.
 * Negatives show the true minus sign (U+2212, lib/minus.ts) instead of Intl's hyphen: the sign goes in front of the
 * prefix ("−$3.10"), or after a word-like prefix that ends in a space ("≈ −3.1%").
 */
export type FigureProps = {
  value: number;
  format?: Format;
  locales?: string;
  prefix?: string;
  suffix?: string;
  tone?: 'auto' | 'up' | 'down' | 'muted';
  /** Hero numbers (balances, headline prices): display sizing and tracking (is-display) instead of .num. */
  display?: boolean;
  className?: string;
  /** What the digits show for now (e.g. 0 before a count-up starts); screen readers and tests always get `value`. */
  rollFrom?: number;
};

/*
 * A figure rolls only while it is on (or near) the screen (owner, 9 Dec 2026, performance audit). For an animated
 * figure NumberFlow reads the layout when its value changes (offsetWidth, then each digit's position), and React updates
 * every figure of a page at once: on Markets ~22 figures forced ~22 full layouts in one frame, 200-300 ms, every
 * refresh, which is what froze the rolling numbers. A figure off screen changes its digits without animating, reading
 * nothing. One shared IntersectionObserver for every figure.
 */
const onScreenSetters = new Map<Element, (on: boolean) => void>();
let screenObserver: IntersectionObserver | null = null;
function watchOnScreen(element: Element, set: (on: boolean) => void): () => void {
  if (typeof IntersectionObserver === 'undefined') { set(true); return () => undefined; }
  screenObserver ??= new IntersectionObserver((entries) => {
    for (const entry of entries) onScreenSetters.get(entry.target)?.(entry.isIntersecting);
  }, { rootMargin: '160px 0px' });
  onScreenSetters.set(element, set);
  screenObserver.observe(element);
  return () => { onScreenSetters.delete(element); screenObserver?.unobserve(element); };
}

export function Figure({ value, format, locales = 'en-US', prefix, suffix, tone, display = false, className, rollFrom }: FigureProps) {
  const reduced = useReducedMotion();
  const flow = useRef<NumberFlowElement>(null);
  const [onScreen, setOnScreen] = useState(false);
  useEffect(() => { const element = flow.current; return element ? watchOnScreen(element, setOnScreen) : undefined; }, []);
  const shown = Number.isFinite(value) ? value : 0;
  const toneClass = tone === 'auto' ? (shown > 0 ? 'is-up' : shown < 0 ? 'is-down' : undefined) : tone ? `is-${tone}` : undefined;
  // Intl writes a hyphen for negatives: drop its sign and draw U+2212 ourselves (not on a value that shows as zero).
  const negative = shown < 0 && format?.signDisplay !== 'never'
    && /[1-9]/.test(numberFormat(locales, { ...format, signDisplay: 'never' } as Intl.NumberFormatOptions).format(-shown));
  const shownPrefix = !negative ? prefix : prefix && /\s$/.test(prefix) ? `${prefix}${MINUS}` : `${MINUS}${prefix ?? ''}`;
  const shownFormat: Format | undefined = negative ? { ...format, signDisplay: 'never' } : format;
  // NumberFlow draws each digit apart inside its shadow root with no readable value (8 Dec 2026: screen readers and the
  // test suite read nothing): a visually hidden copy carries the value, the animated digits are hidden from them.
  let text: string;
  try { text = `${shownPrefix ?? ''}${numberFormat(locales, shownFormat as Intl.NumberFormatOptions).format(shown)}${suffix ?? ''}`; }
  catch { text = `${shownPrefix ?? ''}${shown}${suffix ?? ''}`; }
  return (
    <>
      <span className="ui-sr">{text}</span>
      <NumberFlow
        ref={flow}
        aria-hidden="true"
        className={cx('ui-figure', display ? 'is-display' : 'num', toneClass, className)}
        value={rollFrom !== undefined && Number.isFinite(rollFrom) ? rollFrom : shown}
        format={shownFormat}
        locales={locales}
        prefix={shownPrefix}
        suffix={suffix}
        animated={!reduced && onScreen}
        willChange={onScreen}
      />
    </>
  );
}
