import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { WalletClient } from 'viem';
import { usePerpsAccount } from '../../../perps-account/account-context';
import { useLiveActivity } from '../../../../lib/markets/live-account';
import { toast } from '../../../ToastProvider';
import ModeShell, { type ModeShellTab, type ShellParts, type ShellStatus } from '../../ModeShell';
import AutoTrading from '../../../perps-app/AutoTrading';
import { RENEW_FROM_DAYS, loadServerKey, serverKeyShown } from '../../../../lib/server-key';
import { modeById } from '../../../../lib/markets/registry';
import { playSound } from '../../../../lib/sound';
import { marketName } from '../clips/model';
import { errorText, socialFetch } from '../social-api';
import { GoButton, HowList, TicketNote } from '../../ModeTicket';
import { TRADE_PATH } from '../../../../lib/markets/trade-path';
import { CoinIcon } from '../../../PerpsMarketPicker';
import { Button, List, Pagination, Row, usePaged } from '../../../ui';
import { CircleAlert, Clock, KeyRound } from 'lucide-react';
import { Chip, LiveDot, Meter, OutcomeWell, RuleChart, RuleSentence } from '../../../automate/parts';
import { GhostCoin, GlassEmpty, ProductHead, SignedOutPreview } from '../../../automate/identity';
import '../../../../styles/automate.css';
import { useInPreview } from '../../preview-context';
import { localizeUtcText, utcMomentLocal } from '../../../../lib/time';

/**
 * Lifeline: when a call's price comes within X% of its end (liquidation), add $Y from the free balance, at most N
 * times a day. Runs on the server with the Auto trading key (turned on below, with its own limits).
 */
const MODE = modeById('lifeline')!;
const RISK = 'Rescue money can be lost too.';
const API = '/api/markets/lifeline';
/** The preview's still line: the price slides toward the end, money is added inside the zone, the trade recovers. */
const END = 90;
const ENDS_AFTER = 86.5;
export const lifelineLine = (nearPct: number) => {
  const zoneTop = END * (1 + nearPct / 100);
  const low = END + (zoneTop - END) * 0.35;
  return [100, 99.2, 99.6, 98.1, 97.4, 96.2, 95.6, zoneTop + 0.6, low + 0.5, low, low + 0.4, low + 1.4, low + 2.6, low + 2.1, low + 3.4, low + 4.6];
};
const RESCUE_AT = 9 / 15;
/** The meter's full scale: a trade further than this from its end reads as "plenty of room". */
const ROOM_MAX = 25;
type Rule = { enabled: boolean; nearPct: number; addUsd: number; perDay: number };
/** The rescue amounts offered. */
const RESCUE_USD = [10, 25, 50, 100] as const;
/** A rescue above Auto trading's per-trade limit is always refused (null limit: Auto trading off or unknown → no warning). */
export const rescueOverLimit = (addUsd: number, maxTradeUsd: number | null) => maxTradeUsd != null && Number.isFinite(maxTradeUsd) && addUsd > maxTradeUsd;
type Call = { coin: string; isLong: boolean; isolated: boolean; liqPx: number | null; mid: number | null; distancePct: number | null };
type Event = { at: number; coin: string; usd: number; ok: boolean; note: string };
type View = { rule: Rule; events: Event[]; calls: Call[]; partial: boolean; autoKey: { available: boolean; active: boolean; daysLeft: number | null }; worker: { ok: boolean } };

