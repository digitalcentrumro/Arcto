import { BRAND } from './brand';
import { MODES } from './markets/registry';

/**
 * Perps account usernames (docs/perps-accounts-design-2026-12-05.md §4.2). One pure module for the client's hints and
 * the server's checks; the server (server/perps-accounts.ts) is the authority. Stored lower-case, unique without regard
 * to case; private to the owner until F5 decides public profiles.
 */
export const USERNAME_MIN = 3;
export const USERNAME_MAX = 20;
/** After the free first change, one change per 30 days. */
export const USERNAME_COOLDOWN_DAYS = 30;
/** A released name stays reserved (for its previous owner only) this long. */
export const USERNAME_RELEASE_DAYS = 30;
const DAY_MS = 86_400_000;

const bareWord = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Staff, brand, product and site words nobody may take as a username. */
const BASE_RESERVED = [
  'admin', 'administrator', 'support', 'help', 'team', 'staff', 'mod', 'moderator', 'official', 'root', 'system', 'security',
  'settings', 'profile', 'profiles', 'wallet', 'wallets', 'api', 'app', 'www', 'docs', 'status', 'uptime', 'contact', 'about',
  'u', 'me', 'you', 'null', 'undefined', 'anonymous', 'deleted', 'privy', 'relay', 'hyperliquid', 'jupiter', 'phantom', 'metamask',
  'swap', 'swaps', 'perps', 'markets', 'market', 'trade', 'trading', 'xyz', 'launches', 'portfolio', 'tracker', 'earn', 'rewards',
  'referrals', 'contest', 'yield', 'payouts', 'treasury', 'wrapped', 'leaderboard', 'account', 'accounts', 'login', 'signin',
  'signup', 'logout', 'terms', 'privacy', 'cookies', 'fees', 'deposit', 'withdraw', 'hub', 'arctobot',
];

/** Every reserved word, compared without "_" (so "arc_to" is "arcto"). */
export const RESERVED_USERNAMES: ReadonlySet<string> = new Set([
  ...BASE_RESERVED,
  bareWord(BRAND.name), bareWord(BRAND.fullName), bareWord(BRAND.product), bareWord(BRAND.domain), bareWord(BRAND.social.x),
  bareWord(BRAND.safetyName),
  // Perps modes live at /<slug> on the perps site: every mode id, slug and name.
  ...MODES.flatMap((mode) => [mode.id, mode.slug, mode.name].map(bareWord)),
].filter(Boolean).map(bareWord));

/** Names that start like a brand or a staff role, after removing "_". */
export const RESERVED_PREFIX = /^(arcto|admin|support|official|hyperliquid)/;

export type UsernameCheck = { ok: true; username: string } | { ok: false; error: string };

/** Lower-cases and validates a username (an "@" in front is dropped). */
export function checkUsername(raw: unknown): UsernameCheck {
  const name = String(raw ?? '').trim().replace(/^@/, '').toLowerCase();
  if (name.length < USERNAME_MIN || name.length > USERNAME_MAX) return { ok: false, error: `Usernames are ${USERNAME_MIN}–${USERNAME_MAX} characters.` };
  if (!/^[a-z0-9_]+$/.test(name)) return { ok: false, error: 'Use only letters, numbers and _.' };
  if (!/[a-z]/.test(name)) return { ok: false, error: 'A username needs at least one letter.' };
  if (/^_|_$|__/.test(name)) return { ok: false, error: 'No _ at the start or end, and no __.' };
  const bare = name.replace(/_/g, '');
  if (RESERVED_USERNAMES.has(name) || RESERVED_USERNAMES.has(bare) || RESERVED_PREFIX.test(bare)) return { ok: false, error: 'That username is reserved.' };
  return { ok: true, username: name };
}

/**
 * When the next change is allowed, or null when it is allowed now. The first pick sets no date, the first change after
 * it is free (a typo fix) and sets one; from then on, one change per 30 days.
 */
export function nextUsernameChangeAt(changedAt: Date | null, now = Date.now()): Date | null {
  if (!changedAt) return null;
  const next = new Date(changedAt.getTime() + USERNAME_COOLDOWN_DAYS * DAY_MS);
  return next.getTime() > now ? next : null;
}

/** True while a name released at `releasedAt` is still held for its previous owner. */
export const usernameHeld = (releasedAt: Date, now = Date.now()) => now - releasedAt.getTime() < USERNAME_RELEASE_DAYS * DAY_MS;

const ADJECTIVES = ['swift', 'calm', 'bold', 'sharp', 'quiet', 'polar', 'lunar', 'frost', 'steady', 'nimble', 'bright', 'north', 'clear', 'glacial', 'silver'];
const NOUNS = ['fox', 'owl', 'hawk', 'lynx', 'orca', 'wolf', 'seal', 'tern', 'hare', 'puffin', 'falcon', 'otter', 'raven', 'bison', 'heron'];

/** FNV-1a, so a suggestion is the same on every refresh for the same seed. */
function hash32(value: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) { h ^= value.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}

/** A suggested name ("frost_orca42") for a seed (the account address) and attempt; later attempts get more digits. */
export function suggestUsername(seed: string, attempt = 0): string {
  const h1 = hash32(`${seed}:${attempt}:a`);
  const h2 = hash32(`${seed}:${attempt}:n`);
  const h3 = hash32(`${seed}:${attempt}:d`);
  const digits = attempt < 5 ? 10 + (h3 % 90) : 100 + (h3 % 9_900);
  return `${ADJECTIVES[h1 % ADJECTIVES.length]}_${NOUNS[h2 % NOUNS.length]}${digits}`;
}
