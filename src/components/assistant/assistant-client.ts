/**
 * Arcto Assistant in the browser (docs/ASSISTANT-PLAN.md, Phase 2): the stream reader, the conversation kept for this
 * tab, page-aware starter questions and the ticket categories. Rules live on the server (server/assistant.ts).
 */
export type Turn = { role: 'user' | 'assistant'; content: string };
export type TicketDraft = { type: 'ticket_draft'; category: string; subject: string; message: string };
export type StreamLine =
  | { type: 'pass'; pass: string }
  | { type: 'text'; delta: string }
  | { type: 'event'; event: Record<string, unknown> }
  | { type: 'done'; text: string }
  | { type: 'error'; error: string };

export class NeedsCheck extends Error { constructor(message: string) { super(message); this.name = 'NeedsCheck'; } }

/** Sends the conversation, calls `onLine` for every line of the answer. Throws with the server's one line on refusal. */
export async function streamChat(body: { messages: Turn[]; page: string; shareAccount: boolean; timeZone?: string; pass?: string | null; turnstileToken?: string | null },
  onLine: (line: StreamLine) => void, signal?: AbortSignal): Promise<void> {
  const response = await fetch('/api/assistant/chat', {
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
  });
  if (!response.ok || !response.body) {
    const answer = await response.json().catch(() => ({})) as { error?: string; needsCheck?: boolean };
    if (answer.needsCheck) throw new NeedsCheck(answer.error ?? 'Bot check needed.');
    throw new Error(answer.error ?? 'Arcto Assistant couldn’t answer just now.');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index: number;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const raw = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!raw) continue;
      try { onLine(JSON.parse(raw) as StreamLine); } catch { /* skip a broken line */ }
    }
  }
}

export const isTicketDraft = (event: Record<string, unknown>): event is TicketDraft =>
  event.type === 'ticket_draft' && typeof event.subject === 'string' && typeof event.message === 'string' && typeof event.category === 'string';

/* ---------- This tab's conversation ---------- */

const KEY = 'arcto:assistant';
export type Saved = { turns: Turn[]; share: boolean; pass: string | null };
export function loadSaved(): Saved {
  try {
    const raw = JSON.parse(sessionStorage.getItem(KEY) || 'null') as Partial<Saved> | null;
    const turns = Array.isArray(raw?.turns) ? raw!.turns.filter((t): t is Turn => (t?.role === 'user' || t?.role === 'assistant') && typeof t.content === 'string').slice(-30) : [];
    return { turns, share: raw?.share === true, pass: typeof raw?.pass === 'string' ? raw.pass : null };
  } catch { return { turns: [], share: false, pass: null }; }
}
export function save(saved: Saved) { try { sessionStorage.setItem(KEY, JSON.stringify({ ...saved, turns: saved.turns.slice(-30) })); } catch { /* private mode */ } }
/** New conversation: no turns and account sharing back off ("this chat only"); the bot-check pass stays for the tab. */
export function newConversation(saved: Saved): Saved { return { turns: [], share: false, pass: saved.pass }; }

/* ---------- Starter questions by page ---------- */

const STARTERS: Array<[RegExp, string[]]> = [
  [/^\/trade/, ['How do I set a target profit and stop loss?', 'What is “Over time” on Trade?', 'What does A vs B do?']],
  [/^\/positions/, ['How do I close half of a trade?', 'What does the room-left bar mean?', 'How do I add margin?']],
  [/^\/baskets/, ['How does a basket trade work?', 'How do I build my own basket?', 'What happens if one coin in a basket drops?']],
  [/^\/automate/, ['How does Autopilot work?', 'What is Auto trading and is it safe?', 'What does Lifeline do?']],
  [/^\/earn/, ['How does Harvest earn funding?', 'What are the risks of Mirror vaults?', 'How do I leave a vault?']],
  [/^\/social/, ['How do Gifts work?', 'How do I start a Crew?', 'How are Duels scored?']],
  [/^\/history/, ['How do I download my tax statement?', 'Why does a trade show on a different day?', 'What is in Insights?']],
  [/^\/account/, ['How do I withdraw?', 'How do I back up my wallet?', 'How do I turn on two-factor?']],
  [/^\/docs/, ['Where do I start?', 'What are the fees?', 'How do I deposit?']],
];
const DEFAULT_STARTERS = ['How do I start trading?', 'What are the fees?', 'How do I withdraw my money?'];
export const startersFor = (path: string) => STARTERS.find(([pattern]) => pattern.test(path))?.[1] ?? DEFAULT_STARTERS;

/** The ticket categories (the same ids and words as server/support.ts TICKET_CATEGORIES; a test keeps them equal). */
export const TICKET_CATEGORIES = [
  { id: 'deposit', label: 'Deposit' }, { id: 'withdrawal', label: 'Withdrawal' }, { id: 'trade', label: 'Trade or order' },
  { id: 'signin', label: 'Sign-in & two-factor' }, { id: 'gifts', label: 'Gifts' }, { id: 'automate', label: 'Automate' },
  { id: 'bug', label: 'Something is broken' }, { id: 'deletion', label: 'Account deletion' }, { id: 'other', label: 'Something else' },
] as const;

/** The conversation as text, for a ticket opened from the chat. */
export const transcriptOf = (turns: Turn[]) => turns.map((turn) => `${turn.role === 'user' ? 'You' : 'Arcto Assistant'}: ${turn.content}`).join('\n\n');

/* ---------- Safe markdown ---------- */

export type Inline = { kind: 'text'; text: string } | { kind: 'bold'; text: string } | { kind: 'code'; text: string } | { kind: 'link'; text: string; href: string };
export type Block = { kind: 'p'; lines: Inline[][] } | { kind: 'ul' | 'ol'; items: Inline[][] };

/** **bold**, `code` and [text](https://…) only; everything else is text (never HTML). */
export function inlines(text: string): Inline[] {
  const out: Inline[] = [];
  const pattern = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;
  let last = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match.index > last) out.push({ kind: 'text', text: text.slice(last, match.index) });
    if (match[1]) out.push({ kind: 'bold', text: match[1] });
    else if (match[2]) out.push({ kind: 'code', text: match[2] });
    else out.push({ kind: 'link', text: match[3], href: match[4] });
    last = match.index + match[0].length;
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
  return out;
}

export function blocks(text: string): Block[] {
  const out: Block[] = [];
  for (const chunk of text.replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
    const lines = chunk.split('\n').map((line) => line.trimEnd()).filter((line) => line.trim());
    if (!lines.length) continue;
    if (lines.every((line) => /^\s*[-*•]\s+/.test(line))) out.push({ kind: 'ul', items: lines.map((line) => inlines(line.replace(/^\s*[-*•]\s+/, ''))) });
    else if (lines.every((line) => /^\s*\d+[.)]\s+/.test(line))) out.push({ kind: 'ol', items: lines.map((line) => inlines(line.replace(/^\s*\d+[.)]\s+/, ''))) });
    else out.push({ kind: 'p', lines: lines.map((line) => inlines(line.replace(/^#{1,6}\s+/, ''))) });
  }
  return out;
}
