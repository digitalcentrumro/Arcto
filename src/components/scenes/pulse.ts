// The aurora reacts gently to big moments (a filled call, a win), never to losses (plan §6.10).
// Anyone can trigger it with `pulseScene()` or by dispatching the window event directly:
//   window.dispatchEvent(new CustomEvent('arcto:scene-pulse'))

export const SCENE_PULSE_EVENT = 'arcto:scene-pulse';
/** Seconds one pulse lasts. */
export const PULSE_SECONDS = 3;

export function pulseScene(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(SCENE_PULSE_EVENT));
}

/** Pulse envelope for `age` seconds after the event: quick soft rise, long calm fall, 0 outside [0, PULSE_SECONDS]. */
export function pulseEnvelope(age: number): number {
  if (!(age >= 0) || age >= PULSE_SECONDS) return 0;
  const rise = Math.min(age / 0.45, 1);
  const fall = 1 - (age - 0.45) / (PULSE_SECONDS - 0.45);
  const easeRise = rise * rise * (3 - 2 * rise);
  return age < 0.45 ? easeRise : Math.max(0, fall * fall * (3 - 2 * fall));
}
