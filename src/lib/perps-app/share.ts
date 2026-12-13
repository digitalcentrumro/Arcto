/**
 * Arcto: share links. A shared call opens the app on that market with the same direction ready:
 * /trade?market=BTC&call=up (phase 5; the sharer's invite code rides along as ?ref=). Pure functions only.
 */

const MARKET_RE = /^[A-Za-z0-9:]{1,40}$/;

/** Path of a shared call. */
export function callPath(coin: string, isLong: boolean, ref?: string | null) {
  const params = new URLSearchParams({ market: coin, call: isLong ? 'up' : 'down' });
  if (ref && /^[A-Za-z0-9_-]{2,40}$/.test(ref)) params.set('ref', ref);
  return `/trade?${params.toString()}`;
}

/** Reads a shared call from a query string: the market and, when given, the direction. */
export function readCallLink(search: string): { market: string | null; isLong: boolean | null } {
  const params = new URLSearchParams(search);
  const market = (params.get('market') || '').trim();
  const call = (params.get('call') || params.get('side') || '').toLowerCase();
  return {
    market: MARKET_RE.test(market) ? market : null,
    isLong: call === 'up' || call === 'long' ? true : call === 'down' || call === 'short' ? false : null,
  };
}

/** The invite code inside a referral link (https://app.arcto.markets/?ref=CODE), or null. */
export function refFromLink(link: string | null | undefined) {
  if (!link) return null;
  try { return new URL(link).searchParams.get('ref'); } catch { return null; }
}
