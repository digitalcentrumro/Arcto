import { useEffect } from 'react';

/**
 * App-version check (review 6 Dec, finding 7): after a deploy, open tabs reload so no old page keeps trading with old
 * rules. /api/version names the running deploy. The first answer is this tab's version; a DIFFERENT answer seen twice in
 * a row (a rolling deploy may answer old and new for a moment) means a new deploy. The reload waits for a quiet moment:
 * when the tab comes back to the front, or after IDLE_MS without a click or key (never under the user's fingers).
 */
export const CHECK_MS = 5 * 60_000;
export const IDLE_MS = 2 * 60_000;

export type VersionState = { mine: string | null; pending: string | null };

/** Pure: the state after one answer, and whether a new deploy is confirmed. */
export function versionStep(state: VersionState, seen: string | null | undefined): { state: VersionState; outdated: boolean } {
  if (!seen) return { state, outdated: false };
  if (!state.mine) return { state: { mine: seen, pending: null }, outdated: false };
  if (seen === state.mine) return { state: { ...state, pending: null }, outdated: false };
  if (state.pending === seen) return { state, outdated: true };
  return { state: { ...state, pending: seen }, outdated: false };
}

/** Mounted once by the app shell. */
export function useAppVersionReload() {
  useEffect(() => {
    let state: VersionState = { mine: null, pending: null };
    let outdated = false;
    let lastInput = Date.now();
    let alive = true;
    const reloadWhenQuiet = () => {
      if (!alive || !outdated) return;
      if (document.visibilityState === 'visible' && Date.now() - lastInput >= IDLE_MS) window.location.reload();
    };
    const check = async () => {
      if (!alive || outdated) return;
      try {
        const answer = await fetch('/api/version', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null));
        const next = versionStep(state, typeof answer?.version === 'string' ? answer.version : null);
        state = next.state;
        outdated = next.outdated;
      } catch { /* offline: next time */ }
      reloadWhenQuiet();
    };
    const onInput = () => { lastInput = Date.now(); };
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      // Back to the front: a confirmed new deploy reloads now (the user wasn't in the middle of anything here).
      if (outdated) { window.location.reload(); return; }
      void check();
    };
    void check();
    const timer = window.setInterval(() => { if (outdated) reloadWhenQuiet(); else void check(); }, CHECK_MS);
    const quiet = window.setInterval(reloadWhenQuiet, 30_000);
    window.addEventListener('pointerdown', onInput, { passive: true });
    window.addEventListener('keydown', onInput);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.clearInterval(quiet);
      window.removeEventListener('pointerdown', onInput);
      window.removeEventListener('keydown', onInput);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
}
