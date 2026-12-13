import { isInviteCode, normalizeInvite } from '../lib/invite-code';
import { modeBySlug, modeHref, LIVE_MODES } from '../lib/markets/registry';
import { modeAt } from '../lib/markets/places';
import { profileNameFromPath, profilePath } from '../lib/identity';

/**
 * F6 share links (pure: the browser imports this too). Every shared address is a page on the app site, with the
 * sharer's invite CODE in ?ref= when there is one. A username never goes into ref: usernames are private unless the
 * profile is public, and a ref link travels further than the profile setting.
 * Phase 5: the new addresses (old ones 301 there, every param kept).
 *   call    /trade?market=BTC&call=up&ref=
 *   pack    /baskets?tab=ready&pack=majors&ref=
 *   mode    its home (/earn?tab=mirror&ref=, /logbook?ref=)
 *   profile /p/<name>?ref=
 * ogImageForPage picks the link-preview card for a page ("call/BTC-up", "pack/majors", "mode/rivals", "ref/ARCTO-…").
 */

const MARKET_RE = /^[A-Za-z0-9:]{1,40}$/;
const PACK_RE = /^[a-z0-9-]{1,40}$/;

/** The invite code to put in ?ref=, or null (usernames and junk are dropped). */
export function shareRef(raw: unknown): string | null {
  const invite = normalizeInvite(raw);
  return invite && isInviteCode(invite) ? invite : null;
}

const withRef = (path: string, params: URLSearchParams, ref: unknown) => {
  const code = shareRef(ref);
  if (code) params.set('ref', code);
  const query = params.toString();
  return query ? `${path}?${query}` : path;
};

export function callShareLink(market: string, call: 'up' | 'down', ref?: unknown): string | null {
  if (!MARKET_RE.test(market) || (call !== 'up' && call !== 'down')) return null;
  return withRef('/trade', new URLSearchParams({ market, call }), ref);
}

export function packShareLink(pack: string, ref?: unknown): string | null {
  const id = pack.trim().toLowerCase();
  return PACK_RE.test(id) ? withRef('/baskets', new URLSearchParams({ tab: 'ready', pack: id }), ref) : null;
}

export function modeShareLink(slug: string, ref?: unknown): string | null {
  const mode = modeBySlug(slug);
  if (!mode) return null;
  const [path, query = ''] = modeHref(mode).split('?');
  return withRef(path, new URLSearchParams(query), ref);
}

export function profileShareLink(name: string, ref?: unknown): string | null {
  const path = profilePath(name);
  return profileNameFromPath(path) ? withRef(path, new URLSearchParams(), ref) : null;
}

/** The invite code inside a referral link, when it is a code (never a username). */
export function refCodeFromLink(link: string | null | undefined): string | null {
  if (!link) return null;
  try { return shareRef(new URL(link).searchParams.get('ref')); } catch { return null; }
}

/** "BTC-up" → { market: "BTC", call: "up" }. */
export function parseCallKey(key: string): { market: string; call: 'up' | 'down' } | null {
  const match = /^([A-Za-z0-9:]{1,40})-(up|down)$/.exec(key);
  return match ? { market: match[1], call: match[2] as 'up' | 'down' } : null;
}

/**
 * The og image (path under /og/, no ".png") for an app-site page. A shared call, pack or mode gets its own card; any
 * other page with an invite code the personal invite card; everything else the default. Phase 5: the mode is the one the
 * address shows (places/modeAt: /trade?market&call → the call card, /baskets?pack= → the pack card, /earn?tab=mirror →
 * Mirror's card); the Trade screen and Baskets without a call or pack keep the invite / default card (their names
 * aren't modes). Old /<slug> addresses still map (they 301 before rendering anyway).
 */
export function ogImageForPage(page: string, search: string, site: 'main' | 'app' = 'app'): string {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const slug = page.toLowerCase().replace(/^\/+|\/+$/g, '');
  const ref = shareRef(params.get('ref'));
  if (site === 'app' && slug && !slug.includes('/')) {
    const shown = modeAt(`/${slug}`, search);
    const mode = shown?.live ? LIVE_MODES.find((entry) => entry.id === shown.id) ?? null : null;
    const place = slug === 'trade' || slug === 'baskets';
    if (mode) {
      if (mode.id === 'calls') {
        const market = (params.get('market') ?? '').trim();
        const call = (params.get('call') ?? params.get('side') ?? '').toLowerCase();
        const dir = call === 'up' || call === 'long' ? 'up' : call === 'down' || call === 'short' ? 'down' : null;
        if (MARKET_RE.test(market) && dir) return `call/${market}-${dir}`;
      }
      if (mode.id === 'packs') {
        const pack = (params.get('pack') ?? params.get('bucket') ?? '').trim().toLowerCase();
        if (PACK_RE.test(pack)) return `pack/${pack}`;
      }
      if (!place) return `mode/${mode.slug}`;
    }
  }
  return ref ? `ref/${ref}` : 'default';
}
