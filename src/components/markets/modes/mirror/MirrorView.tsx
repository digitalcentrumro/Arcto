import { lazy, useMemo, useState, type ReactNode } from 'react';
import { Check, ChevronDown, ChevronUp, ExternalLink, Lock, LockOpen } from 'lucide-react';
import ModeShell, { RowsSkeleton, ShellError, type ModeShellTab, type ShellParts, type ShellStatus } from '../../ModeShell';
import { Button, Figure, Icon, Kicker, Orb, List, Pagination, Row, Segmented, Skeleton, Stat, usePaged } from '../../../ui';
import { LazyChart } from '../../../automate/chart-kit';
import { GlassEmpty, ProductHead } from '../../../automate/identity';
import { modeById } from '../../../../lib/markets/registry';
import { fmtSignedUsd, fmtUsd, sparkPath, toneOf } from '../../../../lib/markets/hub-ui';
import { isLocked, type Address, type VaultDetail, type VaultHolding, type VaultRow } from '../../../../lib/markets/vaults';
import { MIRROR_RISK, compactUsd, fmtAge, fmtDrop, fmtFollowers, fmtReturn, fmtShare, fmtWhen } from './format';
import VaultTicket, { type Side } from './VaultTicket';
import '../../../../styles/automate.css';
import '../../../../styles/markets-mirror.css';
import { useInPreview } from '../../preview-context';

const PnlChart = lazy(() => import('./PnlChart'));

/**
 * Mirror's screen (plan §4.1, vaults part): the selected vault's full record (all-time PnL chart with its losses, max
 * drop, age, size, followers, leader share), the vaults ranked for steady records, a Join / Leave ticket, and your money
 * in vaults. Data comes in as props (index.tsx loads it live). Copy trading is a later phase and is not shown here.
 */

const MODE = modeById('mirror')!;

type Load = 'loading' | 'error' | 'ready';

export type MirrorViewProps = {
  /** More tabs after "Your vaults" (P3: Copy trades). */
  extraTabs?: ModeShellTab[];
  status: ShellStatus;
  vaults: VaultRow[];
  selected: Address | null;
  onSelect(address: Address): void;
  detail: VaultDetail | null;
  detailState: Load;
  onRetryDetail?(): void;
  side: Side;
  onSide(side: Side): void;
  signedIn: boolean;
  testnetOnly: boolean;
  regionAllowed: boolean | null;
  free: number | null;
  /** Your money in vaults (null when signed out). */
  holdings: VaultHolding[] | null;
  holdingsState: Load | 'signed-out';
  onRetryHoldings?(): void;
  /** Vault names for holdings outside the ranked list. */
  names: Record<string, string>;
  now: number;
  /** Hyperliquid's app, for "open on Hyperliquid" (network-specific). */
  appUrl: string;
  onSignIn?(): void;
  onAddMoney?(): void;
  onConfirm(vault: Address, isDeposit: boolean, usd: number): Promise<void>;
  onNavigate?(href: string): void;
  /** Earn / Social (phase 5): the page frames the stage, ticket and tabs itself. Absent: this mode's own page, unchanged. */
  frame?: (parts: ShellParts) => ReactNode;
};

const shortAddress = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

function Spark({ values }: { values: readonly number[] }) {
  const path = sparkPath(values, 120, 36, 3);
  if (!path) return <span className="mr-spark" aria-hidden="true" />;
  const tone = toneOf(values[values.length - 1] - values[0]);
  return <svg className={`mr-spark is-${tone}`} viewBox="0 0 120 36" preserveAspectRatio="none" aria-hidden="true" focusable="false"><path d={path.line} /></svg>;
}

/** The ranked vaults as cards: rank, name and age, the record's shape, then return · max drop · size. */
const FIRST_SHOWN = 6;

function VaultList({ vaults, selected, onSelect }: { vaults: VaultRow[]; selected: Address | null; onSelect(address: Address): void }) {
  const [all, setAll] = useState(false);
  if (vaults.length === 0) return <GlassEmpty product="mirror" title="No vaults pass the checks right now" />;
  // The top few, plus the chosen one if it ranks lower; the rest on request.
  const chosenAt = vaults.findIndex((row) => row.address === selected);
  const shown = all ? vaults : vaults.filter((_, index) => index < FIRST_SHOWN || index === chosenAt);
  return (
    <>
    <ol className="mr-list" aria-label="Ranked vaults">
      {shown.map((row) => ({ row, index: vaults.indexOf(row) })).map(({ row, index }) => (
        <li key={row.address}>
          <button type="button" className={`mr-row${index < 3 ? ` is-medal is-medal-${index + 1}` : ''}${row.address === selected ? ' ui-picked' : ''}`} aria-pressed={row.address === selected} onClick={() => onSelect(row.address)}>
            <span className="mr-badges">
              {row.address === selected && <span className="ui-check-disc" aria-hidden="true"><Check /></span>}
              <span className="mr-rank num" aria-label={`Rank ${index + 1}`}>{index + 1}</span>
            </span>
            <Orb seed={row.name || row.address} size={38} />
            <span className="mr-row-name">
              <b>{row.name}</b>
              <small className="num">{fmtAge(row.ageDays)}{row.protocol ? ' · Hyperliquid' : ''}</small>
            </span>
            <Spark values={row.spark} />
            <span className="mr-row-figures">
              <span><small>All time</small><span className={`num is-${toneOf(row.returnAll, 3)}`}>{fmtReturn(row.returnAll)}</span></span>
              <span><small>Max drop</small><span className="num mr-drop">{fmtDrop(row.maxDrop)}</span></span>
              <span><small>Size</small><span className="num">{compactUsd(row.tvlUsd)}</span></span>
            </span>
          </button>
        </li>
      ))}
    </ol>
    {vaults.length > shown.length || all ? (
      <div className="mr-more">
        <Button variant="secondary" size="sm" icon={all ? ChevronUp : ChevronDown} onClick={() => setAll((open) => !open)}>
          {all ? 'Show the top 6' : `Show all ${vaults.length}`}
        </Button>
      </div>
    ) : null}
    </>
  );
}

