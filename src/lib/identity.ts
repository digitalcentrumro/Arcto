/**
 * F5 public identity (Markets plan §6.6, docs/p2-agent-brief.md "F5 contract"): the client-safe half. Pure, no imports
 * from the server, so pages, components and the server all read the same rules.
 *
 * Opt-in and off by default: an account shows as "Anonymous" to other people until it turns its public profile on. The
 * public name is the account's username (lib/usernames.ts rules, plus the word filter below); the avatar is one of a fixed
 * set of glyphs (never an upload). Profiles live at "/p/<name>" on the app site. Public pages never show an address.
 */

export type AvatarId = string; // one of AVATARS, never an upload

/** Same shape as the server's (server/public-identity.ts). `address` stays on the server: see `publicView`. */
export type PublicProfile = { address: `0x${string}`; name: string; avatar: AvatarId; path: string /* "/p/<name>" */ };

/** What may be sent to other people's browsers: the profile without its address. */
export type PublicProfileView = Pick<PublicProfile, 'name' | 'avatar' | 'path'>;

export const ANONYMOUS = 'Anonymous';

/** Profiles: "/p/<name>" on the app site. */
export const PROFILE_PREFIX = '/p/';

/** A closed call counts from this size (position value at entry, dollars). Smaller calls are left out everywhere. */
export const MIN_CALL_USD = 10;

/** Calls per page on a public profile. */
export const PROFILE_PAGE_SIZE = 100;

/* ---------- Avatars ---------- */

export type AvatarTone = 'accent' | 'up' | 'warn';
type Glyph = { label: string; tone: AvatarTone; svg: string };

