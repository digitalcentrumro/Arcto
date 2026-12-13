import { useSyncExternalStore } from 'react';

/** Phones: the layout switches to full-screen sections and bottom sheets at this width. */
export const PHONE_QUERY = '(max-width: 760px)';

function subscribe(onChange: () => void) {
  const query = window.matchMedia(PHONE_QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

/** True on phone-width screens (updates when the window is resized or rotated). */
export function usePhone() {
  return useSyncExternalStore(subscribe, () => window.matchMedia(PHONE_QUERY).matches, () => false);
}
