import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { ArrowUp, ExternalLink, RotateCcw, Sparkles, ThumbsDown, ThumbsUp, X } from 'lucide-react';
import { arctoOrigins, siteUrl } from '../../lib/site';
import { turnstileToken } from '../../lib/turnstile';
import { Switch } from '../ui/Switch';
import '../../styles/assistant.css';
import {
  blocks, isTicketDraft, loadSaved, NeedsCheck, newConversation, save, startersFor, streamChat, TICKET_CATEGORIES, transcriptOf,
  type Inline, type TicketDraft, type Turn,
} from './assistant-client';

/**
 * The chat (docs/ASSISTANT-PLAN.md, Phase 2). While an answer streams it shows as plain text; when it is done the server's
 * checked version replaces it, links included (links only ever go to Arcto's two sites). Nothing is stored on the
 * server; this tab keeps the conversation until it is closed.
 */
type Shown = Turn & { id: number; draft?: TicketDraft; sentRef?: string; rated?: 'up' | 'down'; error?: boolean };
let nextId = 1;
const withIds = (turns: Turn[]): Shown[] => turns.map((turn) => ({ ...turn, id: nextId++ }));

export default function AssistantPanel({ open, site, signedIn, onNavigate, onClose, handoff }: {
  open: boolean; site: 'app' | 'main'; signedIn: boolean; onNavigate?: (href: string) => void; onClose: () => void; handoff: Turn[] | null;
}) {
  const saved = useRef(loadSaved());
  const [turns, setTurns] = useState<Shown[]>(() => withIds(saved.current.turns));
  const [share, setShare] = useState(saved.current.share);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pass = useRef<string | null>(saved.current.pass);
  const abort = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const titleId = useId();
  const path = typeof window === 'undefined' ? '/' : window.location.pathname;

  useEffect(() => { if (handoff?.length) setTurns(withIds(handoff)); }, [handoff]);
  useEffect(() => { save({ turns: turns.filter((t) => !t.error).map(({ role, content }) => ({ role, content })), share, pass: pass.current }); }, [turns, share]);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [turns.length, streaming]);
  useEffect(() => { if (open) window.setTimeout(() => field.current?.focus(), 50); }, [open]);
  useEffect(() => () => abort.current?.abort(), []);

  async function ask(text: string) {
    const question = text.trim();
    if (!question || busy) return;
    const history = [...turns.filter((t) => !t.error), { role: 'user' as const, content: question, id: nextId++ }];
    setTurns(history);
    setInput('');
    setBusy(true);
    setStreaming('');
    const controller = new AbortController();
    abort.current = controller;
    let answer = '';
    let draft: TicketDraft | undefined;
    let failed: string | null = null;
    const send = (token: string | null) => streamChat({
      messages: history.map(({ role, content }) => ({ role, content })), page: `${window.location.pathname}${window.location.search}`,
      shareAccount: site === 'app' && signedIn && share, pass: pass.current, turnstileToken: token,
    }, (line) => {
      if (line.type === 'pass') pass.current = line.pass;
      else if (line.type === 'text') setStreaming((current) => `${current ?? ''}${line.delta}`);
      else if (line.type === 'event' && isTicketDraft(line.event)) draft = line.event;
      else if (line.type === 'done') answer = line.text;
      else if (line.type === 'error') failed = line.error;
    }, controller.signal);
    try {
      try { await send(null); }
      catch (error) {
        if (!(error instanceof NeedsCheck)) throw error;
        pass.current = null;
        await send(await turnstileToken('assistant'));
      }
    } catch (error) {
      if (!controller.signal.aborted) failed = error instanceof Error ? error.message : 'Arcto Assistant couldn’t answer just now.';
    }
    setStreaming(null);
    setBusy(false);
    if (controller.signal.aborted) return;
    setTurns((current) => [...current, failed && !answer
      ? { role: 'assistant', content: failed, id: nextId++, error: true }
      : { role: 'assistant', content: answer || failed || '', id: nextId++, draft }]);
  }

  function stop() { abort.current?.abort(); setBusy(false); setStreaming(null); }
  // New conversation also turns "Let Assistant see my account" off (and clears the stored flag): it is for one chat only.
  function reset() {
    stop();
    const fresh = newConversation({ turns: [], share, pass: pass.current });
    save(fresh);
    setTurns([]);
    setShare(fresh.share);
    setInput('');
  }
  function onKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void ask(input); }
    if (event.key === 'Escape') onClose();
  }
  const update = (id: number, patch: Partial<Shown>) => setTurns((current) => current.map((turn) => (turn.id === id ? { ...turn, ...patch } : turn)));

  async function rate(turn: Shown, kind: 'up' | 'down') {
    update(turn.id, { rated: kind });
    const index = turns.findIndex((t) => t.id === turn.id);
    const question = [...turns.slice(0, index)].reverse().find((t) => t.role === 'user')?.content ?? '';
    await fetch('/api/assistant/feedback', {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind, question, answer: kind === 'down' ? turn.content : undefined, page: window.location.pathname }),
    }).catch(() => undefined);
  }

  async function continueInApp() {
    const response = await fetch('/api/assistant/handoff', {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: turns.filter((t) => !t.error).map(({ role, content }) => ({ role, content })) }),
    }).catch(() => null);
    const body = response?.ok ? await response.json().catch(() => null) as { code?: string } | null : null;
    window.location.assign(siteUrl('app', body?.code ? `/account?assistant=${encodeURIComponent(body.code)}` : '/account'));
  }

  if (!open) return null;
  const empty = !turns.length && streaming === null;
  return (
    <section className="asst-panel" data-site={site} role="dialog" aria-modal="false" aria-labelledby={titleId}>
      <header className="asst-head">
        <span className="asst-mark" aria-hidden="true"><Sparkles size={16} /></span>
        <div className="asst-titles">
          <h2 id={titleId}>Arcto Assistant</h2>
          <p>Here to guide and help you out.</p>
        </div>
        {turns.length > 0 && <button type="button" className="asst-icon" aria-label="New conversation" title="New conversation" onClick={reset}><RotateCcw size={16} /></button>}
        <button type="button" className="asst-icon" aria-label="Close Arcto Assistant" onClick={onClose}><X size={18} /></button>
      </header>

      {site === 'app' && signedIn && (
        <div className="asst-share">
          <Switch size="sm" checked={share} onCheckedChange={setShare} label="Let Assistant see my account"
            description="Balances, open trades and orders. Read only, this chat only." />
        </div>
      )}

      <div className="asst-body" aria-live="polite">
        {empty && (
          <div className="asst-empty">
            <p>Ask how anything in Arcto works, where to find it, or what to do when something goes wrong.</p>
            <ul className="asst-starters">
              {startersFor(path).map((starter) => <li key={starter}><button type="button" onClick={() => void ask(starter)}>{starter}</button></li>)}
            </ul>
          </div>
        )}
        {turns.map((turn) => (
          <article key={turn.id} className={`asst-msg is-${turn.role}${turn.error ? ' is-error' : ''}`}>
            {turn.role === 'user' ? <p>{turn.content}</p> : <Markdown text={turn.content} site={site} onNavigate={onNavigate} />}
            {turn.draft && !turn.sentRef && <DraftCard draft={turn.draft} transcript={transcriptOf(turns.filter((t) => !t.error && t.id <= turn.id))} onSent={(ref) => update(turn.id, { sentRef: ref })} />}
            {turn.sentRef && (
              <p className="asst-sent">Ticket <strong>{turn.sentRef}</strong> sent. <a href={siteUrl('app', '/account#acct-support')} onClick={(event) => linkClick(event, `${arctoOrigins(window.location).app}/account#acct-support`, site, onNavigate)}>See it in Account › Support</a></p>
            )}
            {turn.role === 'assistant' && !turn.error && (
              <div className="asst-rate">
                <button type="button" aria-label="Helpful" aria-pressed={turn.rated === 'up'} disabled={Boolean(turn.rated)} onClick={() => void rate(turn, 'up')}><ThumbsUp size={14} /></button>
                <button type="button" aria-label="Not helpful" aria-pressed={turn.rated === 'down'} disabled={Boolean(turn.rated)} onClick={() => void rate(turn, 'down')}><ThumbsDown size={14} /></button>
                {turn.rated && <span>Thanks</span>}
              </div>
            )}
          </article>
        ))}
        {streaming !== null && (
          <article className="asst-msg is-assistant is-streaming">
            {streaming ? <p className="asst-plain">{streaming}</p> : <p className="asst-typing" aria-label="Writing"><span /><span /><span /></p>}
          </article>
        )}
        <div ref={end} />
      </div>

      <footer className="asst-foot">
        {site === 'main' && turns.length > 0 && (
          <button type="button" className="asst-handoff" onClick={() => void continueInApp()}><ExternalLink size={14} /> Continue in the app (sign in for tickets and your account)</button>
        )}
        <form className="asst-form" onSubmit={(event) => { event.preventDefault(); void ask(input); }} onClick={() => field.current?.focus()}>
          <textarea ref={field} rows={1} value={input} maxLength={2000} placeholder="Ask about Arcto…" aria-label="Your question"
            onChange={(event) => setInput(event.target.value)} onKeyDown={onKey} />
          {busy
            ? <button type="button" className="asst-send" aria-label="Stop" onClick={stop}><X size={16} /></button>
            : <button type="submit" className="asst-send" aria-label="Send" disabled={!input.trim()}><ArrowUp size={16} /></button>}
        </form>
        <p className="asst-note">Never share codes or keys. Not financial advice.</p>
      </footer>
    </section>
  );
}

