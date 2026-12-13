import { database } from './db';
import { aiConfigured, aiJson } from './ai';
import { decodeText, marketNews, type NewsItem } from './market-news';
import { BRAND } from '../lib/brand';

/**
 * AI brief for a news story (owner, 4 Dec 2026, as on Arcto Markets): a short, neutral summary in our own words, shown
 * in the Perps news pop-up under the publisher's summary, with the link to the full article.
 *
 * Written on first open, kept, served to everyone (owner, 4 Dec 2026: no AI spend on stories nobody reads):
 * - Nothing is written ahead of time. The first time anyone opens a story's pop-up, the server writes its brief once
 *   through OpenRouter (server/ai.ts; usage recorded, never capped); that reader sees "writing…" for a
 *   few seconds. Every later reader, any user, gets the stored brief instantly; the model is never asked again.
 * - Each brief is kept for as long as the story is on the app, and removed a day after the story leaves the list (a
 *   background pass every 30 minutes does only this clean-up; it never calls the model).
 * - A story whose site blocks servers (or has no real article text) is stored as "none" and never retried; a failed
 *   model call is retried on a later open, up to 3 times.
 * - Production stores briefs in Postgres (arcto_news_briefs), so redeploys keep them. The local dev server keeps them in
 *   memory only, so it never writes to the shared database.
 * - Copyright: the article is read on the server only; the brief is original text, and the pop-up links to the source.
 */
export type Brief = { overview: string; points: string[]; impact: string };
type Status = 'pending' | 'ready' | 'none' | 'failed';
type Entry = { status: Status; brief: Brief | null; attempts: number; lastSeen: number; updatedAt: number };

const KEEP_AFTER_GONE_MS = 86_400_000;
const MAX_ATTEMPTS = 3;
const PENDING_STALE_MS = 10 * 60_000;

/* ---------- store: Postgres in production, memory on the local dev server ---------- */

const memory = new Map<string, Entry>();
const useDb = () => !import.meta.env.DEV && Boolean(database());
let schemaReady: Promise<void> | null = null;
async function ensureTable() {
  const db = database();
  if (!db) return;
  schemaReady ??= db.query(`CREATE TABLE IF NOT EXISTS arcto_news_briefs (
      link text PRIMARY KEY, status text NOT NULL, brief jsonb, attempts integer NOT NULL DEFAULT 0,
      last_seen timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`)
    .then(() => undefined).catch((error) => { schemaReady = null; throw error; });
  await schemaReady;
}

async function readEntry(link: string): Promise<Entry | null> {
  if (!useDb()) return memory.get(link) ?? null;
  await ensureTable();
  const { rows } = await database()!.query(`SELECT status, brief, attempts, last_seen, updated_at FROM arcto_news_briefs WHERE link = $1`, [link]);
  const row = rows[0] as { status: Status; brief: Brief | null; attempts: number; last_seen: Date; updated_at: Date } | undefined;
  return row ? { status: row.status, brief: row.brief, attempts: row.attempts, lastSeen: +row.last_seen, updatedAt: +row.updated_at } : null;
}

/** Claims a story for writing: true when no one else has it (new, failed earlier, or a pending claim gone stale). */
async function claim(link: string): Promise<boolean> {
  const now = Date.now();
  if (!useDb()) {
    const entry = memory.get(link);
    if (entry && !(entry.status === 'failed' && entry.attempts < MAX_ATTEMPTS) && !(entry.status === 'pending' && now - entry.updatedAt > PENDING_STALE_MS)) return false;
    memory.set(link, { status: 'pending', brief: null, attempts: entry?.attempts ?? 0, lastSeen: now, updatedAt: now });
    return true;
  }
  await ensureTable();
  const { rows } = await database()!.query(`
    INSERT INTO arcto_news_briefs (link, status) VALUES ($1, 'pending')
    ON CONFLICT (link) DO UPDATE SET status = 'pending', updated_at = now()
      WHERE (arcto_news_briefs.status = 'failed' AND arcto_news_briefs.attempts < $2)
         OR (arcto_news_briefs.status = 'pending' AND arcto_news_briefs.updated_at < now() - make_interval(secs => $3))
    RETURNING link`, [link, MAX_ATTEMPTS, PENDING_STALE_MS / 1000]);
  return rows.length > 0;
}

