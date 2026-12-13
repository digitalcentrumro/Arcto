import { lazy, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { WalletClient } from 'viem';
import { CircleCheck, CircleDot, CircleX, History, KeyRound, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { ClockCounterClockwise } from '@phosphor-icons/react';
import { PRODUCT_ICONS } from '../../../ui/place-icons';
import { usePerpsAccount } from '../../../perps-account/account-context';
import { useLiveActivity } from '../../../../lib/markets/live-account';
import { toast } from '../../../ToastProvider';
import ModeShell, { type ModeShellTab, type ShellParts, type ShellStatus } from '../../ModeShell';
import AutoTrading from '../../../perps-app/AutoTrading';
import { modeById } from '../../../../lib/markets/registry';
import { playSound } from '../../../../lib/sound';
import { errorText, socialFetch } from '../social-api';
import { GoButton, HowList, TicketNote } from '../../ModeTicket';
import { CoinIcon } from '../../../PerpsMarketPicker';
import { Button, Figure, IconButton, List, Pagination, Row, Skeleton, Stat, usePaged } from '../../../ui';
import { Chip, LiveDot, OutcomeWell, RuleCard, RuleChart, RuleGrid, RuleSentence, Track } from '../../../automate/parts';
import { GlassEmpty, ProductHead } from '../../../automate/identity';
import { LazyChart } from '../../../automate/chart-kit';
import type { ReplayPoint } from './ReplayChart';
import '../../../../styles/automate.css';
import { useInPreview } from '../../preview-context';
import { localizeUtcText } from '../../../../lib/time';

const ReplayChart = lazy(() => import('./ReplayChart'));

/** Autopilot: one-sentence rules run by the worker with the Auto trading key; a 90-day replay shows wins and losses. */
const MODE = modeById('autopilot')!;
const RISK = 'Past results don’t repeat. Rules can lose.';
const API = '/api/markets/autopilot';
const COINS = ['BTC', 'ETH', 'SOL', 'HYPE'];
type Spec = { coin: string; when: 'drops' | 'rises'; movePct: number; isLong: boolean; usd: number; leverage: number; takePct: number; stopPct: number };
type Rule = Spec & { id: string; enabled: boolean; lastFiredAt: number | null; sentence: string };
type Ev = { at: number; ruleId: string; coin: string; ok: boolean; note: string };
type View = { rules: Rule[]; events: Ev[]; autoKey: { available: boolean; active: boolean }; worker: { ok: boolean } };
type Trade = { at: number; entry: number; exit: number; outcome: 'take' | 'stop' | 'open'; pnlUsd: number };
type ReplayView = { sentence: string; replay: { days: number; trades: Trade[]; wins: number; losses: number; pnlUsd: number; worstUsd: number } };
const money = (n: number) => `${n < 0 ? '−' : '+'}$${Math.abs(n).toFixed(2)}`;
const day = (at: number) => new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short' });
const USD_FORMAT = { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'always' } as const;

/** The preview's still line: the coin moves by the rule's %, the rule fires at the turn, the trade heads for its target. */
const PRE = [0, 0.28, 0.12, 0.42, 0.55, 0.5, 0.74, 0.88, 1];
const POST = [0.1, -0.12, 0.22, 0.4, 0.33, 0.62, 0.74];
const FIRE_AT = (PRE.length - 1) / (PRE.length + POST.length - 1);
export function previewLine(spec: Pick<Spec, 'when' | 'movePct' | 'isLong' | 'leverage' | 'takePct' | 'stopPct'>) {
  const sign = spec.when === 'drops' ? -1 : 1;
  const pre = PRE.map((f) => 100 * (1 + (sign * spec.movePct * f) / 100));
  const entry = pre[pre.length - 1];
  const dir = spec.isLong ? 1 : -1;
  const take = entry * (1 + (dir * spec.takePct) / 100 / spec.leverage);
  const stop = entry * (1 - (dir * spec.stopPct) / 100 / spec.leverage);
  const post = POST.map((f) => entry + (take - entry) * f);
  return { points: [...pre, ...post], entry, take, stop };
}

export default function AutopilotMode({ onNavigate, frame }: {
  onNavigate?: (href: string) => void;
  /** Automate (phase 4): the page frames the stage, ticket and tabs itself. Absent: this mode's own page, unchanged. */
  frame?: (parts: ShellParts) => ReactNode;
}) {
  const perps = usePerpsAccount();
  const inPreview = useInPreview();
  const address = perps.signedIn && perps.address ? perps.address.toLowerCase() : null;
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ['autopilot', address], enabled: Boolean(address), refetchInterval: 60_000, queryFn: () => socialFetch<View>(API) });
  // The server view (rules, worker events) moves when the account trades: read it again as soon as the live account feed
  // sees a fill, instead of waiting for the timer.
  useLiveActivity(address, ['fills'], () => { void query.refetch(); });
  const view = query.data;
  const [spec, setSpec] = useState<Spec>({ coin: 'BTC', when: 'drops', movePct: 5, isLong: true, usd: 25, leverage: 2, takePct: 10, stopPct: 5 });
  const set = (patch: Partial<Spec>) => { setSpec((s) => ({ ...s, ...patch })); setShown(null); };
  const [shown, setShown] = useState<ReplayView | null>(null);
  const [busy, setBusy] = useState<'replay' | 'add' | null>(null);
  const [acting, setActing] = useState<string | null>(null);
  // The rule being edited in the ticket (owner, 7 Dec 2026): Save replaces it, Cancel leaves it.
  const [editing, setEditing] = useState<string | null>(null);

  const runReplay = async () => {
    // Explore Arcto's preview shows the button, but a replay runs only on the page itself (owner, 9 Dec 2026).
    if (busy || inPreview) return;
    setBusy('replay');
    try { setShown(await socialFetch<ReplayView>(API, { method: 'POST', body: { action: 'replay', ...spec } })); } catch (error) { toast(errorText(error), 'error'); } finally { setBusy(null); }
  };
  const add = async () => {
    if (busy) return;
    setBusy('add');
    try {
      if (editing) {
        await socialFetch(API, { method: 'POST', body: { action: 'update', id: editing, ...spec } });
        playSound('success'); toast('Rule saved', 'success'); setEditing(null);
        void queryClient.invalidateQueries({ queryKey: ['autopilot'] });
        return;
      }
      await socialFetch(API, { method: 'POST', body: { action: 'add', ...spec } });
      playSound('success'); toast('Rule is on', 'success');
      void queryClient.invalidateQueries({ queryKey: ['autopilot'] });
    } catch (error) { toast(errorText(error), 'error'); } finally { setBusy(null); }
  };
  const act = async (id: string, action: 'pause' | 'resume' | 'remove') => {
    if (acting) return;
    setActing(id);
    try { await socialFetch(API, { method: 'POST', body: { action, id } }); void queryClient.invalidateQueries({ queryKey: ['autopilot'] }); } catch (error) { toast(errorText(error), 'error'); } finally { setActing(null); }
  };

  const status: ShellStatus = address && query.isPending ? { kind: 'loading' } : query.isError ? { kind: 'error', onRetry: () => { void query.refetch(); } } : { kind: 'ready' };

  // ---------- Stage: the rule drawn, then its replay ----------
  const side = spec.isLong ? 'Up' : 'Down';
  const line = useMemo(() => previewLine(spec), [spec]);
  const winUsd = (spec.usd * spec.takePct) / 100;
  const loseUsd = (spec.usd * spec.stopPct) / 100;
  const preview = (
    <RuleChart
      points={line.points}
      accentFrom={FIRE_AT}
      kicker="Preview"
      title={<>{spec.coin} {spec.when} <span className="num">{spec.movePct}%</span>, the rule opens <span className={spec.isLong ? 'is-up' : 'is-down'}>{side}</span> <span className="num">${spec.usd}</span></>}
      caption={`${spec.coin} ${spec.when} ${spec.movePct}% in a day, the rule opens ${side} $${spec.usd} with its target and stop set`}
      levels={[
        { value: line.take, label: `Target ${money(winUsd)}`, tone: 'up' },
        { value: line.entry, label: 'Opens', tone: 'muted' },
        { value: line.stop, label: `Stop ${money(-loseUsd)}`, tone: 'down' },
      ]}
      marks={[{ at: FIRE_AT, label: `Fires · ${side} $${spec.usd}`, below: spec.when === 'drops', live: true }]}
    />
  );

  const r = shown?.replay;
  const replayPoints = useMemo<ReplayPoint[]>(() => {
    if (!r?.trades.length) return [];
    const sorted = [...r.trades].sort((a, b) => a.at - b.at);
    let total = 0;
    const start = sorted[0].at - 86_400_000;
    return [{ at: start, total: 0, pnl: 0, outcome: 'start' }, ...sorted.map((t) => { total += t.pnlUsd; return { at: t.at, total, pnl: t.pnlUsd, outcome: t.outcome }; })];
  }, [r]);
  const replay = (
    <section className="au-card au-replay" aria-labelledby="au-replay-h" aria-busy={busy === 'replay' || undefined}>
      <header className="au-card-head">
        <div>
          <h2 id="au-replay-h" className="au-card-title">Replay</h2>
          <p className="au-card-sub">{r ? `Last ${r.days} days, if this rule had run · fees included` : 'How this rule would have done over the last 90 days'}</p>
        </div>
        {r && <Button variant="quiet" size="sm" icon={RotateCcw} loading={busy === 'replay'} disabled={busy !== null} onClick={() => { void runReplay(); }}>Run again</Button>}
      </header>
      {busy === 'replay' && !r ? (
        <div className="au-replay-sk" aria-hidden="true"><Skeleton height={44} width="40%" /><Skeleton height={180} /></div>
      ) : r ? (
        <>
          <div className="au-replay-stats">
            <Stat size="lg" label="Result" value={<Figure value={r.pnlUsd} format={USD_FORMAT} tone="auto" />} />
            <Stat label="Won · lost" value={<span className="num">{r.wins}<span className="au-dim"> · </span>{r.losses}</span>} />
            <Stat label="Worst trade" value={<span className={`num${r.worstUsd < 0 ? ' is-down' : ''}`}>{money(r.worstUsd)}</span>} />
          </div>
          {r.trades.length ? (
            <>
              <LazyChart height="clamp(180px, 16vw, 240px)" label="Loading the replay chart" className="au-replay-chart">
                <ReplayChart points={replayPoints} />
              </LazyChart>
              <List label="Replay trades" topLine className="au-replay-trades">
                {r.trades.slice(-6).reverse().map((t) => (
                  <Row key={t.at} icon={t.outcome === 'take' ? CircleCheck : t.outcome === 'stop' ? CircleX : CircleDot}
                    label={day(t.at)} sub={t.outcome === 'take' ? 'Hit target' : t.outcome === 'stop' ? 'Stopped' : 'Still open'}
                    value={money(t.pnlUsd)} valueSub={<span className="num">{t.entry.toPrecision(5)} → {t.exit.toPrecision(5)}</span>}
                    tone={t.pnlUsd < 0 ? 'down' : 'up'} />
                ))}
              </List>
            </>
          ) : <GlassEmpty product="autopilot" title="It wouldn’t have traded" />}
        </>
      ) : (
        <GlassEmpty size="sm" icon={ClockCounterClockwise} className="au-replay-empty" title="See every trade it would have made, wins and losses"
          action={<Button variant="secondary" icon={History} className={inPreview ? 'is-preview-inert' : undefined} tabIndex={inPreview ? -1 : undefined} loading={busy === 'replay'} disabled={busy !== null} onClick={() => { void runReplay(); }}>Replay last 90 days</Button>} />
      )}
    </section>
  );
  const onCount = view?.rules.filter((x) => x.enabled).length ?? 0;
  const head = (
    <ProductHead product="autopilot" name="Autopilot" line="Rules that open a trade for you when a coin moves."
      aside={address && view ? <LiveDot state={onCount ? (view.worker.ok ? 'on' : 'waiting') : 'off'}>{onCount ? `${onCount} ${onCount === 1 ? 'rule' : 'rules'} on` : 'No rules on'}</LiveDot> : undefined} />
  );
  const stage = <div className="au-stage">{head}{preview}{replay}</div>;

  // ---------- Ticket: the builder ----------
  const keyOn = Boolean(view?.autoKey.active);
  const ticket = (
    <div className="au-ticket">
      <RuleSentence>
        When <Chip label="Market" value={spec.coin} onChange={(coin) => set({ coin })} options={COINS.map((c) => ({ id: c, label: c }))} />{' '}
        <Chip label="When it" value={spec.when} onChange={(when) => set({ when })} options={[{ id: 'drops' as const, label: 'drops' }, { id: 'rises' as const, label: 'rises' }]} />{' '}
        <Chip label="By, in a day" value={spec.movePct} onChange={(movePct) => set({ movePct })} options={[3, 5, 10].map((n) => ({ id: n, label: `${n}%` }))} />{' '}
        in a day, open{' '}
        <Chip label="Side" value={spec.isLong ? 'up' : 'down'} tone={spec.isLong ? 'up' : 'down'} onChange={(v) => set({ isLong: v === 'up' })} options={[{ id: 'up', label: 'Up' }, { id: 'down', label: 'Down' }]} />{' '}
        <Chip label="Amount" value={spec.usd} onChange={(usd) => set({ usd })} options={[25, 50, 100].map((n) => ({ id: n, label: `$${n}` }))} />
      </RuleSentence>

      <div className="au-builder">
        <Track label="Leverage" value={spec.leverage} onChange={(leverage) => set({ leverage })} options={[{ id: 2, label: 'Easy 2×' }, { id: 5, label: 'Steady 5×' }]} />
        <Track label="Target" hint={<span className="num is-up">{money(winUsd)}</span>} value={spec.takePct} onChange={(takePct) => set({ takePct })} options={[5, 10, 20].map((n) => ({ id: n, label: `+${n}%` }))} />
        <Track label="Stop" hint={<span className="num is-down">{money(-loseUsd)}</span>} value={spec.stopPct} onChange={(stopPct) => set({ stopPct })} options={[3, 5, 10].map((n) => ({ id: n, label: `−${n}%` }))} />
      </div>

      <OutcomeWell
        items={[
          { label: 'Stake', value: `$${spec.usd}` },
          { label: 'At target', value: money(winUsd), tone: 'up' },
          { label: 'At stop', value: money(-loseUsd), tone: 'down' },
        ]}
        foot="Plus fees. A fast move can stop lower."
      />

      {!address ? <GoButton onClick={() => { if (!inPreview) perps.login(); }}>{inPreview ? 'Turn on rule' : 'Sign in'}</GoButton>
        : editing ? <>
          <GoButton loading={busy === 'add'} onClick={() => { void add(); }}>Save changes</GoButton>
          <Button variant="quiet" size="sm" block onClick={() => setEditing(null)}>Cancel</Button>
        </>
        : keyOn ? <GoButton loading={busy === 'add'} onClick={() => { void add(); }}>Turn on rule</GoButton>
          : <TicketNote icon={KeyRound}>{view?.autoKey.available === false ? 'Auto trading isn’t available yet.' : 'Turn on Auto trading below to run rules.'}</TicketNote>}
      {perps.address && address && <AutoTrading user={perps.address} withWallet={async <T,>(run: (client: WalletClient) => Promise<T>) => run(await perps.walletClient())} />}
    </div>
  );

  const rules = view?.rules ?? [];
  const events = view?.events ?? [];
  const eventsPaged = usePaged(events);
  const workerOk = view?.worker.ok !== false;
  const tabs: ModeShellTab[] = address ? [{
    id: 'rules', label: 'Your rules', count: rules.filter((x) => x.enabled).length,
    content: rules.length ? (
      <RuleGrid label="Your rules">
        {rules.map((x) => (
          <RuleCard key={x.id} glyph={PRODUCT_ICONS.autopilot}
            state={!x.enabled ? 'off' : workerOk ? 'on' : 'waiting'}
            stateLabel={!x.enabled ? 'Paused' : workerOk ? 'Watching' : 'Waiting, we’re on it'}
            title={x.sentence}
            meta={x.lastFiredAt ? `Last fired ${day(x.lastFiredAt)}` : 'Hasn’t fired yet'}
            checked={x.enabled} switchLabel={`Rule on: ${x.sentence}`}
            onCheckedChange={(on) => { void act(x.id, on ? 'resume' : 'pause'); }}
            actions={(
              <>
                <IconButton icon={Pencil} label="Edit" tooltip size="sm" active={editing === x.id} onClick={() => {
                  setEditing(x.id); setShown(null); playSound('tap');
                  setSpec({ coin: x.coin, when: x.when, movePct: x.movePct, isLong: x.isLong, usd: x.usd, leverage: x.leverage, takePct: x.takePct, stopPct: x.stopPct });
                }} />
                <IconButton icon={Trash2} label="Remove" tooltip size="sm" tone="danger" disabled={acting === x.id} onClick={() => { if (editing === x.id) setEditing(null); void act(x.id, 'remove'); }} />
              </>
            )} />
        ))}
      </RuleGrid>
    ) : null,
    empty: <GlassEmpty product="autopilot" title="No rules yet" />,
  }, {
    id: 'activity', label: 'Activity', count: events.length,
    content: events.length ? (<>
      <List label="Activity">
        {eventsPaged.items.map((e, i) => (
          <Row key={`${e.at}-${i}`} leading={<CoinIcon coin={e.coin} size={24} />} label={e.coin}
            sub={new Date(e.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
            value={<span className="au-note">{localizeUtcText(e.note)}</span>} tone={e.ok ? 'up' : 'down'} />
        ))}
      </List>
      <Pagination {...eventsPaged.control} label="Activity pages" />
    </>) : null,
    empty: <GlassEmpty product="autopilot" title="Nothing has fired yet" />,
  }, {
    id: 'how', label: 'Rules',
    content: (
      <HowList items={[
        'Each rule checks the 24-hour move once a minute and fires at most once a day.',
        'It opens at market price with your target and stop already set.',
        'Your Auto trading limits apply. Pause or remove a rule any time.',
        'The replay uses 4-hour prices and fees. Real fills can be worse.',
      ]} />
    ),
  }] : [];

  if (frame) return <>{frame({ stage, ticket, tabs, status, risk: RISK })}</>;
  return <ModeShell mode={MODE} stage={stage} ticket={ticket} tabs={tabs} status={status} risk={RISK} onNavigate={onNavigate} />;
}
