/**
 * The AI layer: one pinned model through OpenRouter (plain fetch, no SDK). Ported from Arcto's gateway
 * (arcto-core/server/ai.ts), with Redis in place of Postgres.
 *
 *  - Model: OPENROUTER_MODEL, default openai/gpt-6-luna (pinned). Key: OPENROUTER_API_KEY.
 *  - No caps or limits on AI use anywhere (owner, 7 Dec 2026): no monthly budget, no daily caps. Each call's usage is
 *    recorded in Redis for Admin (OpenRouter's reported cost when given, else the list price AI_PRICE_IN_PER_M /
 *    AI_PRICE_OUT_PER_M, default $0.10 / $0.50 per 1M tokens).
 *  - No key, timeout or bad output: the caller gets { ok: false, reason } and shows its plain non-AI fallback. Nothing
 *    here throws.
 *  - Stored: counters only (spend, calls and tokens per month and feature). No prompts or answers.
 *
 * Ground rules for every feature: the AI only words or parses things. It never places, signs or suggests a trade,
 * never predicts, never answers "should I buy".
 */
import { redis } from './redis';
import { BRAND } from '../lib/brand';

const env = (name: string) => (process.env[name] || ((import.meta.env ?? {}) as Record<string, string | undefined>)[name] || '').trim();
const envNumber = (name: string, fallback: number) => {
  const raw = env(name);
  const value = raw ? Number(raw) : NaN;
  return Number.isFinite(value) ? value : fallback;
};


export const DEFAULT_AI_MODEL = 'openai/gpt-6-luna';
export const aiModel = () => env('OPENROUTER_MODEL') || DEFAULT_AI_MODEL;

export type AiUsage = { promptTokens: number; completionTokens: number; costUsd?: number };
export type AiRequest = { system: string; user: string; maxTokens: number; json: boolean; temperature: number; title: string };
export type AiTransport = (req: AiRequest) => Promise<{ content: string; usage: AiUsage } | null>;
/** 'off': no OpenRouter key; 'failed': the model didn't answer usefully. No caps or budgets (owner, 7 Dec 2026). */
export type AiFailure = 'off' | 'failed';
export type AiResult = { ok: true; text: string } | { ok: false; reason: AiFailure };

const openRouter: AiTransport = async (req) => {
  const key = env('OPENROUTER_API_KEY');
  if (!key) return null;
  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', 'HTTP-Referer': BRAND.origin, 'X-Title': req.title },
    body: JSON.stringify({
      model: aiModel(),
      temperature: req.temperature,
      max_tokens: req.maxTokens,
      ...(req.json ? { response_format: { type: 'json_object' } } : {}),
      usage: { include: true },
      messages: [{ role: 'system', content: req.system }, { role: 'user', content: req.user }],
    }),
    signal: AbortSignal.timeout(12_000),
  }).catch(() => null);
  if (!response?.ok) {
    // One line per failure (status and OpenRouter's short reason; never the key or the prompt).
    const detail = response ? (await response.text().catch(() => '')).slice(0, 200) : 'network error';
    console.warn(`[ai] OpenRouter ${response?.status ?? '-'}: ${detail}`);
    return null;
  }
  const body = await response.json().catch(() => null) as {
    choices?: Array<{ message?: { content?: unknown } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
  } | null;
  const content = body?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') return null;
  const u = body?.usage ?? {};
  return {
    content,
    usage: { promptTokens: Number(u.prompt_tokens) || 0, completionTokens: Number(u.completion_tokens) || 0, ...(typeof u.cost === 'number' ? { costUsd: u.cost } : {}) },
  };
};

let transport: AiTransport = openRouter;
/** Tests: a fake model. null restores OpenRouter. */
export const setAiTransport = (next: AiTransport | null) => { transport = next ?? openRouter; };
export const aiConfigured = () => transport !== openRouter || Boolean(env('OPENROUTER_API_KEY'));

/* ---------- Budget math (pure, tested) ---------- */

export const monthOf = (now: number) => new Date(now).toISOString().slice(0, 7);
export type AiPrices = { inPerM: number; outPerM: number };
export const aiPrices = (): AiPrices => ({ inPerM: Math.max(0, envNumber('AI_PRICE_IN_PER_M', 0.1)), outPerM: Math.max(0, envNumber('AI_PRICE_OUT_PER_M', 0.5)) });

/** A call's cost in USD: OpenRouter's reported cost when it gives a sane one, else tokens × list price. */
export function costOf(usage: AiUsage, prices: AiPrices = aiPrices()) {
  if (typeof usage.costUsd === 'number' && Number.isFinite(usage.costUsd) && usage.costUsd >= 0) return usage.costUsd;
  return (Math.max(0, usage.promptTokens || 0) * prices.inPerM + Math.max(0, usage.completionTokens || 0) * prices.outPerM) / 1e6;
}
/** Spend is counted in whole micro-dollars (rounded up), so Redis INCRBY stays exact. */
export const toMicroUsd = (usd: number) => (Number.isFinite(usd) && usd > 0 ? Math.ceil(usd * 1e6) : 0);
export const fromMicroUsd = (micros: number) => Math.max(0, micros) / 1e6;

/* ---------- Counters (Redis, this instance's memory as the fallback) ---------- */

const memory = new Map<string, { value: number; expiresAt: number }>();
const COUNTER_TTL_SECONDS = 40 * 86_400;

