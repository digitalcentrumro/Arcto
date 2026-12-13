import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownRight, ArrowUpRight, LogOut, Medal } from 'lucide-react';
import { usePerpsAccount } from '../../../perps-account/account-context';
import { toast } from '../../../ToastProvider';
import ModeShell, { ShellEmpty, type ModeShellTab, type ShellParts, type ShellStatus } from '../../ModeShell';
import { FigureRow, GoButton, HowList, StageHead, TicketNote, TicketSentence, toneOfNumber } from '../../ModeTicket';
import PublicName from '../../../identity/PublicName';
import Avatar, { Person } from '../../../social/Avatar';
import { PctFigure } from '../../../social/Feed';
import { GlassIcon } from '../../../ui/GlassIcon';
import { Medal as PMedal } from '@phosphor-icons/react';
import AvatarGlyph from '../../../identity/AvatarGlyph';
import { useMyPublicProfile } from '../../../identity/profile-store';
import { SOCIAL_EXAMPLES, SocialIntro } from '../../../social/SocialIntro';
import { Button, Icon, List, Pagination, Row, usePaged } from '../../../ui';
import { modeById } from '../../../../lib/markets/registry';
import { playSound } from '../../../../lib/sound';
import { errorText, socialFetch, timeLeft } from '../social-api';
import { pctText, RankBoard } from './board';
import type { ClimbView } from '../../../../server/markets-climb';
import { clockTime, dayTime, nextUtcHour, nextUtcMonday, utcMomentLocal, utcWeekdayLocal } from '../../../../lib/time';

/** The League's nightly ranking runs after 01:00 UTC (server/markets-climb.ts NIGHTLY_HOUR_UTC; a type-only import there). */
const NIGHTLY_HOUR_UTC = 1;
import '../../../../styles/markets-social.css';

/**
 * League (Social v2 name of Climb; ids and routes unchanged): weekly groups of up to 30 at your tier. % on closed calls ($10+, fees and funding in), ranked nightly from
 * our own fills archive. Top places move up a tier, bottom places move down. Names only for public profiles.
 */
const MODE = modeById('climb')!;
const RISK = 'Ranked on closed trades only. No prizes, no money between people.';
const API = '/api/markets/climb';
const ZONE: Record<string, string> = { up: 'Moving up', down: 'Moving down', stay: '' };

