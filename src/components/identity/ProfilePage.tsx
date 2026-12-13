import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { motion, useReducedMotion } from 'motion/react';
import { CloudOff, Copy, Radio, UserRound } from 'lucide-react';
import { heldText, marketName, pctText, sinceText, type PublicCall, type PublicProfilePage } from '../../lib/identity';
import { publicUrl } from '../../lib/site';
import { socialHref } from '../../lib/markets/social-path';
import { Button, buttonClass } from '../ui/Button';
import { Empty } from '../ui/Empty';
import { List, Row } from '../ui/List';
import { Card } from '../ui/Card';
import { Figure } from '../ui/Figure';
import { Kicker } from '../ui/Kicker';
import { Pagination, usePaged } from '../ui/Pagination';
import { Skeleton } from '../ui/Skeleton';
import { cx } from '../ui/cx';
import { motionProps } from '../../lib/motion';
import { usePerpsAccount } from '../perps-account/account-context';
import { ShareButton } from '../share';
import { CoinIcon } from '../PerpsMarketPicker';
import { PctFigure, PnlChip, SideTag } from '../social/Feed';
import AvatarGlyph from './AvatarGlyph';
import FollowSheet from './FollowSheet';
import GoLiveSheet from './GoLiveSheet';
import { IDENTITY_API, useMyPublicProfile } from './profile-store';
import type { CreatorPage } from '../../server/social-creator';
import '../../styles/identity.css';
import { TierBadge } from '../TierBadge';
import { dayDate } from '../../lib/time';

