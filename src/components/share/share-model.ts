import { BRAND } from '../../lib/brand';
import { marketName, pctText } from '../../lib/identity';
import { callPath } from '../../lib/perps-app/share';
import { signedMoney } from '../../lib/perps-app/words';

/**
 * Social v2 Share (docs/arcto-v2-plan.md steps 4–5, "Clips → Share"): the pure part of the ONE Share sheet. What a
 * shared thing is (ShareTarget), what its card says (cardModel), the post text, the channels and their links, the tail
 * request for POST /api/social/tail and the plain link when no tail link can be made. No React, no DOM: tested in
 * tests/social-share.test.ts.
 *
 * Money rule: the card and the post show percent. Dollars only when the sharer's profile is public AND they turn
 * "Amounts" on in the sheet (`showUsd`).
 */

export type ShareSide = 'up' | 'down';
/** What the link card stands for (crew invite, duel invite or result, a gift, a profile, a stream). */
export type ShareLinkCard = 'invite' | 'duel' | 'gift' | 'profile' | 'live';

export type ShareTarget =
  /** An open trade of the current Space (the tail link opens the same trade, sized to the viewer). */
  | { kind: 'trade'; coin: string; side: ShareSide; pct?: number | null; usd?: number | null; leverage?: number | null }
  /** A closed call (the account's newest on that coin and side is what the tail link carries). */
  | { kind: 'result'; coin: string; side: ShareSide; pct?: number | null; usd?: number | null; leverage?: number | null }
  /** 2–8 open trades of the current Space as one basket (`pack` = a ready basket's id). */
  | { kind: 'basket'; coins: string[]; sides?: ShareSide[]; name?: string | null; pack?: string | null; pct?: number | null; usd?: number | null }
  /** Any other link: crew invite, duel, gift, profile, stream. `private`: never offered for public posts (no X, no QR). */
  | { kind: 'link'; card: ShareLinkCard; url: string; title: string; line?: string | null; private?: boolean };

export type ShareKind = ShareTarget['kind'];
export type ShareChannel = 'copy' | 'x' | 'telegram' | 'whatsapp' | 'image';
export const ALL_CHANNELS: readonly ShareChannel[] = ['copy', 'x', 'telegram', 'whatsapp', 'image'];

export const isTailable = (t: ShareTarget): t is Exclude<ShareTarget, { kind: 'link' }> => t.kind !== 'link';
const isPrivate = (t: ShareTarget) => t.kind === 'link' && Boolean(t.private);
const sideWord = (side: ShareSide) => (side === 'up' ? 'Up' : 'Down');
const finite = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n);

/** Channels offered: a private link (a gift with its claim key) is never posted publicly. */
export function channelsFor(t: ShareTarget): ShareChannel[] {
  return isPrivate(t) ? ['copy', 'telegram', 'whatsapp', 'image'] : [...ALL_CHANNELS];
}

/** "Amounts" can be offered: the profile is public and there are dollars to show (never on link cards). */
export const canShowUsd = (t: ShareTarget, profilePublic: boolean) => profilePublic && t.kind !== 'link' && finite(t.usd);

/** Dollars are shown (card, post, and stored with the tail link): Amounts is on AND it can be offered (public profile). */
export const usdShown = (t: ShareTarget, profilePublic: boolean, amountsOn: boolean) => amountsOn === true && canShowUsd(t, profilePublic);

/**
 * POST /api/social/tail body, or null (link cards). `showUsd` (pass `usdShown(...)`) tells the server it may store the
 * dollar amount with the link; false unless the profile is public and the sharer turned Amounts on.
 */
export function tailBody(t: ShareTarget, showUsd = false): Record<string, unknown> | null {
  const usd = showUsd === true;
  if (t.kind === 'trade') return { kind: 'trade', coin: t.coin, showUsd: usd };
  if (t.kind === 'result') return { kind: 'result', coin: t.coin, side: t.side, showUsd: usd };
  if (t.kind === 'basket') return t.pack ? { kind: 'basket', coins: t.coins, pack: t.pack, showUsd: usd } : { kind: 'basket', coins: t.coins, showUsd: usd };
  return null;
}

/** The plain app path when no tail link can be made (signed out, another Space, the server said no). */
export function fallbackPath(t: ShareTarget, ref?: string | null): string {
  if (t.kind === 'link') return t.url;
  if (t.kind === 'basket') {
    const params = new URLSearchParams({ tab: 'ready' });
    if (t.pack) params.set('pack', t.pack);
    if (ref && /^[A-Za-z0-9_-]{2,40}$/.test(ref)) params.set('ref', ref);
    return `/baskets?${params.toString()}`;
  }
  return callPath(t.coin, t.side === 'up', ref);
}

/** Sheet title. */
export function sheetTitle(t: ShareTarget): string {
  switch (t.kind) {
    case 'trade': return 'Share this trade';
    case 'result': return 'Share your result';
    case 'basket': return 'Share this basket';
    default: return ({ invite: 'Invite friends', duel: 'Share the duel', gift: 'Send your gift', profile: 'Share profile', live: 'Share your stream' } as const)[t.card];
  }
}