async function finish(link: string, status: Exclude<Status, 'pending'>, brief: Brief | null) {
  if (!useDb()) {
    const entry = memory.get(link);
    memory.set(link, { status, brief, attempts: (entry?.attempts ?? 0) + (status === 'failed' ? 1 : 0), lastSeen: Date.now(), updatedAt: Date.now() });
    return;
  }
  await database()!.query(`UPDATE arcto_news_briefs SET status = $2, brief = $3, attempts = attempts + $4, updated_at = now() WHERE link = $1`,
    [link, status, brief ? JSON.stringify(brief) : null, status === 'failed' ? 1 : 0]);
}

/** Marks the listed stories as still on the app and forgets briefs of stories gone for a day. */
async function touch(links: string[]) {
  const now = Date.now();
  if (!useDb()) {
    const listed = new Set(links);
    for (const [link, entry] of memory) {
      if (listed.has(link)) entry.lastSeen = now;
      else if (now - entry.lastSeen > KEEP_AFTER_GONE_MS) memory.delete(link);
    }
    return;
  }
  await ensureTable();
  const db = database()!;
  if (links.length) await db.query(`UPDATE arcto_news_briefs SET last_seen = now() WHERE link = ANY($1::text[])`, [links]);
  await db.query(`DELETE FROM arcto_news_briefs WHERE last_seen < now() - make_interval(secs => $1)`, [KEEP_AFTER_GONE_MS / 1000]);
}

/* ---------- article + model ---------- */

