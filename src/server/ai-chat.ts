import { BRAND } from '../lib/brand';
import { recordUsage, type AiUsage } from './ai';

/**
 * Multi-turn chat with streaming and tool calls, for Arcto Assistant (docs/ASSISTANT-PLAN.md, Phase 2). ai.ts stays the
 * one-shot helper (news briefs); this file adds what a conversation needs, through the same OpenRouter account and the
 * same usage ledger (recordUsage: counts and cost, never content). The owner fixed the model and set no monthly cap for
 * the assistant: abuse limits live in the route.
 */
export const ASSISTANT_MODEL = 'openai/gpt-6-luna';

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';
export type ToolCall = { id: string; name: string; arguments: string };
export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; content: string };

export type ToolSpec = { name: string; description: string; parameters: Record<string, unknown> };
export type ChatRequest = { messages: ChatMessage[]; tools: ToolSpec[]; maxTokens: number; temperature: number; title: string; model: string; signal?: AbortSignal };
/** What a transport yields while the model answers. */
export type ChatChunk = { type: 'text'; delta: string } | { type: 'tool'; call: ToolCall } | { type: 'usage'; usage: AiUsage };
export type ChatTransport = (req: ChatRequest) => AsyncIterable<ChatChunk>;

const env = (name: string) => (process.env[name] || ((import.meta.env ?? {}) as Record<string, string | undefined>)[name] || '').trim();

/** OpenRouter's wire format for our messages. */
function wireMessages(messages: ChatMessage[]) {
  return messages.map((message) => {
    if (message.role === 'tool') return { role: 'tool', tool_call_id: message.toolCallId, content: message.content };
    if (message.role === 'assistant' && message.toolCalls?.length) {
      return {
        role: 'assistant', content: message.content || null,
        tool_calls: message.toolCalls.map((call) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments } })),
      };
    }
    return { role: message.role, content: message.content };
  });
}

/** Server-sent events from a fetch body: one `data:` payload at a time. */
async function* sseData(body: ReadableStream<Uint8Array>): AsyncIterable<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index: number;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (line.startsWith('data:')) yield line.slice(5).trim();
      }
    }
  } finally {
    reader.releaseLock();
  }
}

