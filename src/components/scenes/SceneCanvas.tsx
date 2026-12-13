import { useEffect, useRef } from 'react';
import type { SceneQuality } from '../../lib/scene-quality';
import { startScene, type RendererFactory, type SceneController } from './scene-runner';

interface Props {
  factory: RendererFactory;
  quality: SceneQuality;
  fps?: number;
  seedTime?: number;
  /** When this changes the scene draws again at once (e.g. intensity while still or paused). */
  redrawKey?: unknown;
  /** True once the first frame is on screen; false when WebGL fails. */
  onReady?: (ready: boolean) => void;
  /** False keeps the scene ready but paused (scene-runner setActive). */
  active?: boolean;
  /** Device-pixel budget (scene-runner MAX_PIXELS by default). */
  maxPixels?: number;
}

/**
 * Hosts one WebGL canvas. The canvas is created inside the effect (and removed on cleanup), so a remount never
 * reuses a context that was released. It fades in after its first frame; until then the CSS still shows through.
 */
export default function SceneCanvas({ factory, quality, fps, seedTime, redrawKey, onReady, active = true, maxPixels }: Props) {
  const activeRef = useRef(active);
  activeRef.current = active;
  const hostRef = useRef<HTMLDivElement>(null);
  const readyRef = useRef(onReady);
  readyRef.current = onReady;
  const controller = useRef<SceneController | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const canvas = document.createElement('canvas');
    canvas.className = 'hero-scene__canvas';
    canvas.setAttribute('aria-hidden', 'true');
    host.appendChild(canvas);
    const scene = startScene(canvas, factory, {
      quality, fps, seedTime, maxPixels, active: activeRef.current,
      onReady: (ready) => { canvas.classList.toggle('is-ready', ready); readyRef.current?.(ready); },
    });
    controller.current = scene;
    return () => {
      controller.current = null;
      scene.stop();
      canvas.remove();
    };
  }, [factory, quality, fps, seedTime, maxPixels]);

  useEffect(() => { controller.current?.redraw(); }, [redrawKey]);
  useEffect(() => { controller.current?.setActive(active); }, [active]);

  return <div ref={hostRef} className="hero-scene__host" />;
}
