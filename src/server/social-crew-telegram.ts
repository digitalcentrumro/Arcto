import { createHash, randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { database } from './db';
import { cached, sharedRateLimit } from './redis';
import { macEqual, macOf, socialKey } from './social-secret';
import { accountMap } from './account-map';
import { crewDeps, pgCrewStore, type CrewStore } from './markets-crews';
import { weekStart } from './markets-climb';
import { botReasons, scoreAddresses, scoresDeps } from './markets-scores';
import { pgModePositionsStore, type Network } from './markets-positions';
import { publicProfiles } from './public-identity';
import { issueTail, tailDeps } from './social-tail';
import { telegramApi, telegramConfigured } from './markets-telegram';
import type { WorkerEngine } from './worker/core';
import { coinLabel } from '../lib/markets/engine/ownership';
import { cleanLegs, coarseEntry } from '../lib/social/tail';
import { appOrigin } from '../lib/site';

/**
 * Social v2: a crew's Telegram group (docs/arcto-v2-plan.md step 4). Arcto's own bot (ARCTO_TELEGRAM_BOT_TOKEN); no
 * trading inside Telegram: every button opens the app.
 *  - Link: the crew's starter gets a one-time code on the crew page (POST /api/social/crew-telegram, owner only). The code
 *    is signed (HMAC under SERVER_KEY_SECRET, social-secret.ts; none = nothing links) over the crew id, the starter's
 *    account, the expiry (10 min) and a nonce used once. The starter adds the bot to the group and sends "/link CODE"
 *    (or opens t.me/<bot>?startgroup=CODE, which sends "/start CODE"). Only a group admin (or the group's creator) may
 *    link it (getChatMember; an anonymous admin posting as the group counts). One group per crew, one crew per group: a
 *    group linked to another crew is refused ("This group belongs to another crew.") until that crew unlinks it.
 *  - Posts: the worker (crewCallsEngine) posts each NEW call (opened after the link, last 6 h) of members whose profile
 *    is PUBLIC (private members are never posted), one message per call (deduplicated in the database), at most
 *    POSTS_PER_HOUR per crew and POSTS_PER_MIN across all groups, each a random 10–20 minutes after it opened (privacy:
 *    the post's time isn't the fill's). Each has a "Tail" button = a signed tail link (server/social-tail.ts; entry to 3
 *    significant digits, the day). No dollar amounts, no addresses.
 *  - /board in the group: this week's % of the crew's PUBLIC members (bot rule applied), at most once per 30 s per group.
 *  - The bot removed from the group (my_chat_member: left / kicked) → unlinked. The starter can unlink from the app.
 */
export const CODE_TTL_MS = 10 * 60_000;
export const CALL_WINDOW_MS = 6 * 3_600_000;
export const POSTS_PER_HOUR = 10;
export const POSTS_PER_MIN = 20;
export const LINKS_PER_TICK = 50;
/** A call is posted this long after it opened, at the earliest: POST_DELAY_MIN_MS + a random part up to POST_DELAY_SPREAD_MS. */
export const POST_DELAY_MIN_MS = 10 * 60_000;
export const POST_DELAY_SPREAD_MS = 10 * 60_000;
export const OTHER_CREW = 'This group belongs to another crew.';
export const ADMINS_ONLY = 'Only a group admin can link this group.';
const CREW_ID_RE = /^[A-Za-z0-9_-]{16}$/;

/* ---------- Signed link code ---------- */

const MAC_BYTES = 12;
const macInput = (crewId: string, owner: string, exp: string, nonce: string) => `crew-tg:v1:${crewId}:${owner.toLowerCase()}:${exp}:${nonce}`;

/** Pure: the code = crew id (16) + expiry in base36 seconds (8) + nonce (8) + mac (16). 48 characters of [A-Za-z0-9_-]. */
export function crewLinkCode(input: { crewId: string; owner: string; now: number; nonce: string }, key: Buffer | null): { code: string; expiresAt: number } {
  if (!key) throw new Error('No signing key.');
  if (!CREW_ID_RE.test(input.crewId) || !/^[A-Za-z0-9_-]{8}$/.test(input.nonce)) throw new Error('Bad code input.');
  const expiresAt = input.now + CODE_TTL_MS;
  const exp = Math.floor(expiresAt / 1000).toString(36).padStart(8, '0');
  return { code: `${input.crewId}${exp}${input.nonce}${macOf(key, macInput(input.crewId, input.owner, exp, input.nonce), MAC_BYTES)}`, expiresAt };
}

/** Pure: the parts of a code (signature NOT checked). */
export function parseCrewLinkCode(code: unknown): { crewId: string; exp: string; expiresAt: number; nonce: string; mac: string } | null {
  if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{48}$/.test(code)) return null;
  const exp = code.slice(16, 24);
  if (!/^[0-9a-z]{8}$/.test(exp)) return null;
  return { crewId: code.slice(0, 16), exp, expiresAt: parseInt(exp, 36) * 1000, nonce: code.slice(24, 32), mac: code.slice(32) };
}

