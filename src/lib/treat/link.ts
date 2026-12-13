import { isGiftSecret } from './secret';

/**
 * Gift links: <main site>/g/<id>#<secret> (8 Dec 2026, ~50 characters). /g/<id> answers 301 to the app's
 * /social?tab=treat&gift=<id> (lib/site.ts resolveRoute) and the browser keeps the fragment. Older links
 * (/social?tab=treat&gift=<id>#0x<64 hex>, and /treat?gift= before them) still work. The secret (lib/treat/secret.ts)
 * lives only in the fragment, never sent to any server. On landing it moves to sessionStorage (it survives the sign-in
 * redirect) and leaves the address bar.
 */
export const TREAT_KEY_STORE = 'arcto:treat-key';

export const isGiftId = (value: unknown): value is string => typeof value === 'string' && /^[1-9][0-9]{0,15}$/.test(value);
/** A link's secret: the short one, or an older link's claim key (lib/treat/secret.ts). */
export const isClaimKey = isGiftSecret;

export function treatLink(origin: string, id: string | bigint, key: string): string {
  const gift = String(id);
  if (!isGiftId(gift) || !isClaimKey(key)) throw new Error('Invalid gift.');
  return `${origin}/g/${gift}#${key}`;
}

/** The gift in an address: id from ?gift= (or a /g/<id> path), the secret from #… (either may be missing). */
export function readTreatLink(search: string, hash: string, pathname = ''): { id: string | null; key: string | null } {
  const id = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search).get('gift') ?? /^\/g\/([^/]+)\/?$/.exec(pathname)?.[1] ?? null;
  const raw = hash.replace(/^#/, '');
  // Short secrets are case-sensitive; an older link's hex key may arrive in any case.
  const key = raw.startsWith('0x') || raw.startsWith('0X') ? raw.toLowerCase() : raw;
  return { id: isGiftId(id) ? id : null, key: isClaimKey(key) ? key : null };
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Moves a key from the address into this tab's storage (keyed by gift id) and strips the fragment. */
export function takeKeyFromAddress(win: { location: Location; history: History; sessionStorage: Store }): { id: string | null; key: string | null } {
  const found = readTreatLink(win.location.search, win.location.hash, win.location.pathname);
  if (found.id && found.key) {
    try { win.sessionStorage.setItem(TREAT_KEY_STORE, JSON.stringify({ id: found.id, key: found.key })); } catch { /* this visit only */ }
  }
  if (win.location.hash) win.history.replaceState(win.history.state, '', `${win.location.pathname}${win.location.search}`);
  if (found.key) return found;
  return { id: found.id, key: storedKey(win.sessionStorage, found.id) };
}

export function storedKey(store: Store, id: string | null): string | null {
  try {
    const saved = JSON.parse(store.getItem(TREAT_KEY_STORE) ?? 'null');
    return saved && saved.id === id && isClaimKey(saved.key) ? saved.key : null;
  } catch { return null; }
}

export function forgetKey(store: Store) { try { store.removeItem(TREAT_KEY_STORE); } catch { /* ignore */ } }

/**
 * The giver's newest link, the "made gift" stage (localStorage, one per device): a reload or a closed tab must not lose it.
 * `giver`: the wallet that made it. This device may sign in as another account: that one never sees it (madeGiftFor).
 */
export const TREAT_MADE_STORE = 'arcto:treat-made';
export type MadeGift = { link: string; id: string; key: string; usd?: number; giver?: string };

export function readMadeGift(store: Store): MadeGift | null {
  try { return JSON.parse(store.getItem(TREAT_MADE_STORE) ?? 'null'); } catch { return null; }
}

export function saveMadeGift(store: Store, made: MadeGift | null) {
  try { if (made) store.setItem(TREAT_MADE_STORE, JSON.stringify(made)); else store.removeItem(TREAT_MADE_STORE); } catch { /* this view only */ }
}

/** The kept made gift if `account` made it; null for any other account (or a gift kept without its giver). */
export const madeGiftFor = (made: MadeGift | null, account: string | null | undefined): MadeGift | null =>
  (made && made.giver && made.giver === account?.toLowerCase() ? made : null);

/**
 * The giver's links, kept on this device (localStorage) per escrow, so a closed tab never loses one: the key exists
 * nowhere else, and without it the friend can't claim and the giver waits 7 days. Dropped once a gift is done.
 */
export const TREAT_LINKS_STORE = 'arcto:treat-links';
const LINKS_MAX = 50;
type Links = Record<string, string>;

function readLinks(store: Store, escrow: string): Links {
  try {
    const all = JSON.parse(store.getItem(TREAT_LINKS_STORE) ?? '{}');
    const mine = all && typeof all === 'object' ? all[escrow.toLowerCase()] : null;
    if (!mine || typeof mine !== 'object') return {};
    return Object.fromEntries(Object.entries(mine).filter(([id, link]) => isGiftId(id) && typeof link === 'string' && link.length <= 300)) as Links;
  } catch { return {}; }
}

function writeLinks(store: Store, escrow: string, links: Links) {
  try {
    const all = JSON.parse(store.getItem(TREAT_LINKS_STORE) ?? '{}');
    const next = all && typeof all === 'object' ? all : {};
    const kept = Object.entries(links).sort((a, b) => Number(b[0]) - Number(a[0])).slice(0, LINKS_MAX);
    if (kept.length) next[escrow.toLowerCase()] = Object.fromEntries(kept); else delete next[escrow.toLowerCase()];
    if (Object.keys(next).length) store.setItem(TREAT_LINKS_STORE, JSON.stringify(next)); else store.removeItem(TREAT_LINKS_STORE);
  } catch { /* this visit only */ }
}

export function saveGiftLink(store: Store, escrow: string, id: string, link: string) {
  if (!isGiftId(id)) return;
  writeLinks(store, escrow, { ...readLinks(store, escrow), [id]: link });
}

export const giftLinks = (store: Store, escrow: string): Readonly<Links> => readLinks(store, escrow);

/**
 * Drops the links of gifts that are done (claimed or taken back: the key is worthless now). Only ids the list says are
 * closed: a gift the server hasn't listed yet keeps its link.
 */
export function dropGiftLinks(store: Store, escrow: string, closedIds: readonly string[]) {
  const links = readLinks(store, escrow);
  const closed = new Set(closedIds);
  const kept = Object.fromEntries(Object.entries(links).filter(([id]) => !closed.has(id)));
  if (Object.keys(kept).length !== Object.keys(links).length) writeLinks(store, escrow, kept);
}

/**
 * A new gift's key, kept on this device BEFORE the gift is made (the server answer could be lost after the gift exists).
 * Later, an open gift whose claim key address matches gets its link back: from the list (adoptPendingKeys) or, for gifts
 * the server never recorded, by asking the chain (the "find" action; only key ADDRESSES leave the device). A key with
 * no gift after PENDING_GIVE_UP_MS is dropped: its create never happened.
 */
export const TREAT_PENDING_STORE = 'arcto:treat-pending';
const PENDING_MAX = 20;
export const PENDING_GIVE_UP_MS = 24 * 3_600_000;
type Pending = { key: string; at: number };

function pendingOf(store: Store, escrow: string): Pending[] {
  try {
    const all = JSON.parse(store.getItem(TREAT_PENDING_STORE) ?? '{}');
    const mine = all && typeof all === 'object' ? all[escrow.toLowerCase()] : null;
    return Array.isArray(mine) ? mine.filter((p) => p && isClaimKey(p.key) && Number.isFinite(p.at)) : [];
  } catch { return []; }
}

function writePending(store: Store, escrow: string, list: Pending[]) {
  try {
    const all = JSON.parse(store.getItem(TREAT_PENDING_STORE) ?? '{}');
    const next = all && typeof all === 'object' ? all : {};
    if (list.length) next[escrow.toLowerCase()] = list.slice(0, PENDING_MAX); else delete next[escrow.toLowerCase()];
    if (Object.keys(next).length) store.setItem(TREAT_PENDING_STORE, JSON.stringify(next)); else store.removeItem(TREAT_PENDING_STORE);
  } catch { /* this visit only */ }
}

export function savePendingKey(store: Store, escrow: string, key: string, now = Date.now()) {
  writePending(store, escrow, [{ key, at: now }, ...pendingOf(store, escrow).filter((p) => p.key !== key)]);
}

export function forgetPendingKey(store: Store, escrow: string, key: string) {
  writePending(store, escrow, pendingOf(store, escrow).filter((p) => p.key !== key));
}

/** Pending keys still worth looking for (younger than PENDING_GIVE_UP_MS); older ones are dropped. */
export function pendingKeys(store: Store, escrow: string, now = Date.now()): string[] {
  const list = pendingOf(store, escrow);
  const fresh = list.filter((p) => now - p.at < PENDING_GIVE_UP_MS);
  if (fresh.length !== list.length) writePending(store, escrow, fresh);
  return fresh.map((p) => p.key);
}

/**
 * Gifts (id + claim key ADDRESS) without a kept link get one back from a pending key whose address matches; the key
 * then leaves the pending list. `addressOf` derives a key's address (viem's privateKeyToAccount, passed in).
 */
export function adoptPendingKeys(
  store: Store, escrow: string, origin: string, gifts: readonly { id: string; claimKey?: string }[], addressOf: (key: string) => string,
): number {
  const keys = pendingKeys(store, escrow);
  if (!keys.length) return 0;
  const links = readLinks(store, escrow);
  const byAddress = new Map(keys.map((key) => [addressOf(key).toLowerCase(), key] as const));
  let adopted = 0;
  for (const gift of gifts) {
    const key = gift.claimKey ? byAddress.get(gift.claimKey.toLowerCase()) : undefined;
    if (!key) continue;
    if (!links[gift.id]) { saveGiftLink(store, escrow, gift.id, treatLink(origin, gift.id, key)); adopted += 1; }
    forgetPendingKey(store, escrow, key);
  }
  return adopted;
}
