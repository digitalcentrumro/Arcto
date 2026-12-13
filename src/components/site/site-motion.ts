import { useEffect, useRef, useState } from 'react';
import { useInView, useReducedMotion } from 'motion/react';

/**
 * The presentation page's examples (the main site): each one is a pure function of one clock `t` (ms into its loop).
 * The clock only runs while the example is on screen and the tab is visible (requestAnimationFrame stops in hidden
 * tabs); scrolled away it pauses where it is. With prefers-reduced-motion it shows its final, complete frame.
 */
export function useLoop<T extends Element = HTMLDivElement>(period: number, finalAt: number) {
  const ref = useRef<T>(null);
  const inView = useInView(ref, { margin: '-10% 0px -10% 0px' });
  // Rewound to the start just before it scrolls into sight, so nobody sees the finished frame jump back.
  const near = useInView(ref, { margin: '0px 0px 40% 0px' });
  const reduced = useReducedMotion();
  const [t, setT] = useState(finalAt);
  const clock = useRef(0);
  const started = useRef(false);

  useEffect(() => {
    // The server and the first paint show the finished frame (no JS, no motion: still complete).
    if (!near || reduced || started.current) return;
    started.current = true;
    clock.current = 0;
    setT(0);
  }, [near, reduced]);

  useEffect(() => {
    if (!inView || reduced) return undefined;
    let raf = 0;
    let last = performance.now();
    let shown = 0;
    const tick = (now: number) => {
      clock.current = (clock.current + Math.min(now - last, 500)) % period;
      last = now;
      if (now - shown > 33) { shown = now; setT(clock.current); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [inView, reduced, period]);

  return { ref, t: reduced ? finalAt : t };
}

/** 0 before `start`, 1 after `end`, eased (cubic out) in between. */
export function ease(t: number, start: number, end: number): number {
  if (t <= start) return 0;
  if (t >= end) return 1;
  const x = (t - start) / (end - start);
  return 1 - (1 - x) ** 3;
}

export const usd = (value: number, digits = 2) =>
  value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
