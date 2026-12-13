import { useEffect, useRef, useState } from 'react';

/**
 * A number that counts up from zero when it first appears and rolls to each new value, with a short mint (up) or red
 * (down) flash on change. Screen readers get the final value only. Respects reduced motion.
 */
export default function RollingNumber({ value, format, duration = 900, className = '' }: { value: number; format: (value: number) => string; duration?: number; className?: string }) {
  const [display, setDisplay] = useState(0);
  const [flash, setFlash] = useState<'up' | 'down' | null>(null);
  const current = useRef(0);
  const settled = useRef(false);

  useEffect(() => {
    const from = current.current;
    const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    // Flash only on real changes after the first count-up, not on the count-up itself.
    let clear = 0;
    if (settled.current && from !== value) {
      setFlash(value > from ? 'up' : 'down');
      clear = window.setTimeout(() => setFlash(null), 1400);
    }
    if (reduce || from === value) {
      current.current = value; setDisplay(value); settled.current = true;
      return () => window.clearTimeout(clear);
    }
    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / duration);
      const next = from + (value - from) * (1 - Math.pow(1 - progress, 4));
      current.current = next;
      setDisplay(next);
      if (progress < 1) frame = requestAnimationFrame(tick);
      else { current.current = value; settled.current = true; }
    };
    frame = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(frame); window.clearTimeout(clear); };
  }, [value, duration]);

  return (
    <span className={`rolling-number${flash ? ` is-${flash}` : ''}${className ? ` ${className}` : ''}`}>
      <span aria-hidden="true">{format(display)}</span>
      <span className="visually-hidden">{format(value)}</span>
    </span>
  );
}