export default function LifelineMode({ onNavigate, frame }: {
  onNavigate?: (href: string) => void;
  /** Automate (phase 4): the page frames the stage, ticket and tabs itself. Absent: this mode's own page, unchanged. */
  frame?: (parts: ShellParts) => ReactNode;
}) {
  const perps = usePerpsAccount();
  const inPreview = useInPreview();
  const address = perps.signedIn && perps.address ? perps.address.toLowerCase() : null;
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ['lifeline', address], enabled: Boolean(address), refetchInterval: 30_000, queryFn: () => socialFetch<View>(API) });
  // The server view (rules, worker events) moves when the account trades: read it again as soon as the live account feed
  // sees a fill, instead of waiting for the timer.
  useLiveActivity(address, ['fills'], () => { void query.refetch(); });
  const view = query.data;
  const [rule, setRule] = useState<Rule | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (view && !rule) setRule(view.rule); }, [view, rule]);
  const r = rule ?? view?.rule ?? { enabled: false, nearPct: 3, addUsd: 25, perDay: 3 };

  const save = async (next: Rule) => {
    if (busy) return;
    setBusy(true);
    try {
      const body = await socialFetch<{ rule: Rule }>(API, { method: 'POST', body: { rule: next } });
      setRule(body.rule);
      playSound(next.enabled ? 'success' : 'tap');
      toast(next.enabled ? 'Lifeline is on' : (view?.rule.enabled ? 'Lifeline is off' : 'Saved'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['lifeline'] });
    } catch (error) { toast(errorText(error), 'error'); } finally { setBusy(false); }
  };
  const change = (patch: Partial<Rule>) => { const next = { ...r, ...patch }; setRule(next); if (view?.rule.enabled) void save(next); };

  // Every rescue counts against Auto trading's "Most per trade" (server-key serverAddMargin): one above it is always
  // refused. The same query (and cache key) as the Auto trading switch below, so a limit change shows here at once.
  const keyStatus = useQuery({ queryKey: ['arcto', 'server-key', perps.address], queryFn: () => loadServerKey(perps.address!), enabled: Boolean(address && perps.address) && serverKeyShown(), staleTime: 30_000 });
  const tradeLimit = keyStatus.data?.active ? keyStatus.data.limits.maxTradeUsd : null;
  const overLimit = Boolean(address) && rescueOverLimit(r.addUsd, tradeLimit);

  const status: ShellStatus = address && query.isPending ? { kind: 'loading' } : query.isError ? { kind: 'error', onRetry: () => { void query.refetch(); } } : { kind: 'ready' };
  const calls = view?.calls ?? [];
  const callsPaged = usePaged(calls);
  const on = Boolean(view?.rule.enabled);
  const workerOk = view?.worker.ok !== false;

  // ---------- Stage ----------
  const points = useMemo(() => lifelineLine(r.nearPct), [r.nearPct]);
  const preview = (
    <RuleChart
      points={points}
      accentFrom={RESCUE_AT}
      kicker="Preview"
      title={<>Within <span className="num">{r.nearPct}%</span> of the end, add <span className="num">${r.addUsd}</span></>}
      caption={`the price falls near where the trade would end; Lifeline adds $${r.addUsd}, which moves the end further away`}
      zones={[{ from: END, to: END * (1 + r.nearPct / 100), label: `Rescue zone · ${r.nearPct}%`, tone: 'down' }]}
      levels={[{ value: END, label: 'Would end', tone: 'down' }, { value: ENDS_AFTER, label: 'Ends after', tone: 'up' }]}
      marks={[{ at: RESCUE_AT, label: `+$${r.addUsd} added`, below: true, live: true }]}
    />
  );
  const trades = calls.length ? (
    <section className="au-card" aria-labelledby="au-lifeline-trades">
      <header className="au-card-head">
        <div>
          <h2 id="au-lifeline-trades" className="au-card-title">Your trades</h2>
          <p className="au-card-sub">{view?.partial ? 'Prices are busy. Showing again shortly.' : 'Room before each would end'}</p>
        </div>
        <LiveDot state={!on ? 'off' : workerOk ? 'on' : 'waiting'}>{!on ? 'Not protected' : workerOk ? `Rescued within ${r.nearPct}%` : 'Paused, we’re on it'}</LiveDot>
      </header>
      <List label="Your trades" topLine className="au-calls">
        {callsPaged.items.map((c) => {
          const near = c.distancePct != null && c.distancePct <= r.nearPct;
          return (
            <Row key={c.coin} leading={<CoinIcon coin={c.coin} size={28} />}
              label={<><b className={c.isLong ? 'is-up' : 'is-down'}>{c.isLong ? 'Up' : 'Down'}</b> {marketName(c.coin)}</>}
              sub={c.isolated ? <span className="num">{c.liqPx ? `Ends at ${c.liqPx.toPrecision(5)}` : 'No end price'}</span> : 'Not isolated · not covered'}
              value={c.distancePct == null ? '–' : `${c.distancePct.toFixed(1)}% away`}
              tone={near ? 'down' : 'default'}
              trailing={<span className="au-room"><Meter value={c.distancePct} max={ROOM_MAX} danger={r.nearPct} label={`${marketName(c.coin)}: room before it would end`} /></span>} />
          );
        })}
      </List>
      <Pagination {...callsPaged.control} label="Your trades pages" />
    </section>
  ) : address && view ? (
    <section className="au-card">
      <GlassEmpty product="lifeline" title="No open trades to protect"
        action={onNavigate ? <Button variant="secondary" onClick={() => onNavigate(TRADE_PATH)}>Open a trade</Button> : undefined} />
    </section>
  ) : null;
  const head = (
    <ProductHead product="lifeline" name="Lifeline" line="Adds money to a trade before it would end, while you’re away."
      aside={address && view ? <LiveDot state={!on ? 'off' : workerOk ? 'on' : 'waiting'}>{on ? 'On' : 'Off'}</LiveDot> : undefined} />
  );
  const stage = address && !view ? null : !address ? (
    <div className="au-stage">
      {head}
      {preview}
      <SignedOutPreview product="lifeline" title="See how much room each trade has"
        line="Every open trade, how close it is to its end, and what Lifeline would add."
        onSignIn={() => perps.login()}
        rows={[
          { lead: <GhostCoin letter="B" />, label: 'Up BTC', sub: 'Ends at 61,240', meter: 0.72, value: '18.0% away' },
          { lead: <GhostCoin letter="E" />, label: 'Down ETH', sub: 'Ends at 3,912', meter: 0.36, value: '9.1% away' },
          { lead: <GhostCoin letter="H" />, label: 'Up HYPE', sub: 'Ends at 31.80', meter: 0.1, value: '2.4% away', tone: 'down' },
        ]} />
    </div>
  ) : (
    <div className="au-stage">
      {head}
      {on && !workerOk && <TicketNote tone="down" icon={CircleAlert} role="status">Lifeline is paused right now. We’re on it.</TicketNote>}
      {preview}
      {trades}
    </div>
  );

  // ---------- Ticket ----------
  const ticket = (
    <div className="au-ticket">
      <RuleSentence label="Your lifeline">
        When a trade is within{' '}
        <Chip label="When within" value={r.nearPct} disabled={busy} onChange={(nearPct) => change({ nearPct })} options={[2, 3, 5].map((n) => ({ id: n, label: `${n}%` }))} /> of its end, add{' '}
        <Chip label="Add" value={r.addUsd} disabled={busy} onChange={(addUsd) => change({ addUsd })} options={RESCUE_USD.map((n) => ({ id: n, label: `$${n}`, hint: rescueOverLimit(n, tradeLimit) ? 'Over your trade limit' : undefined }))} />, at most{' '}
        <Chip label="At most" value={r.perDay} disabled={busy} onChange={(perDay) => change({ perDay })} options={[1, 3, 5].map((n) => ({ id: n, label: `${n}×` }))} /> a day.
      </RuleSentence>

      <OutcomeWell
        items={[
          { label: 'Each rescue', value: `$${r.addUsd}` },
          { label: 'Most a day', value: `$${r.addUsd * r.perDay}` },
          { label: 'Status', value: <LiveDot state={!address ? 'off' : on ? (workerOk ? 'on' : 'waiting') : 'off'}>{on ? 'On' : 'Off'}</LiveDot> },
        ]}
        foot={`From your free balance. It never takes money out. A day starts at ${utcMomentLocal()}.`}
      />

      {!address ? <GoButton onClick={() => { if (!inPreview) perps.login(); }}>{inPreview ? 'Turn on Lifeline' : 'Sign in'}</GoButton>
        : view?.autoKey.active
          ? view.rule.enabled
            ? <Button variant="secondary" size="lg" block className="mt-go" loading={busy} onClick={() => { void save({ ...r, enabled: false }); }}>Turn off Lifeline</Button>
            : <GoButton loading={busy} onClick={() => { void save({ ...r, enabled: true }); }}>Turn on Lifeline</GoButton>
          : <>
            <TicketNote icon={KeyRound}>{view?.autoKey.available === false ? 'Auto trading isn’t available yet.' : view?.rule.enabled ? 'Lifeline is on but waits for Auto trading below.' : 'Turn on Auto trading below. It runs Lifeline while you’re away.'}</TicketNote>
            {/* A rule saved as on can always be turned off (it needs no trading key); otherwise it would start again
                silently the day Auto trading comes back (owner, 7 Dec 2026). */}
            {view?.rule.enabled && <Button variant="secondary" size="lg" block className="mt-go" loading={busy} onClick={() => { void save({ ...r, enabled: false }); }}>Turn off Lifeline</Button>}
          </>}
      {overLimit && (
        <TicketNote tone="warn" icon={CircleAlert} role="status">
          ${r.addUsd} is more than your Auto trading limit of ${tradeLimit} a trade, so each rescue would be refused. Pick a smaller amount, or raise <b>Most per trade</b> under Auto trading below.
        </TicketNote>
      )}
      {view?.autoKey.active && view.autoKey.daysLeft != null && view.autoKey.daysLeft <= RENEW_FROM_DAYS && <TicketNote tone="warn" icon={Clock}>Auto trading ends in {view.autoKey.daysLeft} {view.autoKey.daysLeft === 1 ? 'day' : 'days'}. Tap Renew under Auto trading below.</TicketNote>}
      {perps.address && address && <AutoTrading user={perps.address} withWallet={async <T,>(run: (client: WalletClient) => Promise<T>) => run(await perps.walletClient())} />}
    </div>
  );

  const events = view?.events ?? [];
  const eventsPaged = usePaged(events);
  const tabs: ModeShellTab[] = address ? [{
    id: 'rescues', label: 'Rescues', count: events.filter((e) => e.ok).length,
    content: events.length ? (<>
      <List label="Rescues">
        {eventsPaged.items.map((e, i) => (
          <Row key={`${e.at}-${i}`} leading={<CoinIcon coin={e.coin} size={24} />} label={marketName(e.coin)}
            sub={new Date(e.at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}
            value={e.ok ? `+$${e.usd}` : <span className="au-note">{localizeUtcText(e.note)}</span>}
            valueSub={e.ok ? e.note : undefined}
            tone={e.ok ? 'up' : 'down'} />
        ))}
      </List>
      <Pagination {...eventsPaged.control} label="Rescues pages" />
    </>) : null,
    empty: <GlassEmpty product="lifeline" title="No rescues yet" />,
  }, {
    id: 'rules', label: 'Rules',
    content: (
      <HowList items={[
        'Only trades you opened in Arcto, with isolated margin, are covered.',
        'When the price comes within your % of where the trade would end, we add your amount from your free balance.',
        'Your Auto trading limits apply too. It never takes money out and never closes a trade.',
        'Adding money moves the end further away. It can still end, and the added money is lost with it.',
      ]} />
    ),
  }] : [];

  if (frame) return <>{frame({ stage, ticket, tabs, status, risk: RISK })}</>;
  return <ModeShell mode={MODE} stage={stage} ticket={ticket} tabs={tabs} status={status} risk={RISK} onNavigate={onNavigate} />;
}
