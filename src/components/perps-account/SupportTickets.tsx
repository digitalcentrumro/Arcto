import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Lifebuoy as PLifebuoy } from '@phosphor-icons/react';
import { Plus } from 'lucide-react';
import { toast } from '../ToastProvider';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Empty } from '../ui/Empty';
import { Pagination, usePaged } from '../ui/Pagination';
import { Sheet } from '../ui/Sheet';
import { Skeleton } from '../ui/Skeleton';
import { cx } from '../ui/cx';
import { GlassIcon } from '../ui/GlassIcon';
import { siteUrl } from '../../lib/site';
import { shortAddress, timeAgo } from './account-ui';
import {
  AUTHOR_NAMES, closeTicket, createTicket, loadThread, loadTickets, replyTicket, stamp, statusTone,
  type Category, type TicketList, type TicketThread, type TicketView,
} from './support-client';
import '../../styles/support.css';

/**
 * Account › Support (docs/ASSISTANT-PLAN.md, Phase 1): the account's tickets as one full-width table (newest activity
 * first, 10 a page), a window to open a new one and a window per ticket with its thread, reply and close.
 */
const SUBJECT_MAX = 120;
const BODY_MAX = 5_000;

type ListState = { state: 'loading' } | { state: 'error'; error: string } | { state: 'ready'; data: TicketList };

