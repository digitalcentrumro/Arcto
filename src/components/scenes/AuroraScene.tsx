import { useEffect, useMemo, useRef } from 'react';
import type { SceneQuality } from '../../lib/scene-quality';
import { auroraRenderer, type AuroraParams } from './aurora-renderer';
import { pulseEnvelope, SCENE_PULSE_EVENT } from './pulse';
import SceneCanvas from './SceneCanvas';

export interface AuroraSceneProps {
  quality: SceneQuality;
  /** Aurora brightness, 0..1.5 (default 1). */
  intensity?: number;
  /** Scene time to start from, in seconds: different heroes can show different moments of the same sky. */
  seedTime?: number;
  fps?: number;
  onReady?: (ready: boolean) => void;
  active?: boolean;
  maxPixels?: number;
}

/** Aurora Night hero scene. Reacts to `arcto:scene-pulse` (see pulse.ts) when animated. */
export default function AuroraScene({ quality, onReady, active, intensity = 1, seedTime = 140, fps, maxPixels }: AuroraSceneProps) {
  const params = useRef<AuroraParams>({ intensity, pulseAt: null, pulseEnvelope });
  params.current.intensity = Math.min(Math.max(intensity, 0), 1.5);
  const factory = useMemo(() => auroraRenderer(params), []);

  useEffect(() => {
    if (quality === 'still') return;
    const onPulse = () => { params.current.pulseAt = performance.now(); };
    window.addEventListener(SCENE_PULSE_EVENT, onPulse);
    return () => window.removeEventListener(SCENE_PULSE_EVENT, onPulse);
  }, [quality]);

  return <SceneCanvas factory={factory} quality={quality} seedTime={seedTime} fps={fps} redrawKey={params.current.intensity} onReady={onReady} active={active} maxPixels={maxPixels} />;
}