/** Pure: true when the code was signed for this crew and starter and hasn't expired. */
export function crewCodeValid(code: ReturnType<typeof parseCrewLinkCode>, owner: string, now: number, key: Buffer | null): boolean {
  if (!code || !key || !(code.expiresAt > now) || code.expiresAt > now + CODE_TTL_MS + 60_000) return false;
  return macEqual(code.mac, macOf(key, macInput(code.crewId, owner, code.exp, code.nonce), MAC_BYTES));
}

/* ---------- Storage ---------- */

export type CrewChatLink = { crewId: string; chatId: string; title: string; linkedAt: number };

export interface CrewTelegramStore {
  ensureSchema(): Promise<void>;
  /** Links the chat to the crew (the crew's old chat, if any, is let go). False when the chat belongs to another crew. */
  link(l: CrewChatLink): Promise<boolean>;
  byChat(chatId: string): Promise<CrewChatLink | null>;
  byCrew(crewId: string): Promise<CrewChatLink | null>;
  all(limit: number): Promise<CrewChatLink[]>;
  unlinkCrew(crewId: string): Promise<boolean>;
  unlinkChat(chatId: string): Promise<boolean>;
  /** True the first time a nonce is used. */
  useNonce(nonce: string, at: number): Promise<boolean>;
  /** Claims one call's post (true = this caller posts it); unclaim when the send failed. */
  claimPost(crewId: string, key: string, at: number): Promise<boolean>;
  unclaimPost(crewId: string, key: string): Promise<void>;
  posted(crewId: string, key: string): Promise<boolean>;
}

export const CREW_TELEGRAM_SQL = `
CREATE TABLE IF NOT EXISTS arcto_crew_telegram (crew_id text PRIMARY KEY, chat_id text NOT NULL UNIQUE, chat_title text NOT NULL, linked_at bigint NOT NULL);
CREATE TABLE IF NOT EXISTS arcto_crew_telegram_nonces (nonce text PRIMARY KEY, at bigint NOT NULL);
CREATE TABLE IF NOT EXISTS arcto_crew_telegram_posts (crew_id text NOT NULL, call_key text NOT NULL, at bigint NOT NULL, PRIMARY KEY (crew_id, call_key));`;

const linkRow = (r: Record<string, unknown>): CrewChatLink => ({ crewId: String(r.crew_id), chatId: String(r.chat_id), title: String(r.chat_title), linkedAt: Number(r.linked_at) });

