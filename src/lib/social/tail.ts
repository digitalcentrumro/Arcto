/**
 * Social v2 "Tail this trade" (docs/arcto-v2-plan.md step 4). Pure: the browser imports this too (no secrets here; the
 * HMAC that makes a tail token trustworthy lives in src/server/social-tail.ts).
 *
 * A tail token = "<body>.<sig>": body = base64url of a compact JSON payload, sig = base64url HMAC (server only).
 * The payload carries an opaque id and COARSE data only (security review, privacy: exact entry + time could be matched
 * with Hyperliquid's public fills): coin(s), side, entry rounded to 3 significant digits, leverage, weights, percent
 * result, and the day it was shared (UTC, no time). Never an address, never the sharer's name, never dollars: those
 * live in the server's row for the id and are served only while the sharer's profile is public.
 * The link is an ordinary app page with ?tail=<token> (and the sharer's invite code in ?ref=), so link previews and
 * the Trade / Baskets screens keep working; the UI reads ?tail= and asks GET /api/social/tail/<token>.
 */

export const TAIL_VERSION = 2;
/** A tail link stops working after this long (the trade it shows is old news by then). */
export const TAIL_TTL_MS = 30 * 86_400_000;
export const TAIL_MAX_LEGS = 8;
/** The viewer's plan never starts above this leverage (they can raise it in the ticket). */
export const TAIL_MAX_LEVERAGE = 10;
export const TAIL_DEFAULT_LEVERAGE = 3;
export const TAIL_TOKEN_MAX = 900;
const COIN_RE = /^(?:[a-z0-9]{1,10}:)?[A-Za-z0-9]{1,20}$/;
const PACK_RE = /^[a-z0-9-]{1,40}$/;
const ID_RE = /^[A-Za-z0-9_-]{12}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{16,800}\.[A-Za-z0-9_-]{16,64}$/;

export type TailKind = 'trade' | 'basket' | 'result';
export type TailSide = 'up' | 'down';
export type TailLeg = { coin: string; side: TailSide; entry: number | null; leverage: number | null; weight: number };
export type TailPayload = {
  v: number;
  id: string;
  kind: TailKind;
  network: 'mainnet' | 'testnet';
  legs: TailLeg[];
  /** Result % (closed calls; or the open trade's % on margin when shared). */
  pct: number | null;
  /** Ready basket id (Baskets "ready" tab), when the basket is one of those. */
  pack: string | null;
  /** The UTC day it was shared (ms at 00:00 UTC): no time of day. */
  at: number;
};

export type TailPlanLeg = { coin: string; side: TailSide; leverage: number; weight: number };
/** What the viewer's ticket starts from. Sizes are the viewer's (picked in the UI); weights split it across legs. */
export type TailPlan = { kind: TailKind; legs: TailPlanLeg[]; order: 'market'; href: string; tailed: string };

/* ---------- base64url (Node 22 and browsers) ---------- */

function toB64url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromB64url(value: string): string | null {
  try {
    const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4));
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
  } catch { return null; }
}

/* ---------- Validation ---------- */

const finite = (v: unknown, min: number, max: number) => { const n = Number(v); return Number.isFinite(n) && n >= min && n <= max ? n : null; };
const round = (v: number, digits: number) => { const f = 10 ** digits; return Math.round(v * f) / f; };
/** 3 significant digits: near the price, not a match for one exact fill. */
export const coarseEntry = (v: number) => Number(v.toPrecision(3));
const DAY_MS = 86_400_000;
/** The UTC day of a time (ms at 00:00 UTC). */
export const tailDay = (ms: number) => Math.floor(ms / DAY_MS) * DAY_MS;

export const isTailCoin = (v: unknown): v is string => typeof v === 'string' && COIN_RE.test(v);
export const isTailId = (v: unknown): v is string => typeof v === 'string' && ID_RE.test(v);
export const looksLikeTailToken = (v: unknown): v is string => typeof v === 'string' && v.length <= TAIL_TOKEN_MAX && TOKEN_RE.test(v);

/** Pure: legs → clean legs (weights sum to 1), or null when anything is off. */
export function cleanLegs(raw: unknown): TailLeg[] | null {
  if (!Array.isArray(raw) || !raw.length || raw.length > TAIL_MAX_LEGS) return null;
  const legs: TailLeg[] = [];
  for (const item of raw) {
    const leg = item as Partial<TailLeg> | null;
    if (!leg || !isTailCoin(leg.coin) || (leg.side !== 'up' && leg.side !== 'down')) return null;
    if (legs.some((l) => l.coin === leg.coin)) return null;
    const entry = leg.entry == null ? null : finite(leg.entry, 1e-12, 1e12);
    const leverage = leg.leverage == null ? null : finite(leg.leverage, 1, 100);
    const weight = leg.weight == null ? 1 : finite(leg.weight, 0, 1e12);
    if ((leg.entry != null && entry == null) || (leg.leverage != null && leverage == null) || weight == null) return null;
    legs.push({ coin: leg.coin, side: leg.side, entry: entry == null ? null : coarseEntry(entry), leverage: leverage == null ? null : Math.round(leverage), weight });
  }
  const total = legs.reduce((s, l) => s + l.weight, 0);
  if (!(total > 0)) return null;
  for (const leg of legs) leg.weight = round(leg.weight / total, 3);
  return legs;
}

