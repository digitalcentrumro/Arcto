// Hero scene quality (plan §6.10, motion rules). The Arcto hero scenes (Aurora Night, Arctic Day) animate only on
// devices that can afford it; everything else gets ONE still frame. The decision is a pure function so it can be
// unit-tested; `readSceneQualityInput()` gathers the inputs in the browser.

export type SceneQuality = 'full' | 'still';

export interface SceneQualityInput {
  /** `prefers-reduced-motion: reduce` matches. */
  reducedMotion: boolean;
  /** navigator.deviceMemory in GB; undefined when the browser does not tell (Safari, Firefox). */
  deviceMemory?: number;
  /** navigator.hardwareConcurrency; undefined when unknown. */
  hardwareConcurrency?: number;
  /** navigator.connection.saveData (Data Saver / Lite mode). */
  saveData?: boolean;
  /** A WebGL context can be created. */
  webgl: boolean;
  /** WebGL runs on a GPU (false for software renderers: SwiftShader, llvmpipe, Microsoft Basic Render, or a context
   *  that fails with failIfMajorPerformanceCaveat). Undefined = unknown, treated as hardware. */
  hardwareGL?: boolean;
  /** location.search, for the `?scene=still|full` testing override. */
  search?: string;
  /** window.innerWidth in CSS px. On phones (< PHONE_MAX_WIDTH) the hero panel covers the scene: one still frame. */
  viewportWidth?: number;
}

/** Below this width the scene sits behind the full-width ticket, so animating it would only cost battery. */
export const PHONE_MAX_WIDTH = 600;

/** Devices under these get the still frame. */
export const MIN_DEVICE_MEMORY_GB = 4;
export const MIN_CPU_CORES = 4;

/** `?scene=still` or `?scene=full` (case-insensitive); null when absent or unknown. */
export function parseSceneOverride(search: string | undefined | null): SceneQuality | null {
  if (!search) return null;
  let value: string | null = null;
  try {
    value = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search).get('scene');
  } catch {
    return null;
  }
  const v = value?.trim().toLowerCase();
  return v === 'still' || v === 'full' ? v : null;
}

/** True when a known device figure is below the bar. Unknown (undefined / NaN / 0) never counts as weak. */
export function isWeakDevice(input: Pick<SceneQualityInput, 'deviceMemory' | 'hardwareConcurrency' | 'saveData'>): boolean {
  const known = (n: number | undefined): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;
  if (input.saveData === true) return true;
  if (known(input.deviceMemory) && input.deviceMemory < MIN_DEVICE_MEMORY_GB) return true;
  if (known(input.hardwareConcurrency) && input.hardwareConcurrency < MIN_CPU_CORES) return true;
  return false;
}

/**
 * 'full' = animated loop, 'still' = render one frame and stop.
 * Order: no WebGL → still (the component then shows the CSS still); `?scene=` override (testing) → as asked;
 * reduced motion → still; software WebGL → still; weak device or Data Saver → still; otherwise full.
 */
export function decideSceneQuality(input: SceneQualityInput): SceneQuality {
  if (!input.webgl) return 'still';
  const override = parseSceneOverride(input.search);
  if (override) return override;
  if (input.reducedMotion) return 'still';
  if (input.hardwareGL === false) return 'still';
  if (isWeakDevice(input)) return 'still';
  if (typeof input.viewportWidth === 'number' && input.viewportWidth > 0 && input.viewportWidth < PHONE_MAX_WIDTH) return 'still';
  return 'full';
}

/** Renderer strings of software WebGL implementations. */
export const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|basic render|software|mesa offscreen|lavapipe/i;

/** True when a WebGL renderer string names a software rasteriser. Empty / unknown → false. */
export function isSoftwareRenderer(renderer: string | null | undefined): boolean {
  return !!renderer && SOFTWARE_RENDERER.test(renderer);
}

export interface WebGLSupport {
  webgl: boolean;
  hardwareGL: boolean;
}

let glCache: WebGLSupport | undefined;

/** Can this browser create a WebGL context, and is it on a GPU? Cached; probe contexts are released at once. */
export function detectWebGLSupport(): WebGLSupport {
  if (glCache) return glCache;
  if (typeof document === 'undefined') return { webgl: false, hardwareGL: false };
  const release = (gl: WebGLRenderingContext | null) => gl?.getExtension('WEBGL_lose_context')?.loseContext();
  let result: WebGLSupport = { webgl: false, hardwareGL: false };
  try {
    const gl = document.createElement('canvas').getContext('webgl') as WebGLRenderingContext | null;
    if (gl) {
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      const renderer = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL) ?? '') : String(gl.getParameter(gl.RENDERER) ?? '');
      release(gl);
      // a context that refuses to start when the browser would fall back to software rendering
      const strict = document.createElement('canvas').getContext('webgl', { failIfMajorPerformanceCaveat: true }) as WebGLRenderingContext | null;
      release(strict);
      result = { webgl: true, hardwareGL: !!strict && !isSoftwareRenderer(renderer) };
    }
  } catch {
    result = { webgl: false, hardwareGL: false };
  }
  glCache = result;
  return result;
}

/** Can this browser create a WebGL context? */
export function detectWebGL(): boolean {
  return detectWebGLSupport().webgl;
}

interface NavigatorHints {
  deviceMemory?: number;
  connection?: { saveData?: boolean };
}

export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

/** Browser inputs for decideSceneQuality. Safe to call on the server (returns a still-frame input). */
export function readSceneQualityInput(): SceneQualityInput {
  if (typeof window === 'undefined') return { reducedMotion: true, webgl: false };
  const nav = navigator as Navigator & NavigatorHints;
  return {
    reducedMotion: !!window.matchMedia?.(REDUCED_MOTION_QUERY).matches,
    deviceMemory: nav.deviceMemory,
    hardwareConcurrency: nav.hardwareConcurrency,
    saveData: nav.connection?.saveData,
    ...detectWebGLSupport(),
    search: window.location.search,
    viewportWidth: window.innerWidth,
  };
}

/** The quality for this browser right now. */
export function sceneQuality(): SceneQuality {
  return decideSceneQuality(readSceneQualityInput());
}