/** 24×24 stroke glyphs (inner SVG markup; constant data, never user input). */
const GLYPHS = {
  aurora: { label: 'Aurora', tone: 'up', svg: '<path d="M3 15c3-4 6-4 9 0s6 4 9 0"/><path d="M3 9c3-4 6-4 9 0s6 4 9 0"/>' },
  peak: { label: 'Peak', tone: 'accent', svg: '<path d="M3 19 9.5 8l3.5 6 2-3 6 8Z"/>' },
  flake: { label: 'Snowflake', tone: 'accent', svg: '<path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9"/>' },
  moon: { label: 'Moon', tone: 'warn', svg: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z"/>' },
  sun: { label: 'Sun', tone: 'warn', svg: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8"/>' },
  star: { label: 'Star', tone: 'warn', svg: '<path d="m12 3 2.6 5.9 6.4.6-4.8 4.3 1.4 6.3L12 16.8l-5.6 3.3 1.4-6.3L3 9.5l6.4-.6Z"/>' },
  wave: { label: 'Wave', tone: 'accent', svg: '<path d="M2 14c2.5-3 5-3 7.5 0s5 3 7.5 0 3.5-2 5-1"/><path d="M2 9c2.5-3 5-3 7.5 0"/>' },
  drop: { label: 'Drop', tone: 'accent', svg: '<path d="M12 3c3.5 4.5 6 7.7 6 11a6 6 0 0 1-12 0c0-3.3 2.5-6.5 6-11Z"/>' },
  bolt: { label: 'Bolt', tone: 'warn', svg: '<path d="M13 2 4 14h7l-1 8 9-12h-7Z"/>' },
  leaf: { label: 'Leaf', tone: 'up', svg: '<path d="M5 19c0-8 5-14 15-14 0 10-6 15-14 15"/><path d="m5 19 8-8"/>' },
  orbit: { label: 'Orbit', tone: 'accent', svg: '<circle cx="12" cy="12" r="2.5"/><ellipse cx="12" cy="12" rx="9" ry="4" transform="rotate(-30 12 12)"/>' },
  prism: { label: 'Prism', tone: 'accent', svg: '<path d="M12 3 21 19H3Z"/><path d="M12 3v16"/>' },
  compass: { label: 'Compass', tone: 'up', svg: '<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5Z"/>' },
  anchor: { label: 'Anchor', tone: 'accent', svg: '<circle cx="12" cy="5" r="2"/><path d="M12 7v14M5 13a7 7 0 0 0 14 0M8 11h8"/>' },
  feather: { label: 'Feather', tone: 'up', svg: '<path d="M20 4C13 4 7 9 7 16v4"/><path d="M7 16h6M9.5 11.5h7"/>' },
  flame: { label: 'Flame', tone: 'warn', svg: '<path d="M12 3c1 4 5 5.5 5 10a5 5 0 0 1-10 0c0-2.5 1.5-4 2.5-5 .3 2 1.2 3 2.5 3 0-3-1-5 0-8Z"/>' },
  heart: { label: 'Heart', tone: 'warn', svg: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10Z"/>' },
  diamond: { label: 'Diamond', tone: 'accent', svg: '<path d="M6 4h12l3 5-9 11L3 9Z"/><path d="M3 9h18"/>' },
  hex: { label: 'Hexagon', tone: 'up', svg: '<path d="M12 3 20 7.5v9L12 21l-8-4.5v-9Z"/>' },
  target: { label: 'Target', tone: 'up', svg: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5"/>' },
  wind: { label: 'Wind', tone: 'accent', svg: '<path d="M3 9h11a3 3 0 1 0-3-3"/><path d="M3 15h15a3 3 0 1 1-3 3"/>' },
  pine: { label: 'Pine', tone: 'up', svg: '<path d="M12 3 6 11h3l-4 6h14l-4-6h3Z"/><path d="M12 17v4"/>' },
  crown: { label: 'Crown', tone: 'warn', svg: '<path d="M4 18h16"/><path d="m4 18-1-11 5 4 4-6 4 6 5-4-1 11"/>' },
  fish: { label: 'Fish', tone: 'accent', svg: '<path d="M3 12c3-5 9-6 14-2l4-3v10l-4-3c-5 4-11 3-14-2Z"/><circle cx="8" cy="11" r=".6"/>' },
} satisfies Record<string, Glyph>;

export const AVATARS: readonly AvatarId[] = Object.freeze(Object.keys(GLYPHS));
export const isAvatarId = (value: unknown): value is AvatarId => typeof value === 'string' && Object.prototype.hasOwnProperty.call(GLYPHS, value);
export const avatarGlyph = (id: AvatarId): Glyph => (isAvatarId(id) ? GLYPHS[id as keyof typeof GLYPHS] : GLYPHS.aurora);

/** FNV-1a: the same avatar for the same name, every time. */
function hash32(value: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) { h ^= value.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}
/** The avatar shown until one is picked: from the name (never from the address). */
export const defaultAvatar = (name: string): AvatarId => AVATARS[hash32(name.toLowerCase()) % AVATARS.length];

/* ---------- Names ---------- */

/**
 * A small offensive-word filter on top of lib/usernames.ts (which already allows only a–z, 0–9 and "_" and reserves
 * staff, brand and page words). Usernames have no spaces, so: short words that hide inside innocent words ("ass" in
 * "class") only match a whole part of the name (split at "_" and digits); longer words match anywhere. Digits read as
 * letters too (n1gg… → nigg…).
 */
const WHOLE_PARTS = new Set([
  'ass', 'arse', 'anal', 'anus', 'cum', 'tit', 'tits', 'cock', 'cunt', 'dick', 'fag', 'fags', 'kike', 'spic', 'chink', 'gook',
  'rape', 'raped', 'rapes', 'pedo', 'paedo', 'isis', 'heil', 'nazi', 'nazis', 'pussy', 'slut', 'hoe', 'hoes', 'twat', 'wank',
  'tranny', 'coon', 'retard', 'porn', 'sex', 'sexy', 'nude', 'nudes', 'scam', 'scammer',
]);
const ANYWHERE = [
  'fuck', 'shit', 'bitch', 'nigg', 'nigga', 'faggot', 'whore', 'rapist', 'hitler', 'retard', 'dildo', 'jizz', 'cunt', 'kkk',
  'motherf', 'bastard', 'blowjob', 'handjob', 'molest', 'pedophil', 'paedophil', 'killall', 'genocide', 'porno', 'xxx',
];
const LEET: Record<string, string> = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', 9: 'g' };
const deLeet = (value: string) => value.replace(/[0-9]/g, (digit) => LEET[digit] ?? '');

/** Null when the name may be shown publicly; else one short line why not. Expects a username (a–z, 0–9, _). */
export function publicNameProblem(raw: unknown): string | null {
  const name = String(raw ?? '').trim().replace(/^@/, '').toLowerCase();
  if (!/^[a-z0-9_]{3,20}$/.test(name) || !/[a-z]/.test(name)) return 'Choose a username first.';
  const parts = name.split(/_|[0-9]+/).filter(Boolean);
  const bare = name.replace(/_/g, '');
  const read = deLeet(bare);
  if (parts.some((part) => WHOLE_PARTS.has(part)) || name.split('_').some((part) => WHOLE_PARTS.has(deLeet(part)))) return 'Pick another username to go public.';
  if (ANYWHERE.some((word) => bare.includes(word) || read.includes(word))) return 'Pick another username to go public.';
  return null;
}

/* ---------- Paths ---------- */

export const profilePath = (name: string) => `${PROFILE_PREFIX}${name.toLowerCase()}`;

/** The name in a profile path ("/p/frost_orca42", trailing "/" allowed), or null. */
export function profileNameFromPath(pathname: string): string | null {
  const match = /^\/p\/([A-Za-z0-9_]{3,20})\/?$/.exec(pathname || '');
  return match ? match[1].toLowerCase() : null;
}

/** The profile without its address, for anything sent to a browser that isn't the account's own. */
export const publicView = (profile: PublicProfileView | PublicProfile): PublicProfileView => ({ name: profile.name, avatar: profile.avatar, path: profile.path });

/* ---------- Public results (the profile page) ---------- */

export type PublicCall = {
  /** Position in the account's history (never a Hyperliquid trade id: those can be looked up). */
  id: string;
  coin: string;
  side: 'long' | 'short';
  mode: string | null;
  /** UTC day the call closed (YYYY-MM-DD): no times, so results are harder to match with public trade records. */
  closedDay: string;
  /** Rounded hold time in minutes; null when the call began before our archive. */
  heldMin: number | null;
  /** Result ÷ position value at entry, percent (fees and funding included), one decimal. */
  pct: number;
  liquidated: boolean;
};

export type PublicStats = { calls: number; wins: number; losses: number; winRate: number | null; avgPct: number | null };

export type PublicProfilePage = {
  profile: PublicProfileView & { since: string /* YYYY-MM */ };
  network: 'mainnet' | 'testnet';
  /** The trader's fee tier (owner, 7 Dec 2026: shown on the profile); absent when it couldn't be read. Never volume. */
  tier?: 'standard' | 'pro' | 'elite';
  stats: PublicStats;
  /** Newest first, one page. */
  calls: PublicCall[];
  total: number;
  nextPage: number | null;
};

export type MyPublicProfile = {
  public: boolean;
  avatar: AvatarId;
  username: string | null;
  /** "/p/<name>" while public, else null. */
  path: string | null;
  /** Why the profile can't go public right now (no username, filtered name), or null. */
  problem: string | null;
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-12" → "Dec 2026". */
export function sinceText(month: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return '';
  const index = Number(match[2]) - 1;
  return index >= 0 && index < 12 ? `${MONTHS[index]} ${match[1]}` : '';
}

/** "+4.2%", "−1.0%", "0.0%". */
export function pctText(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '–';
  const fixed = Math.abs(value).toFixed(1);
  if (fixed === '0.0') return '0.0%';
  return `${value > 0 ? '+' : '−'}${fixed}%`;
}

/** "12m", "3h", "2d". */
export function heldText(minutes: number | null): string {
  if (minutes == null) return '–';
  if (minutes < 60) return `${Math.max(1, Math.round(minutes))}m`;
  if (minutes < 1_440) return `${Math.round(minutes / 60)}h`;
  return `${Math.round(minutes / 1_440)}d`;
}

/** "xyz:NVDA" → "NVDA"; "kPEPE" stays. */
export const marketName = (coin: string) => (coin.includes(':') ? coin.slice(coin.indexOf(':') + 1) : coin);
