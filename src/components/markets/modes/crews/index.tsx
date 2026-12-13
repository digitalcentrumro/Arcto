import { useEffect, useId, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, LogOut, Pencil, Plus, RefreshCw, UserMinus } from 'lucide-react';
import { usePerpsAccount } from '../../../perps-account/account-context';
import { toast } from '../../../ToastProvider';
import ModeShell, { ShellEmpty, type ModeShellTab, type ShellParts, type ShellStatus } from '../../ModeShell';
import { FigureRow, GoButton, Pick, TicketNote, TicketSentence } from '../../ModeTicket';
import { Kicker } from '../../../ui/Kicker';
import { Face, Person } from '../../../social/Avatar';
import { SOCIAL_EXAMPLES, SocialIntro } from '../../../social/SocialIntro';
import { Button, Card, List, Row, Sheet } from '../../../ui';
import { Pagination, usePaged } from '../../../ui/Pagination';
import { CrewFeed, CrewHead, type FeedRow } from '../../../social/CrewFeed';
import type { AvatarId } from '../../../../lib/identity';
import { ShareButton } from '../../../share';
import CrewTelegram from './telegram';
import { modeById, modeHome, modeHref } from '../../../../lib/markets/registry';
import { playSound } from '../../../../lib/sound';
import { joinPath } from '../onair/model';
import { marketName } from '../clips/model';
import { pctText, pctTone, RankBoard } from '../climb/board';
import { errorText, socialFetch, timeLeft } from '../social-api';
import type { CrewSummary, CrewView, FeedItem } from '../../../../server/markets-crews';
import '../../../../styles/markets-social.css';

/**
 * Crews: a private group (invite link only, up to 20). The stage is the crew's feed of calls (open and closed, % only);
 * "Join" opens Trade on that market and side, at your own size. Board: this week's % on closed calls.
 * Social v2: "Invite friends" opens the Share sheet (crew card + invite link), your own calls in the feed get a Share
 * button (tail link), and the Telegram tab links the crew's group (calls posted there, tailed from Telegram).
 */
const MODE = modeById('crews')!;
const RISK = 'Join trades at your own size and risk. No pots.';
const API = '/api/markets/crews';
const CONSENT = 'Members see your name and your trades in %, never amounts.';
/** "now", "12 min ago", "2 h ago", "1 d 6 h ago": short, for the feed's When column. */
const ago = (at: number) => {
  const min = Math.max(0, Math.round((Date.now() - at) / 60_000));
  if (min < 1) return 'now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} d ${h % 24} h ago` : `${d} d ago`;
};
const inviteLink = (code: string) => `${window.location.origin}${modeHref(MODE, { join: code })}`;
const sideText = (side: 'up' | 'down') => (side === 'up' ? 'Up' : 'Down');

/** The day a call belongs to, for the thread's dividers. */
const dayOf = (at: number) => {
  const day = new Date(at); const today = new Date();
  const diff = Math.round((new Date(today.toDateString()).getTime() - new Date(day.toDateString()).getTime()) / 86_400_000);
  return diff <= 0 ? 'Today' : diff === 1 ? 'Yesterday' : day.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' });
};

/** One crew call as a row of the feed: open calls by others get "Join", your own get Share. */
function feedItem(item: FeedItem, index: number, name: string, avatar: AvatarId | null | undefined, mine: boolean, onNavigate?: (href: string) => void): FeedRow {
  const href = joinPath({ coin: item.coin, side: item.side }, null, modeHome(modeById('calls')!));
  const open = item.kind === 'open';
  return {
    key: `${item.member}-${item.coin}-${item.at}-${index}`,
    name: mine ? 'You' : name,
    face: <Face name={name} avatar={avatar} me={mine} size="md" />,
    me: mine,
    side: item.side,
    coin: marketName(item.coin),
    coinId: item.coin,
    leverage: open ? item.leverage : null,
    open,
    pct: item.pct,
    time: ago(item.at),
    day: dayOf(item.at),
    action: (
      <span className="so-actions" data-slot="feed-actions">
        {open && !mine && (
          <Button variant="secondary" size="sm" iconEnd={ArrowRight} onClick={() => { playSound('tap'); if (onNavigate) onNavigate(href); else window.location.assign(href); }}>Join</Button>
        )}
        {mine && (open
          ? <ShareButton kind="trade" coin={item.coin} side={item.side} pct={item.pct} leverage={item.leverage} />
          : <ShareButton kind="result" coin={item.coin} side={item.side} pct={item.pct} />)}
      </span>
    ),
  };
}

