import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { Pool } from 'pg';
import { database } from './db';

/**
 * Telegram bot v2 (P3, plan §6.9 F8). Arcto's own bot: ARCTO_TELEGRAM_BOT_TOKEN + ARCTO_TELEGRAM_WEBHOOK_SECRET.
 * Commands and buttons only, no Mini App.
 *  - /start → a one-time code (10 min) as a link: {app}/automate?tab=alerts&tg=CODE (phase 5; was /ping). In the app, signed in, the user signs one message
 *    naming the code and their address; then the chat is linked to that address (old saved chat ids are not trusted).
 *  - /stop → unlinks this chat. The app can unlink too.
 *  - Ping alerts go to the linked chat with buttons that open the app. No trade buttons yet (they need separate
 *    Telegram limits and a confirm step: owner decision).
 * The webhook is accepted only with Telegram's secret header (timing-safe compare).
 */
export const CODE_TTL_MS = 10 * 60_000;
/** The message the wallet signs: names the Telegram chat too, so a link someone else sent can't quietly route your
 *  alerts to their chat (the app shows the chat before signing). */
export const linkMessage = (code: string, address: string, chat: string) => `Link Telegram to Arcto\nChat: ${chat}\nCode: ${code}\nAddress: ${address.toLowerCase()}`;
/** "@name" when the chat has a username, else its first name; plain text only, at most 32 characters. */
export function chatLabel(chat: { username?: unknown; first_name?: unknown } | undefined): string {
  const clean = (v: unknown) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 32) : '');
  const username = clean(chat?.username);
  if (/^[A-Za-z0-9_]{3,32}$/.test(username)) return `@${username}`;
  return clean(chat?.first_name) || 'Telegram chat';
}

export const telegramConfigured = () => Boolean(process.env.ARCTO_TELEGRAM_BOT_TOKEN && process.env.ARCTO_TELEGRAM_WEBHOOK_SECRET);

