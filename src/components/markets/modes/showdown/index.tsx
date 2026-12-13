import { useEffect, useId, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link2, Send } from 'lucide-react';
import { ShareButton, useShare, type ShareTarget } from '../../../share';
import { usePerpsAccount } from '../../../perps-account/account-context';
import { toast } from '../../../ToastProvider';
import ModeShell, { ShellEmpty, type ModeShellTab, type ShellParts, type ShellStatus } from '../../ModeShell';
import { GoButton, HowList, Pick, TicketSentence } from '../../ModeTicket';
import AvatarGlyph from '../../../identity/AvatarGlyph';
import PublicName from '../../../identity/PublicName';
import Avatar, { Person } from '../../../social/Avatar';
import { SOCIAL_EXAMPLES, SocialIntro } from '../../../social/SocialIntro';
import { Button, Card, cx } from '../../../ui';
import { Pagination, usePaged } from '../../../ui/Pagination';
import { PctFigure } from '../../../social/Feed';
import { DuelBoard, type DuelPlayer, type DuelTone } from '../../../social/Duel';
import { modeById, modeHref } from '../../../../lib/markets/registry';
import { playSound } from '../../../../lib/sound';
import { pctText } from '../climb/board';
import { errorText, socialFetch } from '../social-api';
import type { ShowdownAction, ShowdownView } from '../../../../server/markets-showdown';
import '../../../../styles/markets-social.css';

/**
 * Duels (Social v2 name of Showdown; ids and routes unchanged): 1 vs 1 for 1 hour to 1 week, best % on closed calls
 * wins. No pot, nothing at stake but the result. Scored from our fills archive when it ends. The invite is a link
 * (?id=…) shared with the Share sheet; a name invites one person directly. A finished duel shares its result card.
 */
const MODE = modeById('showdown')!;
const RISK = 'Nothing is at stake: no pot, no money between you.';
const API = '/api/markets/showdown';
const HOUR = 3_600_000;
const DURATIONS = [{ id: HOUR, label: '1 hour' }, { id: 24 * HOUR, label: '1 day' }, { id: 72 * HOUR, label: '3 days' }, { id: 168 * HOUR, label: '1 week' }] as const;
const INVITE_WAIT = 48 * HOUR;
const durationText = (ms: number) => DURATIONS.find((d) => d.id === ms)?.label ?? `${Math.round(ms / HOUR)} h`;
const ACTION_TEXT: Record<ShowdownAction, string> = { accept: 'Accept', decline: 'Decline', cancel: 'Cancel' };

/** A span of time, short: "45 min", "7 h", "7 h 20 min", "1 d 6 h". */
const span = (ms: number) => {
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
  return h % 24 ? `${Math.floor(h / 24)} d ${h % 24} h` : `${Math.floor(h / 24)} d`;
};

const linkFor = (id: string) => `${window.location.origin}${modeHref(MODE, { id })}`;

function winnerText(s: ShowdownView): string | null {
  if (!s.result) return null;
  const { winner } = s.result;
  if (winner === 'void') return 'No result: nobody closed a counted trade';
  if (winner === 'tie') return 'A tie';
  if (s.role === 'viewer') return winner === 'creator' ? 'Challenger wins' : 'Opponent wins';
  return winner === s.role ? 'You won' : 'You lost';
}

/** The duel's invite or result as a Share target. */
export function duelTarget(s: ShowdownView): ShareTarget {
  const url = linkFor(s.id);
  if (s.result && s.role !== 'viewer' && s.result.winner !== 'void') {
    const mine = s.role === 'opponent' ? s.result.opponentPct : s.result.creatorPct;
    const theirs = s.role === 'opponent' ? s.result.creatorPct : s.result.opponentPct;
    return { kind: 'link', card: 'duel', url, title: winnerText(s) ?? 'Duel', line: `${pctText(mine)} vs ${pctText(theirs)} · ${durationText(s.durationMs)}` };
  }
  return { kind: 'link', card: 'duel', url, title: 'Duel me', line: `${durationText(s.durationMs)} · best % on closed trades wins` };
}

