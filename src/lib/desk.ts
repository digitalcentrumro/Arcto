import { useSyncExternalStore } from 'react';

/**
 * The desktop frame in use. '' is today's layout; 'deck' is the unified one-frame desktop (nav spine, stage, live
 * tape, pages kept alive). The value lives on <html data-desk="deck"> (set in AppLayout.astro) and only counts on
 * desktop widths, so phones are never affected.
 */
const DESKTOP = '(min-width: 861px)';

function read() {
  if (typeof document === 'undefined') return '';
  const value = document.documentElement.dataset.desk ?? '';
  return value && window.matchMedia(DESKTOP).matches ? value : '';
}

function subscribe(listener: () => void) {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-desk'] });
  const media = window.matchMedia(DESKTOP);
  media.addEventListener('change', listener);
  return () => { observer.disconnect(); media.removeEventListener('change', listener); };
}

export function useDeskVariant() {
  return useSyncExternalStore(subscribe, read, () => '');
}

export function useIsDeck() {
  return useDeskVariant() === 'deck';
}
