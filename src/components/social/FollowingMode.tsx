import { useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, Trophy, UserCheck } from 'lucide-react';
import { usePerpsAccount } from '../perps-account/account-context';
import { toast } from '../ToastProvider';
import type { ModeShellTab, ShellParts, ShellStatus } from '../markets/ModeShell';
import { GoButton, StageHead, TicketNote, TicketSentence } from '../markets/ModeTicket';
import { Button, Empty, List, Row } from '../ui';
import { Pagination, usePaged } from '../ui/Pagination';
import { CopyTable, type CopyRow } from './CopyTable';
import { CopyEditSheet } from './CopyEditSheet';
import { GlassIcon } from '../ui/GlassIcon';
import { CheckCircle as PCheckCircle, WarningCircle as PWarningCircle } from '@phosphor-icons/react';
import { AllowCopyRow } from '../identity/ProfileSettings';
import { errorText, socialFetch } from '../markets/modes/social-api';
import { marketName, profilePath } from '../../lib/identity';
import { playSound } from '../../lib/sound';
import { Person } from './Avatar';
import { SOCIAL_EXAMPLES, SocialIntro } from './SocialIntro';
import { FOLLOW_API, FOLLOW_STATUS, followPct, sortFollows, useFollowState, type FollowRow, type FollowState } from './follow-api';
import '../../styles/markets-social.css';

/**
 * Social v2 → Following: the traders this Space copies (each with its result in %, budget, loss limit, Stop) and what
 * the copies did lately. The ticket: how to copy someone (League or a crew → their page → Copy trades) and your own
 * "Allow copying". Framed by the Social page like the other tabs (stage · ticket · "In this mode").
 */
