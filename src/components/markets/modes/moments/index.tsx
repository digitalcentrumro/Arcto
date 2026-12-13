import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { WalletClient } from 'viem';
import { CalendarClock, CircleAlert, KeyRound, Trash2, X } from 'lucide-react';
import { usePerpsAccount } from '../../../perps-account/account-context';
import { useLiveActivity } from '../../../../lib/markets/live-account';
import { toast } from '../../../ToastProvider';
import ModeShell, { type ModeShellTab, type ShellParts, type ShellStatus } from '../../ModeShell';
import AutoTrading from '../../../perps-app/AutoTrading';
import { loadServerKey, overTradeLimit, serverKeyShown } from '../../../../lib/server-key';
import { modeById } from '../../../../lib/markets/registry';
import { playSound } from '../../../../lib/sound';
import { CLOSE_AFTER_MIN, MOMENT_PACES, MOMENT_USD, OPEN_BEFORE_MIN, upcomingEvents } from '../../../../lib/markets/moments-calendar';
import { marketName } from '../clips/model';
import { momentStatusLabel, openFailed } from './status';
import { hlNetwork } from '../../../../lib/markets/network';
import { errorText, socialFetch, timeLeft } from '../social-api';
import { GoButton, HowList, TicketNote } from '../../ModeTicket';
import { CoinIcon } from '../../../PerpsMarketPicker';
import { Button, IconButton, Kicker, List, Pagination, Row, usePaged } from '../../../ui';
import { Chip, OutcomeWell, RuleCard, RuleChart, RuleGrid, RuleSentence, Track, type LiveState, type RuleDetail } from '../../../automate/parts';
import { Countdown, GlassEmpty, ProductHead } from '../../../automate/identity';
import '../../../../styles/automate.css';
import { useInPreview } from '../../preview-context';
import { clockTime, dayTimeZoned, localizeUtcText, zoneName } from '../../../../lib/time';

/** Moments: a call that opens just before a scheduled event and closes itself after. Runs with the Auto trading key. */
const MODE = modeById('moments')!;
const RISK = 'Fast moves can go either way.';
const API = '/api/markets/moments';
const COINS = ['BTC', 'ETH', 'SOL', 'HYPE'];
type EventRow = { id: string; name: string; at: number; source: string };
type Moment = { id: string; eventId: string | null; label: string; at: number; coin: string; isLong: boolean; usd: number; leverage: number; openBeforeMin: number; closeAfterMin: number; status: string; openedAt: number | null; closedAt: number | null; note: string | null; openedSz?: number | null; closeAttempts?: number };
type View = { events: EventRow[]; moments: Moment[]; autoKey: { available: boolean; active: boolean }; worker: { ok: boolean } };
const STATE: Record<string, LiveState> = { scheduled: 'on', open: 'on', done: 'off', cancelled: 'off', missed: 'warn', failed: 'warn' };
/**
 * Testnet only (owner, 7 Dec 2026): a moment about a quarter of an hour ahead, so opening before and closing after can be
 * watched in one sitting instead of waiting for the next calendar event. The server already takes a moment at any time
 * (no event id); it still needs 10 minutes between scheduling and opening.
 */
const TEST_EVENT_ID = 'testnet-test';
const testMomentAt = (now: number, openBeforeMin: number) => Math.ceil((now + (openBeforeMin + 11) * 60_000) / 60_000) * 60_000;

/** "Wed 9 Dec, 21:00 EET": the reader's own time, with its zone (lib/time.ts). */
const when = (at: number) => dayTimeZoned(at);
/** "23:02" today, else "Tue 8 Dec, 23:02" (viewer's time zone). */
const clock = (at: number, now = Date.now()) => (new Date(at).toDateString() === new Date(now).toDateString()
  ? `${clockTime(at)} ${zoneName(at)}`
  : when(at));
/** A moment's facts on its card: leverage, the most at risk, when it opens / opened, the event, when it closes / closed, size. */
function momentDetails(m: Moment, now: number): RuleDetail[] {
  const opensAt = m.at - m.openBeforeMin * 60_000;
  const closesAt = m.at + m.closeAfterMin * 60_000;
  const lev = MOMENT_PACES.find((p) => p.id === m.leverage)?.label ?? `${m.leverage}x`;
  // A refused open still carries openedAt (the worker claims it first): it never opened.
  const opened = m.openedAt != null && !openFailed(m);
  const closed = m.closedAt != null;
  const ended = m.status === 'cancelled' || m.status === 'missed' || m.status === 'failed';
  return [
    { label: 'Leverage', value: lev },
    { label: 'Can lose', value: `$${m.usd}`, tone: 'down' },
    opened
      ? { label: 'Opened', value: clock(m.openedAt!, now), tone: 'up' }
      : { label: ended ? 'Was to open' : `Opens · ${m.openBeforeMin} min before`, value: clock(opensAt, now), tone: ended ? 'muted' : undefined },
    { label: 'Event', value: clock(m.at, now) },
    closed
      ? { label: 'Closed', value: clock(m.closedAt!, now) }
      : { label: ended ? 'Was to close' : `Closes · ${m.closeAfterMin} min after`, value: clock(closesAt, now), tone: ended ? 'muted' : undefined },
    { label: 'Trade size', value: `$${m.usd * m.leverage}` },
  ];
}
/** Short duration for figures: "1h 15m". */
const dur = (m: number) => (m < 60 ? `${m}m` : m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m / 60}h`);
const mins = (m: number) => (m < 60 ? `${m} min` : m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`);

