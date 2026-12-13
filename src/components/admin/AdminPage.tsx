import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { toast } from '../ToastProvider';
import { usePerpsAccount } from '../perps-account/account-context';
import { describeEvent, timeAgo } from '../perps-account/account-ui';
import type { StepUpProof } from '../../lib/step-up';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Empty } from '../ui/Empty';
import { PageHeader } from '../ui/PageHeader';
import { Pagination, usePaged } from '../ui/Pagination';
import { Segmented } from '../ui/Segmented';
import { Sheet } from '../ui/Sheet';
import { Skeleton } from '../ui/Skeleton';
import { Stat } from '../ui/Stat';
import { Tabs } from '../ui/Tabs';
import { cx } from '../ui/cx';
import {
  adminFetch, AdminGone, NeedsMfa, QUEUE_TABS, SAVED_REPLIES, short, stamp, STATUS_OPTIONS, usd,
  type AdminAccount, type AdminMessage, type AdminTicket, type LogRow, type Overview, type QueueTab, type Status, type UserProfile,
} from './admin-client';
import '../../styles/support.css';
import '../../styles/admin.css';

/** Admin › Stats: charts load only when the tab opens. */
const StatsSection = lazy(() => import('./StatsSection'));
const RelayerStrip = lazy(() => import('./RelayerStrip'));

/**
 * Admin (docs/ASSISTANT-PLAN.md, Phase 3). Served only to the admin (pages/admin.astro checks on the server; every
 * /api/admin call checks again). Overview · Tickets · Users · Log. Arcto is non-custodial: nothing here moves users'
 * money (the one send, "Add USDC" to the gift relayer, is the admin's own signature from their own Space).
 */
type Section = 'overview' | 'stats' | 'tickets' | 'users' | 'deletions' | 'assistant' | 'log';
const SECTIONS: Array<{ value: Section; label: string }> = [
  { value: 'overview', label: 'Overview' }, { value: 'stats', label: 'Stats' }, { value: 'tickets', label: 'Tickets' }, { value: 'users', label: 'Users' }, { value: 'deletions', label: 'Deletions' }, { value: 'assistant', label: 'Assistant' }, { value: 'log', label: 'Log' },
];
const sectionFromHash = (): Section => {
  const hash = typeof window === 'undefined' ? '' : window.location.hash.slice(1);
  return (SECTIONS.some((s) => s.value === hash) ? hash : 'overview') as Section;
};

/** Leaves when the server says this isn't the admin (session ended, or never was). */
function useGone() {
  return useCallback((error: unknown) => {
    if (error instanceof AdminGone) { window.location.replace('/'); return true; }
    return false;
  }, []);
}

export default function AdminPage() {
  const [section, setSection] = useState<Section>(sectionFromHash);
  const [queueTab, setQueueTab] = useState<QueueTab>('needs_reply');
  const [openUser, setOpenUser] = useState<string | null>(null);
  const [openTicket, setOpenTicket] = useState<string | null>(null);
  const go = (next: Section) => { setSection(next); history.replaceState(history.state, '', `#${next}`); };

  return (
    <div className="adm-page">
      <PageHeader kicker="Arcto" title="Admin" lead="Tickets, users and what was done. Only you see this page." />
      <Tabs label="Admin sections" size="sm" value={section} onValueChange={(value) => go(value as Section)} items={SECTIONS} />
      <div className="adm-body">
        {section === 'overview' && <OverviewSection onQueue={(tab) => { setQueueTab(tab); go('tickets'); }} onUsers={() => go('users')} onDeletions={() => go('deletions')} />}
        {section === 'stats' && <Suspense fallback={<Skeleton height={240} />}><StatsSection /></Suspense>}
        {section === 'tickets' && <TicketsSection tab={queueTab} onTab={setQueueTab} onOpen={setOpenTicket} />}
        {section === 'users' && <UsersSection onOpen={setOpenUser} />}
        {section === 'deletions' && <DeletionsSection onUser={setOpenUser} onTicket={setOpenTicket} />}
        {section === 'assistant' && <AssistantSection />}
        {section === 'log' && <LogSection onTicket={setOpenTicket} onUser={setOpenUser} />}
      </div>
      {openTicket && <TicketSheet reference={openTicket} onClose={() => setOpenTicket(null)} onUser={(address) => { setOpenTicket(null); setOpenUser(address); }} />}
      {openUser && <UserSheet address={openUser} onClose={() => setOpenUser(null)} onTicket={(ref) => { setOpenUser(null); setOpenTicket(ref); }} />}
    </div>
  );
}

/* ---------- Overview ---------- */

