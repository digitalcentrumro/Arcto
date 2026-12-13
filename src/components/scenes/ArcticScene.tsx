import { useMemo, useRef } from 'react';
import type { SceneQuality } from '../../lib/scene-quality';
import { arcticRenderer, type ArcticParams } from './arctic-renderer';
import SceneCanvas from './SceneCanvas';

export interface ArcticSceneProps {
  quality: SceneQuality;
  /** Fog and snow strength, 0..1.5 (default 1). */
  intensity?: number;
  /** Scene time to start from, in seconds (where the fog bands begin). */
  seedTime?: number;
  fps?: number;
  onReady?: (ready: boolean) => void;
  active?: boolean;
  maxPixels?: number;
  /** The range alone: no veil behind a copy column, no snowflakes (the footer's still frame). */
  plain?: boolean;
  /** The range rises from the ground on its first frames (the footer). */
  build?: boolean;
}

/** Arctic Day hero scene: layered ridges, drifting fog, slow snow, scroll parallax when animated. */
export default function ArcticScene({ quality, onReady, active, intensity = 1, seedTime = 60, fps, maxPixels, plain = false, build = false }: ArcticSceneProps) {
  const params = useRef<ArcticParams>({ intensity, plain, build });
  params.current.plain = plain;
  params.current.build = build;
  params.current.intensity = Math.min(Math.max(intensity, 0), 1.5);
  const factory = useMemo(() => arcticRenderer(params), []);
  return <SceneCanvas factory={factory} quality={quality} seedTime={seedTime} fps={fps} redrawKey={params.current.intensity} onReady={onReady} active={active} maxPixels={maxPixels} />;
}