/** Where a minute sits on the preview (news at 40%; a square-root scale so 5 minutes and 4 hours both read). */
const NEWS_AT = 0.4;
const xOf = (minute: number) => (minute < 0 ? NEWS_AT - 0.32 * Math.sqrt(-minute / 30) : NEWS_AT + 0.52 * Math.sqrt(minute / 240));
/** The preview's still line (21 even steps): quiet before the news, a jump at it, then it settles. */
const WOBBLE = [0, 0.05, -0.03, 0.03, 0, 0.04, -0.02, 0.03, 0.01, 0.04, -0.02, 0.03, -0.04, 0.02, -0.01, 0.03, -0.03, 0.01, -0.02, 0.02, 0];
export const momentLine = (isLong: boolean) => WOBBLE.map((w, i) => {
  const x = i / (WOBBLE.length - 1);
  const jump = x <= NEWS_AT ? 0 : 1 - Math.exp(-(x - NEWS_AT) * 14);
  return 100 + w * 1.4 + (isLong ? 1 : -1) * 2.8 * jump;
});

export default function MomentsMode({ onNavigate, frame }: {
  onNavigate?: (href: string) => void;
  /** Automate (phase 4): the page frames the stage, ticket and tabs itself. Absent: this mode's own page, unchanged. */
  frame?: (parts: ShellParts) => ReactNode;
}) {
  const perps = usePerpsAccount();
  const inPreview = useInPreview();
  const address = perps.signedIn && perps.address ? perps.address.toLowerCase() : null;
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ['moments', address], enabled: Boolean(address), refetchInterval: 30_000, queryFn: () => socialFetch<View>(API) });
  // The server view (rules, worker events) moves when the account trades: read it again as soon as the live account feed
  // sees a fill, instead of waiting for the timer.
  useLiveActivity(address, ['fills'], () => { void query.refetch(); });
  const view = query.data;
  // The Auto key's "Most per trade" counts the trade's full size (amount × leverage): a moment over it is refused when it
  // opens, so the ticket says so before scheduling. Same query (and cache key) as the Auto trading switch below.
  const keyStatus = useQuery({ queryKey: ['arcto', 'server-key', perps.address], queryFn: () => loadServerKey(perps.address!), enabled: Boolean(address && perps.address) && serverKeyShown(), staleTime: 30_000 });
  const tradeLimit = keyStatus.data?.active ? keyStatus.data.limits.maxTradeUsd : null;
  const [eventId, setEventId] = useState<string | null>(null);
  const [coin, setCoin] = useState(() => { const m = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('market'); return m && COINS.includes(m) ? m : 'BTC'; });
  const [isLong, setLong] = useState(true);
  const [usd, setUsd] = useState<number>(25);
  const [leverage, setLeverage] = useState<number>(2);
  const [openBeforeMin, setOpenBefore] = useState<number>(15);
  const [closeAfterMin, setCloseAfter] = useState<number>(60);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = window.setInterval(() => setNow(Date.now()), 30_000); return () => window.clearInterval(id); }, []);
  // Signed out: the public calendar (the same official schedule the server reads), so the page shows what's coming.
  const events: EventRow[] = useMemo(() => {
    const listed = view?.events ?? (address ? [] : [...upcomingEvents(now)]);
    return address && hlNetwork().isTestnet
      ? [{ id: TEST_EVENT_ID, name: 'Test moment', at: testMomentAt(now, openBeforeMin), source: 'Testnet only · opens in about 10 minutes' }, ...listed]
      : listed;
  }, [view, address, now, openBeforeMin]);
  const event = events.find((e) => e.id === eventId) ?? events[0] ?? null;

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['moments'] });
  const schedule = async () => {
    if (busy || !event) return;
    setBusy(true);
    try {
      const timing = event.id === TEST_EVENT_ID ? { eventId: null, at: testMomentAt(Date.now(), openBeforeMin), label: 'Test moment' } : { eventId: event.id };
      await socialFetch(API, { method: 'POST', body: { action: 'schedule', ...timing, coin, isLong, usd, leverage, openBeforeMin, closeAfterMin } });
      playSound('success'); toast('Moment scheduled', 'success'); void refresh();
    } catch (error) { toast(errorText(error), 'error'); } finally { setBusy(false); }
  };
  const cancel = async (id: string) => {
    try { await socialFetch(API, { method: 'POST', body: { action: 'cancel', id } }); toast('Cancelled', 'success'); void refresh(); } catch (error) { toast(errorText(error), 'error'); }
  };
  // A finished moment (done, cancelled, missed, failed) can be removed from the list.
  const remove = async (id: string) => {
    try { await socialFetch(API, { method: 'POST', body: { action: 'remove', id } }); void refresh(); } catch (error) { toast(errorText(error), 'error'); }
  };

  const status: ShellStatus = address && query.isPending ? { kind: 'loading' } : query.isError ? { kind: 'error', onRetry: () => { void query.refetch(); } } : { kind: 'ready' };
  const side = isLong ? 'Up' : 'Down';

  // ---------- Stage: what's next, the trade's window around it, the calendar ----------
  const points = useMemo(() => momentLine(isLong), [isLong]);
  const openAt = xOf(-openBeforeMin);
  const closeAt = Math.min(0.97, xOf(closeAfterMin));
  const timeline = (
    <RuleChart
      points={points}
      accentFrom={openAt}
      kicker="Preview"
      title={`Opens ${mins(openBeforeMin)} before, closes ${mins(closeAfterMin)} after`}
      caption={`the trade opens ${mins(openBeforeMin)} before the news and closes ${mins(closeAfterMin)} after`}
      windows={[{ from: openAt, to: closeAt, label: `${side} $${usd} open` }]}
      lines={[{ at: NEWS_AT, label: 'News' }]}
      marks={[{ at: openAt, label: 'Opens', below: !isLong }, { at: closeAt, label: 'Closes', below: isLong, tone: isLong ? 'up' : 'down' }]}
    />
  );
  const hero = event ? (
    <header className="au-next">
      <div className="au-next-text">
        <Kicker>Next up</Kicker>
        <p className="au-next-name">{event.name}</p>
        <p className="au-next-when">{when(event.at)}</p>
      </div>
      <Countdown to={event.at} />
    </header>
  ) : null;
  const head = <ProductHead product="moments" name="Moments" line="A trade that opens just before big news and closes itself after." />;
  const calendar = events.length > 1 || (address && events.length) ? (
    <section className="au-card" aria-labelledby="au-moments-cal">
      <header className="au-card-head"><div><h2 id="au-moments-cal" className="au-card-title">Coming up</h2><p className="au-card-sub">Official schedules only</p></div></header>
      <List label="Events" topLine>
        {events.map((e) => (
          <Row key={e.id} icon={CalendarClock} selected={e.id === event?.id} onClick={() => { setEventId(e.id); playSound('tick'); }}
            label={e.name} sub={e.source}
            value={new Date(e.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
            valueSub={`in ${timeLeft(e.at, now)}`} />
        ))}
      </List>
    </section>
  ) : null;
  const paused = view && !view.worker.ok && view.moments.some((m) => m.status === 'scheduled' || m.status === 'open');
  const stage = address && !view ? null : events.length ? (
    <div className="au-stage">
      {head}
      {hero}
      {paused && <TicketNote tone="down" icon={CircleAlert} role="status">Moments are paused right now. We’re on it.</TicketNote>}
      {timeline}
      {calendar}
    </div>
  ) : (
    <div className="au-stage">
      {head}
      {timeline}
      <GlassEmpty product="moments" title="No events in the next 30 days" />
    </div>
  );

  // ---------- Ticket: the builder ----------
  const ticket = (
    <div className="au-ticket">
      <RuleSentence label="Your moment">
        Go <Chip label="Side" value={isLong ? 'up' : 'down'} tone={isLong ? 'up' : 'down'} disabled={busy} onChange={(v) => setLong(v === 'up')} options={[{ id: 'up', label: 'Up' }, { id: 'down', label: 'Down' }]} />{' '}
        <Chip label="Amount" value={usd} disabled={busy} onChange={setUsd} options={MOMENT_USD.map((n) => ({ id: n, label: `$${n}`, hint: overTradeLimit(n * leverage, tradeLimit) ? 'Over your trade limit' : undefined }))} /> on{' '}
        <Chip label="Market" value={coin} disabled={busy} onChange={setCoin} options={COINS.map((c) => ({ id: c, label: marketName(c) }))} /> for{' '}
        {event && events.length < 2
          ? <b className="au-sentence-word">{event.name}</b>
          : event
          ? <Chip label="Event" value={event.id} disabled={busy} onChange={setEventId} options={events.map((e) => ({ id: e.id, label: e.name, hint: timeLeft(e.at, now) }))} />
          : <span className="au-sentence-gap">the next event</span>}
      </RuleSentence>

      <div className="au-builder">
        <Track label="Leverage" value={leverage} onChange={setLeverage} disabled={busy} options={MOMENT_PACES.map((p) => ({ id: p.id, label: p.label }))} />
        <Track label="Opens before" value={openBeforeMin} onChange={setOpenBefore} disabled={busy} options={OPEN_BEFORE_MIN.map((n) => ({ id: n, label: mins(n) }))} />
        <Track label="Closes after" value={closeAfterMin} onChange={setCloseAfter} disabled={busy} options={CLOSE_AFTER_MIN.map((n) => ({ id: n, label: mins(n) }))} />
      </div>

      <OutcomeWell
        items={[
          { label: 'Stake', value: `$${usd}` },
          { label: 'Open for', value: dur(openBeforeMin + closeAfterMin) },
          { label: 'Can lose', value: `−$${usd}`, tone: 'down' },
        ]}
        foot="Prices can jump hard at news time."
      />

      {address && overTradeLimit(usd * leverage, tradeLimit) && (
        <TicketNote tone="warn" icon={CircleAlert} role="status">
          This is a ${usd * leverage} trade (${usd} at {leverage}×), more than your Auto trading limit of ${tradeLimit} a trade, so it would be refused when it opens. Pick less, or raise <b>Most per trade</b> under Auto trading below.
        </TicketNote>
      )}
      {!address ? <GoButton onClick={() => { if (!inPreview) perps.login(); }}>{inPreview ? 'Schedule' : 'Sign in'}</GoButton>
        : view?.autoKey.active
          ? <GoButton loading={busy} disabled={!event} onClick={() => { void schedule(); }}>Schedule</GoButton>
          : <TicketNote icon={KeyRound}>{view?.autoKey.available === false ? 'Auto trading isn’t available yet.' : 'Turn on Auto trading below. It opens and closes the trade for you.'}</TicketNote>}
      {perps.address && address && <AutoTrading user={perps.address} withWallet={async <T,>(run: (client: WalletClient) => Promise<T>) => run(await perps.walletClient())} />}
    </div>
  );

  const moments = view?.moments ?? [];
  const momentsPaged = usePaged(moments);
  const tabs: ModeShellTab[] = address ? [{
    id: 'yours', label: 'Yours', count: moments.filter((m) => m.status === 'scheduled' || m.status === 'open').length,
    content: moments.length ? (<>
      <RuleGrid label="Your moments">
        {momentsPaged.items.map((m) => (
          <RuleCard key={m.id} leading={<CoinIcon coin={m.coin} size={22} />}
            state={STATE[m.status] ?? 'off'} stateLabel={momentStatusLabel(m)}
            title={<><b className={m.isLong ? 'is-up' : 'is-down'}>{m.isLong ? 'Up' : 'Down'}</b> {marketName(m.coin)} · <span className="num">${m.usd}</span> for {m.label}</>}
            details={momentDetails(m, now)}
            meta={m.note && m.status !== 'done' && m.status !== 'cancelled' ? localizeUtcText(m.note)
              : m.status === 'scheduled' ? (m.at - m.openBeforeMin * 60_000 <= now ? 'Opening now…' : `Opens in ${timeLeft(m.at - m.openBeforeMin * 60_000, now)}`)
              : m.status === 'open' ? (m.at + m.closeAfterMin * 60_000 <= now ? 'Closing now…' : `Closes in ${timeLeft(m.at + m.closeAfterMin * 60_000, now)}`)
              : when(m.at)}
            actions={m.status === 'scheduled' ? <Button variant="danger" size="sm" icon={X} onClick={() => { void cancel(m.id); }}>Cancel</Button>
              : m.status !== 'open' ? <IconButton icon={Trash2} size="sm" label={`Remove ${marketName(m.coin)} moment`} onClick={() => { void remove(m.id); }} /> : undefined} />
        ))}
      </RuleGrid>
      <Pagination {...momentsPaged.control} label="Your moments pages" />
    </>) : null,
    empty: <GlassEmpty product="moments" title="No moments yet" />,
  }, {
    id: 'rules', label: 'Rules',
    content: (
      <HowList items={[
        'The trade opens at market price before the event, and closes at market price after it.',
        'If we can’t open it before the event starts, nothing is traded.',
        'Prices can jump hard at news time. You can lose the whole amount.',
        'You can cancel any time before it opens. Once open, close it from your positions.',
      ]} />
    ),
  }] : [];

  if (frame) return <>{frame({ stage, ticket, tabs, status, risk: RISK })}</>;
  return <ModeShell mode={MODE} stage={stage} ticket={ticket} tabs={tabs} status={status} risk={RISK} onNavigate={onNavigate} />;
}