/* ---------- Links and markdown ---------- */

/** Our two sites only; an app link moves inside the app when we are in it. */
function linkClick(event: MouseEvent<HTMLAnchorElement>, href: string, site: 'app' | 'main', onNavigate?: (href: string) => void) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const origins = arctoOrigins(window.location);
  const url = new URL(href);
  if (site === 'app' && onNavigate && url.origin === new URL(origins.app).origin) {
    event.preventDefault();
    onNavigate(`${url.pathname}${url.search}${url.hash}`);
  }
}
const ownLink = (href: string) => {
  try {
    const url = new URL(href);
    const origins = arctoOrigins(window.location);
    return (url.protocol === 'https:' || url.protocol === 'http:') && [origins.app, origins.main].some((origin) => new URL(origin).origin === url.origin);
  } catch { return false; }
};

function InlineText({ parts, site, onNavigate }: { parts: Inline[]; site: 'app' | 'main'; onNavigate?: (href: string) => void }) {
  return <>{parts.map((part, index) => {
    if (part.kind === 'bold') return <strong key={index}>{part.text}</strong>;
    if (part.kind === 'code') return <code key={index}>{part.text}</code>;
    if (part.kind === 'link') {
      if (!ownLink(part.href)) return <span key={index}>{part.text}</span>;
      return <a key={index} href={part.href} onClick={(event) => linkClick(event, part.href, site, onNavigate)}>{part.text}</a>;
    }
    return <span key={index}>{part.text}</span>;
  })}</>;
}

