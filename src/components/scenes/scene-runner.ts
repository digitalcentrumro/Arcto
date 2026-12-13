// The frame loop every hero scene shares (plan §6.10 motion rules):
// - starts when the browser is idle (never competes with first load) and compiles shaders without blocking
//   (KHR_parallel_shader_compile where available);
// - requestAnimationFrame, capped at `fps` (default 30); device pixel ratio capped at 1.5, a pixel budget, and the
//   GPU's MAX_TEXTURE_SIZE / MAX_VIEWPORT_DIMS;
// - pauses while the tab is hidden or the scene is off screen (IntersectionObserver);
// - quality 'still' draws ONE frame (again only after a real resize or redraw()) and never loops;
// - any GL error stops the scene for good and leaves the CSS still showing (no per-frame error spam);
// - cleans everything up (context released, listeners and observers removed).

import type { SceneQuality } from '../../lib/scene-quality';
import type { GL } from './gl';

export const MAX_DPR = 1.5;
/** Device-pixel budget for the canvas (~1920×1350); 4K screens render a little softer instead of slower. */
export const MAX_PIXELS = 2_600_000;
/** The ambient sky behind app pages sits under a veil and the page's cards, so it draws far fewer pixels (the browser
 *  scales the canvas up; the sky is soft anyway). Owner, 7 Dec 2026: "make the sky background lighter on performance":
 *  every sky frame also makes the glass header, nav and movers bar re-blur what is under them. */
export const AMBIENT_MAX_PIXELS = 1_100_000;
export const DEFAULT_FPS = 30;

export interface FrameInfo {
  /** Seconds of scene time (paused while hidden; starts at seedTime). */
  time: number;
  /** True for the single frame of the still mode. */
  still: boolean;
  /** CSS px the scene's top edge has scrolled above the viewport top, clamped to [0, scene height]. 0 when still. */
  scroll: number;
  /** Canvas pixels per CSS pixel. */
  scale: number;
}

export interface SceneRenderer {
  /** Whether render() reads FrameInfo.scroll (only then is a scroll listener installed). */
  readonly usesScroll: boolean;
  /** Polled once per frame until true: shaders compiled and linked, uniforms resolved. Throws if a program failed. */
  prepare(): boolean;
  /** The canvas was resized to width × height device pixels (scale = device px per CSS px). */
  resize(width: number, height: number, scale: number): void;
  render(frame: FrameInfo): void;
  dispose(): void;
}

export type RendererFactory = (gl: GL) => SceneRenderer;

export interface SceneOptions {
  quality: SceneQuality;
  fps?: number;
  seedTime?: number;
  /** Called with true after the first frame is on screen, false when WebGL fails or the context is lost. */
  onReady?: (ready: boolean) => void;
  /** False = paused: the first frame is still drawn (so the scene is ready), then nothing until setActive(true). The
   *  canvas keeps its last frame, so showing a paused scene is instant. Default true. */
  active?: boolean;
  /** Device-pixel budget for the canvas (default MAX_PIXELS). */
  maxPixels?: number;
}

export interface SceneController {
  /** Draw again now (e.g. intensity changed while still or paused). */
  redraw(): void;
  /** Pause (false) or resume (true) the loop; resuming draws a fresh frame at once. */
  setActive(active: boolean): void;
  stop(): void;
}

/** Canvas size in device px for a CSS size: DPR capped at MAX_DPR, area capped at maxPixels, sides at maxSide. */
export function canvasSize(cssWidth: number, cssHeight: number, dpr: number, maxSide = Infinity, maxPixels = MAX_PIXELS): { width: number; height: number; scale: number } {
  let scale = Math.min(Math.max(Number.isFinite(dpr) && dpr > 0 ? dpr : 1, 0.5), MAX_DPR);
  const area = Math.max(cssWidth * cssHeight, 1);
  if (area * scale * scale > maxPixels) scale = Math.sqrt(maxPixels / area);
  const side = Math.max(cssWidth, cssHeight, 1);
  if (side * scale > maxSide) scale = maxSide / side;
  return {
    width: Math.max(1, Math.min(Math.round(cssWidth * scale), maxSide)),
    height: Math.max(1, Math.min(Math.round(cssHeight * scale), maxSide)),
    scale,
  };
}

type IdleWindow = Window & {
  requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number;
  cancelIdleCallback?: (id: number) => void;
};

/** Runs `cb` when the browser is idle (at most `timeout` ms later). Returns a cancel function. */
function whenIdle(cb: () => void, timeout: number): () => void {
  const w = window as IdleWindow;
  if (w.requestIdleCallback && w.cancelIdleCallback) {
    const id = w.requestIdleCallback(cb, { timeout });
    return () => w.cancelIdleCallback?.(id);
  }
  const id = setTimeout(cb, 200);
  return () => clearTimeout(id);
}