export function webhookSecretOk(header: string | null, secret = process.env.ARCTO_TELEGRAM_WEBHOOK_SECRET ?? ''): boolean {
  if (!secret || !header) return false;
  const a = Buffer.from(header); const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface TelegramStore {
  ensureSchema(): Promise<void>;
  saveCode(code: string, chatId: string, expiresAt: number, label: string): Promise<void>;
  /** Reads the code without using it (to show which chat it links); null when missing or expired. */
  peekCode(code: string, now: number): Promise<{ chatId: string; label: string } | null>;
  /** Takes the code once (deleted on read); null when missing or expired. */
  takeCode(code: string, now: number): Promise<{ chatId: string; label: string } | null>;
  link(address: string, chatId: string, now: number): Promise<void>;
  unlinkAddress(address: string): Promise<boolean>;
  unlinkChat(chatId: string): Promise<boolean>;
  chatOf(address: string): Promise<string | null>;
}

export const TELEGRAM_SQL = `
CREATE TABLE IF NOT EXISTS arcto_telegram_codes (code text PRIMARY KEY, chat_id text NOT NULL, expires_at bigint NOT NULL);
CREATE TABLE IF NOT EXISTS arcto_telegram_links (address text PRIMARY KEY, chat_id text NOT NULL UNIQUE, linked_at bigint NOT NULL);
ALTER TABLE arcto_telegram_codes ADD COLUMN IF NOT EXISTS chat_label text NOT NULL DEFAULT 'Telegram chat';`;

export function pgTelegramStore(db: Pool): TelegramStore {
  let ready: Promise<void> | null = null;
  const ensure = () => { ready ??= db.query(TELEGRAM_SQL).then(() => undefined).catch((e) => { ready = null; throw e; }); return ready; };
  return {
    ensureSchema: ensure,
    async saveCode(code, chatId, expiresAt, label) { await ensure(); await db.query('DELETE FROM arcto_telegram_codes WHERE chat_id=$1 OR expires_at < $2', [chatId, Date.now()]); await db.query('INSERT INTO arcto_telegram_codes (code, chat_id, expires_at, chat_label) VALUES ($1,$2,$3,$4)', [code, chatId, expiresAt, label]); },
    async peekCode(code, now) { await ensure(); const { rows } = await db.query('SELECT chat_id, chat_label, expires_at FROM arcto_telegram_codes WHERE code=$1', [code]); return rows[0] && Number(rows[0].expires_at) > now ? { chatId: String(rows[0].chat_id), label: String(rows[0].chat_label) } : null; },
    async takeCode(code, now) { await ensure(); const { rows } = await db.query('DELETE FROM arcto_telegram_codes WHERE code=$1 RETURNING chat_id, chat_label, expires_at', [code]); return rows[0] && Number(rows[0].expires_at) > now ? { chatId: String(rows[0].chat_id), label: String(rows[0].chat_label) } : null; },
    async link(address, chatId, now) {
      await ensure();
      await db.query('DELETE FROM arcto_telegram_links WHERE chat_id=$1', [chatId]);
      await db.query('INSERT INTO arcto_telegram_links VALUES ($1,$2,$3) ON CONFLICT (address) DO UPDATE SET chat_id=$2, linked_at=$3', [address, chatId, now]);
    },
    async unlinkAddress(address) { await ensure(); return Boolean((await db.query('DELETE FROM arcto_telegram_links WHERE address=$1', [address])).rowCount); },
    async unlinkChat(chatId) { await ensure(); return Boolean((await db.query('DELETE FROM arcto_telegram_links WHERE chat_id=$1', [chatId])).rowCount); },
    async chatOf(address) { await ensure(); const { rows } = await db.query('SELECT chat_id FROM arcto_telegram_links WHERE address=$1', [address]); return rows[0] ? String(rows[0].chat_id) : null; },
  };
}

export function memoryTelegramStore(): TelegramStore {
  const codes = new Map<string, { chatId: string; expiresAt: number; label: string }>();
  const links = new Map<string, string>();
  return {
    async ensureSchema() {},
    async saveCode(code, chatId, expiresAt, label) { for (const [k, v] of codes) if (v.chatId === chatId) codes.delete(k); codes.set(code, { chatId, expiresAt, label }); },
    async peekCode(code, now) { const c = codes.get(code); return c && c.expiresAt > now ? { chatId: c.chatId, label: c.label } : null; },
    async takeCode(code, now) { const c = codes.get(code); codes.delete(code); return c && c.expiresAt > now ? { chatId: c.chatId, label: c.label } : null; },
    async link(address, chatId) { for (const [a, c] of links) if (c === chatId) links.delete(a); links.set(address, chatId); },
    async unlinkAddress(address) { return links.delete(address); },
    async unlinkChat(chatId) { for (const [a, c] of links) if (c === chatId) { links.delete(a); return true; } return false; },
    async chatOf(address) { return links.get(address) ?? null; },
  };
}

export type Button = { text: string; url: string };
export type TelegramDeps = {
  store: TelegramStore;
  send: (chatId: string, text: string, buttons?: Button[]) => Promise<boolean>;
  verify: (address: `0x${string}`, message: string, signature: `0x${string}`) => Promise<boolean>;
  appUrl: string;
  now: () => number;
  newCode?: () => string;
};

type Update = { message?: { chat?: { id?: number | string; type?: string; username?: string; first_name?: string }; text?: string } };

/** Handles one webhook update. Private chats only; unknown text gets the help line. */
export async function handleUpdate(update: Update, deps: TelegramDeps): Promise<void> {
  const chat = update.message?.chat;
  const text = (update.message?.text ?? '').trim();
  if (!chat?.id || chat.type !== 'private') return;
  const chatId = String(chat.id);
  if (/^\/start\b/.test(text)) {
    const code = (deps.newCode ?? (() => randomBytes(9).toString('base64url')))();
    await deps.store.saveCode(code, chatId, deps.now() + CODE_TTL_MS, chatLabel(chat));
    await deps.send(chatId, 'Link this chat to your Arcto account. The link works for 10 minutes.', [{ text: 'Link in Arcto', url: `${deps.appUrl}/automate?tab=alerts&tg=${encodeURIComponent(code)}` }]);
    return;
  }
  if (/^\/stop\b/.test(text)) {
    const was = await deps.store.unlinkChat(chatId);
    await deps.send(chatId, was ? 'Unlinked. No more alerts here.' : 'This chat isn’t linked.');
    return;
  }
  await deps.send(chatId, 'Send /start to link, /stop to unlink. Alerts arrive here with buttons that open Arcto.');
}

export class TelegramError extends Error { constructor(message: string, readonly status = 400) { super(message); } }

/** Links the code's chat to the signed-in address, after checking the wallet signed the exact link message. */
export async function linkChat(rawAddress: string, input: { code: unknown; signature: unknown }, deps: TelegramDeps) {
  const address = rawAddress.toLowerCase() as `0x${string}`;
  const code = String(input.code ?? '');
  const signature = String(input.signature ?? '');
  if (!/^[A-Za-z0-9_-]{6,40}$/.test(code) || !/^0x[0-9a-fA-F]+$/.test(signature)) throw new TelegramError('Invalid request.');
  const expired = () => new TelegramError('This link expired. Send /start to the bot again.', 410);
  const seen = await deps.store.peekCode(code, deps.now());
  if (!seen) throw expired();
  // The signed message names the chat the user was shown; a wrong signature leaves the code unused.
  if (!(await deps.verify(address, linkMessage(code, address, seen.label), signature as `0x${string}`))) throw new TelegramError('The signature doesn’t match.', 403);
  const taken = await deps.store.takeCode(code, deps.now());
  if (!taken || taken.chatId !== seen.chatId) throw expired();
  await deps.store.link(address, taken.chatId, deps.now());
  await deps.send(taken.chatId, 'Linked. Alerts will arrive here.', [{ text: 'Open Alerts', url: `${deps.appUrl}/automate?tab=alerts` }]);
}

/** The message to sign for a code, and the chat it links (shown before signing). */
export async function linkPreview(rawAddress: string, rawCode: unknown, deps: TelegramDeps) {
  const code = String(rawCode ?? '');
  if (!/^[A-Za-z0-9_-]{6,40}$/.test(code)) throw new TelegramError('Invalid request.');
  const seen = await deps.store.peekCode(code, deps.now());
  if (!seen) throw new TelegramError('This link expired. Send /start to the bot again.', 410);
  return { chat: seen.label, message: linkMessage(code, rawAddress, seen.label) };
}

/** Sends a Ping alert to the address's linked chat (if any). True when Telegram accepted it. */
export async function telegramAlert(address: string, alert: { title: string; body: string; url: string; actions?: Array<{ title: string; url: string }> }, deps: TelegramDeps) {
  const chatId = await deps.store.chatOf(address.toLowerCase());
  if (!chatId) return false;
  const abs = (u: string) => (u.startsWith('/') ? `${deps.appUrl}${u}` : u);
  const buttons = [...(alert.actions ?? []).map((a) => ({ text: a.title, url: abs(a.url) }))].slice(0, 3);
  if (!buttons.length) buttons.push({ text: 'Open', url: abs(alert.url) });
  return deps.send(chatId, `${alert.title}\n${alert.body}`.slice(0, 900), buttons);
}

/* ---------- Live ---------- */

export async function telegramApi<T>(method: string, body: Record<string, unknown>, token = process.env.ARCTO_TELEGRAM_BOT_TOKEN ?? ''): Promise<T | null> {
  if (!token) return null;
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5_000) });
  const json = await response.json().catch(() => null) as { ok?: boolean; result?: T; description?: string } | null;
  if (!json?.ok) console.warn(`[telegram] ${method} refused: ${response.status} ${String(json?.description ?? '').slice(0, 120)}`);
  return json?.ok ? (json.result ?? null) : null;
}

let live: TelegramDeps | null = null;
export async function liveTelegramDeps(): Promise<TelegramDeps | null> {
  if (!telegramConfigured()) return null;
  const db = database();
  if (!db) return null;
  if (!live) {
    const { verifyEvmSignature } = await import('./wallet-signature');
    const { appOrigin } = await import('../lib/site');
    live = {
      store: pgTelegramStore(db), now: Date.now, appUrl: appOrigin().replace(/\/$/, ''),
      send: async (chatId, text, buttons) => Boolean(await telegramApi('sendMessage', { chat_id: chatId, text, disable_web_page_preview: true, ...(buttons?.length ? { reply_markup: { inline_keyboard: buttons.map((b) => [b]) } } : {}) }).catch(() => null)),
      verify: (address, message, signature) => verifyEvmSignature(address, message, signature, 1),
    };
  }
  return live;
}