const openRouterChat: ChatTransport = async function* (req) {
  const key = env('OPENROUTER_API_KEY');
  if (!key) throw new Error('OpenRouter is not configured.');
  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', 'HTTP-Referer': BRAND.origin, 'X-Title': req.title },
    body: JSON.stringify({
      model: req.model, stream: true, temperature: req.temperature, max_tokens: req.maxTokens, usage: { include: true },
      messages: wireMessages(req.messages),
      ...(req.tools.length ? { tools: req.tools.map((tool) => ({ type: 'function', function: tool })), tool_choice: 'auto' } : {}),
    }),
    signal: req.signal ?? AbortSignal.timeout(45_000),
  });
  if (!response.ok || !response.body) {
    const detail = (await response.text().catch(() => '')).slice(0, 200);
    console.warn(`[ai-chat] OpenRouter ${response.status}: ${detail}`);
    throw new Error('The model didn’t answer.');
  }
  // Tool calls arrive in pieces (by index): put them together, hand them over at the end.
  const calls = new Map<number, ToolCall>();
  for await (const data of sseData(response.body)) {
    if (data === '[DONE]') break;
    let chunk: {
      choices?: Array<{ delta?: { content?: unknown; tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
    };
    try { chunk = JSON.parse(data); } catch { continue; }
    const delta = chunk.choices?.[0]?.delta;
    if (typeof delta?.content === 'string' && delta.content) yield { type: 'text', delta: delta.content };
    for (const part of delta?.tool_calls ?? []) {
      const index = part.index ?? 0;
      const call = calls.get(index) ?? { id: '', name: '', arguments: '' };
      if (part.id) call.id = part.id;
      if (part.function?.name) call.name += part.function.name;
      if (part.function?.arguments) call.arguments += part.function.arguments;
      calls.set(index, call);
    }
    if (chunk.usage) {
      const u = chunk.usage;
      yield { type: 'usage', usage: { promptTokens: Number(u.prompt_tokens) || 0, completionTokens: Number(u.completion_tokens) || 0, ...(typeof u.cost === 'number' ? { costUsd: u.cost } : {}) } };
    }
  }
  for (const call of calls.values()) if (call.name) yield { type: 'tool', call: { ...call, id: call.id || `call_${call.name}` } };
};

let transport: ChatTransport = openRouterChat;
/** Tests: a fake model. null restores OpenRouter. */
export const setChatTransport = (next: ChatTransport | null) => { transport = next ?? openRouterChat; };
export const chatConfigured = () => transport !== openRouterChat || Boolean(env('OPENROUTER_API_KEY'));

/** A tool the model may call. `run` answers the model; `event` (optional) is something to show in the chat (a card). */
export type ChatTool = ToolSpec & { run: (args: Record<string, unknown>) => Promise<{ result: string; event?: Record<string, unknown> }> };
/** What the conversation yields to the route. */
export type ChatEvent = { type: 'text'; delta: string } | { type: 'event'; event: Record<string, unknown> } | { type: 'done'; text: string; usage: AiUsage };

/**
 * One assistant turn: streams the answer; when the model calls tools, runs them and lets it continue (at most
 * `maxRounds` model calls). Usage of every call goes to the ledger under `feature`. Throws when the model fails before
 * any text arrived; a failure later ends the turn with what was said.
 */
export async function* runChat(options: {
  feature: string; messages: ChatMessage[]; tools: ChatTool[]; maxTokens?: number; temperature?: number; maxRounds?: number; signal?: AbortSignal; now?: number;
}): AsyncIterable<ChatEvent> {
  const messages = [...options.messages];
  const byName = new Map(options.tools.map((tool) => [tool.name, tool]));
  const specs = options.tools.map(({ name, description, parameters }) => ({ name, description, parameters }));
  const total: AiUsage = { promptTokens: 0, completionTokens: 0, costUsd: 0 };
  let text = '';
  const rounds = options.maxRounds ?? 3;
  for (let round = 0; round < rounds; round++) {
    const calls: ToolCall[] = [];
    let said = '';
    const lastRound = round === rounds - 1;
    try {
      for await (const chunk of transport({
        messages, tools: lastRound ? [] : specs, maxTokens: options.maxTokens ?? 700, temperature: options.temperature ?? 0.2,
        title: `${BRAND.name} ${options.feature}`, model: ASSISTANT_MODEL, signal: options.signal,
      })) {
        if (chunk.type === 'text') { said += chunk.delta; text += chunk.delta; yield chunk; }
        else if (chunk.type === 'tool') calls.push(chunk.call);
        else {
          total.promptTokens += chunk.usage.promptTokens;
          total.completionTokens += chunk.usage.completionTokens;
          total.costUsd = (total.costUsd ?? 0) + (chunk.usage.costUsd ?? 0);
          await recordUsage(options.feature, chunk.usage, options.now).catch(() => undefined);
        }
      }
    } catch (error) {
      if (!text) throw error;
      break;
    }
    if (!calls.length) break;
    messages.push({ role: 'assistant', content: said, toolCalls: calls });
    for (const call of calls) {
      const tool = byName.get(call.name);
      let args: Record<string, unknown> = {};
      try { const parsed: unknown = JSON.parse(call.arguments || '{}'); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed as Record<string, unknown>; } catch { /* empty args */ }
      const outcome: { result: string; event?: Record<string, unknown> } = tool
        ? await tool.run(args).catch(() => ({ result: 'That tool failed. Answer without it.' }))
        : { result: 'Unknown tool.' };
      if (outcome.event) yield { type: 'event', event: outcome.event };
      messages.push({ role: 'tool', toolCallId: call.id, content: outcome.result.slice(0, 4_000) });
    }
  }
  yield { type: 'done', text, usage: total };
}
