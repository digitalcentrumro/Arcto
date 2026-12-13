import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import GlassEmpty from '../positions/GlassEmpty';
import { motion } from 'motion/react';
import { CalendarDays, FileText, Rows3, Sparkles } from 'lucide-react';
import { CloudSlash } from '@phosphor-icons/react';
import { PLACE_ICONS } from '../ui/place-icons';
import { HISTORY_TABS, historyTabFrom, historyTabMode, type HistoryTab } from '../../lib/markets/history-path';
import { modeById, modeHome } from '../../lib/markets/registry';
import { POSITIONS_PATH } from '../../lib/markets/places';
import { useMotionPreset } from '../../lib/motion';
import { playSound } from '../../lib/sound';
import { usePerpsAccount } from '../perps-account/account-context';
import { setQueryParam, useModeView } from '../markets/modes/calls/parts';
import {
  daysOf, dayLabel, filterTrades, localDayKey, modeOptions, tradeYears, type ModeFilter,
} from '../markets/modes/logbook/insights';
import { historyLine, updatedLabel, useArchiveSync, useAutoSync } from '../markets/modes/logbook/sync';
import { onLive } from '../../lib/live-events';
import { Button, Card, PageHeader, Skeleton, TabPanel, Tabs } from '../ui';
import CalendarTab from './CalendarTab';
import HistoryHero from './HistoryHero';
import InsightsTab from './InsightsTab';
import { Foot, YearStepper } from './parts';
import TaxTab from './TaxTab';
import TradesTab from './TradesTab';
import { useLogbook, useStatement, useStatementCurrency } from './use-history';
import '../../styles/history.css';

/**
 * History (v2 step 2: Logbook + Tax pack merged), /history?tab=trades|calendar|insights|tax on the app site.
 *
 *   Trades    the year's closed trades (rows) and the picked one with its note and mood (Logbook)
 *   Calendar  the year as a heatmap of results by day; a day → its trades (Logbook)
 *   Insights  net, win rate, hold, best hour, best / worst trade, fees, funding; by month and by mode (Logbook)
 *   Tax       the year's statement: totals, lines, CSV and PDF (Tax pack; same API and files)
 *
 * One year for every tab (‹ 2026 › in the header). Reads only the signed-in Space; places no orders. The old pages
 * (/logbook, /tax-pack) 301 here, every param kept. The open tab is written to ?tab= without a new history entry.
 */

/** Sends mode_view once per product shown (Logbook for the first three tabs, Tax pack for Tax). */
function ModeView({ mode }: { mode: 'logbook' | 'taxpack' }) {
  useModeView(mode);
  return null;
}

const TAB_ICONS = { trades: Rows3, calendar: CalendarDays, insights: Sparkles, tax: FileText } as const;

/** Loading: the year hero and the table, drawn in their real shapes (figure, chart line, week strip, rows), so the page
 *  reads as "arriving", never as empty cards. */
export function PanelSkeleton() {
  return (
    <div className="hs-skeleton hs-stack" aria-busy="true" aria-label="Loading your history">
      <div className="hs-hero-grid">
        <Card padding="none" className="hs-hero is-loading">
          <div className="hs-hero-top">
            <div className="hs-hero-figures">
              <span className="hs-label">Net this year</span>
              <Skeleton width={240} height={48} />
              <span className="hs-skeleton-facts"><Skeleton width={56} height={30} /><Skeleton width={56} height={30} /><Skeleton width={56} height={30} /></span>
            </div>
            <svg className="hs-skeleton-chart" viewBox="0 0 400 120" preserveAspectRatio="none" aria-hidden="true">
              <path d="M0 110 C40 100 70 84 110 88 S180 66 220 62 S300 40 340 34 S380 20 400 16" />
            </svg>
          </div>
          <div className="hs-strip-wrap">
            <span className="hs-label">Week by week</span>
            <span className="hs-skeleton-strip" aria-hidden="true">{Array.from({ length: 52 }, (_, i) => <i key={i} />)}</span>
          </div>
        </Card>
        <div className="hs-hero-side">
          {['Best trade', 'Biggest loss'].map((title) => (
            <Card key={title} padding="none" className="hs-tc is-loading">
              <span className="hs-tc-head"><Skeleton width={28} height={28} /><span className="hs-tc-title">{title}</span></span>
              <span className="hs-tc-medal"><Skeleton shape="circle" width={52} /></span>
              <span className="hs-tc-result"><Skeleton width={140} height={32} /></span>
              <span className="hs-tc-meta"><Skeleton width={160} height={13} /></span>
            </Card>
          ))}
        </div>
      </div>
      <Card padding="none" className="hs-skeleton-rows">
        <div className="hs-skeleton-head" aria-hidden="true"><span>Trade</span><span>Closed</span><span>Held</span><span>Result</span></div>
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="hs-skeleton-row"><Skeleton shape="circle" width={28} /><Skeleton width={120} height={14} /><Skeleton width={70} height={14} className="hs-skeleton-end" /><Skeleton width={80} height={14} /></div>
        ))}
      </Card>
    </div>
  );
}