function OverviewSection({ onQueue, onUsers, onDeletions }: { onQueue: (tab: QueueTab) => void; onUsers: () => void; onDeletions: () => void }) {
  const gone = useGone();
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    adminFetch<Overview>('overview').then(setData).catch((failure) => { if (!gone(failure)) setError(failure.message); });
  }, [gone]);
  if (error) return <Card><Empty title={error} size="sm" /></Card>;
  if (!data) return <div className="ast-stack"><Skeleton height={104} /><Skeleton height={104} /></div>;
  // The same KPI strip as Stats (admin.css .ast-kpis); a cell that leads somewhere is a button.
  const cell = (label: string, value: number | string, sub: string, onClick?: () => void, hot = false) => {
    const body = <><span className="ast-kpi-label">{label}</span><span className={cx('ast-kpi-value', hot && 'is-hot')}>{value}</span><span className="ast-kpi-sub">{sub}</span></>;
    return onClick
      ? <button key={label} type="button" className="ast-kpi is-link" onClick={onClick}>{body}</button>
      : <div key={label} className="ast-kpi">{body}</div>;
  };
  const strip = (title: string, cells: ReactNode[]) => (
    <section className="adm-strip"><h4>{title}</h4><Card padding="none" className="ast-kpis">{cells}</Card></section>
  );
  const tickets = data.tickets.total;
  return (
    <div className="ast-stack">
      {strip('Support', [
        cell('Needs reply', data.tickets.needsReply, 'New tickets and user replies', () => onQueue('needs_reply'), data.tickets.needsReply > 0),
        cell('In progress', data.tickets.inProgress, 'You’re on it', () => onQueue('in_progress')),
        cell('Waiting on user', data.tickets.waiting, 'You asked something', () => onQueue('waiting')),
        cell('Closed this week', data.tickets.closed7d, `${tickets} ${tickets === 1 ? 'ticket' : 'tickets'} in all`, () => onQueue('closed')),
      ])}
      {strip('App', [
        cell('Accounts', data.accounts.toLocaleString('en-US'), `${data.newAccounts7d} new this week`, onUsers),
        cell('Deletions held', data.deletions?.held ?? 0, `${data.deletions?.scheduled ?? 0} scheduled`, onDeletions, (data.deletions?.held ?? 0) > 0),
        cell('AI this month', data.ai.spentUsd == null ? '–' : usd(data.ai.spentUsd), data.ai.configured ? 'OpenRouter spend' : 'OpenRouter not configured'),
        cell('Network', data.network === 'testnet' ? 'Testnet' : 'Mainnet', 'Hyperliquid, this build'),
      ])}
      <Suspense fallback={null}><RelayerStrip cell={cell} /></Suspense>
    </div>
  );
}

/* ---------- Tickets ---------- */