export default function ClimbMode({ onNavigate, frame }: {
  onNavigate?: (href: string) => void;
  /** Earn / Social (phase 5): the page frames the stage, ticket and tabs itself. Absent: this mode's own page, unchanged. */
  frame?: (parts: ShellParts) => ReactNode;
}) {
  const perps = usePerpsAccount();
  // Your own row: the avatar you picked in Account (owner, 7 Dec 2026: League showed a placeholder for you).
  const myAvatar = useMyPublicProfile(perps.username, Boolean(perps.username)).profile?.avatar ?? null;
  const address = perps.signedIn && perps.address ? perps.address.toLowerCase() : null;
  const queryClient = useQueryClient();
  const key = ['climb', address];
  const query = useQuery({ queryKey: key, queryFn: () => socialFetch<ClimbView>(API), enabled: Boolean(address), refetchInterval: 120_000 });
  const [busy, setBusy] = useState(false);
  const view = query.data;

  const act = async (path: 'join' | 'leave') => {
    if (busy) return;
    setBusy(true);
    try {
      queryClient.setQueryData(key, await socialFetch<ClimbView>(`${API}/${path}`, { method: 'POST', body: {} }));
      playSound(path === 'join' ? 'success' : 'tap');
      toast(path === 'join' ? 'You’re in. Your group starts with this week.' : 'You left the League', 'success');
    } catch (error) { toast(errorText(error), 'error'); } finally { setBusy(false); }
  };

  const status: ShellStatus = !address ? { kind: 'ready' } : query.isPending ? { kind: 'loading' } : query.isError ? { kind: 'error', onRetry: () => { void query.refetch(); } } : { kind: 'ready' };
  const group = view?.group;
  const mine = group?.rows.find((row) => row.me);
  const week = view?.week;
  const when = week
    ? [week.rankedAt ? `Ranked ${dayTime(new Date(week.rankedAt).getTime())}` : `First ranking around ${clockTime(nextUtcHour(NIGHTLY_HOUR_UTC))}`, `ends in ${timeLeft(week.end)}`].join(' · ')
    : undefined;

  const intro = (title: string, action?: ReactNode) => <SocialIntro mode="climb" {...SOCIAL_EXAMPLES.climb} title={title} action={action} />;
  const stage = !address ? intro('Sign in to see your group', <Button variant="secondary" onClick={() => perps.login()}>Sign in</Button>) : !view ? null : view.excluded ? (
    <ShellEmpty mode="climb" title={view.excluded} />
  ) : group ? (
    <div className="so-stage">
      <StageHead
        kicker={`${group.tierName} · group of ${group.size}`}
        title={mine
          ? <span className="so-climb-me"><span className="so-climb-rank num">#{mine.rank ?? '–'}</span><PctFigure pct={mine.pct} className="so-big" /></span>
          : group.tierName}
        sub={when}
      />
      <RankBoard
        paged
        label="Your group"
        entries={group.rows.map((row, index) => ({
          key: String(index),
          rank: row.rank,
          me: row.me,
          zone: row.zone === 'up' || row.zone === 'down' ? row.zone : null,
          person: row.me ? <Person name={perps.username ?? 'You'} avatar={myAvatar} me /> : <PublicName profile={row.profile} onNavigate={onNavigate} />,
          face: row.me ? (myAvatar ? <AvatarGlyph id={myAvatar} size={56} /> : <Avatar name={perps.username ?? 'You'} me size="xl" />)
            : row.profile ? <AvatarGlyph id={row.profile.avatar} size={56} /> : <Avatar name="Anonymous" size="xl" />,
          sub: (
            <>
              {row.calls} {row.calls === 1 ? 'trade' : 'trades'}
              {row.excluded ? ' · Not ranked' : row.zone === 'up' || row.zone === 'down' ? (
                <span className={`so-zone is-${row.zone}`}> · <Icon icon={row.zone === 'up' ? ArrowUpRight : ArrowDownRight} size="xs" />{ZONE[row.zone]}</span>
              ) : null}
            </>
          ),
          pct: row.pct,
        }))}
      />
    </div>
  ) : (
    intro(view.joined ? 'You’re in. Your group starts next week' : 'Join, then trade as usual: your group fills by Monday')
  );

  const ticket = !address ? (
    <div className="so-ticket">
      <TicketSentence lead="League" main="each week" />
      <GoButton onClick={() => perps.login()}>Sign in</GoButton>
    </div>
  ) : (
    <div className="so-ticket">
      <TicketSentence lead={view?.joined ? 'You’re in' : 'Join'} main={view?.member?.tierName ?? 'Base'} />
      {view?.last && (
        <FigureRow items={[
          { label: 'Last week', value: view.last.rank ? `#${view.last.rank} of ${view.last.size}` : '–' },
          { label: 'Result', value: pctText(view.last.pct), tone: toneOfNumber(view.last.pct) },
          { label: 'Tier', value: view.last.tierName },
        ]} />
      )}
      {view?.joined ? (
        <>
          <TicketNote>Ranked every night around {clockTime(nextUtcHour(NIGHTLY_HOUR_UTC))} your time. Top 5 move up.</TicketNote>
          <Button variant="quiet" icon={LogOut} className="so-leave" loading={busy} onClick={() => { void act('leave'); }}>Leave League</Button>
        </>
      ) : <GoButton loading={busy} disabled={!view || Boolean(view.excluded)} onClick={() => { void act('join'); }}>Join League</GoButton>}
    </div>
  );

  const earned = view?.badges ?? [];
  const badgesPaged = usePaged(earned);
  const tabs: ModeShellTab[] = [
    {
      id: 'badges', label: 'Badges', count: earned.length,
      content: earned.length ? (
        <>
          <List label="Badges">
            {badgesPaged.items.map((b) => {
              const info = view!.badgesList.find((x) => x.id === b.badge);
              return <Row key={b.badge} leading={<GlassIcon icon={PMedal} size="sm" hue="var(--warn)" />} label={info?.name ?? b.badge} sub={info?.text} value={b.times > 1 ? `×${b.times}` : undefined} />;
            })}
          </List>
          <Pagination {...badgesPaged.control} label="Badges pages" />
        </>
      ) : null,
      empty: <ShellEmpty mode="climb" title="No badges yet" />,
    },
    {
      id: 'rules', label: 'Rules',
      content: (
        <HowList items={[
          'Your score: % on trades closed this week, from $10, after fees and funding.',
          'Top 5 move up a tier, bottom 5 move down. Base, Ridge, Summit, Peak, Aurora.',
          `Ranked every night around ${utcMomentLocal(nextUtcHour(NIGHTLY_HOUR_UTC))}. A new week starts ${utcWeekdayLocal(nextUtcMonday())}.`,
          'Accounts that look automated are not ranked.',
          'Your name shows only if your public profile is on. Otherwise: Anonymous.',
        ]} />
      ),
    },
  ];

  if (frame) return <>{frame({ stage, ticket, tabs, status, risk: RISK })}</>;
  return <ModeShell mode={MODE} stage={stage} ticket={ticket} tabs={tabs} status={status} risk={RISK} onNavigate={onNavigate} />;
}