export default function HistoryPage({ onNavigate, initialTab }: { onNavigate: (href: string) => void; initialTab?: HistoryTab }) {
  const perps = usePerpsAccount();
  const [tab, setTab] = useState<HistoryTab>(() => initialTab ?? (typeof window === 'undefined' ? 'trades' : historyTabFrom(window.location.search)));
  // The statement loads the first time Tax opens, then follows the year and currency.
  const [taxSeen, setTaxSeen] = useState(tab === 'tax');
  const rise = useMotionPreset('rise');

  const pick = (next: HistoryTab) => {
    if (next === tab) return;
    setTab(next);
    if (next === 'tax') setTaxSeen(true);
    setQueryParam('tab', next === 'trades' ? null : next);
    playSound('tick');
  };

  const logbook = useLogbook(perps.signedIn, perps.address);
  const [currency, pickCurrency, setCurrency] = useStatementCurrency();
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear);
  const tax = useStatement(perps.signedIn && taxSeen, perps.address, year, currency, setCurrency);

  const after = useCallback(() => {
    void logbook.load();
    if (taxSeen) void tax.load();
  }, [logbook.load, tax.load, taxSeen]); // eslint-disable-line react-hooks/exhaustive-deps
  const { sync, syncing, message: syncMessage } = useArchiveSync(after);
  useAutoSync(perps.signedIn, sync);
  // The live channel: the archive took new fills (worker) → the list reads again.
  useEffect(() => onLive('history', after), [after]);

  const data = logbook.data;
  const trades = useMemo(() => data?.trades ?? [], [data]);
  const years = useMemo(() => [...new Set([...tradeYears(trades, thisYear), ...(tax.statement?.years ?? [])])].sort((a, b) => b - a), [trades, thisYear, tax.statement]);
  const [mode, setMode] = useState<ModeFilter>('all');
  const [day, setDay] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const yearTrades = useMemo(() => filterTrades(trades, year, 'all'), [trades, year]);
  const modes = useMemo(() => modeOptions(yearTrades), [yearTrades]);
  const activeMode = modes.includes(mode) ? mode : 'all';
  const inView = useMemo(() => filterTrades(trades, year, activeMode), [trades, year, activeMode]);
  const days = useMemo(() => daysOf(inView), [inView]);
  const listed = useMemo(() => (day ? inView.filter((t) => localDayKey(t.closedAt) === day) : inView).slice().reverse(), [inView, day]);
  const selected = listed.find((t) => t.id === selectedId) ?? listed[0] ?? null;

  useEffect(() => { setDay(null); }, [year, mode]);

  const pickDay = (key: string | null) => { setDay(key); setSelectedId(null); };
  const openTrade = (id: string) => { setSelectedId(id); pick('trades'); };

  const multiSpace = perps.wallets.length > 1 && perps.walletName;
  const header = (
    <PageHeader
      kicker={multiSpace ? <>Account · {perps.walletName}</> : 'Account'}
      title="History"
      lead="Every closed trade, what it says, and your tax year."
      actions={perps.signedIn ? <YearStepper year={year} years={years} onChange={setYear} /> : undefined}
    />
  );

  /* ---------- Signed out / loading ---------- */

  if (!perps.ready) {
    return <div className="hs-page">{header}<PanelSkeleton /></div>;
  }
  if (!perps.signedIn) {
    return (
      <div className="hs-page">
        {header}
        <Card padding="none" className="hs-signin">
          <div className="hs-ghost" aria-hidden="true">
            <svg viewBox="0 0 600 120" preserveAspectRatio="none"><path d="M0 104 C60 96 90 70 140 78 S220 60 260 64 S340 40 380 46 S470 22 520 26 S580 12 600 10" /></svg>
            {[0, 1, 2].map((row) => <div key={row} className="hs-ghost-row"><i className="is-round" /><i style={{ width: 96 }} /><i style={{ width: 70 }} /><i className="is-end" /></div>)}
          </div>
          <GlassEmpty icon={PLACE_ICONS.history} hue="history" title="Sign in to see every closed trade, your results by day and your tax year."
            action={<Button variant="primary" size="lg" onClick={() => perps.login()}>Sign in</Button>} />
        </Card>
      </div>
    );
  }

  const retry = (load: () => Promise<void>) => <Button variant="secondary" onClick={() => { void load(); }}>Try again</Button>;
  const logbookBody = (body: () => ReactNode) => {
    if (logbook.loading && !data) return <PanelSkeleton />;
    if (logbook.failed && !data) return <Card padding="none"><GlassEmpty icon={CloudSlash} hue="var(--text-3)" title="Couldn’t load your trades" action={retry(logbook.load)} /></Card>;
    return body();
  };

  const footItems: ReactNode[] = tab === 'tax'
    ? [
      tax.statement ? <>Times in UTC · perps only{tax.statement.network === 'testnet' ? ' · testnet' : ''}</> : null,
      tax.statement ? <>Built <span className="num">{updatedLabel(tax.statement.generatedAt)}</span></> : null,
    ]
    : [
      data ? historyLine(data.archive.completeness) : null,
      data?.fillsCapped && data.from ? <>From <span className="num">{dayLabel(localDayKey(data.from))} {new Date(data.from).getFullYear()}</span>: newest 250,000 fills</> : null,
      data?.archive.lastSyncAt ? <>Updated <span className="num">{updatedLabel(data.archive.lastSyncAt)}</span></> : null,
      data && data.open > 0 ? <Button variant="quiet" size="sm" onClick={() => onNavigate(POSITIONS_PATH)}><span className="num">{data.open}</span> open</Button> : null,
      data?.network === 'testnet' ? 'Testnet' : null,
    ];

  const panel = (id: HistoryTab, body: ReactNode) => (
    <TabPanel value={id} className="hs-panel">
      <motion.div key={id} {...rise}>{body}</motion.div>
    </TabPanel>
  );

  return (
    <div className="hs-page">
      <ModeView key={historyTabMode(tab)} mode={historyTabMode(tab)} />
      {header}
      {data && inView.length > 0 && <HistoryHero year={year} trades={inView} days={days} onOpenTrade={openTrade} />}
      <Tabs
        label="History"
        value={tab}
        onValueChange={pick}
        className="hs-tabs"
        items={HISTORY_TABS.map((entry) => ({
          value: entry.id,
          label: entry.label,
          icon: TAB_ICONS[entry.id],
          count: entry.id === 'trades' && data ? inView.length : undefined,
        }))}
      >
        {panel('trades', logbookBody(() => (
          <TradesTab
            listed={listed} notes={data?.notes ?? {}} selected={selected} onSelect={setSelectedId}
            day={day} onClearDay={() => pickDay(null)} mode={activeMode} modes={modes} onMode={setMode}
            truncated={Boolean(data?.truncated)} year={year} onSaved={logbook.putNote}
            onTrade={() => onNavigate(modeHome(modeById('calls')!))}
          />
        )))}
        {panel('calendar', logbookBody(() => (
          <CalendarTab year={year} inView={inView} days={days} day={day} onDay={pickDay} mode={activeMode} modes={modes} onMode={setMode} onOpenTrade={openTrade} />
        )))}
        {panel('insights', logbookBody(() => (
          <InsightsTab year={year} inView={inView} mode={activeMode} modes={modes} onMode={setMode} />
        )))}
        {panel('tax', tax.loading && !tax.statement ? <PanelSkeleton />
          : tax.failed && !tax.statement ? <Card padding="none"><GlassEmpty icon={CloudSlash} hue="var(--text-3)" title="Couldn’t build your statement" action={retry(tax.load)} /></Card>
          : <TaxTab year={year} statement={tax.statement} loading={tax.loading} currency={currency} onCurrency={pickCurrency} />)}
      </Tabs>
      <Foot items={footItems} syncing={syncing} message={syncMessage} onSync={() => { void sync(); }} />
    </div>
  );
}