function TicketsSection({ tab, onTab, onOpen }: { tab: QueueTab; onTab: (tab: QueueTab) => void; onOpen: (ref: string) => void }) {
  const gone = useGone();
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [tickets, setTickets] = useState<AdminTicket[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    setError(null);
    adminFetch<{ tickets: AdminTicket[] }>(`tickets?filter=${tab}&q=${encodeURIComponent(search)}`)
      .then((body) => setTickets(body.tickets)).catch((failure) => { if (!gone(failure)) setError(failure.message); });
  }, [tab, search, gone]);
  useEffect(() => { setTickets(null); load(); }, [load]);
  const paged = usePaged(tickets ?? [], { resetKey: `${tab}|${search}` });

  return (
    <Card padding="none" className="adm-card">
      <div className="adm-toolbar">
        <Segmented label="Ticket queue" size="sm" value={tab} onValueChange={(value) => onTab(value as QueueTab)} options={QUEUE_TABS.map((t) => ({ value: t.value, label: t.label }))} />
        <form className="adm-search" onSubmit={(event) => { event.preventDefault(); setSearch(query.trim()); }}>
          <input aria-label="Search tickets" placeholder="ARC-1042, title, username or address" value={query} onChange={(event) => setQuery(event.target.value)} />
          <Button size="sm" type="submit">Search</Button>
        </form>
      </div>
      {error && <p className="sp-error adm-pad">{error}</p>}
      {!tickets && !error && <div className="adm-pad"><Skeleton height={58} /><Skeleton height={58} /></div>}
      {tickets && !tickets.length && <div className="adm-pad"><Empty title="Nothing here" size="sm" /></div>}
      {tickets && tickets.length > 0 && (
        <div className="sp-table-wrap">
          <table className="sp-table">
            <thead><tr><th scope="col">Ticket</th><th scope="col">User</th><th scope="col">About</th><th scope="col">Status</th><th scope="col" className="is-end">Updated</th></tr></thead>
            <tbody>
              {paged.items.map((ticket) => (
                <tr key={ticket.ref} className={cx('sp-tr', ticket.supportUnread && 'is-unread')} onClick={() => onOpen(ticket.ref)}>
                  <td>
                    <button type="button" className="sp-open" onClick={(event) => { event.stopPropagation(); onOpen(ticket.ref); }}>
                      {ticket.supportUnread && <span className="sp-dot" aria-label="Unread" />}
                      <span className="sp-ref num">{ticket.ref}</span><span className="sp-subject">{ticket.subject}</span>
                    </button>
                  </td>
                  <td className="sp-dim">{ticket.username ? `@${ticket.username}` : <span className="num">{short(ticket.account)}</span>}</td>
                  <td className="sp-dim">{ticket.categoryLabel}{ticket.source === 'assistant' && <span className="sp-via"> · Assistant</span>}</td>
                  <td><StatusChip status={ticket.status} label={ticket.statusLabel} /></td>
                  <td className="is-end sp-dim num" title={stamp(ticket.updatedAt)}>{timeAgo(ticket.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination {...paged.control} label="Ticket pages" className="sp-pages" />
    </Card>
  );
}

function StatusChip({ status, label }: { status: Status; label: string }) {
  const tone = status === 'waiting_on_you' ? 'attention' : status === 'open' || status === 'in_progress' ? 'active' : 'done';
  return <span className={cx('sp-status', `is-${tone}`)}>{status === 'waiting_on_you' ? 'Waiting on user' : label}</span>;
}

const AUTHORS: Record<AdminMessage['author'], string> = { user: 'User', support: 'You (Support)', assistant: 'Arcto Assistant', note: 'Internal note' };

function TicketSheet({ reference, onClose, onUser }: { reference: string; onClose: () => void; onUser: (address: string) => void }) {
  const gone = useGone();
  const id = useId();
  const [data, setData] = useState<{ ticket: AdminTicket; account: { address: string; username: string | null; createdAt: string; mfaOn: boolean } | null; messages: AdminMessage[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'reply' | 'note'>('reply');
  const [text, setText] = useState('');
  const [nextStatus, setNextStatus] = useState<Status>('waiting_on_you');
  const [busy, setBusy] = useState(false);
  const perps = usePerpsAccount();

  useEffect(() => {
    adminFetch<NonNullable<typeof data>>(`tickets?ref=${encodeURIComponent(reference)}`).then(setData).catch((failure) => { if (!gone(failure)) setError(failure.message); });
  }, [reference, gone]);

  async function send(action: 'reply' | 'note' | 'status', status?: Status) {
    if (busy || !data) return;
    setBusy(true);
    setError(null);
    try {
      // Every change to a ticket: the step-up (two-step code, then the admin wallet signs the server's nonce).
      const proof = await perps.stepUp('admin.ticket', action === 'reply' ? `Send a reply on ${data.ticket.ref}` : action === 'note' ? `Add a note to ${data.ticket.ref}` : `Change the status of ${data.ticket.ref}`);
      if (!proof) { toast('Not confirmed', 'info'); return; }
      const body = await adminFetch<{ ticket: AdminTicket; messages: AdminMessage[] }>('tickets', {
        method: 'POST', body: JSON.stringify({ action, ref: data.ticket.ref, message: text, status: status ?? nextStatus }), stepUp: proof,
      });
      setData({ ...data, ticket: body.ticket, messages: body.messages });
      if (action !== 'status') setText('');
      toast(action === 'reply' ? 'Reply sent. The user is notified.' : action === 'note' ? 'Note saved.' : 'Status changed.', 'success');
    } catch (failure) {
      if (!gone(failure)) setError(failure instanceof Error ? failure.message : 'That didn’t work.');
    } finally {
      setBusy(false);
    }
  }

  const ticket = data?.ticket;
  return (
    <Sheet open onOpenChange={(open) => { if (!open && !busy) onClose(); }} size="wide" align="start"
      title={ticket ? <span className="sp-thread-title"><span className="num">{ticket.ref}</span> {ticket.subject}</span> : reference}
      description={ticket ? <span className="sp-thread-meta"><StatusChip status={ticket.status} label={ticket.statusLabel} /><span>{ticket.categoryLabel} · opened {stamp(ticket.createdAt)}{ticket.source === 'assistant' ? ' · via Assistant' : ''}</span></span> : undefined}>
      {!data && !error && <Skeleton height={200} />}
      {error && <p className="sp-error" role="alert">{error}</p>}
      {data && ticket && (
        <div className="adm-ticket">
          <div className="adm-ticket-main">
            <ol className="sp-messages adm-messages">
              {data.messages.map((message) => (
                <li key={message.id} className={cx('sp-message', `is-${message.author === 'user' ? 'support' : message.author === 'support' ? 'user' : message.author}`, message.author === 'note' && 'adm-note')}>
                  <div className="sp-message-head"><strong>{AUTHORS[message.author]}</strong><span className="sp-dim">{stamp(message.createdAt)}</span></div>
                  <p className="sp-message-body">{message.body}</p>
                </li>
              ))}
            </ol>
            <div className="adm-compose">
              <div className="adm-compose-head">
                <Segmented label="Write" size="sm" value={mode} onValueChange={(value) => setMode(value as 'reply' | 'note')}
                  options={[{ value: 'reply', label: 'Reply to user' }, { value: 'note', label: 'Internal note' }]} />
                {mode === 'reply' && (
                  <select aria-label="Saved replies" value="" onChange={(event) => { const pick = SAVED_REPLIES[Number(event.target.value)]; if (pick) setText((current) => (current ? `${current}\n\n${pick.text}` : pick.text)); }}>
                    <option value="">Saved replies…</option>
                    {SAVED_REPLIES.map((reply, index) => <option key={reply.label} value={index}>{reply.label}</option>)}
                  </select>
                )}
              </div>
              <label className="sp-field" htmlFor={`${id}-text`}>
                <small>{mode === 'reply' ? `The user sees this, gets a push${ticket.contactEmail ? ' and an email' : ''}` : 'Only you see notes'}</small>
                <textarea id={`${id}-text`} rows={5} maxLength={5000} value={text} disabled={busy} onChange={(event) => setText(event.target.value)} />
              </label>
              <div className="adm-compose-actions">
                {mode === 'reply' && (
                  <label className="adm-inline">After sending:
                    <select value={nextStatus} onChange={(event) => setNextStatus(event.target.value as Status)} disabled={busy}>
                      {STATUS_OPTIONS.filter((o) => o.value !== 'open').map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                    </select>
                  </label>
                )}
                <Button variant="primary" loading={busy} disabled={!text.trim()} onClick={() => void send(mode)}>{mode === 'reply' ? 'Send reply' : 'Save note'}</Button>
              </div>
            </div>
          </div>
          <aside className="adm-ticket-side">
            <h4>User</h4>
            {data.account ? (
              <dl className="adm-dl">
                <dt>Username</dt><dd>{data.account.username ? `@${data.account.username}` : '–'}</dd>
                <dt>Account</dt><dd className="num" title={data.account.address}>{short(data.account.address)}</dd>
                <dt>Since</dt><dd>{stamp(data.account.createdAt)}</dd>
                <dt>Two-factor</dt><dd>{data.account.mfaOn ? 'On' : 'Off'}</dd>
              </dl>
            ) : <p className="sp-hint">The account no longer exists.</p>}
            {data.account && <Button size="sm" onClick={() => onUser(data.account!.address)}>Open user and balances</Button>}
            <h4>Sent with it</h4>
            <dl className="adm-dl">
              {ticket.diagnostics.page && <><dt>Page</dt><dd className="num">{ticket.diagnostics.page}</dd></>}
              {ticket.diagnostics.space && <><dt>Space</dt><dd className="num" title={ticket.diagnostics.space}>{short(ticket.diagnostics.space)}</dd></>}
              {ticket.diagnostics.browser && <><dt>Browser</dt><dd>{ticket.diagnostics.browser}</dd></>}
              {ticket.diagnostics.appVersion && <><dt>Build</dt><dd className="num">{ticket.diagnostics.appVersion}</dd></>}
              <dt>Email</dt><dd>{ticket.contactEmail ?? 'none'}</dd>
            </dl>
            <h4>Status</h4>
            <select aria-label="Set status" value={ticket.status} disabled={busy} onChange={(event) => void send('status', event.target.value as Status)}>
              {STATUS_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              {ticket.status === 'closed_by_user' && <option value="closed_by_user" disabled>Closed by user</option>}
            </select>
            <p className="sp-hint">Closing tells the user. Other changes are silent.</p>
          </aside>
        </div>
      )}
    </Sheet>
  );
}

/* ---------- Users ---------- */

function UsersSection({ onOpen }: { onOpen: (address: string) => void }) {
  const gone = useGone();
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [accounts, setAccounts] = useState<AdminAccount[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setAccounts(null);
    setError(null);
    adminFetch<{ accounts: AdminAccount[] }>(`users${search ? `?q=${encodeURIComponent(search)}` : ''}`)
      .then((body) => setAccounts(body.accounts)).catch((failure) => { if (!gone(failure)) setError(failure.message); });
  }, [search, gone]);
  const paged = usePaged(accounts ?? [], { resetKey: search });

  return (
    <Card padding="none" className="adm-card">
      <div className="adm-toolbar">
        <form className="adm-search is-wide" onSubmit={(event) => { event.preventDefault(); setSearch(query.trim()); }}>
          <input aria-label="Find a user" placeholder="Username, email, 0x address (account or Space), ARC-1042 or did:privy:…" value={query} onChange={(event) => setQuery(event.target.value)} />
          <Button size="sm" type="submit">Find</Button>
        </form>
        <span className="sp-dim">{search ? `Results for “${search}”` : 'Newest accounts'}</span>
      </div>
      {error && <p className="sp-error adm-pad">{error}</p>}
      {!accounts && !error && <div className="adm-pad"><Skeleton height={58} /><Skeleton height={58} /></div>}
      {accounts && !accounts.length && <div className="adm-pad"><Empty title="No account found" size="sm" /></div>}
      {accounts && accounts.length > 0 && (
        <div className="sp-table-wrap">
          <table className="sp-table">
            <thead><tr><th scope="col">User</th><th scope="col">Account</th><th scope="col">Two-factor</th><th scope="col">Profile</th><th scope="col" className="is-end">Joined</th></tr></thead>
            <tbody>
              {paged.items.map((account) => (
                <tr key={account.address} className="sp-tr" onClick={() => onOpen(account.address)}>
                  <td><button type="button" className="sp-open" onClick={(event) => { event.stopPropagation(); onOpen(account.address); }}>{account.username ? `@${account.username}` : <span className="sp-dim">No username</span>}</button></td>
                  <td className="sp-dim num" title={account.address}>{short(account.address)}</td>
                  <td className="sp-dim">{account.mfaOn ? 'On' : 'Off'}</td>
                  <td className="sp-dim">{account.profilePublic ? 'Public' : 'Private'}</td>
                  <td className="is-end sp-dim">{stamp(account.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination {...paged.control} label="User pages" className="sp-pages" />
    </Card>
  );
}

type UserAction = 'sign-out-everywhere' | 'revoke-auto' | 'clear-username' | 'hide-profile';
const USER_ACTIONS: Array<{ action: UserAction; label: string; what: string }> = [
  { action: 'sign-out-everywhere', label: 'Sign out everywhere', what: 'Ends every session on every device. They can sign in again.' },
  { action: 'revoke-auto', label: 'Turn off Auto trading', what: 'Cancels resting auto orders and destroys the trading key on every Space. Positions stay open.' },
  { action: 'clear-username', label: 'Clear username', what: 'Removes the username; they pick a new one next time.' },
  { action: 'hide-profile', label: 'Hide public profile', what: 'Makes their public profile private. They can turn it on again.' },
];

function UserSheet({ address, onClose, onTicket }: { address: string; onClose: () => void; onTicket: (ref: string) => void }) {
  const gone = useGone();
  const perps = usePerpsAccount();
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<UserAction | null>(null);
  const [busy, setBusy] = useState<UserAction | null>(null);
  const load = useCallback(() => {
    adminFetch<UserProfile>(`users?address=${encodeURIComponent(address)}`).then(setProfile).catch((failure) => { if (!gone(failure)) setError(failure.message); });
  }, [address, gone]);
  useEffect(() => { load(); }, [load]);

  const totals = useMemo(() => profile?.spaces.reduce((sum, space) => sum + (space.perpsUsd ?? 0) + (space.spotUsdc ?? 0), 0) ?? 0, [profile]);

  async function act(action: UserAction) {
    if (busy) return;
    if (confirm !== action) { setConfirm(action); return; }
    setBusy(action);
    setError(null);
    try {
      // Destructive: the step-up (two-step code, then the admin wallet signs the server's nonce), checked by the server.
      const proof = await perps.stepUp('admin.user', `${action} for ${short(address)}`);
      if (!proof) { toast('Not confirmed', 'info'); return; }
      await adminFetch('users', { method: 'POST', body: JSON.stringify({ action, address }), stepUp: proof });
      toast('Done. It’s in the log.', 'success');
      load();
    } catch (failure) {
      if (gone(failure)) return;
      setError(failure instanceof NeedsMfa ? failure.message : failure instanceof Error ? failure.message : 'That didn’t work.');
    } finally {
      setBusy(null);
      setConfirm(null);
    }
  }

  const account = profile?.account;
  return (
    <Sheet open onOpenChange={(open) => { if (!open && !busy) onClose(); }} size="wide" align="start"
      title={account ? (account.username ? `@${account.username}` : 'No username') : 'User'}
      description={<span className="num" title={address}>{address}</span>}>
      {!profile && !error && <Skeleton height={240} />}
      {error && <p className="sp-error" role="alert">{error}</p>}
      {profile && account && (
        <div className="adm-user">
          <dl className="adm-dl adm-facts">
            <dt>Joined</dt><dd>{stamp(account.createdAt)}</dd>
            <dt>Two-factor</dt><dd>{account.mfaOn ? 'On' : 'Off'}</dd>
            <dt>Public profile</dt><dd>{account.profilePublic ? 'Public' : 'Private'}</dd>
            <dt>Privy id</dt><dd className="num">{account.did}</dd>
          </dl>

          <h4>Money on Hyperliquid ({profile.network}) · about {usd(totals)}</h4>
          <div className="sp-table-wrap">
            <table className="sp-table adm-spaces">
              <thead><tr><th scope="col">Space</th><th scope="col" className="is-end">Perps value</th><th scope="col" className="is-end">Spot USDC</th><th scope="col" className="is-end">Positions</th><th scope="col" className="is-end">Orders</th><th scope="col">Auto trading</th></tr></thead>
              <tbody>
                {profile.spaces.map((space) => (
                  <tr key={space.wallet} className="sp-tr adm-static">
                    <td><span>{space.name}{space.main && space.name.toLowerCase() !== 'main' ? ' (main)' : ''}</span> <span className="sp-dim num" title={space.wallet}>{short(space.wallet)}</span></td>
                    <td className="is-end num">{usd(space.perpsUsd)}</td>
                    <td className="is-end num">{usd(space.spotUsdc)}</td>
                    <td className="is-end num">{space.positions ?? '–'}</td>
                    <td className="is-end num">{space.openOrders ?? '–'}</td>
                    <td className="sp-dim">{space.autoTrading == null ? '–' : space.autoTrading.active ? `On until ${stamp(new Date(space.autoTrading.validUntil ?? 0).toISOString())}` : 'Off'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="sp-hint">As Hyperliquid reports it right now. Perps value includes unrealised results. “–” means it couldn’t be read.</p>

          <h4>Actions</h4>
          <ul className="adm-actions">
            {USER_ACTIONS.map((item) => (
              <li key={item.action}>
                <div><strong>{item.label}</strong><span className="sp-dim">{item.what}</span></div>
                <Button size="sm" variant={confirm === item.action ? 'danger' : 'secondary'} loading={busy === item.action} disabled={busy !== null && busy !== item.action}
                  onClick={() => void act(item.action)}>{confirm === item.action ? 'Confirm with two-factor' : item.label}</Button>
              </li>
            ))}
          </ul>
          <p className="sp-hint">Arcto is non-custodial: no action here can move money, withdraw or show a key.</p>

          <div className="adm-two">
            <section>
              <h4>Tickets</h4>
              {profile.tickets.length ? (
                <ul className="adm-list">
                  {profile.tickets.map((ticket) => (
                    <li key={ticket.ref}><button type="button" className="sp-open" onClick={() => onTicket(ticket.ref)}><span className="sp-ref num">{ticket.ref}</span><span className="sp-subject">{ticket.subject}</span></button><StatusChip status={ticket.status} label={ticket.statusLabel} /></li>
                  ))}
                </ul>
              ) : <p className="sp-hint">No tickets.</p>}
            </section>
            <section>
              <h4>Security history</h4>
              {profile.events.length ? (
                <ul className="adm-list">
                  {profile.events.slice(0, 15).map((event, index) => (
                    <li key={`${event.createdAt}-${index}`}><span>{describeEvent({ kind: event.kind as never, detail: event.detail ?? {} }).label}{event.detail && (event.detail as { by?: string }).by === 'support' ? ' (by Support)' : ''}</span><span className="sp-dim">{stamp(event.createdAt)}{event.country ? ` · ${event.country}` : ''}</span></li>
                  ))}
                </ul>
              ) : <p className="sp-hint">Nothing yet.</p>}
            </section>
          </div>
          {profile.log.length > 0 && (
            <>
              <h4>What Support did</h4>
              <ul className="adm-list">{profile.log.map((row) => <li key={row.id}><span>{actionLabel(row)}</span><span className="sp-dim">{stamp(row.at)}</span></li>)}</ul>
            </>
          )}
        </div>
      )}
    </Sheet>
  );
}

/* ---------- Log ---------- */

const ACTION_LABELS: Record<string, string> = {
  'ticket.reply': 'Replied', 'ticket.note': 'Internal note', 'ticket.status': 'Status changed',
  'user.sign-out-everywhere': 'Signed out everywhere', 'user.revoke-auto': 'Turned off Auto trading', 'user.clear-username': 'Cleared username', 'user.hide-profile': 'Hid public profile',
};
const actionLabel = (row: LogRow) => `${ACTION_LABELS[row.action] ?? row.action}${row.ticket ? ` · ${row.ticket}` : ''}${typeof row.detail.status === 'string' ? ` → ${String(row.detail.status).replace(/_/g, ' ')}` : ''}`;

function LogSection({ onTicket, onUser }: { onTicket: (ref: string) => void; onUser: (address: string) => void }) {
  const gone = useGone();
  const [rows, setRows] = useState<LogRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { adminFetch<{ log: LogRow[] }>('log').then((body) => setRows(body.log)).catch((failure) => { if (!gone(failure)) setError(failure.message); }); }, [gone]);
  const paged = usePaged(rows ?? []);
  return (
    <Card padding="none" className="adm-card">
      {error && <p className="sp-error adm-pad">{error}</p>}
      {!rows && !error && <div className="adm-pad"><Skeleton height={58} /></div>}
      {rows && !rows.length && <div className="adm-pad"><Empty title="No admin actions yet" size="sm" /></div>}
      {rows && rows.length > 0 && (
        <div className="sp-table-wrap">
          <table className="sp-table">
            <thead><tr><th scope="col">What</th><th scope="col">Ticket</th><th scope="col">Account</th><th scope="col" className="is-end">When</th></tr></thead>
            <tbody>
              {paged.items.map((row) => (
                <tr key={row.id} className="sp-tr adm-static">
                  <td>{ACTION_LABELS[row.action] ?? row.action}{typeof row.detail.status === 'string' ? <span className="sp-dim"> → {String(row.detail.status).replace(/_/g, ' ')}</span> : null}</td>
                  <td>{row.ticket ? <button type="button" className="sp-open" onClick={() => onTicket(row.ticket!)}><span className="sp-ref num">{row.ticket}</span></button> : '–'}</td>
                  <td>{row.account ? <button type="button" className="sp-open num" onClick={() => onUser(row.account!)}>{short(row.account)}</button> : '–'}</td>
                  <td className="is-end sp-dim">{stamp(row.at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination {...paged.control} label="Log pages" className="sp-pages" />
    </Card>
  );
}

/* ---------- Assistant ---------- */

type FeedbackRow = { id: number; at: string; kind: 'gap' | 'up' | 'down'; question: string; answer: string | null; page: string | null };
type AssistantData = {
  usage: { month: string; calls: number; tokensIn: number; tokensOut: number }; spentUsd: number | null;
  counts: { gap: number; up: number; down: number }; gaps: FeedbackRow[]; down: FeedbackRow[]; up: FeedbackRow[];
};

/** Arcto Assistant: what it costs, and what users asked that the docs didn't answer (fix the docs, not the prompt). */
function AssistantSection() {
  const gone = useGone();
  const [data, setData] = useState<AssistantData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<'gaps' | 'down' | 'up'>('gaps');
  useEffect(() => { adminFetch<AssistantData>('assistant').then(setData).catch((failure) => { if (!gone(failure)) setError(failure.message); }); }, [gone]);
  const list = data ? (view === 'gaps' ? data.gaps : view === 'down' ? data.down : data.up) : [];
  const paged = usePaged(list, { resetKey: view });
  if (error) return <Card><Empty title={error} size="sm" /></Card>;
  if (!data) return <div className="adm-grid"><Skeleton height={110} /><Skeleton height={110} /></div>;
  const tile = (label: string, value: string | number, hint: string) => <div className="adm-tile is-static"><Stat label={label} value={value} hint={hint} /></div>;
  return (
    <>
      <div className="adm-grid">
        {tile('Model calls', data.usage.calls.toLocaleString('en-US'), `Assistant, ${data.usage.month}`)}
        {tile('Tokens', `${Math.round(data.usage.tokensIn / 1000).toLocaleString('en-US')}k in`, `${Math.round(data.usage.tokensOut / 1000).toLocaleString('en-US')}k out`)}
        {tile('AI spend this month', data.spentUsd == null ? '–' : usd(data.spentUsd), 'All AI features (OpenRouter)')}
        {tile('Docs gaps', data.counts.gap, 'Last 30 days')}
        {tile('Helpful / not', `${data.counts.up} / ${data.counts.down}`, 'Last 30 days')}
      </div>
      <Card padding="none" className="adm-card">
        <div className="adm-toolbar">
          <Segmented label="Feedback" size="sm" value={view} onValueChange={(value) => setView(value as typeof view)}
            options={[{ value: 'gaps', label: 'Docs gaps' }, { value: 'down', label: 'Not helpful' }, { value: 'up', label: 'Helpful' }]} />
          <span className="sp-dim">{view === 'gaps' ? 'Questions the docs didn’t answer: add them to the docs.' : 'The question asked (and, for not helpful, the answer given).'}</span>
        </div>
        {!list.length && <div className="adm-pad"><Empty title="Nothing yet" size="sm" /></div>}
        {list.length > 0 && (
          <div className="sp-table-wrap">
            <table className="sp-table">
              <thead><tr><th scope="col">Question</th><th scope="col">Page</th><th scope="col" className="is-end">When</th></tr></thead>
              <tbody>
                {paged.items.map((row) => (
                  <tr key={row.id} className="sp-tr adm-static">
                    <td className="adm-feedback"><span>{row.question}</span>{row.answer && <span className="sp-dim">Answer: {row.answer}</span>}</td>
                    <td className="sp-dim num">{row.page ?? '–'}</td>
                    <td className="is-end sp-dim">{stamp(row.at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pagination {...paged.control} label="Feedback pages" className="sp-pages" />
      </Card>
    </>
  );
}

/* ---------- Deletions ---------- */

type DeletionRow = {
  id: number; account: string; username: string | null; status: 'scheduled' | 'held' | 'deleting' | 'deleted' | 'cancelled';
  requestedAt: string; scheduledFor: string; ticketRef: string | null; deletedBy: string | null;
  lastCheck: { clear: boolean; reasons: string[]; totalUsd: number; checkedAt: string } | null;
};
const DELETION_LABELS: Record<DeletionRow['status'], string> = { scheduled: 'Scheduled', held: 'Held: money left', deleting: 'Deleting', deleted: 'Deleted', cancelled: 'Cancelled' };

/**
 * Account deletion requests: due ones run by themselves when every Space is empty; held ones wait for the user to
 * withdraw. Delete now is for a user who confirmed their backup and wants it closed with money still at their addresses.
 */
function DeletionsSection({ onUser, onTicket }: { onUser: (address: string) => void; onTicket: (ref: string) => void }) {
  const gone = useGone();
  const perps = usePerpsAccount();
  const [filter, setFilter] = useState<'open' | 'all'>('open');
  const [rows, setRows] = useState<DeletionRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const load = useCallback(() => {
    adminFetch<{ requests: DeletionRow[] }>(`deletions?filter=${filter}`).then((body) => setRows(body.requests)).catch((failure) => { if (!gone(failure)) setError(failure.message); });
  }, [filter, gone]);
  useEffect(() => { setRows(null); load(); }, [load]);

  async function act(row: DeletionRow, action: 'check' | 'delete-now' | 'cancel') {
    const key = `${action}:${row.id}`;
    if (action !== 'check' && confirm !== key) { setConfirm(key); return; }
    setBusy(key);
    setError(null);
    try {
      let proof: StepUpProof | null = null;
      if (action !== 'check') {
        proof = await perps.stepUp(action === 'delete-now' ? 'admin.delete-now' : 'admin.deletion-cancel', action === 'delete-now' ? `Delete account ${short(row.account)} now` : `Cancel the deletion of ${short(row.account)}`);
        if (!proof) { toast('Not confirmed', 'info'); return; }
      }
      await adminFetch('deletions', { method: 'POST', body: JSON.stringify({ action, id: row.id }), stepUp: proof });
      toast(action === 'check' ? 'Checked.' : action === 'cancel' ? 'Cancelled. The user is told on the ticket.' : 'Account deleted.', 'success');
      load();
    } catch (failure) {
      if (!gone(failure)) setError(failure instanceof Error ? failure.message : 'That didn’t work.');
    } finally {
      setBusy(null);
      setConfirm(null);
    }
  }

  return (
    <Card padding="none" className="adm-card">
      <div className="adm-toolbar">
        <Segmented label="Deletion requests" size="sm" value={filter} onValueChange={(value) => setFilter(value as 'open' | 'all')}
          options={[{ value: 'open', label: 'Open' }, { value: 'all', label: 'All' }]} />
        <span className="sp-dim">Due requests delete by themselves once every Space is empty (checked daily).</span>
      </div>
      {error && <p className="sp-error adm-pad">{error}</p>}
      {!rows && !error && <div className="adm-pad"><Skeleton height={58} /></div>}
      {rows && !rows.length && <div className="adm-pad"><Empty title="No deletion requests" size="sm" /></div>}
      {rows && rows.length > 0 && (
        <div className="sp-table-wrap">
          <table className="sp-table">
            <thead><tr><th scope="col">User</th><th scope="col">Status</th><th scope="col">Last check</th><th scope="col">Due</th><th scope="col" className="is-end">Actions</th></tr></thead>
            <tbody>
              {rows.map((row) => {
                const open = row.status === 'scheduled' || row.status === 'held';
                return (
                  <tr key={row.id} className="sp-tr adm-static">
                    <td>
                      <button type="button" className="sp-open" onClick={() => onUser(row.account)}>{row.username ? `@${row.username}` : <span className="num">{short(row.account)}</span>}</button>
                      {row.ticketRef && <> <button type="button" className="sp-open" onClick={() => onTicket(row.ticketRef!)}><span className="sp-ref num">{row.ticketRef}</span></button></>}
                    </td>
                    <td><span className={cx('sp-status', row.status === 'held' ? 'is-attention' : open ? 'is-active' : 'is-done')}>{DELETION_LABELS[row.status]}{row.deletedBy === 'admin' ? ' (by you)' : ''}</span></td>
                    <td className="adm-feedback">{row.lastCheck
                      ? (row.lastCheck.clear ? <span className="sp-dim">Empty · {stamp(row.lastCheck.checkedAt)}</span>
                        : <span className="sp-dim">{row.lastCheck.reasons.join(' · ')}</span>)
                      : <span className="sp-dim">–</span>}</td>
                    <td className="sp-dim">{stamp(row.scheduledFor)}</td>
                    <td className="is-end">
                      {open && (
                        <span className="adm-row-actions">
                          <Button size="sm" variant="quiet" loading={busy === `check:${row.id}`} onClick={() => void act(row, 'check')}>Check now</Button>
                          <Button size="sm" variant="quiet" loading={busy === `cancel:${row.id}`} onClick={() => void act(row, 'cancel')}>{confirm === `cancel:${row.id}` ? 'Confirm cancel' : 'Cancel'}</Button>
                          <Button size="sm" variant={confirm === `delete-now:${row.id}` ? 'danger' : 'secondary'} loading={busy === `delete-now:${row.id}`} onClick={() => void act(row, 'delete-now')}>
                            {confirm === `delete-now:${row.id}` ? 'Confirm with two-factor' : 'Delete now'}
                          </Button>
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="sp-hint adm-pad">Delete now removes the account even with money left: the money stays at the user’s addresses and only their backed-up key can move it. Use it only when the user asked for that on the ticket.</p>
    </Card>
  );
}