function live() {
  const client = redis();
  return client && client.status === 'ready' ? client : null;
}

async function incrementBy(key: string, by: number) {
  const client = live();
  if (client) {
    try {
      const full = `arcto:${key}`;
      const value = await client.incrby(full, Math.round(by));
      if (value === Math.round(by)) await client.expire(full, COUNTER_TTL_SECONDS);
      return value;
    } catch { /* memory below */ }
  }
  const hit = memory.get(key);
  const current = hit && hit.expiresAt > Date.now() ? hit.value : 0;
  memory.set(key, { value: current + Math.round(by), expiresAt: Date.now() + COUNTER_TTL_SECONDS * 1000 });
  return current + Math.round(by);
}

async function readCounter(key: string) {
  const client = live();
  if (client) {
    try { return Number(await client.get(`arcto:${key}`)) || 0; } catch { /* memory below */ }
  }
  const hit = memory.get(key);
  return hit && hit.expiresAt > Date.now() ? hit.value : 0;
}

/** Tests: forget in-memory counters. */
export const resetAiCountersForTests = () => memory.clear();

export async function spentThisMonthUsd(now = Date.now()) {
  return fromMicroUsd(await readCounter(`ai:spend:${monthOf(now)}`));
}

/** Adds one call's usage to the month's ledger and the feature's counters (counts only, no content; never a limit). */
export async function recordUsage(feature: string, usage: AiUsage, now = Date.now()) {
  const month = monthOf(now);
  await Promise.all([
    incrementBy(`ai:spend:${month}`, toMicroUsd(costOf(usage))),
    incrementBy(`ai:calls:${month}:${feature}`, 1),
    incrementBy(`ai:tokens-in:${month}:${feature}`, Math.max(0, usage.promptTokens || 0)),
    incrementBy(`ai:tokens-out:${month}:${feature}`, Math.max(0, usage.completionTokens || 0)),
  ]).catch(() => undefined);
}

/* ---------- Calls ---------- */

export type AiCall = {
  /** Short feature name for the usage counters (e.g. 'news-brief'). */
  feature: string;
  system: string;
  user: string;
  maxTokens?: number;
  json?: boolean;
  temperature?: number;
  now?: number;
};

/** One model call; its usage is recorded, never capped (owner, 7 Dec 2026). Never throws. */
export async function aiComplete(call: AiCall): Promise<AiResult> {
  try {
    const now = call.now ?? Date.now();
    const maxTokens = call.maxTokens ?? 300;
    if (!aiConfigured()) return { ok: false, reason: 'off' };
    const result = await transport({
      system: call.system, user: call.user, maxTokens, json: Boolean(call.json), temperature: call.temperature ?? 0.2, title: `${BRAND.name} ${call.feature}`,
    }).catch(() => null);
    if (!result) return { ok: false, reason: 'failed' };
    await recordUsage(call.feature, result.usage, now);
    const text = result.content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    return text ? { ok: true, text } : { ok: false, reason: 'failed' };
  } catch {
    return { ok: false, reason: 'failed' };
  }
}

/**
 * A JSON answer checked by `validate` (returns the typed value, or null when the shape is wrong). Malformed JSON or
 * a failed check is `failed`; the call's usage is still recorded.
 */
export async function aiJson<T>(call: Omit<AiCall, 'json'> & { validate: (raw: unknown) => T | null }): Promise<{ ok: true; value: T } | { ok: false; reason: AiFailure }> {
  const { validate, ...rest } = call;
  const result = await aiComplete({ ...rest, json: true, temperature: rest.temperature ?? 0 });
  if (!result.ok) return result;
  let raw: unknown;
  try { raw = JSON.parse(result.text); } catch { return { ok: false, reason: 'failed' }; }
  let value: T | null = null;
  try { value = validate(raw); } catch { value = null; }
  return value === null ? { ok: false, reason: 'failed' } : { ok: true, value };
}

/* ---------- Prompts ---------- */

/** Plain text only: no markdown marks, no links, one paragraph. */
export function plainText(text: string, maxChars = 600) {
  return text
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[*_`#>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxChars)
    .trim();
}

/** At most `count` sentences of `text`, and at most `maxChars` (cut at a word). */
export function firstSentences(text: string, count = 3, maxChars = 320) {
  const sentences = text.replace(/\s+/g, ' ').trim().match(/[^.!?]+[.!?]+(?:\s|$)|[^.!?]+$/g) ?? [];
  let out = '';
  for (const sentence of sentences.slice(0, count)) {
    const next = `${out}${sentence}`.trim();
    if (next.length > maxChars) break;
    out = `${next} `;
  }
  out = out.trim();
  if (!out && text.trim()) {
    const cut = text.trim().slice(0, maxChars);
    out = `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 1)).trim()}…`;
  }
  return out;
}

/** One feature's counters for a month (Admin › Assistant): model calls and tokens in and out. */
export async function featureUsage(feature: string, now = Date.now()) {
  const month = monthOf(now);
  const [calls, tokensIn, tokensOut] = await Promise.all([
    readCounter(`ai:calls:${month}:${feature}`), readCounter(`ai:tokens-in:${month}:${feature}`), readCounter(`ai:tokens-out:${month}:${feature}`),
  ]);
  return { month, calls, tokensIn, tokensOut };
}