/** "BTC Up", "Basket · BTC, ETH +2", or the link card's title. */
export function shareHeadline(t: ShareTarget): string {
  if (t.kind === 'link') return t.title;
  if (t.kind === 'basket') {
    if (t.name) return t.name;
    const names = t.coins.map(marketName);
    return names.length > 3 ? `${names.slice(0, 3).join(', ')} +${names.length - 3}` : names.join(', ');
  }
  return `${marketName(t.coin)} ${sideWord(t.side)}`;
}

const resultText = (pct: number | null | undefined, usd: number | null | undefined, showUsd: boolean) => {
  const parts = [finite(pct) ? pctText(pct) : null, showUsd && finite(usd) ? signedMoney(usd) : null].filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
};

/** The post that goes with the link (short; under X's free limit; no hashtags). */
export function shareText(t: ShareTarget, showUsd = false): string {
  const handle = `@${BRAND.social.x}`;
  if (t.kind === 'link') return t.line ? `${t.title}. ${t.line}` : t.title;
  const result = resultText(t.pct, t.usd, showUsd);
  if (t.kind === 'trade') return `I’m ${sideWord(t.side)} on ${marketName(t.coin)}${result ? ` (${result})` : ''} on ${handle}. Tail it:`;
  if (t.kind === 'result') return `${marketName(t.coin)} ${sideWord(t.side)}${result ? `: ${result}` : ''}. Traded on ${handle}.`;
  return `My basket ${shareHeadline(t)}${result ? ` (${result})` : ''} on ${handle}. Tail it:`;
}

export type CardTone = 'up' | 'down' | 'flat' | 'accent';
export type CardModel = {
  kicker: string;
  headline: string;
  /** The big figure (a %), or null for link cards (the headline is big then). */
  big: string | null;
  tone: CardTone;
  /** Dollars next to the %, only when allowed and on. */
  usd: string | null;
  facts: Array<[string, string]>;
  /** The line over the link at the bottom. */
  cta: string;
  /** Draw the link as a QR (never on private links). */
  qr: boolean;
  /** Coins and sides of a basket (up to 6 drawn). */
  legs: Array<{ coin: string; side: ShareSide | null }>;
};

const toneOf = (pct: number | null | undefined): CardTone => (!finite(pct) || Math.abs(pct) < 0.05 ? 'flat' : pct > 0 ? 'up' : 'down');

/** What the card image shows (drawn by ./card.ts). */
export function cardModel(t: ShareTarget, showUsd = false): CardModel {
  if (t.kind === 'link') {
    const kicker = ({ invite: 'Crew invite', duel: 'Duel', gift: 'A gift for you', profile: 'Trader', live: 'Live now' } as const)[t.card];
    const cta = ({ invite: 'Join the crew', duel: 'Take the duel', gift: 'Claim it, then open your first trade', profile: 'See every trade', live: 'Watch and trade along' } as const)[t.card];
    return { kicker, headline: t.title, big: null, tone: 'accent', usd: null, facts: t.line ? [['', t.line]] : [], cta, qr: !t.private, legs: [] };
  }
  const usd = showUsd && finite(t.usd) ? signedMoney(t.usd) : null;
  const big = finite(t.pct) ? pctText(t.pct) : null;
  if (t.kind === 'basket') {
    return {
      kicker: 'Basket', headline: shareHeadline(t), big, tone: big ? toneOf(t.pct) : 'accent', usd,
      facts: [['COINS', String(t.coins.length)], ['STATUS', 'Open']], cta: 'Tail this basket, sized to you', qr: true,
      legs: t.coins.slice(0, 6).map((coin, i) => ({ coin: marketName(coin), side: t.sides?.[i] ?? null })),
    };
  }
  const facts: Array<[string, string]> = [['SIDE', sideWord(t.side)]];
  if (finite(t.leverage) && t.leverage > 0) facts.push(['PACE', `${Math.round(t.leverage)}×`]);
  facts.push(['STATUS', t.kind === 'trade' ? 'Open' : 'Closed']);
  return {
    kicker: t.kind === 'trade' ? 'Open trade' : 'Closed trade', headline: shareHeadline(t), big, tone: big ? toneOf(t.pct) : 'accent', usd, facts,
    cta: t.kind === 'trade' ? 'Tail this trade, sized to you' : 'Open your own trade', qr: true, legs: [],
  };
}

/** The image's file name. */
export function shareFileName(t: ShareTarget): string {
  const brand = BRAND.name.toLowerCase();
  const slug = (t.kind === 'link' ? t.card : t.kind === 'basket' ? 'basket' : `${marketName(t.coin)}-${t.side}`).toLowerCase().replace(/[^a-z0-9-]+/g, '-');
  return `${brand}-${slug}.png`;
}

/** A channel's share address (X, Telegram, WhatsApp). The link goes last so the apps show its preview. */
export function channelHref(channel: 'x' | 'telegram' | 'whatsapp', text: string, url: string): string {
  if (channel === 'x') return `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`;
  if (channel === 'telegram') return `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`;
  return `https://wa.me/?text=${encodeURIComponent(`${text}\n${url}`)}`;
}

/** "app.arcto.markets/trade?…" (no scheme; the tail token is long, so the middle is cut). */
export function displayLink(url: string, max = 52): string {
  const bare = url.replace(/^https?:\/\//, '').replace(/#.*$/, '');
  return bare.length > max ? `${bare.slice(0, max - 13)}…${bare.slice(-12)}` : bare;
}
