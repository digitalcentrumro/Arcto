import { useCallback, useEffect, useRef, useState } from 'react';
import { useInView, useReducedMotion } from 'motion/react';

/**
 * The landing page's animated examples (owner, 4 Dec 2026): small, calm loops that show the real flow with real-looking
 * numbers. Each example is a pure function of one clock `t` (ms into its loop), so every frame is predictable:
 *   - the clock only runs while the example is on screen (and the tab is visible: requestAnimationFrame stops),
 *   - it pauses where it is when scrolled away and carries on when it comes back,
 *   - with prefers-reduced-motion the example shows its final, complete frame and never moves.
 */
export function useDemo<T extends Element = HTMLDivElement>(period: number, finalAt: number) {
  const ref = useRef<T>(null);
  const inView = useInView(ref, { margin: '-12% 0px -12% 0px' });
  const reduced = useReducedMotion();
  const [t, setT] = useState(0);
  const clock = useRef(0);

  useEffect(() => {
    if (!inView || reduced) return undefined;
    let raf = 0;
    let last = performance.now();
    let shown = 0;
    const tick = (now: number) => {
      clock.current = (clock.current + Math.min(now - last, 500)) % period;
      last = now;
      // About 25 frames a second is plenty for numbers and fades; CSS transitions smooth the rest.
      if (now - shown > 40) { shown = now; setT(clock.current); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [inView, reduced, period]);

  /** Jump to a moment in the loop (a step the visitor clicked). */
  const seek = useCallback((at: number) => { clock.current = at; setT(at); }, []);

  return { ref, t: reduced ? finalAt : t, seek, still: Boolean(reduced) };
}

/** 0 before `start`, 1 after `end`, eased in between. */
export function progress(t: number, start: number, end: number): number {
  if (t <= start) return 0;
  if (t >= end) return 1;
  const x = (t - start) / (end - start);
  return 1 - (1 - x) ** 3;
}

/** The first characters of `text`, typed from `start` at `perChar` ms a character. */
export function typed(text: string, t: number, start: number, perChar = 70): string {
  if (t <= start) return '';
  return text.slice(0, Math.min(text.length, Math.floor((t - start) / perChar)));
}

/** A number counting up from 0 to `to` between `start` and `end`. */
export function counted(to: number, t: number, start: number, end: number): number {
  return to * progress(t, start, end);
}

export const money = (value: number, digits = 2) => value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
