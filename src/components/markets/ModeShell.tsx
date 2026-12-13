import { useEffect, useId, useState, type MouseEvent, type ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { ChevronRight, TriangleAlert } from 'lucide-react';
import { GlobeHemisphereWest, Stack, Wallet, WarningCircle } from '@phosphor-icons/react';
import { MARKETS_PATH, MODE_GROUPS, modeById, modeHome, type MarketMode, type ModeId } from '../../lib/markets/registry';
import { placeOf } from '../../lib/markets/places';
import { fmtUsd } from '../../lib/markets/hub-ui';
import { motionProps } from '../../lib/motion';
import { Button, Empty, GlassIcon, Icon, PageHeader, Sheet, Skeleton, TabPanel, Tabs } from '../ui';
import { MODE_GLYPHS, PLACE_ICONS } from './place-icons';
import '../../styles/markets.css';

/**
 * F9 mode shell (plan §2.3, §6.10), v3 "Polar" on the UI kit: every mode page is Stage (what you look at) · Ticket (what
 * you do) · "In this mode" (your positions, orders, rules). Three cards on the sky: the stage left, the ticket right
 * (sticky, the one solid button), "Details" under the stage with the kit's pill-track Tabs. The page header is the kit's
 * PageHeader (Markets / place as the kicker, the product's name, its tagline); a place's own tabs sit right under it. Standard states: loading (skeletons shaped like the content), error,
 * region-blocked; on the ticket: not-enough-balance and "coin also in another product" (information only); each tab's own
 * empty state. Narrow windows: the ticket under the stage, each "In this mode" tab a row that opens the kit's Sheet.
 */

export type ShellStatus =
  | { kind: 'ready' }
  | { kind: 'loading' }
  | { kind: 'error'; onRetry?: () => void }
  | { kind: 'region-blocked'; learnMoreHref?: string };

export type TicketNotice =
  | { kind: 'not-enough-balance'; needUsd: number; haveUsd: number; onAddMoney?: () => void }
  | { kind: 'coin-in-use'; coin: string; mode: ModeId; href?: string; onOpen?: () => void };

export type ModeShellTab = {
  id: string;
  /** One word: "Positions", "Orders", "Rules". */
  label: string;
  count?: number;
  /** Null or undefined: the tab's empty state. */
  content?: ReactNode;
  /** Custom empty state (defaults to the mode's mark + "No <label> yet"). */
  empty?: ReactNode;
};

export type ModeShellProps = {
  mode: MarketMode;
  /** What you look at: chart, pack, ladder, leaders... */
  stage: ReactNode;
  /** What you do: the mode's ticket, with its ONE solid main button. */
  ticket: ReactNode;
  /** Right side of the page header (a market picker, a period switch). */
  stageAside?: ReactNode;
  /** "In this mode". */
  tabs?: ModeShellTab[];
  status?: ShellStatus;
  /** One line on the ticket above the risk line. */
  notice?: TicketNotice | null;
  /** The static risk line under the ticket (≤ 12 words). */
  risk?: string;
  /** In-app navigation for the shell's own links (Markets, "Open Packs"). */
  onNavigate?: (href: string) => void;
  /** A page's own tabs under the title (Automate, Earn, Social, Baskets). Absent on mode pages. */
  nav?: ReactNode;
};

/** What a mode hands to a page that frames it itself (Baskets, Automate, Earn, Social): every shell part but the mode and links. */
export type ShellParts = Omit<ModeShellProps, 'mode' | 'onNavigate' | 'nav'>;

const REGIONS_HREF = '/docs/trust-and-security/regions-and-restrictions';
const plainClick = (event: MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

function useNarrow(query = '(max-width: 860px)') {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setNarrow(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [query]);
  return narrow;
}

function Link({ href, onNavigate, className, children }: { href: string; onNavigate?: (href: string) => void; className?: string; children: ReactNode }) {
  return <a className={className} href={href} onClick={(event) => { if (onNavigate && plainClick(event)) { event.preventDefault(); onNavigate(href); } }}>{children}</a>;
}

// ---------- States (exported: modes reuse them inside their own stage or ticket) ----------

/** Skeletons shaped like a stage: heading, big figure, chart. */
export function StageSkeleton() {
  return (
    <div className="mk-sk-stage" aria-hidden="true">
      <Skeleton className="mk-sk-figure" />
      <Skeleton className="mk-sk-line is-short" />
      <Skeleton className="mk-sk-chart" />
    </div>
  );
}

/** Skeletons shaped like a ticket: sentence, amount, picks, the main button. */
export function TicketSkeleton() {
  return (
    <div className="mk-sk-ticket" aria-hidden="true">
      <Skeleton className="mk-sk-line" />
      <Skeleton className="mk-sk-amount" />
      <span className="mk-sk-picks"><Skeleton /><Skeleton /><Skeleton /></span>
      <Skeleton className="mk-sk-line is-short" />
      <Skeleton className="mk-sk-button" />
    </div>
  );
}

/** Skeleton rows for a list ("In this mode"). */
export function RowsSkeleton({ rows = 3 }: { rows?: number }) {
  return <div className="mk-sk-rows" aria-hidden="true">{Array.from({ length: rows }, (_, i) => <Skeleton key={i} />)}</div>;
}

/** Nothing yet: the mode's mark, one short line, an optional action (the kit's Empty). */
export function ShellEmpty({ mode, title, action }: { mode: ModeId; title: string; action?: ReactNode }) {
  const product = modeById(mode);
  return <Empty glass={MODE_GLYPHS[mode]} hue={(product && placeOf(product)?.id) || 'history'} title={title} action={action} className="mk-shell-empty" />;
}

export function ShellError({ name, onRetry }: { name: string; onRetry?: () => void }) {
  return (
    <div role="alert">
      <Empty glass={WarningCircle} hue="var(--down)" title={`Couldn’t load ${name}.`} className="mk-shell-error"
        action={onRetry && <Button variant="secondary" onClick={onRetry}>Try again</Button>} />
    </div>
  );
}

export function RegionBlocked({ href = REGIONS_HREF }: { href?: string }) {
  return (
    <div className="mk-blocked" role="status">
      <GlassIcon icon={GlobeHemisphereWest} hue="var(--warn)" size="lg" />
      <p><b>Not available where you are</b></p>
      <a className="ui-button ui-button-quiet ui-button-md" href={href}>
        <span className="ui-button-label">Regions</span>
        <Icon icon={ChevronRight} size="md" className="ui-button-end" />
      </a>
    </div>
  );
}

/** "Need $50.00 · $12.40 here" + Add money (quiet: the ticket's own button stays the one solid action). */
export function NotEnoughBalance({ needUsd, haveUsd, onAddMoney }: { needUsd: number; haveUsd: number; onAddMoney?: () => void }) {
  return (
    <p className="mk-notice is-balance" role="status">
      <GlassIcon icon={Wallet} variant="soft" size="sm" />
      <span className="num">Need <b>{fmtUsd(needUsd)}</b> · <span>{fmtUsd(haveUsd)}</span> here</span>
      {onAddMoney && <Button variant="quiet" size="sm" onClick={onAddMoney}>Add money</Button>}
    </p>
  );
}

/** Shares (phase 1): a coin may be held by several products; this only says where else it is: "BTC also in Packs" +
 *  "Open Packs". It never blocks a ticket (a trade the other way does: the engine's wrong-side line). */
export function CoinInUse({ coin, mode, href, onOpen, onNavigate }: { coin: string; mode: ModeId; href?: string; onOpen?: () => void; onNavigate?: (href: string) => void }) {
  const other = modeById(mode);
  if (!other) return null;
  const target = href ?? modeHome(other);
  const label = coin.replace(/^[a-z]+:/i, '');
  return (
    <p className="mk-notice is-in-use" role="status">
      <GlassIcon icon={Stack} hue="var(--warn)" variant="soft" size="sm" />
      <span><b className="num">{label}</b> also in {other.name}</span>
      {onOpen
        ? <Button variant="quiet" size="sm" onClick={onOpen}>Open {other.name}</Button>
        : <Link className="ui-button ui-button-quiet ui-button-sm" href={target} onNavigate={onNavigate}><span className="ui-button-label">Open {other.name}</span></Link>}
    </p>
  );
}

function Notice({ notice, onNavigate }: { notice: TicketNotice; onNavigate?: (href: string) => void }) {
  return notice.kind === 'not-enough-balance'
    ? <NotEnoughBalance needUsd={notice.needUsd} haveUsd={notice.haveUsd} onAddMoney={notice.onAddMoney} />
    : <CoinInUse coin={notice.coin} mode={notice.mode} href={notice.href} onOpen={notice.onOpen} onNavigate={onNavigate} />;
}

function TabBody({ mode, tab }: { mode: MarketMode; tab: ModeShellTab }) {
  if (tab.content !== null && tab.content !== undefined && tab.content !== false) return <>{tab.content}</>;
  return <>{tab.empty ?? <ShellEmpty mode={mode.id} title={`No ${tab.label.toLowerCase()} yet`} />}</>;
}

// ---------- The shell ----------

export default function ModeShell({ mode, stage, ticket, stageAside, tabs: allTabs = [], status = { kind: 'ready' }, notice, risk, onNavigate, nav }: ModeShellProps) {
  const blocked = status.kind === 'region-blocked';
  // Region-blocked: no positions tab (nothing to trade here); the stage stays visible but quiet.
  const tabs = blocked ? allTabs.filter((entry) => entry.id !== 'positions') : allTabs;
  const narrow = useNarrow();
  const reduce = useReducedMotion();
  const ids = useId();
  const [tab, setTab] = useState(tabs[0]?.id ?? '');
  const [sheet, setSheet] = useState<string | null>(null);
  const current = tabs.find((entry) => entry.id === tab) ?? tabs[0];
  const sheetTab = tabs.find((entry) => entry.id === sheet) ?? null;
  const group = MODE_GROUPS.find((entry) => entry.id === mode.group);
  const loading = status.kind === 'loading';
  // The head's tile: the place's own glyph when the page is the place (Automate, Earn…), else the product's.
  const place = placeOf(mode);
  const headGlyph = place && place.name === mode.name ? PLACE_ICONS[place.id] : MODE_GLYPHS[mode.id];

  if (import.meta.env.DEV && risk && risk.trim().split(/\s+/).length > 12) console.warn(`[ModeShell] ${mode.name}: risk line over 12 words`);

  const crumbs = (
    <span className="mk-crumbs">
      <Link href={MARKETS_PATH} onNavigate={onNavigate}>Markets</Link>
      <span aria-hidden="true">/</span>
      <span>{placeOf(mode)?.name ?? group?.name ?? mode.name}</span>
    </span>
  );

  return (
    <div className="mk mk-shell" data-mode={mode.id} data-hue={placeOf(mode)?.id ?? 'history'}>
      {/* One compact block: crumbs, title and lead left; the place's tabs and the stage's own switch right (wide
          screens), so the stage and the ticket start high on the page. */}
      <div className={`mk-shell-head${nav ? ' has-nav' : ''}`}>
        <PageHeader kicker={crumbs} title={<span className="mk-shell-name"><GlassIcon icon={headGlyph} size="md" />{mode.name}</span>} lead={mode.tagline} className="mk-shell-title" />
        {(nav || (stageAside && !loading && status.kind !== 'error')) && (
          <div className="mk-shell-tools">
            {nav}
            {stageAside && !loading && status.kind !== 'error' && <div className="mk-stage-aside">{stageAside}</div>}
          </div>
        )}
      </div>

      {status.kind === 'error' ? (
        <ShellError name={mode.name} onRetry={status.onRetry} />
      ) : (
        <div className="mk-shell-body" aria-busy={loading || undefined}>
          <motion.section className={`mk-stage${blocked ? ' is-dimmed' : ''}`} aria-label={`${mode.name}: market`} {...motionProps('fade', reduce)}>
            {loading ? <StageSkeleton /> : stage}
          </motion.section>

          <motion.aside className="mk-ticket" aria-label={`${mode.name}: ticket`} {...motionProps('rise', reduce)}>
            {loading ? <TicketSkeleton /> : blocked ? <RegionBlocked href={status.learnMoreHref} /> : ticket}
            {!loading && !blocked && notice && <Notice notice={notice} onNavigate={onNavigate} />}
            {risk && !loading && !blocked && (
              <p className="mk-risk">
                <Icon icon={TriangleAlert} size="sm" tone="warn" />
                <span>{risk}</span>
              </p>
            )}
          </motion.aside>

          {tabs.length > 0 && (
            <section className="mk-details" aria-labelledby={`${ids}-h`}>
              {/* One tab: its own name is the heading (no track of one). Phones list the tabs as rows, so the heading
                  stays "Details" there instead of repeating the one row's name (mobile review, 7 Dec 2026). */}
              <h2 id={`${ids}-h`} className="mk-details-h">
                {tabs.length === 1 && !narrow ? tabs[0].label : 'Details'}
                {tabs.length === 1 && !narrow && tabs[0].count !== undefined && <span className="mk-details-count num">{tabs[0].count}</span>}
              </h2>
              {tabs.length === 1 && !narrow ? (
                <div className="mk-tab-panel">{loading ? <RowsSkeleton /> : <TabBody mode={mode} tab={tabs[0]} />}</div>
              ) : narrow ? (
                <ul className="mk-details-rows">
                  {tabs.map((entry) => (
                    <li key={entry.id}>
                      <button type="button" onClick={() => setSheet(entry.id)} aria-haspopup="dialog">
                        <span>{entry.label}</span>
                        {entry.count !== undefined && <span className="num">{entry.count}</span>}
                        <Icon icon={ChevronRight} size="md" tone="muted" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <Tabs
                  label="Details"
                  value={current?.id}
                  onValueChange={setTab}
                  items={tabs.map((entry) => ({ value: entry.id, label: entry.label, count: entry.count }))}
                >
                  {tabs.map((entry) => (
                    <TabPanel key={entry.id} value={entry.id} className="mk-tab-panel">
                      {loading ? <RowsSkeleton /> : <TabBody mode={mode} tab={entry} />}
                    </TabPanel>
                  ))}
                </Tabs>
              )}
            </section>
          )}
        </div>
      )}

      <Sheet open={narrow && sheetTab !== null} onOpenChange={(open) => { if (!open) setSheet(null); }} title={sheetTab?.label ?? ''} align="start" size="lg">
        {sheetTab && <div className="mk mk-sheet-body">{loading ? <RowsSkeleton /> : <TabBody mode={mode} tab={sheetTab} />}</div>}
      </Sheet>
    </div>
  );
}
