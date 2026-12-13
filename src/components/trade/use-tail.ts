import { useCallback, useRef } from 'react';
import { TAIL_EXPIRED, tailLine, type TailViewLike } from '../../lib/markets/trade-tail';
import { useTailLink as useSocialTail } from '../social/TailNote';

/**
 * Trade v2 tail links (?tail=<token> on /trade and /baskets) on top of the Social hook (components/social/TailNote.tsx
 * useTailLink: reads ?tail= once, GET /api/social/tail/<token>, POST { action: 'tailed' }). This only shapes it for the
 * tickets: one state, the one line to show ("Tailing @name" / "Tailing a shared call" / "This link expired"), and a
 * `markTailed()` that posts at most once per page.
 */
export type TailLink =
  | { state: 'none' }
  | { state: 'loading'; token: string }
  | { state: 'ready'; token: string; view: TailViewLike; line: string }
  | { state: 'error'; token: string; line: string };

export function useTailLink(): { link: TailLink; markTailed: () => void } {
  const social = useSocialTail();
  const sent = useRef(false);
  const link: TailLink = !social.token ? { state: 'none' }
    : social.view ? { state: 'ready', token: social.token, view: social.view, line: tailLine(social.view) }
    : social.error ? { state: 'error', token: social.token, line: /expired/i.test(social.error) ? TAIL_EXPIRED : social.error.replace(/\.$/, '') }
    : { state: 'loading', token: social.token };
  const ready = Boolean(social.view);
  const post = social.markTailed;
  const markTailed = useCallback(() => {
    if (!ready || sent.current) return;
    sent.current = true;
    void post();
  }, [ready, post]);
  return { link, markTailed };
}