const RISK = 'Copies trade real money in your Space. Past % isn’t a promise.';
const when = (at: number) => new Date(at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** One trader you copy, as a row of the table: face + @name + status, budget, limit, the result in % (your own $ under it), Stop. */
function followRow(f: FollowRow, busy: boolean, confirm: boolean, onStop: () => void, onAsk: () => void, onEdit: () => void, onRemove: () => void, onNavigate?: (href: string) => void): CopyRow {
  const path = profilePath(f.leader);
  const pct = f.realizedUsd ? followPct(f) : 0;
  return {
    key: f.id,
    who: (
      <a className="so-person-link so-ct-person" href={path} onClick={onNavigate ? (event) => { event.preventDefault(); onNavigate(path); } : undefined}>
        <Person name={`@${f.leader}`} size="md" />
      </a>
    ),
    status: { label: FOLLOW_STATUS[f.status], tone: f.status === 'active' ? 'live' : f.status === 'stopping' ? 'wait' : 'off' },
    budget: f.budgetUsd,
    limit: f.lossLimitPct,
    pct,
    money: f.realizedUsd ? <span className="num">{f.realizedUsd > 0 ? '+' : '−'}${Math.abs(f.realizedUsd).toFixed(2)}</span> : 'No closed copies yet',
    note: f.note,
    // Running: Edit (budget, loss limit) and Stop. Stopped: Remove from the list.
    action: f.status === 'active' ? (confirm
      ? <Button variant="danger" size="sm" loading={busy} onClick={onStop}>Stop and close</Button>
      : <span className="so-ct-actions">
        <Button variant="quiet" size="sm" aria-haspopup="dialog" onClick={onEdit}>Edit</Button>
        <Button variant="quiet" size="sm" onClick={onAsk}>Stop</Button>
      </span>)
      : f.status === 'stopped' ? <Button variant="quiet" size="sm" loading={busy} onClick={onRemove}>Remove</Button> : undefined,
  };
}

/** What the copies did lately, 10 a page. */
function CopyActivity({ events }: { events: FollowState['events'] }) {
  const paged = usePaged(events);
  return (
    <>
      <List label="Copy activity">
        {paged.items.map((e, i) => (
          <Row
            key={`${e.at}-${i}`}
            leading={<GlassIcon icon={e.ok ? PCheckCircle : PWarningCircle} size="sm" variant="soft" hue={e.ok ? undefined : 'var(--warn)'} />}
            tone={e.ok ? 'default' : 'muted'}
            label={e.coin ? marketName(e.coin) : 'Copy'}
            sub={<><span className={e.ok ? undefined : 'is-down'}>{e.note}</span> · {when(e.at)}</>}
          />
        ))}
      </List>
      <Pagination {...paged.control} label="Copy activity pages" className="so-pages" />
    </>
  );
}

export default function FollowingMode({ onNavigate, frame, onFind }: {
  onNavigate?: (href: string) => void;
  frame: (parts: ShellParts) => ReactNode;
  /** "Find traders": opens League (the Social page switches tabs). */
  onFind: () => void;
}) {
  const perps = usePerpsAccount();
  const address = perps.signedIn && perps.address ? perps.address.toLowerCase() : null;
  const queryClient = useQueryClient();
  const state = useFollowState(address);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [editing, setEditing] = useState<FollowRow | null>(null);
  const view = state.data;
  const follows = sortFollows(view?.follows ?? []);
  const space = perps.wallets.length > 1 ? perps.walletName : null;

  const stop = async (id: string) => {
    if (busy) return;
    setBusy(id);
    try {
      await socialFetch(FOLLOW_API, { method: 'POST', body: { action: 'stop', id } });
      playSound('tap');
      toast('Closing the copy', 'success');
      void queryClient.invalidateQueries({ queryKey: ['social-follow'] });
    } catch (error) { toast(errorText(error), 'error'); } finally { setBusy(null); setConfirm(null); }
  };

  const edit = async (id: string, budgetUsd: number, lossLimitPct: number) => {
    if (busy) return;
    setBusy(id);
    try {
      await socialFetch(FOLLOW_API, { method: 'POST', body: { action: 'edit', id, budgetUsd, lossLimitPct } });
      playSound('success'); toast('Copy saved', 'success'); setEditing(null);
      void queryClient.invalidateQueries({ queryKey: ['social-follow'] });
    } catch (error) { toast(errorText(error), 'error'); } finally { setBusy(null); }
  };
  const remove = async (id: string) => {
    if (busy) return;
    setBusy(id);
    try {
      await socialFetch(FOLLOW_API, { method: 'POST', body: { action: 'remove', id } });
      playSound('tap');
      void queryClient.invalidateQueries({ queryKey: ['social-follow'] });
    } catch (error) { toast(errorText(error), 'error'); } finally { setBusy(null); }
  };

  const status: ShellStatus = !perps.ready || (address && state.isPending) ? { kind: 'loading' }
    : state.isError && !view ? { kind: 'error', onRetry: () => { void state.refetch(); } } : { kind: 'ready' };

  const intro = (title: string, action?: ReactNode) => <SocialIntro mode="mirror" icon={UserCheck} {...SOCIAL_EXAMPLES.following} title={title} action={action} />;
  const stage = !address ? intro('Sign in to copy a trader', <Button variant="secondary" onClick={() => perps.login()}>Sign in</Button>)
    : !follows.length ? (state.isPending ? null : intro('You don’t copy anyone yet', <Button variant="secondary" icon={Trophy} onClick={onFind}>Find traders</Button>)) : (
    <div className="so-stage so-copying">
      <StageHead kicker={space ? `In ${space}` : 'Copying'} title={`${follows.filter((f) => f.status !== 'stopped').length} running`}
        sub={view && !view.worker.ok ? 'Copies are paused for a moment. We’re on it.' : 'Their new trades, at your size.'} />
      <CopyTable label="Traders you copy"
        rows={follows.map((f) => followRow(f, busy === f.id, confirm === f.id, () => { void stop(f.id); }, () => setConfirm(f.id), () => setEditing(f), () => { void remove(f.id); }, onNavigate))} />
      {editing && (
        <CopyEditSheet name={`@${editing.leader}`} budgets={view?.choices.budgets ?? [100, 250, 500, 1000]} limits={view?.choices.lossLimits ?? [10, 20, 30]}
          budgetUsd={editing.budgetUsd} lossLimitPct={editing.lossLimitPct} busy={busy === editing.id}
          onSave={(budgetUsd, lossLimitPct) => { void edit(editing.id, budgetUsd, lossLimitPct); }} onClose={() => setEditing(null)} />
      )}
    </div>
  );

  const ticket = !address ? (
    <div className="so-ticket">
      <TicketSentence lead="Copy" main="a trader" />
      <GoButton onClick={() => perps.login()}>Sign in</GoButton>
    </div>
  ) : (
    <div className="so-ticket">
      <TicketSentence lead="Copy" main="a trader" />
      <TicketNote>Open a trader’s page, tap Copy trades, pick a budget and a loss limit.</TicketNote>
      <GoButton icon={Trophy} onClick={onFind}>Find traders in League</GoButton>
      <List label="Your copying" className="so-allow" topLine>
        <AllowCopyRow />
      </List>
    </div>
  );

  const events = view?.events ?? [];
  const tabs: ModeShellTab[] = address ? [{
    id: 'activity', label: 'Activity', count: events.length,
    content: events.length ? (
      <CopyActivity events={events} />
    ) : null,
    empty: <Empty icon={UserCheck} className="mk-shell-empty" title="Nothing copied yet" />,
  }] : [];

  return <>{frame({ stage, ticket, tabs, status, risk: RISK })}</>;
}
