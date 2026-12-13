import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

/**
 * Fills the preview panel with a product preview (owner, 9 Dec 2026: "make sure the preview fills the preview panel as
 * much as possible"). The preview is laid out for a design size (`width` × `height`, about the product's own scale) and
 * drawn at one scale for the whole panel: the scale that keeps the design size inside the panel (never above 1), and the
 * box it gets is the panel's whole area at that scale, so its layout stretches (charts grow, columns widen) to fill the
 * panel edge to edge instead of floating in the middle. A transform keeps the design exact and interactive.
 */
export default function FitStage({ width, height, children, className }: { width: number; height: number; children: ReactNode; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<{ scale: number; w: number; h: number } | null>(null);

  useLayoutEffect(() => {
    const outer = box.current;
    if (!outer) return undefined;
    const measure = () => {
      const { width: availW, height: availH } = outer.getBoundingClientRect();
      if (!availW || !availH) return;
      const scale = Math.min(1, availW / width, availH / height);
      const next = { scale, w: availW / scale, h: availH / scale };
      setFit((now) => (now && Math.abs(now.scale - next.scale) < 0.001 && Math.abs(now.w - next.w) < 1 && Math.abs(now.h - next.h) < 1 ? now : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(outer);
    return () => observer.disconnect();
  }, [width, height]);

  return (
    <div ref={box} className={`fit-stage${className ? ` ${className}` : ''}`}>
      {fit && (
        <div className="fit-stage-content" style={{ width: fit.w, height: fit.h, transform: `scale(${fit.scale})` }}>
          {children}
        </div>
      )}
    </div>
  );
}