export function startScene(canvas: HTMLCanvasElement, factory: RendererFactory, options: SceneOptions): SceneController {
  const still = options.quality === 'still';
  const fps = Math.min(Math.max(options.fps ?? DEFAULT_FPS, 10), 40);
  const minGap = 1000 / fps - 1.5;
  const maxPixels = Math.max(options.maxPixels ?? MAX_PIXELS, 100_000);
  const onReady = options.onReady ?? (() => {});

  let gl: GL | null = null;
  let renderer: SceneRenderer | null = null;
  let prepared = false;
  let disposed = false;
  let broken = false;
  let lost = false;
  let ready = false;
  let raf = 0;
  let last = 0;
  let onScreen = true;
  let pageVisible = !document.hidden;
  let active = options.active ?? true;
  let cssW = 0;
  let cssH = 0;
  let sized = { width: 0, height: 0, scale: 0 };
  let maxSide = 4096;
  let resizeTimer: ReturnType<typeof setTimeout> | undefined;
  let docTop = 0;
  let scrollY = 0;
  let scrollBound = false;
  const frame: FrameInfo = { time: options.seedTime ?? 0, still, scroll: 0, scale: 1 };

  const fail = (error: unknown) => {
    if (broken) return;
    broken = true;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    console.warn('[hero-scene] stopped, showing the still background', error);
    ready = false;
    onReady(false);
  };

  const measureTop = () => { docTop = canvas.getBoundingClientRect().top + window.scrollY; scrollY = window.scrollY; };
  const onScroll = () => { scrollY = window.scrollY; };

  const draw = () => {
    if (!renderer || !prepared || broken || lost || disposed || cssW < 1 || cssH < 1) return;
    frame.scale = sized.scale;
    frame.scroll = !still && renderer.usesScroll ? Math.min(Math.max(scrollY - docTop, 0), cssH) : 0;
    try {
      renderer.render(frame);
    } catch (error) {
      fail(error);
      return;
    }
    if (!ready) { ready = true; onReady(true); }
  };

  /** Applies the canvas size; true when it changed (the renderer was resized). */
  const applySize = (): boolean => {
    if (!renderer || !prepared || broken || lost) return false;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w < 1 || h < 1) return false;
    cssW = w; cssH = h;
    const size = canvasSize(w, h, window.devicePixelRatio, maxSide, maxPixels);
    if (size.width === sized.width && size.height === sized.height && size.scale === sized.scale) return false;
    sized = size;
    if (canvas.width !== size.width || canvas.height !== size.height) {
      canvas.width = size.width;
      canvas.height = size.height;
    }
    try {
      renderer.resize(size.width, size.height, size.scale);
    } catch (error) {
      fail(error);
      return false;
    }
    if (renderer.usesScroll) measureTop();
    return true;
  };

  const running = () => active && !still && !broken && !lost && !disposed && onScreen && pageVisible && !!renderer;

  const loop = (now: number) => {
    raf = 0;
    if (!prepared) {
      // waiting for the shaders (parallel compile): poll once per frame, never block
      try {
        if (!renderer?.prepare()) { if (!disposed && !broken) raf = requestAnimationFrame(loop); return; }
      } catch (error) {
        fail(error);
        return;
      }
      prepared = true;
      applySize();
      draw();
      last = now;
      if (running()) raf = requestAnimationFrame(loop);
      return;
    }
    if (!running()) { last = 0; return; }
    raf = requestAnimationFrame(loop);
    if (last && now - last < minGap) return;
    const dt = last ? Math.min(now - last, 100) / 1000 : 0;
    last = now;
    frame.time += dt;
    if (frame.time > 86_400) frame.time -= 86_400; // keep float precision in the shaders
    draw();
  };

  const update = () => {
    if (!prepared) return;
    if (running()) { if (!raf) raf = requestAnimationFrame(loop); }
    else if (raf) { cancelAnimationFrame(raf); raf = 0; last = 0; }
  };

  const bindScroll = () => {
    if (scrollBound || still || !renderer?.usesScroll) return;
    scrollBound = true;
    measureTop();
    window.addEventListener('scroll', onScroll, { passive: true });
  };

  const resizeObserver = new ResizeObserver(() => {
    if (!prepared) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (applySize()) draw(); }, 140);
  });
  const intersection = new IntersectionObserver((entries) => {
    const entry = entries[entries.length - 1];
    onScreen = entry?.isIntersecting ?? true;
    if (entry && scrollBound) { docTop = entry.boundingClientRect.top + window.scrollY; scrollY = window.scrollY; }
    update();
  });
  const onVisibility = () => { pageVisible = !document.hidden; update(); };
  const onLost = (event: Event) => {
    event.preventDefault();
    lost = true;
    ready = false;
    onReady(false);
    update();
  };
  const onRestored = () => {
    lost = false;
    prepared = false;
    sized = { width: 0, height: 0, scale: 0 };
    try { renderer?.dispose(); } catch { /* old context */ }
    renderer = null;
    if (!gl || broken || disposed) return;
    try { renderer = factory(gl); } catch (error) { fail(error); return; }
    if (!raf) raf = requestAnimationFrame(loop);
  };

  const begin = () => {
    if (disposed) return;
    gl = canvas.getContext('webgl', {
      alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: true,
      preserveDrawingBuffer: false, powerPreference: 'low-power',
    }) as GL | null;
    if (!gl) { broken = true; onReady(false); return; }
    const dims = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array | null;
    maxSide = Math.max(256, Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE) as number || 4096, dims?.[0] ?? 4096, dims?.[1] ?? 4096));
    try { renderer = factory(gl); } catch (error) { fail(error); return; }
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);
    resizeObserver.observe(canvas);
    intersection.observe(canvas);
    document.addEventListener('visibilitychange', onVisibility);
    bindScroll();
    raf = requestAnimationFrame(loop);
  };

  const cancelIdle = whenIdle(begin, 1500);

  return {
    redraw() {
      if (prepared && !raf) draw();
    },
    setActive(next: boolean) {
      if (active === next) return;
      active = next;
      if (active && prepared) draw();
      update();
    },
    stop() {
      disposed = true;
      cancelIdle();
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      clearTimeout(resizeTimer);
      resizeObserver.disconnect();
      intersection.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('scroll', onScroll);
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      try { renderer?.dispose(); } catch { /* context already gone */ }
      renderer = null;
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
      gl = null;
    },
  };
}
