import { useCallback, useEffect, useState } from 'react';
import HeroScene, { type SceneTheme } from './HeroScene';
import { AMBIENT_MAX_PIXELS } from './scene-runner';

/**
 * The sky behind every app page (v3, owner 6 Dec 2026: "use the mountains and the aurora from the presentation page in
 * the app, without bothering the user"). The presentation's own scenes (Aurora Night by night, Arctic Day's ridges and
 * fog by day) drawn into one fixed layer behind the page, under a veil that keeps the middle of the screen calm:
 *  - the aurora shows across the top, behind the header and page titles; the mountains rest along the bottom edge;
 *  - working pages (trade, positions …) get a deeper veil and a dimmer sky than the Markets hub;
 *  - 15 frames a second at most and about 1.1M pixels (scene-runner AMBIENT_MAX_PIXELS: the veil and the cards cover
 *    its detail), paused while the tab is hidden (scene-runner), one still frame on weak devices and
 *    with reduced motion (lib/scene-quality.ts);
 *  - the visitor picks Live, Still or Off (header button), remembered in this browser.
 * Never takes input, never sizes anything.
 */
export type SkyMode = 'live' | 'still' | 'off';
export const SKY_KEY = 'arcto:sky';
export const SKY_EVENT = 'arcto:sky';
const MODES: readonly SkyMode[] = ['live', 'still', 'off'];

export function readSkyMode(): SkyMode {
  try {
    const value = localStorage.getItem(SKY_KEY);
    return MODES.includes(value as SkyMode) ? (value as SkyMode) : 'live';
  } catch { return 'live'; }
}

/** The visitor's Sky setting and a setter that tells every listener (the header button and the sky itself). */
export function useSkyMode(): [SkyMode, (next: SkyMode) => void] {
  const [mode, setMode] = useState<SkyMode>('live');
  useEffect(() => {
    setMode(readSkyMode());
    const onChange = () => setMode(readSkyMode());
    window.addEventListener(SKY_EVENT, onChange);
    window.addEventListener('storage', onChange);
    return () => { window.removeEventListener(SKY_EVENT, onChange); window.removeEventListener('storage', onChange); };
  }, []);
  const set = useCallback((next: SkyMode) => {
    try { localStorage.setItem(SKY_KEY, next); } catch { /* private mode: this visit only */ }
    setMode(next);
    window.dispatchEvent(new Event(SKY_EVENT));
  }, []);
  return [mode, set];
}

/** The next setting when the header button is pressed: Live → Still → Off → Live. */
export const nextSkyMode = (mode: SkyMode): SkyMode => MODES[(MODES.indexOf(mode) + 1) % MODES.length];

function readTheme(): SceneTheme {
  return typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

/**
 * Both themes' skies are made once and kept ready (owner, 6 Dec 2026: "hold both themes ready so switching is
 * instant"): the one for the other theme is drawn once, then paused (no frames, no GPU work) and hidden. Which one shows
 * is decided in CSS by html[data-theme] itself (polar.css), so it flips in the same frame as the rest of the page; the
 * paused one keeps its last frame, so it appears at once and simply resumes.
 */
/** Frames per second behind app pages. The aurora drifts slowly, 15 is enough; the light sky's falling snow steps
 *  visibly at 15 (owner, 9 Dec 2026: "feels like 5 FPS"), so it runs at 30. */
export const SKY_FPS = { dark: 15, light: 30 } as const;

export default function AmbientSky({ calm = false }: { calm?: boolean }) {
  const [mode] = useSkyMode();
  const [theme, setTheme] = useState<SceneTheme>(readTheme);

  useEffect(() => {
    document.documentElement.dataset.sky = mode;
    return () => { delete document.documentElement.dataset.sky; };
  }, [mode]);

  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(readTheme()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);

  if (mode === 'off') return <div className="ambient-sky is-off" aria-hidden="true" />;
  return (
    <div className={`ambient-sky${calm ? ' is-calm' : ''}`} aria-hidden="true">
      {(['dark', 'light'] as const).map((scene) => (
        <div key={scene} className="ambient-sky__layer" data-scene={scene}>
          <HeroScene className="ambient-sky__scene" theme={scene} active={scene === theme} intensity={calm ? 0.62 : 0.9}
            seedTime={220} fps={SKY_FPS[scene]} maxPixels={AMBIENT_MAX_PIXELS} still={mode === 'still'} />
          <div className="ambient-sky__veil" />
        </div>
      ))}
    </div>
  );
}