/** The crew's members, 10 a page; the starter can remove anyone else (asked twice). */
function CrewMembers({ members, owner, confirm, busy, onAsk, onRemove }: {
  members: CrewView['members']; owner: boolean; confirm: string | null; busy: string | null; onAsk: (id: string) => void; onRemove: (id: string) => void;
}) {
  const paged = usePaged(members);
  return (
    <>
      <List label="Members">
        {paged.items.map((m) => (
          <Row
            key={m.id}
            label={<Person name={m.name} avatar={m.avatar} me={m.me} />}
            sub={m.owner ? 'Started it' : undefined}
            trailing={owner && !m.me ? (
              confirm === m.id
                ? <Button variant="danger" size="sm" icon={UserMinus} loading={busy === `remove-${m.id}`} onClick={() => onRemove(m.id)}>Sure?</Button>
                : <Button variant="quiet" size="sm" onClick={() => onAsk(m.id)}>Remove</Button>
            ) : undefined}
          />
        ))}
      </List>
      <Pagination {...paged.control} label="Members pages" className="so-pages" />
    </>
  );
}

export default function CrewsMode({ onNavigate, frame }: {
  onNavigate?: (href: string) => void;
  /** Earn / Social (phase 5): the page frames the stage, ticket and tabs itself. Absent: this mode's own page, unchanged. */
  frame?: (parts: ShellParts) => ReactNode;
}) {
  const perps = usePerpsAccount();
  const address = perps.signedIn && perps.address ? perps.address.toLowerCase() : null;
  const queryClient = useQueryClient();
  const nameId = useId();
  const [invite, setInvite] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  useEffect(() => { setInvite(new URLSearchParams(window.location.search).get('join')); }, []);

  const list = useQuery({ queryKey: ['crews', address], enabled: Boolean(address), queryFn: () => socialFetch<{ crews: CrewSummary[] }>(API).then((b) => b.crews) });
  const crews = list.data ?? [];
  const current = crews.find((c) => c.id === selected) ?? crews[0] ?? null;
  const crew = useQuery({
    queryKey: ['crew', current?.id, address], enabled: Boolean(address && current), refetchInterval: 60_000,
    queryFn: () => socialFetch<{ crew: CrewView }>(`${API}/${current!.id}`).then((b) => b.crew),
  });
  const preview = useQuery({
    queryKey: ['crew-invite', invite, address], enabled: Boolean(address && invite), retry: false,
    queryFn: () => socialFetch<{ invite: { name: string; size: number; max: number } }>(`${API}?invite=${encodeURIComponent(invite!)}`).then((b) => b.invite),
  });

  const refresh = () => { void queryClient.invalidateQueries({ queryKey: ['crews'] }); void queryClient.invalidateQueries({ queryKey: ['crew'] }); };
  const run = async (label: string, work: () => Promise<void>) => {
    if (busy) return;
    setBusy(label);
    try { await work(); } catch (error) { toast(errorText(error), 'error'); } finally { setBusy(null); setConfirm(null); }
  };
  const clearInvite = () => {
    setInvite(null);
    try { const url = new URL(window.location.href); url.searchParams.delete('join'); window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}`); } catch { /* stays */ }
  };

  const create = () => run('create', async () => {
    const { id } = await socialFetch<{ id: string }>(API, { method: 'POST', body: { action: 'create', name } });
    playSound('success');
    setName(''); setCreating(false); setSelected(id);
    refresh();
  });
  const join = () => run('join', async () => {
    const { id } = await socialFetch<{ id: string }>(API, { method: 'POST', body: { action: 'join', invite } });
    playSound('success');
    clearInvite(); setSelected(id);
    toast('You joined the crew', 'success');
    refresh();
  });
  // Rename the crew (its starter; owner, 7 Dec 2026): a small sheet with the name field.
  const [renaming, setRenaming] = useState<string | null>(null);
  const renameId = useId();
  const rename = () => run('rename', async () => {
    if (!current || renaming == null) return;
    await socialFetch(`${API}/${current.id}`, { method: 'POST', body: { action: 'rename', name: renaming } });
    playSound('success'); toast('Crew renamed', 'success'); setRenaming(null);
    refresh();
  });
  const act = (action: 'leave' | 'rotate' | 'remove', member?: string) => run(`${action}-${member ?? ''}`, async () => {
    if (!current) return;
    const { closed } = await socialFetch<{ closed: boolean }>(`${API}/${current.id}`, { method: 'POST', body: { action, ...(member ? { member } : {}) } });
    if (action === 'leave') { setSelected(null); toast(closed ? 'Crew closed' : 'You left the crew', 'success'); }
    if (action === 'rotate') toast('New invite link made. The old one stops working.', 'success');
    refresh();
  });

  const view = crew.data;
  const names = new Map((view?.members ?? []).map((m) => [m.id, m]));
  const meId = view?.members.find((m) => m.me)?.id;
  const openCount = view?.feed.filter((item) => item.kind === 'open').length ?? 0;
  const status: ShellStatus = address && (list.isPending || (current && crew.isPending)) ? { kind: 'loading' } : crew.isError ? { kind: 'error', onRetry: () => { void crew.refetch(); } } : { kind: 'ready' };

  const intro = (title: string, action?: ReactNode) => <SocialIntro mode="crews" {...SOCIAL_EXAMPLES.crews} title={title} action={action} />;
  const stage = !address ? intro('Sign in to trade with your friends', <Button variant="secondary" onClick={() => perps.login()}>Sign in</Button>)
    : !view ? (list.isPending || (current && crew.isPending) ? null : intro(invite ? 'You’re invited to a crew' : 'Start a crew, then share its invite link'))
    : (
      <div className="so-stage so-crew">
        <Card padding="none" className="so-crew-card">
          <CrewHead
            faces={view.members.slice(0, 4).map((m) => <Face key={m.id} name={m.name} avatar={m.avatar} me={m.me} size="lg" />)}
            more={view.members.length > 4 ? view.members.length - 4 : undefined}
            name={<h2 className="so-crew-name">{view.name}</h2>}
            line={<>{view.members.length} of {view.max} members · {view.feedPartial ? 'some trades can’t be shown right now' : 'trades from the last 7 days'}</>}
            aside={openCount > 0 ? <span className="so-live-pill"><span className="so-live-dot" aria-hidden="true" />{openCount} open</span> : undefined}
          />
          {view.feed.length ? (
            <CrewFeed label="Crew trades"
              rows={[...view.feed].map((item, i) => ({ item, i })).sort((x, y) => y.item.at - x.item.at).map(({ item, i }) => {
                const member = names.get(item.member);
                return feedItem(item, i, member?.name ?? 'Member', member?.avatar, item.member === meId, onNavigate);
              })} />
          ) : <ShellEmpty mode="crews" title="No trades in the last 7 days" />}
        </Card>
      </div>
    );

  const createForm = (
    <div className="so-ticket">
      <TicketSentence lead="Start" main="a crew" />
      <div className="so-field">
        <label className="ui-numfield-label" htmlFor={nameId}>Name</label>
        <div className="ui-numfield-box">
          <input id={nameId} className="ui-numfield-input" type="text" value={name} maxLength={24} placeholder="3 to 24 characters" autoComplete="off" onChange={(e) => setName(e.target.value)} />
        </div>
      </div>
      <TicketNote>{CONSENT}</TicketNote>
      <GoButton loading={busy === 'create'} disabled={name.trim().length < 3} onClick={() => { void create(); }}>Start crew</GoButton>
      {crews.length > 0 && <Button variant="quiet" className="so-back" onClick={() => setCreating(false)}>Back</Button>}
    </div>
  );

  const ticket = !address ? (
    <div className="so-ticket">
      <TicketSentence lead={invite ? 'Join' : 'Trade with'} main={invite ? 'a crew' : 'your friends'} />
      <GoButton onClick={() => perps.login()}>Sign in</GoButton>
    </div>
  ) : invite ? (
    <div className="so-ticket">
      <TicketSentence lead="Join" main={preview.data?.name ?? 'crew'} />
      {preview.data && <p className="so-count num">{preview.data.size} of {preview.data.max} members</p>}
      {preview.isError ? <TicketNote tone="down" role="alert">{errorText(preview.error)}</TicketNote> : <TicketNote>{CONSENT}</TicketNote>}
      <GoButton loading={busy === 'join'} disabled={!preview.data} onClick={() => { void join(); }}>Join crew</GoButton>
      <Button variant="quiet" className="so-back" onClick={clearInvite}>Not now</Button>
    </div>
  ) : creating || (!list.isPending && !crews.length) ? createForm : (
    <div className="so-ticket so-crew-panel">
      {/* Owner, 7 Dec 2026 ("this panel design is crap"): the crew's own name and faces on top, three figures, Invite as
          the one main button, then a tidy list of what you can change, and Close / Leave set apart at the bottom. */}
      <header className="so-crew-panel-head">
        <Kicker>{view?.owner ? 'Your crew' : 'Crew'}</Kicker>
        <p className="so-crew-panel-name">{view?.name ?? current?.name ?? 'Your crew'}</p>
        {view && (
          <span className="so-crew-panel-faces">
            <span className="so-faces">{view.members.slice(0, 5).map((m) => <Face key={m.id} name={m.name} avatar={m.avatar} me={m.me} size="md" />)}</span>
            <span className="so-crew-panel-count">{view.members.length} of {view.max} members</span>
          </span>
        )}
      </header>
      {crews.length > 1 && <Pick label="Crew" value={current?.id ?? ''} onChange={setSelected} options={crews.map((c) => ({ id: c.id, label: c.name }))} />}
      {view && (
        <FigureRow items={[
          { label: 'Members', value: `${view.members.length}/${view.max}` },
          { label: 'Open now', value: String(view.feed.filter((item) => item.kind === 'open').length) },
          { label: 'Week ends', value: timeLeft(view.week.end) },
        ]} />
      )}
      <div className="so-share" data-slot="crew-share">
        {view?.invite
          ? <ShareButton kind="link" card="invite" url={inviteLink(view.invite)} title={view.name} line={`${view.members.length} of ${view.max} members. Join us.`}
              look="primary" size="lg" className="mt-go is-block" label="Invite friends" />
          : <GoButton disabled>Invite friends</GoButton>}
      </div>
      <List label="Crew settings" className="so-crew-panel-list" topLine>
        {view?.owner && <Row icon={Pencil} label="Rename" sub={view.name} chevron disabled={Boolean(busy)} onClick={() => setRenaming(view.name)} />}
        {view?.owner && <Row icon={RefreshCw} label="New invite link" sub="The old link stops working" disabled={Boolean(busy)} onClick={() => { void act('rotate'); }} />}
        <Row icon={Plus} label="Start another crew" chevron onClick={() => setCreating(true)} />
      </List>
      <div className="so-crew-panel-danger">
        {confirm === 'leave'
          ? <>
              <Button variant="danger" size="sm" icon={LogOut} loading={busy === 'leave-'} onClick={() => { void act('leave'); }}>{view?.owner ? 'Yes, close it for everyone' : 'Yes, leave'}</Button>
              <Button variant="quiet" size="sm" onClick={() => setConfirm(null)}>Keep it</Button>
            </>
          : <Button variant="quiet" size="sm" icon={LogOut} className="so-crew-panel-close" onClick={() => setConfirm('leave')}>{view?.owner ? 'Close crew' : 'Leave crew'}</Button>}
      </div>
      {renaming != null && (
        <Sheet open onOpenChange={(open) => { if (!open) setRenaming(null); }} size="sm" title="Rename crew" description="Every member sees the new name."
          footer={<Button variant="primary" size="lg" block loading={busy === 'rename'} disabled={renaming.trim().length < 3 || renaming.trim() === view?.name} onClick={() => { void rename(); }}>Save</Button>}>
          <div className="so-field">
            <label className="ui-numfield-label" htmlFor={renameId}>Name</label>
            <div className="ui-numfield-box">
              <input id={renameId} className="ui-numfield-input" type="text" value={renaming} maxLength={24} placeholder="3 to 24 characters" autoComplete="off"
                onChange={(e) => setRenaming(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void rename(); } }} />
            </div>
          </div>
        </Sheet>
      )}
    </div>
  );

  const tabs: ModeShellTab[] = view ? [
    {
      id: 'board', label: 'Board',
      content: (
        <>
          <TicketNote>Week ends in {timeLeft(view.week.end)} · closed trades from $10, after fees and funding.</TicketNote>
          <RankBoard
            paged
            label="Crew board"
            entries={view.board.map((row) => {
              const m = names.get(row.member);
              return {
                key: row.member,
                rank: row.rank,
                me: m?.me,
                person: <Person name={m?.name ?? 'Member'} avatar={m?.avatar} me={m?.me} />,
                face: <Face name={m?.name ?? 'Member'} avatar={m?.avatar} me={m?.me} size="xl" />,
                sub: `${row.calls} ${row.calls === 1 ? 'trade' : 'trades'}${row.excluded ? ' · Not ranked' : ''}`,
                pct: row.pct,
              };
            })}
          />
        </>
      ),
    },
    {
      id: 'members', label: 'Members', count: view.members.length,
      content: (
        <CrewMembers members={view.members} owner={view.owner} confirm={confirm} busy={busy} onAsk={setConfirm} onRemove={(id) => { void act('remove', id); }} />
      ),
    },
    {
      id: 'telegram', label: 'Telegram',
      content: <CrewTelegram crewId={view.id} starter={view.members.find((m) => m.owner)?.name ?? 'The starter'} />,
    },
  ] : [];

  if (frame) return <>{frame({ stage, ticket, tabs, status, risk: RISK })}</>;
  return <ModeShell mode={MODE} stage={stage} ticket={ticket} tabs={tabs} status={status} risk={RISK} onNavigate={onNavigate} />;
}