type Range = '30' | '90' | 'all';
const DAY = 86_400_000;

/** Explore Arcto's example line for a vault (its leader's own note is any text at all). */
const PREVIEW_ABOUT = 'My quant: trend-following on BTC and ETH, small risk per trade, no leverage above 3×.';

function VaultRecord({ detail, state, onRetry, appUrl }: { detail: VaultDetail | null; state: Load; onRetry?(): void; appUrl: string }) {
  const [range, setRange] = useState<Range>('all');
  const inPreview = useInPreview();
  const shown = useMemo(() => {
    if (!detail || range === 'all') return detail?.pnlSeries ?? [];
    const end = detail.pnlSeries[detail.pnlSeries.length - 1]?.t ?? Date.now();
    const cut = detail.pnlSeries.filter((p) => p.t >= end - Number(range) * DAY);
    return cut.length >= 2 ? cut : detail.pnlSeries;
  }, [detail, range]);
  if (state === 'error' && !detail) return <div className="mr-record-error"><ShellError name="this vault" onRetry={onRetry} /></div>;
  if (!detail) {
    return (
      <div className="mr-record" aria-hidden="true">
        <Skeleton className="mr-sk-title" />
        <Skeleton className="mr-sk-figure" />
        <Skeleton className="mr-sk-chart" />
      </div>
    );
  }
  const returnTone = toneOf(detail.returnAll, 3);
  return (
    <div className="mr-record">
      <header className="mr-hero">
        <Orb seed={detail.name || detail.address} size={56} />
        <div className="mr-hero-text">
          <Kicker>{detail.protocol ? 'Run by Hyperliquid' : <>Leader <span className="num">{shortAddress(detail.leader)}</span></>}</Kicker>
          <p className="mr-name">{detail.name}</p>
          <a className="ui-button ui-button-quiet ui-button-sm mr-hl" href={`${appUrl}/vaults/${detail.address}`} target="_blank" rel="noopener noreferrer">
            <span className="ui-button-label">On Hyperliquid</span>
            <Icon icon={ExternalLink} size="sm" className="ui-button-end" />
          </a>
        </div>
        <Stat
          size="lg"
          align="end"
          label="All time"
          value={<Figure value={detail.allTimePnlUsd} format={{ style: 'currency', currency: 'USD', notation: Math.abs(detail.allTimePnlUsd) >= 1e6 ? 'compact' : 'standard', maximumFractionDigits: Math.abs(detail.allTimePnlUsd) >= 1e6 ? 2 : 0, signDisplay: 'exceptZero' }} tone="auto" />}
          delta={fmtReturn(detail.returnAll)}
          tone={returnTone === 'up' ? 'up' : returnTone === 'down' ? 'down' : 'flat'}
        />
      </header>
      <section className="mr-chart-wrap" aria-label="Profit and loss">
        <div className="mr-chart-head">
          <span className="mr-chart-title">Profit and loss</span>
          <Segmented<Range> label="Range" size="sm" value={range} onValueChange={setRange}
            options={[{ value: '30', label: '30D' }, { value: '90', label: '90D' }, { value: 'all', label: 'All' }]} />
        </div>
        <div className="mr-chart-well">
          {shown.length >= 2
            ? <LazyChart height="clamp(220px, 21vw, 320px)" label="Loading the chart"><PnlChart points={shown} label={`${detail.name} profit and loss`} /></LazyChart>
            : <Skeleton className="mr-sk-chart" label="Loading the chart" />}
        </div>
      </section>
      <dl className="mr-facts">
        {[
          { label: 'Max drop', value: fmtDrop(detail.maxDrop), tone: detail.maxDrop > 0 ? 'is-down' : '' },
          { label: 'Age', value: fmtAge(detail.ageDays) },
          { label: 'Size', value: compactUsd(detail.tvlUsd) },
          { label: 'Followers', value: fmtFollowers(detail) },
          { label: 'Leader owns', value: fmtShare(detail.leaderShare) },
        ].map((fact) => (
          <div key={fact.label}><dt>{fact.label}</dt><dd className={`num ${fact.tone ?? ''}`}>{fact.value}</dd></div>
        ))}
      </dl>
      {/* Explore Arcto's preview shows a vault's own words only for Hyperliquid's; a leader's note (any text at all) is
          replaced by an example line (owner, 9 Dec 2026). */}
      {inPreview && !/hyperliquidity provider/i.test(detail.name)
        ? <p className="mr-about">{PREVIEW_ABOUT}</p>
        : detail.description && <p className="mr-about">{detail.description}</p>}
    </div>
  );
}

