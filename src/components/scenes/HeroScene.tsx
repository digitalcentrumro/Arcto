import { useEffect, useState } from 'react';
import { REDUCED_MOTION_QUERY, sceneQuality, type SceneQuality } from '../../lib/scene-quality';
import ArcticScene from './ArcticScene';
import AuroraScene from './AuroraScene';

export type SceneTheme = 'light' | 'dark';

export interface HeroSceneProps {
  className?: string;
  /** Scene strength, 0..1.5 (default 1): aurora brightness by night, fog and snow by day. */
  intensity?: number;
  /** Scene time to start from (seconds); pick different values for different heroes. */
  seedTime?: number;
  /** Frame cap (default 30). The ambient sky behind the app runs slower. */
  fps?: number;
  /** 'still' forces one frame even where the device could animate (the visitor's own Sky setting). */
  still?: boolean;
  /** Draw this theme's scene whatever html[data-theme] says (the ambient sky cross-fades between themes). */
  theme?: SceneTheme;
  /** True once the first WebGL frame is on screen (false when WebGL fails). */
  onReady?: (ready: boolean) => void;
  /** False keeps the scene drawn and ready but paused (the ambient sky's hidden theme). */
  active?: boolean;
  /** Device-pixel budget (default scene-runner MAX_PIXELS); the ambient sky asks for fewer. */
  maxPixels?: number;
  /** Arctic Day only: the range alone, no veil behind a copy column and no snowflakes (the footer). */
  plain?: boolean;
  /** Arctic Day only: the range rises from the ground on its first frames (the footer). */
  build?: boolean;
}

function readTheme(): SceneTheme {
  const root = document.documentElement;
  const value = root.getAttribute('data-theme') ?? (root.classList.contains('light') ? 'light' : 'dark');
  return value === 'light' ? 'light' : 'dark';
}

/** html[data-theme], live (MutationObserver). null until mounted. */
export function useHtmlTheme(): SceneTheme | null {
  const [theme, setTheme] = useState<SceneTheme | null>(null);
  useEffect(() => {
    setTheme(readTheme());
    const observer = new MutationObserver(() => setTheme(readTheme()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
    return () => observer.disconnect();
  }, []);
  return theme;
}

/** 'full' | 'still' for this browser, re-decided when the reduced-motion setting changes. null until mounted. */
function useSceneQuality(): SceneQuality | null {
  const [quality, setQuality] = useState<SceneQuality | null>(null);
  useEffect(() => {
    setQuality(sceneQuality());
    const media = window.matchMedia?.(REDUCED_MOTION_QUERY);
    const onChange = () => setQuality(sceneQuality());
    media?.addEventListener?.('change', onChange);
    return () => media?.removeEventListener?.('change', onChange);
  }, []);
  return quality;
}

/**
 * The Arcto hero background: Aurora Night for html[data-theme='dark'], Arctic Day for 'light', switching live.
 * Fills its positioned parent (absolute, inset 0), never takes input and never sizes anything (no layout shift).
 * Until the first WebGL frame, and wherever WebGL is missing, the CSS still from scenes.css shows instead.
 */
export default function HeroScene({ className, intensity = 1, seedTime, fps, still = false, theme: forced, onReady, active, maxPixels, plain, build }: HeroSceneProps) {
  const htmlTheme = useHtmlTheme();
  const theme = forced ?? htmlTheme;
  const detected = useSceneQuality();
  const quality = detected && still ? 'still' : detected;
  // 'failed' only when WebGL can't draw: then the CSS still (gradient + ridges) is the background for good. Until the
  // first frame only the plain sky shows, never the stand-in ridges (owner, 7 Dec 2026: "placeholder first, then the
  // real one").
  const [webgl, setWebgl] = useState<'wait' | 'ready' | 'failed'>('wait');
  const ready = (ok: boolean) => { setWebgl(ok ? 'ready' : 'failed'); onReady?.(ok); };
  return (
    <div
      className={className ? `hero-scene ${className}` : 'hero-scene'}
      aria-hidden="true"
      data-scene={theme ?? undefined}
      data-quality={quality ?? undefined}
      data-webgl={webgl}
    >
      {theme && quality && (theme === 'dark'
        ? <AuroraScene key="aurora" quality={quality} intensity={intensity} seedTime={seedTime} fps={fps} onReady={ready} active={active} maxPixels={maxPixels} />
        : <ArcticScene key="arctic" quality={quality} intensity={intensity} seedTime={seedTime} fps={fps} onReady={ready} active={active} maxPixels={maxPixels} plain={plain} build={build} />)}
    </div>
  );
}

export { HeroScene };