function Markdown({ text, site, onNavigate }: { text: string; site: 'app' | 'main'; onNavigate?: (href: string) => void }): ReactNode {
  return <div className="asst-md">{blocks(text).map((block, index) => {
    if (block.kind === 'p') return <p key={index}>{block.lines.map((line, i) => <span key={i}>{i > 0 && <br />}<InlineText parts={line} site={site} onNavigate={onNavigate} /></span>)}</p>;
    const List = block.kind === 'ul' ? 'ul' : 'ol';
    return <List key={index}>{block.items.map((item, i) => <li key={i}><InlineText parts={item} site={site} onNavigate={onNavigate} /></li>)}</List>;
  })}</div>;
}

/* ---------- Ticket draft ---------- */

function DraftCard({ draft, transcript, onSent }: { draft: TicketDraft; transcript: string; onSent: (ref: string) => void }) {
  const [category, setCategory] = useState(draft.category);
  const [subject, setSubject] = useState(draft.subject);
  const [message, setMessage] = useState(draft.message);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function send() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch('/api/perps-account/support', {
        method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'create', category, subject, message, page: window.location.pathname, source: 'assistant', transcript }),
      });
      const body = await response.json().catch(() => ({})) as { ticket?: { ref?: string }; error?: string };
      if (!response.ok || !body.ticket?.ref) throw new Error(body.error ?? 'Couldn’t send it. Try again.');
      onSent(body.ticket.ref);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Couldn’t send it. Try again.');
      setBusy(false);
    }
  }
  return (
    <div className="asst-draft">
      <p className="asst-draft-head">Ticket draft · check it, then send</p>
      <label><span>About</span>
        <select value={category} onChange={(event) => setCategory(event.target.value)} disabled={busy}>
          {TICKET_CATEGORIES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>
      <label><span>Title</span><input value={subject} maxLength={120} onChange={(event) => setSubject(event.target.value)} disabled={busy} /></label>
      <label><span>What happened</span><textarea rows={4} value={message} maxLength={5000} onChange={(event) => setMessage(event.target.value)} disabled={busy} /></label>
      <p className="asst-draft-note">This chat is added to the ticket so we have the context.</p>
      {error && <p className="asst-error" role="alert">{error}</p>}
      <button type="button" className="asst-primary" disabled={busy || subject.trim().length < 4 || message.trim().length < 10} onClick={() => void send()}>{busy ? 'Sending…' : 'Send ticket'}</button>
    </div>
  );
}