export default function SupportTickets({ signInLabel, onUnread }: { signInLabel: string | null; onUnread?: (count: number) => void }) {
  const [list, setList] = useState<ListState>({ state: 'loading' });
  const [creating, setCreating] = useState(false);
  const [openRef, setOpenRef] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const data = await loadTickets();
      setList({ state: 'ready', data });
      onUnread?.(data.unread);
    } catch (error) {
      setList((current) => (current.state === 'ready' ? current : { state: 'error', error: error instanceof Error ? error.message : 'Couldn’t load your tickets.' }));
    }
  }, [onUnread]);
  useEffect(() => { void refresh(); }, [refresh]);

  const tickets = list.state === 'ready' ? list.data.tickets : [];
  const paged = usePaged(tickets);
  const openCount = tickets.filter((ticket) => !ticket.closed).length;
  const atLimit = list.state === 'ready' && openCount >= list.data.limits.open;

  const newButton = (
    <Button variant="primary" size="sm" icon={Plus} disabled={list.state !== 'ready' || atLimit} onClick={() => setCreating(true)}
      title={atLimit ? 'Close or reply on an open ticket first' : undefined}>New ticket</Button>
  );

  return (
    <Card id="acct-support" className="acct-card sp-card" padding="none"
      title={<span className="acct-card-title"><GlassIcon icon={PLifebuoy} size="sm" hue="account" />Support</span>}
      actions={tickets.length ? newButton : undefined}>
      {list.state === 'loading' && <div className="sp-loading"><Skeleton height={46} /><Skeleton height={60} /><Skeleton height={60} /></div>}
      {list.state === 'error' && (
        <div className="sp-empty"><Empty glass={PLifebuoy} hue="account" size="sm" title={list.error}
          action={<Button size="sm" onClick={() => { setList({ state: 'loading' }); void refresh(); }}>Try again</Button>} /></div>
      )}
      {list.state === 'ready' && !tickets.length && (
        <div className="sp-empty">
          <Empty glass={PLifebuoy} hue="account" size="sm" title="No tickets yet" action={newButton} />
          <p className="sp-hint">Most answers are in the <a href={siteUrl('main', '/docs')}>Docs</a>. If something is wrong with your account, a deposit or a trade, open a ticket and we’ll answer here.</p>
        </div>
      )}
      {list.state === 'ready' && tickets.length > 0 && (
        <>
          <div className="sp-table-wrap">
            <table className="sp-table">
              <thead>
                <tr>
                  <th scope="col">Ticket</th>
                  <th scope="col">About</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="is-end">Updated</th>
                </tr>
              </thead>
              <tbody>
                {paged.items.map((ticket) => (
                  <tr key={ticket.ref} className={cx('sp-tr', ticket.unread && 'is-unread')} onClick={() => setOpenRef(ticket.ref)}>
                    <td>
                      <button type="button" className="sp-open" onClick={(event) => { event.stopPropagation(); setOpenRef(ticket.ref); }}>
                        {ticket.unread && <span className="sp-dot" aria-label="New reply" />}
                        <span className="sp-ref num">{ticket.ref}</span>
                        <span className="sp-subject">{ticket.subject}</span>
                      </button>
                    </td>
                    <td className="sp-dim">{ticket.categoryLabel}{ticket.source === 'assistant' && <span className="sp-via"> · via Assistant</span>}</td>
                    <td><StatusChip ticket={ticket} /></td>
                    <td className="is-end sp-dim num" title={stamp(ticket.updatedAt)}>{timeAgo(ticket.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination {...paged.control} label="Ticket pages" className="sp-pages" />
          {atLimit && <p className="sp-hint sp-limit">You have {list.data.limits.open} open tickets. Reply on one, or close one, to open another.</p>}
        </>
      )}

      {creating && list.state === 'ready' && (
        <NewTicket categories={list.data.categories} signInLabel={signInLabel} onClose={() => setCreating(false)}
          onCreated={(ticket) => { setCreating(false); toast(`Ticket ${ticket.ref} sent. We’ll answer here.`, 'success'); void refresh(); setOpenRef(ticket.ref); }} />
      )}
      {openRef && <ThreadSheet reference={openRef} onClose={() => { setOpenRef(null); void refresh(); }} />}
    </Card>
  );
}

function StatusChip({ ticket }: { ticket: Pick<TicketView, 'status' | 'statusLabel'> }) {
  return <span className={cx('sp-status', `is-${statusTone(ticket.status)}`)}>{ticket.statusLabel}</span>;
}

/* ---------- New ticket ---------- */

function NewTicket({ categories, signInLabel, onClose, onCreated }: {
  categories: Category[]; signInLabel: string | null; onClose: () => void; onCreated: (ticket: TicketView) => void;
}) {
  const id = useId();
  const [category, setCategory] = useState('');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const email = signInLabel && signInLabel.includes('@') ? signInLabel : null;

  async function submit() {
    if (busy) return;
    if (!category) { setError('Pick what it’s about.'); return; }
    setBusy(true);
    setError(null);
    try {
      onCreated(await createTicket({ category, subject, message, page: window.location.pathname }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Couldn’t send it. Try again.');
      setBusy(false);
    }
  }

  return (
    <Sheet open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title="New ticket" align="start" size="lg"
      description="Tell us what happened. We answer here, in your account."
      footer={<>
        <Button variant="quiet" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="primary" loading={busy} onClick={() => void submit()}>Send ticket</Button>
      </>}>
      <form className="sp-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <label className="sp-field" htmlFor={`${id}-category`}>
          <small>What is it about?</small>
          <select id={`${id}-category`} value={category} disabled={busy} onChange={(event) => setCategory(event.target.value)} data-autofocus>
            <option value="" disabled>Pick one</option>
            {categories.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        <label className="sp-field" htmlFor={`${id}-subject`}>
          <small>Title</small>
          <input id={`${id}-subject`} value={subject} maxLength={SUBJECT_MAX} placeholder="Deposit from Arbitrum not arrived" disabled={busy} onChange={(event) => setSubject(event.target.value)} />
        </label>
        <label className="sp-field" htmlFor={`${id}-message`}>
          <small>What happened <span className="sp-count num">{message.length.toLocaleString('en-US')} / {BODY_MAX.toLocaleString('en-US')}</span></small>
          <textarea id={`${id}-message`} value={message} rows={7} maxLength={BODY_MAX} disabled={busy} onChange={(event) => setMessage(event.target.value)}
            placeholder="What you did, what you expected and what happened instead. Add the coin, amount, Space and time if it’s about money or a trade." />
        </label>
        {error && <p className="sp-error" role="alert">{error}</p>}
        <p className="sp-hint">Never share your two-factor codes or wallet key: we will never ask for them.{email ? ` We’ll also email ${email} when we reply.` : ''}</p>
      </form>
    </Sheet>
  );
}

/* ---------- One ticket ---------- */

function ThreadSheet({ reference, onClose }: { reference: string; onClose: () => void }) {
  const id = useId();
  const [thread, setThread] = useState<TicketThread | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState<'reply' | 'close' | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    loadThread(reference).then((data) => { if (live) setThread(data); }).catch((failure) => { if (live) setError(failure instanceof Error ? failure.message : 'Couldn’t open that ticket.'); });
    return () => { live = false; };
  }, [reference]);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [thread?.messages.length]);

  async function act(kind: 'reply' | 'close') {
    if (busy || !thread) return;
    setBusy(kind);
    setError(null);
    try {
      const next = kind === 'reply' ? await replyTicket(thread.ticket.ref, reply) : await closeTicket(thread.ticket.ref);
      setThread(next);
      if (kind === 'reply') setReply('');
      else toast(`Ticket ${next.ticket.ref} closed.`, 'success');
      setConfirmClose(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Couldn’t do that. Try again.');
    } finally {
      setBusy(null);
    }
  }

  const ticket = thread?.ticket;
  const reopens = ticket?.closed && ticket.canReply;
  return (
    <Sheet open onOpenChange={(open) => { if (!open && !busy) onClose(); }} align="start" size="lg"
      title={ticket ? <span className="sp-thread-title"><span className="num">{ticket.ref}</span> {ticket.subject}</span> : reference}
      description={ticket ? <span className="sp-thread-meta"><StatusChip ticket={ticket} /><span>{ticket.categoryLabel} · opened {stamp(ticket.createdAt)}</span></span> : undefined}
      footer={ticket && (ticket.canReply ? (
        <>
          {!ticket.closed && (
            <Button variant="quiet" disabled={busy !== null} loading={busy === 'close'} onClick={() => (confirmClose ? void act('close') : setConfirmClose(true))}>
              {confirmClose ? 'Confirm close' : 'Close ticket'}
            </Button>
          )}
          <Button variant="primary" disabled={busy !== null || reply.trim().length < 10} loading={busy === 'reply'} onClick={() => void act('reply')}>
            {reopens ? 'Reply and reopen' : 'Send reply'}
          </Button>
        </>
      ) : <Button onClick={onClose}>Done</Button>)}>
      {!thread && !error && <div className="sp-loading"><Skeleton height={72} /><Skeleton height={72} /></div>}
      {thread && (
        <div className="sp-thread">
          <ol className="sp-messages">
            {thread.messages.map((message) => (
              <li key={message.id} className={cx('sp-message', `is-${message.author}`)}>
                <div className="sp-message-head"><strong>{AUTHOR_NAMES[message.author]}</strong><span className="sp-dim">{stamp(message.createdAt)}</span></div>
                <p className="sp-message-body">{message.body}</p>
              </li>
            ))}
          </ol>
          <div ref={end} />
          <details className="sp-diag">
            <summary>Sent with this ticket</summary>
            <dl>
              {thread.ticket.diagnostics.page && <><dt>Page</dt><dd className="num">{thread.ticket.diagnostics.page}</dd></>}
              {thread.ticket.diagnostics.space && <><dt>Space</dt><dd className="num">{shortAddress(thread.ticket.diagnostics.space, 6, 4)}</dd></>}
              {thread.ticket.diagnostics.browser && <><dt>Browser</dt><dd>{thread.ticket.diagnostics.browser}</dd></>}
              {thread.ticket.diagnostics.appVersion && <><dt>App version</dt><dd className="num">{thread.ticket.diagnostics.appVersion}</dd></>}
              <dt>Reply emails</dt><dd>{thread.ticket.contactEmail ?? 'None: replies show here only'}</dd>
            </dl>
          </details>
          {thread.ticket.canReply ? (
            <label className="sp-field" htmlFor={`${id}-reply`}>
              <small>{reopens ? 'Reply to reopen this ticket' : 'Your reply'}</small>
              <textarea id={`${id}-reply`} rows={4} maxLength={BODY_MAX} value={reply} disabled={busy !== null} onChange={(event) => setReply(event.target.value)}
                placeholder="Add details or answer our question" />
            </label>
          ) : <p className="sp-hint">This ticket is closed. To ask something new, open a new ticket.</p>}
        </div>
      )}
      {error && <p className="sp-error" role="alert">{error}</p>}
    </Sheet>
  );
}