/* ---------- Compact encoding ---------- */

/** a = the UTC day number (days since 1970). */
type Compact = { v: number; i: string; k: 't' | 'b' | 'r'; n: 'm' | 't'; l: Array<[string, 'u' | 'd', number, number, number]>; p?: number; pk?: string; a: number };
const KIND_TO: Record<TailKind, Compact['k']> = { trade: 't', basket: 'b', result: 'r' };
const KIND_FROM: Record<string, TailKind> = { t: 'trade', b: 'basket', r: 'result' };
const COMPACT_KEYS = new Set(['v', 'i', 'k', 'n', 'l', 'p', 'pk', 'a']);

/** Pure: payload → the token body (base64url JSON). Throws on a payload that wouldn't decode again. */
export function encodeTailBody(p: TailPayload): string {
  const compact: Compact = {
    v: p.v, i: p.id, k: KIND_TO[p.kind], n: p.network === 'mainnet' ? 'm' : 't',
    // Coarse whatever the caller passed (cleanLegs does the same): an exact entry never goes in a token.
    l: p.legs.map((l) => [l.coin, l.side === 'up' ? 'u' : 'd', l.entry ? coarseEntry(l.entry) : 0, l.leverage ?? 0, l.weight]),
    a: Math.floor(p.at / DAY_MS),
  };
  if (p.pct != null) compact.p = round(p.pct, 1);
  if (p.pack) compact.pk = p.pack;
  const body = toB64url(JSON.stringify(compact));
  if (!decodeTailBody(body)) throw new Error('Tail payload is not valid.');
  return body;
}

/** Pure: token body → payload, or null (anything malformed). Does NOT check the signature. */
export function decodeTailBody(body: string): TailPayload | null {
  if (typeof body !== 'string' || body.length > TAIL_TOKEN_MAX) return null;
  const text = fromB64url(body);
  if (!text) return null;
  let c: Compact;
  try { c = JSON.parse(text); } catch { return null; }
  if (!c || typeof c !== 'object' || c.v !== TAIL_VERSION || !isTailId(c.i) || !KIND_FROM[c.k] || (c.n !== 'm' && c.n !== 't')) return null;
  if (!Array.isArray(c.l)) return null;
  const legs = cleanLegs(c.l.map((x) => (Array.isArray(x) ? { coin: x[0], side: x[1] === 'u' ? 'up' : x[1] === 'd' ? 'down' : null, entry: x[2] || null, leverage: x[3] || null, weight: x[4] } : null)));
  if (!legs) return null;
  const kind = KIND_FROM[c.k];
  if (kind !== 'basket' && legs.length !== 1) return null;
  const day = finite(c.a, 18_000, 50_000);
  if (day == null || !Number.isInteger(day)) return null;
  // Only the known keys: a body with anything else (a name, dollars, a time) is not ours.
  if (Object.keys(c).some((key) => !COMPACT_KEYS.has(key))) return null;
  if (c.pk != null && !(typeof c.pk === 'string' && PACK_RE.test(c.pk))) return null;
  const pct = c.p == null ? null : finite(c.p, -1e6, 1e6);
  if (c.p != null && pct == null) return null;
  return { v: c.v, id: c.i, kind, network: c.n === 'm' ? 'mainnet' : 'testnet', legs, pct, pack: c.pk ?? null, at: day * DAY_MS };
}

/** Pure: "<body>.<sig>" → its two parts, or null. */
export function splitTailToken(token: unknown): { body: string; sig: string } | null {
  if (!looksLikeTailToken(token)) return null;
  const dot = token.indexOf('.');
  return { body: token.slice(0, dot), sig: token.slice(dot + 1) };
}

/* ---------- Links and the viewer's plan ---------- */

const INVITE_RE = /^[A-Za-z0-9_-]{2,40}$/;

/** Pure: the app page a tail link opens (the Trade ticket for one coin, Baskets for several), with ?tail= and ?ref=. */
export function tailHref(p: Pick<TailPayload, 'kind' | 'legs' | 'pack'>, token: string, ref?: string | null): string {
  const params = new URLSearchParams();
  let path: string;
  if (p.kind === 'basket') {
    path = '/baskets';
    params.set('tab', 'ready');
    if (p.pack) params.set('pack', p.pack);
  } else {
    path = '/trade';
    params.set('market', p.legs[0].coin);
    params.set('call', p.legs[0].side);
  }
  params.set('tail', token);
  if (ref && INVITE_RE.test(ref)) params.set('ref', ref);
  return `${path}?${params.toString()}`;
}

/** Pure: the ?tail= token of a page address, or null. */
export function readTailParam(search: string): string | null {
  const token = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search).get('tail');
  return looksLikeTailToken(token) ? token : null;
}

/** Pure: the viewer's ready plan: same coins and sides, leverage capped (TAIL_MAX_LEVERAGE), market order, weights. */
export function tailPlan(p: TailPayload, token: string): TailPlan {
  return {
    kind: p.kind,
    legs: p.legs.map((l) => ({
      coin: l.coin, side: l.side, weight: l.weight,
      leverage: Math.max(1, Math.min(TAIL_MAX_LEVERAGE, l.leverage ?? TAIL_DEFAULT_LEVERAGE)),
    })),
    order: 'market',
    href: tailHref(p, token),
    tailed: `/api/social/tail/${token}`,
  };
}