/** A call's close day: the server keeps only the UTC day ('2026-12-05', never the time); read as "5 Dec". */
const closedDayText = (day: string | null | undefined) => {
  const at = day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T00:00:00Z`) : Number.NaN;
  return Number.isFinite(at) ? dayDate(at, { zone: 'UTC' }) : null;
};

/**
 * /p/<name>: the creator page (Social v2, plan step 4; On air merged in, step 5). Avatar, name, the month joined; five
 * figures (win rate, average %, calls, copying, tailed); "Copy trades" when the trader allows it and has the track
 * record; Share (the profile as a card + link); your own page adds "Go live" (the stream overlay). Every closed call in
 * percent (20 newest from /api/social/creator, then the rest 100 at a time), 10 a page: reaching the last loaded page
 * loads the next 100 by itself ("Load older" stays as the retry). Never an address, never dollars.
 */
type More = { calls: PublicCall[]; next: number | null; busy: boolean; failed?: boolean };

const fetchCreator = async (name: string): Promise<CreatorPage | null> => {
  const response = await fetch(`/api/social/creator/${encodeURIComponent(name)}`, { cache: 'no-store' });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('unavailable');
  return await response.json() as CreatorPage;
};

const fetchPage = async (name: string, page: number): Promise<PublicProfilePage | null> => {
  try {
    const response = await fetch(`${IDENTITY_API.profile}?${new URLSearchParams({ name, page: String(page) })}`, { cache: 'no-store' });
    return response.ok ? await response.json() as PublicProfilePage : null;
  } catch { return null; }
};

const count = (n: number | null) => (n == null ? '—' : n.toLocaleString('en-US'));
const winRate = (rate: number | null) => (rate == null ? '–' : `${Math.round(rate)}%`);

function CallRow({ call, name, me }: { call: PublicCall; name: string; me: boolean }) {
  const side = call.side === 'long' ? 'up' : 'down';
  const coin = marketName(call.coin);
  return (
    <Row
      className="cr-call"
      leading={<span className="cr-call-mark" aria-hidden="true"><CoinIcon coin={call.coin} size={32} /></span>}
      label={<span className="cr-call-title"><b>{coin}</b><SideTag side={side} /></span>}
      sub={[call.liquidated ? 'Liquidated' : null, call.heldMin == null ? null : `held ${heldText(call.heldMin)}`, closedDayText(call.closedDay)].filter(Boolean).join(' · ')}
      value={<PnlChip pct={call.pct} animate={false} />}
      trailing={me
        ? <ShareButton kind="result" coin={call.coin} side={side} pct={call.pct} />
        : <ShareButton kind="link" card="profile" url={publicUrl(`/p/${name}`)} title={`@${name}: ${coin} ${side === 'up' ? 'Up' : 'Down'}`} line={pctText(call.pct)} />}
    />
  );
}

export default function ProfilePage({ name, onNavigate }: { name: string; onNavigate?: (href: string) => void }) {
  const perps = usePerpsAccount();
  const reduced = useReducedMotion();
  const mine = useMyPublicProfile(perps.username, perps.signedIn);
  const query = useQuery({ queryKey: ['social-creator', name], queryFn: () => fetchCreator(name), retry: 1, staleTime: 30_000 });
  const [more, setMore] = useState<More | null>(null);
  const [following, setFollowing] = useState(false);
  const [live, setLive] = useState(false);
  const go = (href: string) => { if (onNavigate) onNavigate(href); else window.location.assign(href); };

  // The loaded calls, 10 a page; the server's next page loads once the last loaded page is open.
  const calls = more?.calls ?? query.data?.calls ?? [];
  const total = query.data?.totalCalls ?? 0;
  const next = more ? more.next : calls.length < total ? 0 : null;
  const paged = usePaged(calls, { resetKey: name });
  const onLastPage = paged.page >= paged.pages - 1;
  const showMore = async () => {
    const profileName = query.data?.profile.name;
    if (next == null || more?.busy || !profileName) return;
    setMore({ calls, next, busy: true });
    const page = await fetchPage(profileName, next);
    // Page 0 starts again from the newest: it replaces the first 20.
    if (page) setMore({ calls: next === 0 ? page.calls : [...calls, ...page.calls], next: page.nextPage, busy: false });
    else setMore({ calls, next, busy: false, failed: true });
  };
  useEffect(() => {
    if (onLastPage && next != null && !more?.busy && !more?.failed && query.data) void showMore();
  }, [onLastPage, next, more?.busy, more?.failed, query.data]); // eslint-disable-line react-hooks/exhaustive-deps

  if (query.isPending) {
    return (
      <div className="cr" aria-busy="true" data-hue="social">
        <div className="cr-hero is-loading">
          <div className="cr-hero-main"><Skeleton shape="circle" width={96} /><span className="cr-loading-lines"><Skeleton width={260} height={44} /><Skeleton width={160} height={16} /></span></div>
          <Skeleton height={72} />
        </div>
        <Skeleton height={320} />
      </div>
    );
  }
  const data = query.data;
  if (!data) {
    const missing = !query.isError;
    return (
      <div className="cr is-empty" data-hue="social">
        <Empty icon={missing ? UserRound : CloudOff} title={missing ? `@${name} isn’t public` : 'Couldn’t load this page. Try again in a moment.'}
          action={<a className={buttonClass({ variant: 'secondary' })} href="/" onClick={onNavigate ? (event) => { event.preventDefault(); onNavigate('/'); } : undefined}>Markets</a>} />
      </div>
    );
  }

  const { profile, stats, network } = data;
  const me = Boolean(mine.profile?.public && mine.profile.path && mine.profile.path.toLowerCase() === profile.path.toLowerCase());
  const url = publicUrl(profile.path);

  const copyButton = !me && data.copyable
    ? <Button variant="primary" icon={Copy} onClick={() => (perps.signedIn ? setFollowing(true) : perps.login())}>Copy trades</Button>
    : null;
  const line = stats.calls ? `${stats.calls} trades · ${winRate(stats.winRate)} wins · ${pctText(stats.avgPct)} average` : null;

  return (
    <motion.div className="cr" data-hue="social" {...motionProps('rise', reduced)}>
      <header className="cr-hero">
        <span className="cr-hero-sky" aria-hidden="true" />
        <div className="cr-hero-main">
          <span className="cr-hero-face"><AvatarGlyph id={profile.avatar} size={96} label={`${profile.name}’s avatar`} /></span>
          <div className="cr-hero-text">
            <Kicker tone="accent">{network === 'testnet' ? 'Trader · Testnet' : 'Trader'}</Kicker>
            <h1 className="cr-name">@{profile.name}{data.tier && <TierBadge tier={data.tier} className="cr-tier" />}</h1>
            <p className="cr-since">Since {sinceText(profile.since)}{me ? ' · This is you' : ''}</p>
          </div>
          <div className="cr-actions">
            {me && <Button variant="primary" icon={Radio} onClick={() => setLive(true)}>Go live</Button>}
            <ShareButton kind="link" card="profile" url={url} title={`@${profile.name}`} line={line} size="md" look={copyButton || me ? 'button' : 'primary'} />
            {copyButton}
          </div>
        </div>
        {!me && data.copyNote && <p className="cr-note">{data.copyNote}</p>}
        <dl className="cr-stats" aria-label="Results">
          <div><dt>Win rate</dt><dd>{stats.winRate == null ? <span className="num">–</span> : <Figure value={Math.round(stats.winRate) / 100} format={{ style: 'percent', maximumFractionDigits: 0 }} />}</dd></div>
          <div><dt>Average</dt><dd><PctFigure pct={stats.avgPct} /></dd></div>
          <div><dt>Trades</dt><dd><Figure value={stats.calls} /></dd></div>
          <div><dt>Copying</dt><dd>{data.followers == null ? <span className="num">{count(null)}</span> : <Figure value={data.followers} />}</dd></div>
          <div><dt>Tailed</dt><dd>{data.tails == null ? <span className="num">{count(null)}</span> : <Figure value={data.tails} />}</dd></div>
        </dl>
      </header>

      <Card as="section" className="cr-calls" aria-labelledby="cr-calls-h"
        header={<h2 id="cr-calls-h" className="cr-h2">Closed trades{total ? <span className="num cr-count">{total}</span> : null}</h2>}
        footer={next != null && onLastPage ? (
          <Button variant="quiet" className="cr-more" loading={more?.busy} onClick={() => { void showMore(); }}>
            Load older ({Math.max(0, total - calls.length)})
          </Button>
        ) : undefined}>
        {calls.length === 0 ? <Empty icon={UserRound} size="sm" title="No closed trades yet" /> : (
          <>
            <List label="Closed trades">{paged.items.map((call) => <CallRow key={call.id} call={call} name={profile.name} me={me} />)}</List>
            <Pagination {...paged.control} label="Closed trades pages" />
          </>
        )}
      </Card>
      <p className="cr-fine">Percent of the position at entry, fees and funding included. Trades under $10 aren’t listed.</p>

      {!me && data.copyable && (
        <FollowSheet leader={profile.name} open={following} onOpenChange={setFollowing} onDone={() => go(socialHref('following'))} />
      )}
      {me && <GoLiveSheet open={live} onOpenChange={setLive} onNavigate={onNavigate} />}
    </motion.div>
  );
}
