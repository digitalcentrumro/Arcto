import type { MouseEvent } from 'react';

/** Plain left clicks navigate in the app; others (new tab) follow the link. */
export const inApp = (href: string, onNavigate?: (href: string) => void) => (event: MouseEvent) => {
  if (onNavigate && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); onNavigate(href); }
};