function Holdings(props: { holdings: VaultHolding[]; names: Record<string, string>; vaults: VaultRow[]; now: number; onLeave(address: Address): void; onOpen(address: Address): void }) {
  const { holdings, names, vaults, now, onLeave, onOpen } = props;
  const nameOf = (address: Address) => vaults.find((row) => row.address === address)?.name ?? names[address] ?? shortAddress(address);
  const paged = usePaged(holdings);
  return (
    <>
      <List label="Your vaults">
        {paged.items.map((holding) => {
          const locked = isLocked(holding, now);
          return (
            <Row
              key={holding.vault}
              icon={locked ? Lock : LockOpen}
              label={nameOf(holding.vault)}
              sub={locked ? <span className="num">Unlocks {fmtWhen(holding.lockedUntil)}</span> : 'Unlocked'}
              value={fmtUsd(holding.equityUsd)}
              onClick={() => onOpen(holding.vault)}
              trailing={<Button variant="quiet" size="sm" disabled={locked} onClick={() => onLeave(holding.vault)}>Leave</Button>}
            />
          );
        })}
      </List>
      <Pagination {...paged.control} label="Your vaults pages" />
    </>
  );
}

export default function MirrorView(props: MirrorViewProps) {
  const { status, vaults, selected, onSelect, detail, detailState, side, onSide, holdings, holdingsState, names, now, onNavigate } = props;
  const holding = holdings?.find((entry) => entry.vault === selected) ?? null;
  const total = holdings?.reduce((sum, entry) => sum + entry.equityUsd, 0) ?? 0;

  const stage = (
    <div className="mr-stage">
      <ProductHead product="mirror" name="Mirror" line="Put money in a ranked vault and share its results, losses included." />
      {/* No vault to show (the list loaded empty): no endless placeholder, the list below says why. */}
      {(selected || status.kind === 'loading') && <VaultRecord detail={detail && detail.address === selected ? detail : null} state={detailState} onRetry={props.onRetryDetail} appUrl={props.appUrl} />}
      <section className="mr-ranked" aria-labelledby="mr-ranked-h">
        <div className="mr-section-head">
          <h2 id="mr-ranked-h" className="mr-section-title">Vaults</h2>
          <p>Steady records first</p>
        </div>
        <VaultList vaults={vaults} selected={selected} onSelect={onSelect} />
        <p className="mr-foot">From Hyperliquid. Full history, losses included.</p>
      </section>
    </div>
  );

  const ticket = (
    <VaultTicket
      detail={detail && detail.address === selected ? detail : null}
      detailState={detail && detail.address === selected ? 'ready' : detailState}
      fallbackName={vaults.find((row) => row.address === selected)?.name}
      listed={Boolean(selected && vaults.some((row) => row.address === selected))}
      side={side}
      onSide={onSide}
      signedIn={props.signedIn}
      testnetOnly={props.testnetOnly}
      regionAllowed={props.regionAllowed}
      free={props.free}
      holding={holding}
      holdingsState={holdingsState}
      now={now}
      onSignIn={props.onSignIn}
      onAddMoney={props.onAddMoney}
      onConfirm={props.onConfirm}
    />
  );

  let content: ReactNode = null;
  if (holdingsState === 'loading' && !holdings) content = <RowsSkeleton rows={2} />;
  else if (holdingsState === 'error' && !holdings) {
    content = <ShellError name="your vaults" onRetry={props.onRetryHoldings} />;
  } else if (holdings && holdings.length) {
    content = (
      <>
        <Stat className="mr-total" label="In vaults" value={fmtUsd(total)} size="sm" />
        <Holdings holdings={holdings} names={names} vaults={vaults} now={now} onOpen={onSelect} onLeave={(address) => { onSelect(address); onSide('leave'); }} />
      </>
    );
  }
  const tabs: ModeShellTab[] = holdingsState === 'signed-out' ? [...(props.extraTabs ?? [])] : [{
    id: 'vaults',
    label: 'Your vaults',
    ...(holdings ? { count: holdings.length } : {}),
    content,
    empty: <GlassEmpty product="mirror" title="Not in any vault yet" />,
  }, ...(props.extraTabs ?? [])];

  if (props.frame) return <>{props.frame({ status, stage, ticket, tabs, risk: MIRROR_RISK })}</>;
  return <ModeShell mode={MODE} status={status} stage={stage} ticket={ticket} tabs={tabs} risk={MIRROR_RISK} onNavigate={onNavigate} />;
}