/** The duel's chip: what it's waiting on, or where it is. */
function stateOf(s: ShowdownView, now = Date.now()): { tone: DuelTone; label: string } {
  switch (s.status) {
    case 'pending': return { tone: 'wait', label: s.open ? 'Waiting for a player' : s.role === 'opponent' ? 'Waiting for your answer' : 'Waiting for an answer' };
    case 'accepted': return s.from && s.from > now ? { tone: 'wait', label: 'Starting soon' } : s.to && s.to > now ? { tone: 'live', label: 'Live' } : { tone: 'live', label: 'Scoring' };
    case 'settled': return { tone: 'final', label: 'Final' };
    case 'declined': return { tone: 'off', label: 'Declined' };
    case 'cancelled': return { tone: 'off', label: 'Cancelled' };
    default: return { tone: 'off', label: 'Expired' };
  }
}

/** The time track: an invite's 48 hours, the duel's run, or full once it's over. */
function trackOf(s: ShowdownView, now = Date.now()): { progress: number; start: string; end: string } | null {
  if (s.status === 'pending') return { progress: 1 - (s.acceptBy - now) / INVITE_WAIT, start: 'Invite open', end: `${span(s.acceptBy - now)} left` };
  if (s.status === 'accepted') {
    if (s.from && s.from > now) return { progress: 0, start: 'Starts soon', end: `in ${span(s.from - now)}` };
    if (s.from && s.to && s.to > now) return { progress: (now - s.from) / (s.to - s.from), start: `Started ${span(now - s.from)} ago`, end: `${span(s.to - now)} left` };
    return { progress: 1, start: 'Ended', end: 'Scoring' };
  }
  if (s.status === 'settled') return { progress: 1, start: 'Ended', end: s.to ? new Date(s.to).toLocaleDateString([], { day: 'numeric', month: 'short' }) : 'Final' };
  return null;
}

export function Faceoff({ s, you, onNavigate }: { s: ShowdownView; you: string; onNavigate?: (href: string) => void }) {
  const player = (who: 'creator' | 'opponent'): DuelPlayer => {
    const profile = s[who];
    const pct = s.result ? (who === 'creator' ? s.result.creatorPct : s.result.opponentPct) : null;
    const calls = s.result ? (who === 'creator' ? s.result.creatorCalls : s.result.opponentCalls) : null;
    const isBot = Boolean(s.result?.bots.includes(who));
    const waiting = who === 'opponent' && s.open;
    const mine = s.role === who;
    return {
      face: mine ? <Avatar name={you} me size="xl" />
        : waiting ? <span className="so-dc-seat" aria-hidden="true">?</span>
        : profile ? <AvatarGlyph id={profile.avatar} size={56} /> : <Avatar name="Anonymous" size="xl" />,
      role: who === 'creator' ? 'Challenger' : 'Opponent',
      name: mine ? 'You' : waiting ? 'Anyone with the link' : <PublicName profile={profile} size="md" onNavigate={onNavigate} />,
      you: mine,
      empty: waiting,
      pct: isBot ? null : pct,
      figureText: isBot ? 'Not ranked' : undefined,
      sub: calls != null && !isBot ? `${calls} ${calls === 1 ? 'trade' : 'trades'}` : s.result ? 'No counted trades' : waiting ? 'Joins with the link' : s.status === 'accepted' ? 'Closed trades count' : s.status === 'pending' ? 'Ready' : 'Scored when it ends',
      win: s.result?.winner === who,
    };
  };
  const result = winnerText(s);
  const state = stateOf(s);
  const inviting = s.open && s.status === 'pending';
  const sharing = s.status === 'settled' && s.role !== 'viewer' && s.result && s.result.winner !== 'void';
  return (
    <div className="so-stage">
      <Card padding="none" className="so-duel">
        <DuelBoard
          tone={state.tone}
          state={state.label}
          length={`${durationText(s.durationMs)} duel`}
          players={[player('creator'), player('opponent')]}
          track={trackOf(s)}
          foot={(result || inviting || sharing) ? (
            <>
              {result ? <p className="so-dc-result">{result}</p> : <p className="so-dc-hint">Send the link. It starts when they accept.</p>}
              <div className="so-share" data-slot="duel-share">
                {inviting && <ShareButton {...duelTarget(s)} look="button" size="lg" label="Invite" />}
                {sharing && <ShareButton {...duelTarget(s)} look="button" size="lg" label="Share result" />}
              </div>
            </>
          ) : undefined}
        />
      </Card>
    </div>
  );
}

