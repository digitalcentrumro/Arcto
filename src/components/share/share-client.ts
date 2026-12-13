import { loadReferralLink } from '../../lib/share-card';
import { refFromLink } from '../../lib/perps-app/share';
import { publicUrl } from '../../lib/site';
import { fallbackPath, tailBody, type ShareTarget } from './share-model';

/** Browser side of POST /api/social/tail: the link a Share sheet hands out. */
export const TAIL_API = '/api/social/tail';

export type ShareLink = {
  url: string;
  /** A tail link (the same trade, sized to the viewer, counted on the sharer's page) or a plain one. */
  tail: boolean;
  /** Why it fell back to a plain link (one short line from the server), or null. */
  note: string | null;
};

type Deps = { fetch: typeof fetch; referral: () => Promise<string | null>; toUrl: (path: string) => string };
const live: Deps = { fetch: (...args) => fetch(...args), referral: loadReferralLink, toUrl: publicUrl };

/**
 * The link to share: link cards as given; trades, results and baskets ask the server for a tail link (signed in, the
 * current Space must hold the trade), else the plain call / basket link with the sharer's invite code. `showUsd`
 * (= usdShown: public profile AND Amounts on) lets the server store the dollars with the tail link; off by default.
 */
export async function resolveShareLink(target: ShareTarget, signedIn: boolean, deps: Deps = live, showUsd = false): Promise<ShareLink> {
  if (target.kind === 'link') return { url: target.url, tail: false, note: null };
  let note: string | null = null;
  const body = tailBody(target, showUsd);
  if (signedIn && body) {
    try {
      const response = await deps.fetch(TAIL_API, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      const answer = await response.json().catch(() => null) as { link?: unknown; error?: unknown } | null;
      if (response.ok && typeof answer?.link === 'string' && answer.link.startsWith('/')) return { url: deps.toUrl(answer.link), tail: true, note: null };
      if (typeof answer?.error === 'string' && answer.error.length <= 90) note = answer.error;
    } catch { /* the plain link still works */ }
  }
  const ref = refFromLink(await deps.referral().catch(() => null));
  return { url: deps.toUrl(fallbackPath(target, ref)), tail: false, note };
}