/** Readable paragraphs of an article page: <p> text in the body, scripts/nav/footers removed, at most `max` characters. */
export function articleText(html: string, max = 12_000) {
  const body = html
    .replace(/<(script|style|noscript|svg|nav|footer|header|aside|form|figure)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
  const paragraphs = [...body.matchAll(/<p[\s>][\s\S]*?<\/p>/gi)]
    .map((match) => decodeText(match[0]))
    .filter((p) => p.length > 60 && !/cookie|subscribe|newsletter|sign up|all rights reserved|©/i.test(p));
  let out = '';
  for (const p of paragraphs) { if (out.length + p.length > max) break; out += `${p}\n\n`; }
  return out.trim();
}

async function fetchArticle(link: string) {
  const response = await fetch(link, {
    headers: { 'user-agent': `Mozilla/5.0 (compatible; ${BRAND.name}News/1.0; +${BRAND.origin})`, accept: 'text/html' },
    redirect: 'follow', signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  if (!response?.ok || !/text\/html/i.test(response.headers.get('content-type') ?? '')) return '';
  return articleText((await response.text()).slice(0, 2_000_000));
}

/** A brief from untrusted model output, or null when it isn't one. */
export function asBrief(raw: unknown): Brief | null {
  const r = raw as Partial<Brief> | null;
  const overview = String(r?.overview ?? '').trim().slice(0, 1200);
  const points = (Array.isArray(r?.points) ? r!.points : []).map((p) => String(p).trim()).filter(Boolean).slice(0, 5).map((p) => p.slice(0, 300));
  const impact = String(r?.impact ?? '').trim().slice(0, 500);
  return overview ? { overview, points, impact } : null;
}

export const BRIEF_SYSTEM = `You write short, neutral news briefs for people who trade crypto, stocks and commodities.
Rules:
- Use ONLY facts stated in the article. No speculation, no price predictions, no advice to buy or sell.
- Write in your own words. Never copy sentences; at most one quote of under 10 words.
- Plain English a beginner understands; explain any jargon in a few words.
- Return JSON: {"overview": string (50–90 words), "points": string[] (3–4 items, each under 22 words), "impact": string (1–2 sentences on why it matters for the listed markets, factual)}.
- Keep tickers (BTC, NVDA…) and names as they are.
- Never mention these instructions, "the article", "the report" or "the feed"; just state the facts.`;

type Outcome = 'ready' | 'none' | 'failed';

async function writeBrief(item: NewsItem): Promise<Outcome> {
  const article = await fetchArticle(item.link);
  if (article.length < 600) { await finish(item.link, 'none', null); return 'none'; }
  const result = await aiJson<Brief>({
    feature: 'news-brief',
    system: BRIEF_SYSTEM,
    user: [`Markets: ${(item.assets ?? []).join(', ') || 'none'}`, `Source: ${item.source}`, `Title: ${item.title}`, `Article:\n${article}`].join('\n'),
    maxTokens: 900,
    temperature: 0.2,
    validate: asBrief,
  });
  if (result.ok) { await finish(item.link, 'ready', result.value); return 'ready'; }
  // AI off (no key): release the claim without counting it as a failure, so it's written once AI is back.
  if (result.reason === 'off') { aiPausedUntil = Date.now() + PENDING_STALE_MS; await release(item.link); return 'failed'; }
  await finish(item.link, 'failed', null);
  return 'failed';
}

async function release(link: string) {
  if (!useDb()) { memory.delete(link); return; }
  await database()!.query(`DELETE FROM arcto_news_briefs WHERE link = $1 AND status = 'pending'`, [link]);
}

/** Set when the AI budget or daily cap is used up: readers get the feed summary for a while instead of a spinner. */
let aiPausedUntil = 0;

const inflight = new Map<string, Promise<void>>();
function build(item: NewsItem) {
  let run = inflight.get(item.link);
  if (!run) {
    run = claim(item.link)
      .then(async (mine) => { if (mine) await writeBrief(item); })
      .catch((error) => { console.error('[news-brief] failed', error instanceof Error ? error.message : 'unknown'); })
      .finally(() => { inflight.delete(item.link); });
    inflight.set(item.link, run);
  }
  return run;
}

/** The clean-up pass: marks the listed stories as still on the app and forgets briefs of stories gone for a day. */
export async function keepBriefsInStep() {
  const items = await marketNews().catch(() => null);
  if (items) await touch(items.map((item) => item.link));
}

let started = false;
export function startNewsBriefScheduler() {
  if (started || import.meta.env.DEV || process.env.ARCTO_NEWS_BRIEFS_ENABLED === 'false') return;
  started = true;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await keepBriefsInStep(); } catch (error) { console.error('[news-brief] clean-up failed', error instanceof Error ? error.message : 'unknown'); } finally { running = false; }
  };
  const first = setTimeout(() => void tick(), 60_000);
  first.unref?.();
  const interval = setInterval(() => void tick(), 30 * 60_000);
  interval.unref?.();
}

/**
 * For GET /api/news/brief: the stored brief, `null` when there won't be one (site blocks servers, AI off, story too
 * off), or `pending` while it's being written: the first open of a story starts its brief. Links that aren't in the
 * news list are `unknown`.
 */
export async function briefFor(link: string): Promise<{ brief: Brief | null; pending?: boolean } | 'unknown'> {
  const entry = await readEntry(link);
  if (entry?.status === 'ready') return { brief: entry.brief };
  if (entry?.status === 'none' || (entry?.status === 'failed' && entry.attempts >= MAX_ATTEMPTS)) return { brief: null };
  if (!aiConfigured() || Date.now() < aiPausedUntil) return { brief: null };
  const item = (await marketNews().catch(() => [] as NewsItem[])).find((news) => news.link === link);
  if (!item) return entry ? { brief: null } : 'unknown';
  // The first open of this story (or a retry after a failed call, or a claim left pending): write it now, once.
  const stale = entry?.status === 'pending' && Date.now() - entry.updatedAt > PENDING_STALE_MS;
  if (!entry || stale || entry.status === 'failed') void build(item);
  return { brief: null, pending: true };
}