/** Your duels as one aligned table, 10 a page: who, length, where it is, your result, its actions. */
function DuelsTable({ list, focusId, busy, onAct, onNavigate }: {
  list: readonly ShowdownView[]; focusId: string | null; busy: string | null; onAct: (id: string, action: ShowdownAction) => void; onNavigate?: (href: string) => void;
}) {
  const paged = usePaged(list);
  return (
    <div className="so-duels">
      <div className="so-duels-row is-head" aria-hidden="true"><span>Opponent</span><span>Length</span><span>Status</span><span className="is-end">Your result</span><span /></div>
      <ul className="so-duels-list" aria-label="Your duels">
        {paged.items.map((s) => {
          const other = s.role === 'creator' ? s.opponent : s.creator;
          const result = s.result ? (s.role === 'opponent' ? s.result.opponentPct : s.result.creatorPct) : null;
          const state = stateOf(s);
          const time = s.status === 'pending' ? `${span(s.acceptBy - Date.now())} left` : s.status === 'accepted' && s.to && s.to > Date.now() ? `${span(s.to - Date.now())} left` : null;
          return (
            <li key={s.id} className={cx('so-duels-row', s.id === focusId && 'is-focus')}>
              <span className="so-duels-who">{s.open ? <Person name="Open invite" /> : <PublicName profile={other} onNavigate={onNavigate} />}</span>
              <span className="so-duels-len">{durationText(s.durationMs)}</span>
              <span className="so-duels-state">
                <span className={cx('so-dc-state is-sm', `is-${state.tone}`)}>{state.tone === 'live' && <span className="so-live-dot" aria-hidden="true" />}{winnerText(s) ?? state.label}</span>
                {time && <small>{time}</small>}
              </span>
              <span className="so-duels-pct">{s.result && s.role !== 'viewer' ? <PctFigure pct={result} animate={false} /> : <span className="so-pct is-flat">–</span>}</span>
              <span className="so-duels-act">
                {((s.open && s.status === 'pending') || s.can.length > 0) && (
                  <span className="so-actions">
                    {s.open && s.status === 'pending' && <ShareButton {...duelTarget(s)} label="Share invite" />}
                    {s.can.map((action) => (
                      <Button key={action} variant={action === 'accept' ? 'secondary' : 'quiet'} size="sm" disabled={Boolean(busy)} loading={busy === `${action}-${s.id}`} onClick={() => onAct(s.id, action)}>{ACTION_TEXT[action]}</Button>
                    ))}
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
      <Pagination {...paged.control} label="Your duels: pages" className="so-pages" />
    </div>
  );
}

export default function ShowdownMode({ onNavigate, frame }: {
  onNavigate?: (href: string) => void;
  /** Earn / Social (phase 5): the page frames the stage, ticket and tabs itself. Absent: this mode's own page, unchanged. */
  frame?: (parts: ShellParts) => ReactNode;
}) {
  const perps = usePerpsAccount();
  const address = perps.signedIn && perps.address ? perps.address.toLowerCase() : null;
  const queryClient = useQueryClient();
  const opponentId = useId();
  const [linkId, setLinkId] = useState<string | null>(null);
  useEffect(() => { setLinkId(new URLSearchParams(window.location.search).get('id')); }, []);
  const [opponent, setOpponent] = useState('');
  const [duration, setDuration] = useState<number>(24 * HOUR);
  const [busy, setBusy] = useState<string | null>(null);
  const { share, sheet } = useShare();

  const mine = useQuery({
    queryKey: ['showdown', address], enabled: Boolean(address), refetchInterval: 60_000,
    queryFn: () => socialFetch<{ showdowns: ShowdownView[] }>(API).then((b) => b.showdowns),
  });
  const linked = useQuery({
    queryKey: ['showdown-one', linkId, address], enabled: Boolean(linkId), refetchInterval: 60_000,
    queryFn: () => socialFetch<{ showdown: ShowdownView }>(`${API}/${encodeURIComponent(linkId!)}`).then((b) => b.showdown),
  });

  const refresh = () => { void queryClient.invalidateQueries({ queryKey: ['showdown'] }); void queryClient.invalidateQueries({ queryKey: ['showdown-one'] }); };

  const create = async () => {
    if (busy) return;
    setBusy('create');
    try {
      const name = opponent.trim().replace(/^@/, '');
      const { showdown } = await socialFetch<{ showdown: ShowdownView }>(API, { method: 'POST', body: { durationMs: duration, ...(name ? { opponent: name } : {}) } });
      playSound('success');
      setOpponent('');
      if (showdown.open) share(duelTarget(showdown)); else toast('Challenge sent', 'success');
      refresh();
    } catch (error) { toast(errorText(error), 'error'); } finally { setBusy(null); }
  };

  const act = async (id: string, action: ShowdownAction) => {
    if (busy) return;
    setBusy(`${action}-${id}`);
    try {
      await socialFetch(`${API}/${encodeURIComponent(id)}`, { method: 'POST', body: { action } });
      playSound(action === 'accept' ? 'success' : 'tap');
      refresh();
    } catch (error) { toast(errorText(error), 'error'); } finally { setBusy(null); }
  };

  const list = mine.data ?? [];
  const focus = linked.data ?? list.find((s) => s.status === 'accepted' || s.status === 'pending') ?? list[0] ?? null;
  const status: ShellStatus = linkId && linked.isPending ? { kind: 'loading' } : { kind: 'ready' };
  const you = perps.username ?? 'You';

  const stage = linkId && linked.isError ? <ShellEmpty mode="showdown" title="This duel wasn’t found" />
    : focus ? <Faceoff s={focus} you={you} onNavigate={onNavigate} />
    : linkId && linked.isPending ? null
    : <SocialIntro mode="showdown" {...SOCIAL_EXAMPLES.showdown} title={address ? 'Challenge a friend: pick a length, send the link' : 'Sign in to challenge a friend'}
        action={address ? undefined : <Button variant="secondary" onClick={() => perps.login()}>Sign in</Button>} />;

  const linkActions = linked.data && linked.data.role === 'viewer' && linked.data.can.includes('accept');
  const ticket = !address ? (
    <div className="so-ticket">
      <TicketSentence lead={linkId ? 'Join this' : 'Start a'} main="duel" />
      <GoButton onClick={() => perps.login()}>Sign in</GoButton>
    </div>
  ) : linkActions ? (
    <div className="so-ticket">
      <TicketSentence lead="Accept for" main={durationText(linked.data!.durationMs)} />
      <GoButton loading={busy === `accept-${linked.data!.id}`} onClick={() => { void act(linked.data!.id, 'accept'); }}>Accept</GoButton>
    </div>
  ) : (
    <div className="so-ticket">
      <TicketSentence lead="Duel for" main={durationText(duration)} />
      <div className="so-field">
        <label className="ui-numfield-label" htmlFor={opponentId}>Opponent</label>
        <div className="ui-numfield-box">
          <span className="ui-numfield-affix is-prefix" aria-hidden="true">@</span>
          <input id={opponentId} className="ui-numfield-input" type="text" value={opponent} maxLength={24} placeholder="name, or empty for a link" autoComplete="off" spellCheck={false}
            onChange={(event) => setOpponent(event.target.value)} />
        </div>
      </div>
      <Pick label="Length" value={duration} onChange={setDuration} disabled={Boolean(busy)} options={DURATIONS.map((d) => ({ id: d.id, label: d.label }))} />
      <GoButton icon={opponent.trim() ? Send : Link2} loading={busy === 'create'} onClick={() => { void create(); }}>{opponent.trim() ? 'Send challenge' : 'Make invite link'}</GoButton>
    </div>
  );

  const tabs: ModeShellTab[] = address ? [{
    id: 'yours', label: 'Yours', count: list.length,
    content: list.length ? (
      <DuelsTable list={list} focusId={focus?.id ?? null} busy={busy} onAct={(id, action) => { void act(id, action); }} onNavigate={onNavigate} />
    ) : null,
    empty: <ShellEmpty mode="showdown" title="No duels yet" />,
  }, {
    id: 'rules', label: 'Rules',
    content: (
      <HowList items={[
        'Best % on trades opened and closed during the duel wins, from $10 a trade, after fees and funding.',
        'From 1 hour to 1 week. An invite waits up to 48 hours.',
        'Scored from closed trades when it ends. No pot, no prizes.',
        'Accounts that look automated are not ranked.',
      ]} />
    ),
  }] : [];

  if (frame) return <>{frame({ stage, ticket, tabs, status, risk: RISK })}{sheet}</>;
  return <><ModeShell mode={MODE} stage={stage} ticket={ticket} tabs={tabs} status={status} risk={RISK} onNavigate={onNavigate} />{sheet}</>;
}