export function pgCrewTelegramStore(db: Pick<Pool, 'query'>): CrewTelegramStore {
  let ready: Promise<void> | null = null;
  const ensure = () => { ready ??= db.query(CREW_TELEGRAM_SQL).then(() => undefined).catch((e) => { ready = null; throw e; }); return ready; };
  return {
    ensureSchema: ensure,
    async link(l) {
      await ensure();
      const owner = await db.query('SELECT crew_id FROM arcto_crew_telegram WHERE chat_id=$1', [l.chatId]);
      if (owner.rows[0] && String(owner.rows[0].crew_id) !== l.crewId) return false;
      await db.query('DELETE FROM arcto_crew_telegram WHERE crew_id=$1 AND chat_id<>$2', [l.crewId, l.chatId]);
      // Another crew taking the chat in between: the chat_id conflict updates nothing (false), never takes it over.
      const { rowCount } = await db.query(`INSERT INTO arcto_crew_telegram (crew_id, chat_id, chat_title, linked_at) VALUES ($1,$2,$3,$4)
        ON CONFLICT (chat_id) DO UPDATE SET chat_title = EXCLUDED.chat_title, linked_at = EXCLUDED.linked_at WHERE arcto_crew_telegram.crew_id = EXCLUDED.crew_id`, [l.crewId, l.chatId, l.title, l.linkedAt]);
      return Boolean(rowCount);
    },
    async byChat(chatId) { await ensure(); const { rows } = await db.query('SELECT * FROM arcto_crew_telegram WHERE chat_id=$1', [chatId]); return rows[0] ? linkRow(rows[0]) : null; },
    async byCrew(crewId) { await ensure(); const { rows } = await db.query('SELECT * FROM arcto_crew_telegram WHERE crew_id=$1', [crewId]); return rows[0] ? linkRow(rows[0]) : null; },
    async all(limit) { await ensure(); const { rows } = await db.query('SELECT * FROM arcto_crew_telegram ORDER BY linked_at LIMIT $1', [limit]); return rows.map(linkRow); },
    async unlinkCrew(crewId) { await ensure(); return Boolean((await db.query('DELETE FROM arcto_crew_telegram WHERE crew_id=$1', [crewId])).rowCount); },
    async unlinkChat(chatId) { await ensure(); return Boolean((await db.query('DELETE FROM arcto_crew_telegram WHERE chat_id=$1', [chatId])).rowCount); },
    async useNonce(nonce, at) {
      await ensure();
      await db.query('DELETE FROM arcto_crew_telegram_nonces WHERE at < $1', [at - 86_400_000]);
      return Boolean((await db.query('INSERT INTO arcto_crew_telegram_nonces (nonce, at) VALUES ($1,$2) ON CONFLICT DO NOTHING', [nonce, at])).rowCount);
    },
    async claimPost(crewId, key, at) {
      await ensure();
      if (Math.random() < 0.02) await db.query('DELETE FROM arcto_crew_telegram_posts WHERE at < $1', [at - 2 * 86_400_000]);
      return Boolean((await db.query('INSERT INTO arcto_crew_telegram_posts (crew_id, call_key, at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [crewId, key, at])).rowCount);
    },
    async unclaimPost(crewId, key) { await ensure(); await db.query('DELETE FROM arcto_crew_telegram_posts WHERE crew_id=$1 AND call_key=$2', [crewId, key]); },
    async posted(crewId, key) { await ensure(); return Boolean((await db.query('SELECT 1 FROM arcto_crew_telegram_posts WHERE crew_id=$1 AND call_key=$2', [crewId, key])).rowCount); },
  };
}

export function memoryCrewTelegramStore() {
  const links = new Map<string, CrewChatLink>();
  const nonces = new Set<string>();
  const posts = new Set<string>();
  const store: CrewTelegramStore & { links: typeof links; posts: typeof posts } = {
    links, posts,
    async ensureSchema() {},
    async link(l) {
      if ([...links.values()].some((v) => v.chatId === l.chatId && v.crewId !== l.crewId)) return false;
      links.set(l.crewId, { ...l });
      return true;
    },
    async byChat(chatId) { return [...links.values()].find((l) => l.chatId === chatId) ?? null; },
    async byCrew(crewId) { return links.get(crewId) ?? null; },
    async all(limit) { return [...links.values()].slice(0, limit); },
    async unlinkCrew(crewId) { return links.delete(crewId); },
    async unlinkChat(chatId) { const l = [...links.values()].find((x) => x.chatId === chatId); return l ? links.delete(l.crewId) : false; },
    async useNonce(nonce) { if (nonces.has(nonce)) return false; nonces.add(nonce); return true; },
    async claimPost(crewId, key) { const k = `${crewId}|${key}`; if (posts.has(k)) return false; posts.add(k); return true; },
    async unclaimPost(crewId, key) { posts.delete(`${crewId}|${key}`); },
    async posted(crewId, key) { return posts.has(`${crewId}|${key}`); },
  };
  return store;
}

/* ---------- App side (crew page) ---------- */

export class CrewTelegramError extends Error { constructor(message: string, readonly status = 400) { super(message); } }

export type CrewTelegramAppDeps = {
  crews: CrewStore; links: CrewTelegramStore; network: string; now: () => number; key: () => Buffer | null; nonce: () => string;
  botUsername: () => Promise<string | null>; available: () => boolean;
};

async function memberCrew(account: string, crewId: unknown, deps: Pick<CrewTelegramAppDeps, 'crews' | 'network'>) {
  if (typeof crewId !== 'string' || !CREW_ID_RE.test(crewId)) throw new CrewTelegramError('Not found.', 404);
  await deps.crews.ensureSchema();
  const crew = await deps.crews.get(crewId);
  const members = crew ? await deps.crews.members(crew.id) : [];
  if (!crew || crew.network !== deps.network || !members.some((m) => m.address === account)) throw new CrewTelegramError('Not found.', 404);
  return crew;
}

/** What the crew page shows (members): linked group's title, whether you started the crew, the bot's @name. */
export async function crewTelegramStatus(account: string, crewId: unknown, deps: CrewTelegramAppDeps) {
  const crew = await memberCrew(account, crewId, deps);
  const link = await deps.links.byCrew(crew.id);
  return { available: deps.available(), owner: crew.owner === account, linked: link ? { title: link.title, since: link.linkedAt } : null, bot: await deps.botUsername().catch(() => null) };
}

/** The starter's one-time link code (and the "add to group" link when the bot's name is known). */
export async function crewTelegramCode(account: string, crewId: unknown, deps: CrewTelegramAppDeps) {
  const crew = await memberCrew(account, crewId, deps);
  if (crew.owner !== account) throw new CrewTelegramError('Only the crew’s starter can do that.', 403);
  if (!deps.available()) throw new CrewTelegramError('Telegram isn’t set up yet.', 503);
  const key = deps.key();
  if (!key) throw new CrewTelegramError('Telegram isn’t set up yet.', 503);
  const { code, expiresAt } = crewLinkCode({ crewId: crew.id, owner: crew.owner, now: deps.now(), nonce: deps.nonce() }, key);
  const bot = await deps.botUsername().catch(() => null);
  return { code, command: `/link ${code}`, addToGroup: bot ? `https://t.me/${bot}?startgroup=${code}` : null, expiresAt };
}

export async function crewTelegramUnlink(account: string, crewId: unknown, deps: CrewTelegramAppDeps) {
  const crew = await memberCrew(account, crewId, deps);
  if (crew.owner !== account) throw new CrewTelegramError('Only the crew’s starter can do that.', 403);
  return { ok: await deps.links.unlinkCrew(crew.id) };
}

/* ---------- Bot side (group updates) ---------- */

export type Button = { text: string; url: string };
export type BoardLine = { name: string; pct: number; calls: number };
export type CrewGroupDeps = {
  crews: CrewStore; links: CrewTelegramStore; network: string; now: () => number; key: () => Buffer | null; appUrl: string;
  send: (chatId: string, text: string, buttons?: Button[]) => Promise<boolean>;
  /** This week's board of the crew's PUBLIC members, best first; null = unavailable. */
  board: (crewId: string) => Promise<BoardLine[] | null>;
  /** Rate limit: true = go ahead. */
  allow: (name: string, key: string, limit: number, windowSeconds: number) => Promise<boolean>;
  /** Is this Telegram user the group's creator or an admin (getChatMember)? Throws / false when unknown. */
  isAdmin: (chatId: string, userId: string) => Promise<boolean>;
};

type GroupUpdate = {
  message?: { chat?: { id?: number | string; type?: string; title?: string }; from?: { id?: number | string }; sender_chat?: { id?: number | string }; text?: string };
  my_chat_member?: { chat?: { id?: number | string; type?: string }; new_chat_member?: { status?: string } };
};

const isGroup = (type: unknown) => type === 'group' || type === 'supergroup';
const cleanTitle = (v: unknown) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '').trim().slice(0, 64) : '') || 'Telegram group';
const HELP = 'Arcto crew bot. The crew’s starter links this group with /link CODE from the crew page. Then: /board for this week.';
export const pctText = (pct: number) => `${pct > 0 ? '+' : ''}${pct.toFixed(1)}%`;

export function boardText(crewName: string, lines: readonly BoardLine[]): string {
  if (!lines.length) return `This week · ${crewName}\nNo public results yet.`;
  return [`This week · ${crewName}`, ...lines.slice(0, 10).map((l, i) => `${i + 1}. @${l.name} ${pctText(l.pct)} · ${l.calls} ${l.calls === 1 ? 'trade' : 'trades'}`)].join('\n');
}

/** One webhook update in a group (private chats are markets-telegram.ts's). Never throws for bad input. */
export async function handleCrewGroupUpdate(update: GroupUpdate, deps: CrewGroupDeps): Promise<void> {
  const member = update.my_chat_member;
  if (member?.chat?.id != null && isGroup(member.chat.type)) {
    if (member.new_chat_member?.status === 'left' || member.new_chat_member?.status === 'kicked') await deps.links.unlinkChat(String(member.chat.id));
    return;
  }
  const chat = update.message?.chat;
  if (chat?.id == null || !isGroup(chat.type)) return;
  const chatId = String(chat.id);
  const match = /^\/(link|start|board|help)(?:@[A-Za-z0-9_]{3,40})?(?:\s+(\S{1,80}))?\s*$/.exec((update.message?.text ?? '').trim());
  if (!match) return;
  const [, command, arg] = match;
  // Replies per group are limited (a busy or hostile group can't make the bot spam).
  if (!(await deps.allow('crew-tg-reply', chatId, 6, 60))) return;

  if ((command === 'link' || command === 'start') && arg) {
    // Only the group's admins link it (anyone can add a bot to a group; a code seen elsewhere mustn't take a group over).
    const message = update.message!;
    const anonymousAdmin = message.sender_chat?.id != null && String(message.sender_chat.id) === chatId;
    const fromId = message.from?.id;
    const admin = anonymousAdmin || (fromId != null && /^\d{1,20}$/.test(String(fromId)) && await deps.isAdmin(chatId, String(fromId)).catch(() => false));
    if (!admin) { await deps.send(chatId, ADMINS_ONLY); return; }
    const code = parseCrewLinkCode(arg);
    const crew = code ? await deps.crews.get(code.crewId) : null;
    const ok = Boolean(code && crew && crew.network === deps.network && crewCodeValid(code, crew.owner, deps.now(), deps.key()));
    if (!ok) { await deps.send(chatId, 'This code isn’t valid or has expired. Get a new one on the crew page.'); return; }
    const current = await deps.links.byChat(chatId);
    if (current && current.crewId !== crew!.id) { await deps.send(chatId, OTHER_CREW); return; }
    if (!(await deps.links.useNonce(code!.nonce, deps.now()))) {
      await deps.send(chatId, 'This code isn’t valid or has expired. Get a new one on the crew page.');
      return;
    }
    if (!(await deps.links.link({ crewId: crew!.id, chatId, title: cleanTitle(chat.title), linkedAt: deps.now() }))) { await deps.send(chatId, OTHER_CREW); return; }
    await deps.send(chatId, `Linked to the crew ${crew!.name}. New trades from members with a public profile show here. /board for this week.`, [{ text: 'Open Arcto', url: deps.appUrl }]);
    return;
  }
  if (command === 'board') {
    const link = await deps.links.byChat(chatId);
    if (!link) { await deps.send(chatId, 'This group isn’t linked to a crew yet.'); return; }
    if (!(await deps.allow('crew-tg-board', chatId, 1, 30))) return;
    const crew = await deps.crews.get(link.crewId);
    if (!crew) { await deps.links.unlinkChat(chatId); return; }
    const lines = await deps.board(crew.id).catch(() => null);
    await deps.send(chatId, lines ? boardText(crew.name, lines) : 'The board is unavailable right now.', [{ text: 'Open Arcto', url: deps.appUrl }]);
    return;
  }
  await deps.send(chatId, HELP);
}

/* ---------- Worker: new public calls → the group ---------- */

export type OpenRow = { coin: string; mode: string; groupId?: string; openedAt: number };
export type CrewCallsDeps = {
  crews: CrewStore; links: CrewTelegramStore; network: Network; appUrl: string;
  /** Public names of these (account) addresses; absent = private. */
  publicNames: (accounts: readonly string[]) => Promise<Map<string, string>>;
  /** Every wallet of an account (strict: throws when unreadable, the member is skipped). */
  walletsOf: (account: string) => Promise<string[]>;
  /** The wallet's open app rows (shares). */
  openRows: (wallet: string) => Promise<OpenRow[]>;
  /** A tail link (path) for the call, or null. */
  tail: (sharer: string, name: string, leg: { coin: string; side: 'up' | 'down'; entry: number; leverage: number | null }) => Promise<string | null>;
  send: (chatId: string, text: string, buttons?: Button[]) => Promise<boolean>;
  /** Post rate limits (per crew an hour, all groups a minute): true = go ahead. */
  allow: (crewId: string) => Promise<boolean>;
  /** How long after it opened a call may be posted (postDelayMs by default: 10–20 min, random per call). */
  delayMs?: (key: string) => number;
};

/** Pure: a call's dedupe key (no address stored in the posts table: a hash). */
export const callKey = (wallet: string, row: OpenRow) => createHash('sha256').update(`${wallet.toLowerCase()}|${row.coin}|${row.mode}|${row.groupId ?? ''}|${row.openedAt}`).digest('base64url').slice(0, 24);

/** Secret per process: the delay of a call can't be worked out from its key (a restart draws new delays, same range). */
const DELAY_SALT = randomBytes(16);
/** A call's post delay: 10–20 minutes, random-looking per call, the same on every tick (so it isn't biased early). */
export function postDelayMs(key: string, salt: Buffer = DELAY_SALT): number {
  const n = createHash('sha256').update(salt).update(key).digest().readUInt32BE(0);
  return POST_DELAY_MIN_MS + Math.floor((n / 0x1_0000_0000) * POST_DELAY_SPREAD_MS);
}

type Position = { coin?: string; szi?: string; entryPx?: string; leverage?: { value?: number } };

export function crewCallsEngine(deps: CrewCallsDeps): WorkerEngine {
  return {
    id: 'crew-telegram', everyMs: 60_000,
    async dexes() { return []; },
    async tick(ctx) {
      let acted = 0; let checked = 0;
      const links = await deps.links.all(LINKS_PER_TICK);
      for (const link of links) {
        const crew = await deps.crews.get(link.crewId);
        if (!crew) { await deps.links.unlinkCrew(link.crewId); continue; }
        if (crew.network !== deps.network) continue;
        const members = await deps.crews.members(crew.id);
        const names = await deps.publicNames(members.map((m) => m.address)).catch(() => new Map<string, string>());
        const since = Math.max(link.linkedAt, ctx.now - CALL_WINDOW_MS);
        let open = true;
        for (const m of members) {
          const name = names.get(m.address);
          if (!name || !open) continue;
          let wallets: string[];
          try { wallets = await deps.walletsOf(m.address); } catch { continue; }
          for (const wallet of wallets) {
            if (!open) break;
            const rows = (await deps.openRows(wallet).catch(() => [] as OpenRow[])).filter((r) => r.mode !== 'other' && r.openedAt >= since);
            const fresh: Array<OpenRow & { key: string }> = [];
            const delay = deps.delayMs ?? postDelayMs;
            for (const r of rows) {
              const key = callKey(wallet, r);
              // Not before its random delay (the post's time mustn't give away the fill's).
              if (ctx.now < r.openedAt + delay(key)) continue;
              if (!(await deps.links.posted(crew.id, key))) fresh.push({ ...r, key });
            }
            checked += fresh.length;
            if (!fresh.length) continue;
            const dexes = [...new Set(fresh.map((r) => (r.coin.includes(':') ? r.coin.slice(0, r.coin.indexOf(':')) : '')))];
            if (!ctx.budget.take(2 * dexes.length)) { open = false; break; }
            let positions: Position[];
            try {
              const states = await Promise.all(dexes.map((dex) => ctx.info<{ assetPositions?: Array<{ position?: Position }> }>(dex ? { type: 'clearinghouseState', user: wallet, dex } : { type: 'clearinghouseState', user: wallet })));
              positions = states.flatMap((s) => (Array.isArray(s?.assetPositions) ? s.assetPositions.map((a) => a?.position ?? {}) : []));
            } catch { continue; }
            for (const r of fresh) {
              const p = positions.find((x) => x.coin === r.coin && Number(x.szi));
              const exact = Number(p?.entryPx);
              if (!p || !(exact > 0)) continue; // not filled yet: posted once it is (inside the window)
              const entry = coarseEntry(exact);
              if (!(await deps.allow(crew.id))) { open = false; break; }
              if (!(await deps.links.claimPost(crew.id, r.key, ctx.now))) continue;
              const side = Number(p.szi) > 0 ? 'up' : 'down';
              const leverage = Number(p.leverage?.value) >= 1 ? Math.round(Number(p.leverage?.value)) : null;
              const path = await deps.tail(m.address, name, { coin: r.coin, side, entry, leverage }).catch(() => null);
              const text = `@${name} opened ${coinLabel(r.coin)} ${side === 'up' ? 'Up' : 'Down'}${leverage ? ` · ${leverage}×` : ''}`;
              const sent = await deps.send(link.chatId, text, [{ text: path ? 'Tail' : 'Open Arcto', url: `${deps.appUrl}${path ?? '/'}` }]).catch(() => false);
              if (sent) acted += 1; else await deps.links.unclaimPost(crew.id, r.key);
            }
          }
        }
      }
      return { acted, checked };
    },
  };
}

/* ---------- Live ---------- */

const sendLive = async (chatId: string, text: string, buttons?: Button[]) => Boolean(await telegramApi('sendMessage', {
  chat_id: chatId, text, disable_web_page_preview: true, ...(buttons?.length ? { reply_markup: { inline_keyboard: buttons.map((b) => [b]) } } : {}),
}).catch(() => null));

const appUrlNow = () => appOrigin().replace(/\/$/, '');

/** The bot's @username (Telegram getMe, cached a day), or null. */
export const botUsername = () => cached<string | null>('crew-tg-bot-username', 86_400, async () => {
  const me = await telegramApi<{ username?: string }>('getMe', {});
  return me?.username && /^[A-Za-z0-9_]{3,40}$/.test(me.username) ? me.username : null;
});

/** This week's board of the crew's PUBLIC members (bot rule applied). */
export async function publicCrewBoard(crewId: string, crews: CrewStore, now: number): Promise<BoardLine[] | null> {
  const scores = scoresDeps();
  if (!scores) return null;
  const members = await crews.members(crewId);
  const profiles = await publicProfiles(members.map((m) => m.address));
  const publicOnes = members.map((m) => m.address).filter((a) => profiles.has(a));
  if (!publicOnes.length) return [];
  const [period, bots] = await Promise.all([
    scoreAddresses(publicOnes.map((address) => ({ address, from: weekStart(now) })), now, 'closed-in', scores),
    botReasons(publicOnes, scores),
  ]);
  return publicOnes.flatMap((a) => {
    const s = period.get(a);
    return s?.pct != null && s.calls && !bots.get(a) ? [{ name: profiles.get(a)!.name, pct: s.pct, calls: s.calls }] : [];
  }).sort((x, y) => y.pct - x.pct || y.calls - x.calls);
}

let appOverride: Partial<CrewTelegramAppDeps> | null = null;
export function setCrewTelegramAppDepsForTests(deps: Partial<CrewTelegramAppDeps> | null) { appOverride = deps; }

export function crewTelegramAppDeps(): CrewTelegramAppDeps | null {
  if (appOverride?.crews && appOverride.links) {
    return { network: 'testnet', now: Date.now, key: () => socialKey('arcto-crew-telegram-v1'), nonce: () => randomBytes(6).toString('base64url'), botUsername, available: telegramConfigured, ...appOverride } as CrewTelegramAppDeps;
  }
  const db = database();
  const crews = crewDeps();
  if (!db || !crews) return null;
  return {
    crews: crews.store, links: pgCrewTelegramStore(db), network: crews.network,
    now: Date.now, key: () => socialKey('arcto-crew-telegram-v1'), nonce: () => randomBytes(6).toString('base64url'),
    botUsername, available: telegramConfigured,
  };
}

export async function liveCrewGroupDeps(): Promise<CrewGroupDeps | null> {
  if (!telegramConfigured()) return null;
  const db = database();
  const crews = crewDeps();
  if (!db || !crews) return null;
  return {
    crews: crews.store, links: pgCrewTelegramStore(db), network: crews.network, now: Date.now,
    key: () => socialKey('arcto-crew-telegram-v1'), appUrl: appUrlNow(), send: sendLive,
    board: (crewId) => publicCrewBoard(crewId, crews.store, Date.now()),
    allow: async (name, key, limit, windowSeconds) => !(await sharedRateLimit(name, key, limit, windowSeconds).catch(() => 1)),
    isAdmin: async (chatId, userId) => {
      const member = await telegramApi<{ status?: string }>('getChatMember', { chat_id: chatId, user_id: Number(userId) });
      return member?.status === 'creator' || member?.status === 'administrator';
    },
  };
}

export function liveCrewCallsDeps(network: Network): CrewCallsDeps | null {
  if (!telegramConfigured()) return null;
  const db = database();
  if (!db) return null;
  const deps: CrewCallsDeps = {
    crews: pgCrewStore(db), links: pgCrewTelegramStore(db), network, appUrl: appUrlNow(),
    publicNames: async (accounts) => new Map([...(await publicProfiles(accounts))].map(([a, p]) => [a, p.name])),
    walletsOf: (account) => accountMap().walletsOf(account),
    openRows: async (wallet) => {
      const store = pgModePositionsStore();
      if (!store) return [];
      return (await store.open(wallet, network)).map((r) => ({ coin: r.coin, mode: r.mode, groupId: r.groupId, openedAt: r.openedAt }));
    },
    tail: async (sharer, name, leg) => {
      const legs = cleanLegs([{ ...leg, weight: 1 }]);
      if (!legs) return null;
      // Posted members are public: `named` (their name shows on the tail page from the row, never in the token).
      return (await issueTail(sharer, { kind: 'trade', legs, pct: null, usd: null, pack: null, named: Boolean(name) }, tailDeps())).link;
    },
    send: sendLive,
    allow: async (crewId) => !(await sharedRateLimit('crew-tg-post', crewId, POSTS_PER_HOUR, 3_600).catch(() => 1))
      && !(await sharedRateLimit('crew-tg-post-all', 'all', POSTS_PER_MIN, 60).catch(() => 1)),
  };
  return deps;
}
