import { useEffect, useState, type ReactNode } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { CircleAlert, CircleCheck, CircleHelp, Download, Info } from 'lucide-react';
import { modeById } from '../../lib/markets/registry';
import { Card } from '../ui/Card';
import { IconButton } from '../ui/IconButton';
import { Segmented } from '../ui/Segmented';
import { Skeleton } from '../ui/Skeleton';
import { cx } from '../ui/cx';
import { adminFetch, AdminGone, short, stamp, usd } from './admin-client';
import '../../styles/admin.css';

/**
 * Admin › Stats (owner, 7 Dec 2026): how the app is doing. Earnings · Growth · Activity · Features · Health over 7, 30
 * or 90 days. Layout (rework, same day): a sub-navigation and the range on one line; one KPI strip (equal cells, hairline
 * dividers); charts two to a row, each one measure in Electric Blue (no legend, no second axis, hover tooltip, CSV);
 * breakdowns as tables with right-aligned tabular numbers; health as a status list (icon + word, never colour alone).
 * Classes are ast-* (st-* belongs to the Status page). "–" means the app couldn't read it yet.
 */
type Section = 'earnings' | 'growth' | 'activity' | 'features' | 'health';
type Point = { day: string; value: number };
type Range = 7 | 30 | 90;
const SECTIONS: Array<{ value: Section; label: string }> = [
  { value: 'earnings', label: 'Earnings' }, { value: 'growth', label: 'Growth' }, { value: 'activity', label: 'Activity' },
  { value: 'features', label: 'Features' }, { value: 'health', label: 'Health' },
];

const count = (value: number | null | undefined) => (value == null ? '–' : value.toLocaleString('en-US'));
const money = (value: number | null | undefined) => (value == null ? '–' : usd(value));
const total = (series: Point[] | null | undefined) => (series ? series.reduce((sum, point) => sum + point.value, 0) : null);
const product = (id: string) => modeById(id)?.name ?? (id === 'other' ? 'Other' : id);
/** One style per axis: compact (10K) when the axis reaches 10,000, else in full; 0 at the baseline. */
const axisFormat = (max: number) => (value: number) => (value === 0 ? '0' : max >= 10_000 ? `${(value / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 })}K` : value.toLocaleString('en-US', { maximumFractionDigits: 2 }));
const dayLabel = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

function downloadCsv(name: string, header: string[], rows: Array<Array<string | number>>) {
  const escape = (cell: string | number) => { const text = String(cell); return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text; };
  const blob = new Blob([[header, ...rows].map((row) => row.map(escape).join(',')).join('\n')], { type: 'text/csv' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `arcto-${name}.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
}

export default function StatsSection() {
  const [section, setSection] = useState<Section>('earnings');
  const [days, setDays] = useState<Range>(30);
  const [answer, setAnswer] = useState<{ key: string; body: Record<string, unknown> } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = `${section}:${days}`;
  // The answer with what it was asked for: a view never renders another section's data while the next one loads.
  const data = answer?.key === key ? answer.body : null;

  useEffect(() => {
    let live = true;
    setError(null);
    adminFetch<Record<string, unknown>>(`stats?section=${section}&days=${days}`)
      .then((body) => { if (live) setAnswer({ key: `${section}:${days}`, body }); })
      .catch((failure) => {
        if (failure instanceof AdminGone) { window.location.replace('/'); return; }
        if (live) setError(failure instanceof Error ? failure.message : 'Couldn’t load the stats.');
      });
    return () => { live = false; };
  }, [section, days]);

  const ranged = section !== 'features' && section !== 'health';
  const network = typeof answer?.body?.network === 'string' ? String(answer.body.network) : null;
  return (
    <div className="ast">
      <div className="ast-head">
        <div className="ast-tabs" role="tablist" aria-label="Stats sections">
          {SECTIONS.map((item) => (
            <button key={item.value} type="button" role="tab" aria-selected={section === item.value} className={cx('ast-tab', section === item.value && 'is-on')} onClick={() => setSection(item.value)}>{item.label}</button>
          ))}
        </div>
        <div className="ast-head-side">
          {network && <span className="ast-net">{network === 'testnet' ? 'Testnet' : 'Mainnet'} · UTC</span>}
          {ranged && (
            <Segmented label="Range" size="sm" value={String(days)} onValueChange={(value) => setDays(Number(value) as Range)}
              options={[{ value: '7', label: '7D' }, { value: '30', label: '30D' }, { value: '90', label: '90D' }]} />
          )}
        </div>
      </div>
      {error && <Note tone="warn">{error}</Note>}
      {!data && !error && <Loading />}
      {data && section === 'earnings' && <EarningsView data={data as never} days={days} />}
      {data && section === 'growth' && <GrowthView data={data as never} days={days} />}
      {data && section === 'activity' && <ActivityView data={data as never} days={days} />}
      {data && section === 'features' && <FeaturesView rows={(data as { rows: FeatureRow[] }).rows} />}
      {data && section === 'health' && <HealthView data={data as never} />}
    </div>
  );
}

/* ---------- Building blocks ---------- */

function Loading() {
  return <div className="ast-stack"><Skeleton height={104} /><div className="ast-grid"><Skeleton height={300} /><Skeleton height={300} /></div></div>;
}

function Note({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'warn' }) {
  return <div className={cx('ast-note', `is-${tone}`)}>{tone === 'warn' ? <CircleAlert size={16} aria-hidden="true" /> : <Info size={16} aria-hidden="true" />}<p>{children}</p></div>;
}

type Kpi = { label: string; value: string; sub?: string };
/** One strip, equal cells, hairline dividers: the section's headline numbers. */
function KpiStrip({ items }: { items: Kpi[] }) {
  return (
    <Card padding="none" className="ast-kpis">
      {items.map((item) => (
        <div key={item.label} className="ast-kpi">
          <span className="ast-kpi-label">{item.label}</span>
          <span className="ast-kpi-value">{item.value}</span>
          {item.sub && <span className="ast-kpi-sub">{item.sub}</span>}
        </div>
      ))}
    </Card>
  );
}

function Panel({ title, caption, figure, action, children, wide }: { title: string; caption?: string; figure?: string; action?: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <Card padding="none" className={cx('ast-panel', wide && 'is-wide')}>
      <header className="ast-panel-head">
        <div className="ast-panel-titles"><h4>{title}</h4>{caption && <p>{caption}</p>}</div>
        <div className="ast-panel-side">{figure && <span className="ast-panel-figure">{figure}</span>}{action}</div>
      </header>
      <div className="ast-panel-body">{children}</div>
    </Card>
  );
}

const csvButton = (onClick: () => void) => <IconButton icon={Download} label="Download CSV" tooltip size="sm" onClick={onClick} />;

/** One daily measure as columns: 4px rounded tops on one baseline, a 2px gap, hairline grid, hover tooltip, CSV. */
function DailyChart({ title, caption, series, format, csv, summary = 'sum', empty, wide }: {
  title: string; caption?: string; series: Point[] | null; format: 'usd' | 'count'; csv: string;
  /** 'sum' for flows (fees, sign-ups); 'latest' for levels (daily active), where a sum means nothing. */
  summary?: 'sum' | 'latest';
  /** Why there is nothing to show, when there isn't. */
  empty?: string;
  wide?: boolean;
}) {
  const fmt = (value: number) => (format === 'usd' ? usd(value) : count(value));
  const max = series ? Math.max(0, ...series.map((point) => point.value)) : 0;
  const tick = axisFormat(max);
  const figure = !series ? '–' : summary === 'latest' ? fmt(series[series.length - 1]?.value ?? 0) : fmt(total(series) ?? 0);
  return (
    <Panel title={title} caption={caption ?? (summary === 'latest' ? 'Latest day' : 'Total in range')} figure={figure} wide={wide}
      action={series ? csvButton(() => downloadCsv(csv, ['day', 'value'], series.map((p) => [p.day, p.value]))) : undefined}>
      {series && max > 0 ? (
        <div className="ast-plot" role="img" aria-label={`${title}: ${figure}`}>
          <ResponsiveContainer width="100%" height={210}>
            <BarChart data={series} margin={{ top: 6, right: 4, bottom: 0, left: 0 }} barCategoryGap={2}>
              <CartesianGrid vertical={false} stroke="var(--line)" />
              <XAxis dataKey="day" tickLine={false} axisLine={{ stroke: 'var(--line)' }} tickFormatter={dayLabel} minTickGap={28} className="ast-axis" />
              <YAxis width={56} tickLine={false} axisLine={false} allowDecimals={format === 'usd'} tickFormatter={(v: number) => (format === 'usd' ? `$${tick(v)}` : tick(v))} className="ast-axis" />
              <Tooltip cursor={{ fill: 'color-mix(in srgb, var(--text) 5%, transparent)' }}
                content={({ active, payload }) => {
                  const point = active ? (payload?.[0]?.payload as Point | undefined) : undefined;
                  return point ? <div className="ast-tip"><span>{dayLabel(point.day)}</span><strong>{fmt(point.value)}</strong></div> : null;
                }} />
              <Bar dataKey="value" fill="var(--blue)" radius={[4, 4, 0, 0]} maxBarSize={22} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      ) : <div className="ast-empty">{series ? (empty ?? 'Nothing in this range yet.') : 'Not recorded yet.'}</div>}
    </Panel>
  );
}

type Column = { label: string; align?: 'end'; muted?: boolean };
function DataTable({ title, caption, columns, rows, csv, empty, wide }: {
  title: string; caption?: string; columns: Column[]; rows: Array<Array<string | number>> | null; csv: string; empty?: string; wide?: boolean;
}) {
  return (
    <Panel title={title} caption={caption} wide={wide}
      action={rows && rows.length ? csvButton(() => downloadCsv(csv, columns.map((c) => c.label), rows)) : undefined}>
      {!rows ? <div className="ast-empty">Not recorded yet.</div>
        : !rows.length ? <div className="ast-empty">{empty ?? 'Nothing yet.'}</div>
          : (
            <div className="ast-table-wrap">
              <table className="ast-table">
                <thead><tr>{columns.map((c) => <th key={c.label} scope="col" className={cx(c.align === 'end' && 'is-end')}>{c.label}</th>)}</tr></thead>
                <tbody>{rows.map((row, r) => (
                  <tr key={r}>{row.map((cell, i) => <td key={i} className={cx(columns[i]?.align === 'end' && 'is-end', columns[i]?.muted && 'is-muted')}>{cell}</td>)}</tr>
                ))}</tbody>
              </table>
            </div>
          )}
    </Panel>
  );
}

/* ---------- Earnings ---------- */

type EarningsData = {
  network: string; fees: Point[] | null; volume: Point[] | null; traders: number | null;
  byProduct: Array<{ product: string; feesUsd: number; volumeUsd: number; fills: number }> | null;
  official: { fees: Point[] | null; perpsFeesUsd: number | null; spotFeesUsd: number | null; volumeUsd: number | null; traders: number | null };
  builder: { address: string | null; unclaimedUsd: number | null; claimedUsd: number | null; builderRewardsUsd: number | null; referredUsers: number | null };
  tiers: Record<string, number> | null;
};
function EarningsView({ data, days }: { data: EarningsData; days: number }) {
  const fees = total(data.fees) ?? 0;
  const volume = total(data.volume) ?? 0;
  const noBuilder = !data.builder.address;
  const mainnet = data.network !== 'testnet';
  const tierRows = data.tiers ? ['standard', 'pro', 'elite'].map((tier) => [tier[0].toUpperCase() + tier.slice(1), data.tiers?.[tier] ?? 0]) : null;
  return (
    <div className="ast-stack">
      {noBuilder && (
        <Note>No Arcto fee is charged on this build: <code>PUBLIC_HL_BUILDER_ADDRESS</code> isn’t set here, so orders carry no builder fee and fees show $0. Volume and trades still count. Set the builder address (on mainnet: the ARCTO wallet) to start earning.</Note>
      )}
      <KpiStrip items={[
        { label: 'Builder fees', value: money(fees), sub: `Last ${days} days · Arcto fills` },
        { label: 'Volume', value: money(volume), sub: `${count(data.traders)} ${data.traders === 1 ? 'trader' : 'traders'}` },
        { label: 'Fee rate', value: volume > 0 && !noBuilder ? `${((fees / volume) * 10_000).toFixed(2)} bps` : '–', sub: 'Fees ÷ volume' },
        { label: 'Unclaimed rewards', value: money(data.builder.unclaimedUsd), sub: data.builder.address ? `Live · ${short(data.builder.address)}` : 'No builder set' },
        { label: 'Claimed so far', value: money(data.builder.claimedUsd), sub: data.builder.referredUsers != null ? `${count(data.builder.referredUsers)} referred on Hyperliquid` : 'From Hyperliquid' },
      ]} />
      <div className="ast-grid">
        <DailyChart title="Builder fees" series={data.fees} format="usd" csv={`fees-${days}d`} empty={noBuilder ? 'No builder fee on this build.' : undefined} />
        <DailyChart title="Volume" series={data.volume} format="usd" csv={`volume-${days}d`} />
        <DataTable title="By product" caption={`Last ${days} days`} csv={`by-product-${days}d`}
          columns={[{ label: 'Product' }, { label: 'Fees', align: 'end' }, { label: 'Volume', align: 'end' }, { label: 'Fills', align: 'end' }]}
          rows={data.byProduct ? data.byProduct.map((row) => [product(row.product), usd(row.feesUsd), usd(row.volumeUsd), row.fills.toLocaleString('en-US')]) : null} />
        <DataTable title="Fee tiers" caption="Accounts by 30-day fee-paying volume" csv="fee-tiers"
          columns={[{ label: 'Tier' }, { label: 'Accounts', align: 'end' }]} rows={mainnet ? tierRows : []}
          empty="Tiers come from Hyperliquid’s mainnet builder files: they fill in after the switch to mainnet." />
        {/* Hyperliquid publishes the official builder-fee files for mainnet only: no empty chart on testnet. */}
        {mainnet && (
          <DailyChart wide title="Official builder fees" caption="Hyperliquid’s daily files · about a day behind" series={data.official.fees} format="usd" csv={`official-fees-${days}d`} />
        )}
      </div>
    </div>
  );
}

/* ---------- Growth ---------- */

type GrowthData = {
  signups: Point[] | null; accounts: number | null; mfaOn: number | null; publicProfiles: number | null; spaces: number | null; multiSpace: number | null;
  invites: Point[] | null; topInviters: Array<{ address: string; username: string | null; invited: number }> | null; countries: Array<{ country: string; accounts: number }> | null;
};
function GrowthView({ data, days }: { data: GrowthData; days: number }) {
  const mfa = data.accounts && data.mfaOn != null ? `${Math.round((data.mfaOn / data.accounts) * 100)}%` : '–';
  return (
    <div className="ast-stack">
      <KpiStrip items={[
        { label: 'Accounts', value: count(data.accounts), sub: `+${count(total(data.signups))} in ${days} days` },
        { label: 'Two-factor on', value: mfa, sub: `${count(data.mfaOn)} of ${count(data.accounts)}` },
        { label: 'Spaces', value: count(data.spaces), sub: `${count(data.multiSpace)} accounts use several` },
        { label: 'Public profiles', value: count(data.publicProfiles) },
        { label: 'Invited sign-ups', value: count(total(data.invites)), sub: `Last ${days} days` },
      ]} />
      <div className="ast-grid">
        <DailyChart title="Sign-ups" series={data.signups} format="count" csv={`signups-${days}d`} />
        <DailyChart title="Invited sign-ups" series={data.invites} format="count" csv={`invites-${days}d`} empty="No one has joined with an invite link in this range." />
        <DataTable title="Top inviters" caption="All time" csv="top-inviters" empty="No invites used yet."
          columns={[{ label: 'User' }, { label: 'Invited', align: 'end' }]}
          rows={data.topInviters ? data.topInviters.map((row) => [row.username ? `@${row.username}` : short(row.address), row.invited]) : null} />
        <DataTable title="Countries" caption="Where accounts were when they first traded" csv="countries"
          columns={[{ label: 'Country' }, { label: 'Accounts', align: 'end' }]}
          rows={data.countries ? data.countries.map((row) => [row.country, row.accounts]) : null} />
      </div>
    </div>
  );
}

/* ---------- Activity ---------- */

type ActivityData = {
  active: { day: number | null; week: number | null; month: number | null }; dau: Point[] | null; opens: Point[] | null;
  openNow: Array<{ product: string; positions: number; marginUsd: number }> | null; opensByProduct: Array<{ product: string; opens: number }> | null;
  automation: Point[] | null; automationByPurpose: Array<{ purpose: string; usd: number; actions: number }> | null; withdrawals: Point[] | null; withdrawalsUsd: number | null;
};
function ActivityView({ data, days }: { data: ActivityData; days: number }) {
  const purpose = (id: string) => modeById(id)?.name ?? id.charAt(0).toUpperCase() + id.slice(1);
  return (
    <div className="ast-stack">
      <KpiStrip items={[
        { label: 'Active · 24 h', value: count(data.active.day), sub: 'Opened the app' },
        { label: 'Active · 7 days', value: count(data.active.week) },
        { label: 'Active · 30 days', value: count(data.active.month) },
        { label: 'New trades', value: count(total(data.opens)), sub: `Last ${days} days` },
        { label: 'Automation volume', value: money(total(data.automation)), sub: `Last ${days} days` },
        { label: 'Withdrawals started', value: count(total(data.withdrawals)), sub: `${money(data.withdrawalsUsd)} as entered` },
      ]} />
      <div className="ast-grid">
        <DailyChart title="Daily active accounts" summary="latest" caption="Recorded once a day, from the first record on" series={data.dau} format="count" csv={`daily-active-${days}d`}
          empty="The first daily record is taken by tonight’s daily job." />
        <DailyChart title="New trades" series={data.opens} format="count" csv={`new-trades-${days}d`} />
        <DataTable title="Open now" caption="Positions by product" csv="open-now"
          columns={[{ label: 'Product' }, { label: 'Positions', align: 'end' }, { label: 'Margin', align: 'end' }]}
          rows={data.openNow ? data.openNow.map((row) => [product(row.product), row.positions, usd(row.marginUsd)]) : null} />
        <DataTable title="New trades by product" caption={`Last ${days} days`} csv={`trades-by-product-${days}d`}
          columns={[{ label: 'Product' }, { label: 'Trades', align: 'end' }]}
          rows={data.opensByProduct ? data.opensByProduct.map((row) => [product(row.product), row.opens]) : null} />
        <DailyChart title="Automation volume" caption="Placed by Autopilot, Lifeline, Moments and one-tap" series={data.automation} format="usd" csv={`automation-${days}d`} />
        <DataTable title="Automation by kind" caption={`Last ${days} days`} csv={`automation-by-kind-${days}d`}
          columns={[{ label: 'Kind' }, { label: 'Volume', align: 'end' }, { label: 'Actions', align: 'end' }]}
          rows={data.automationByPurpose ? data.automationByPurpose.map((row) => [purpose(row.purpose), usd(row.usd), row.actions]) : null} />
      </div>
    </div>
  );
}

/* ---------- Features ---------- */

type FeatureRow = { feature: string; place: string; users: number | null; detail: string | null };
function FeaturesView({ rows }: { rows: FeatureRow[] }) {
  const used = rows.filter((row) => (row.users ?? 0) > 0).length;
  const top = [...rows].sort((a, b) => (b.users ?? -1) - (a.users ?? -1))[0];
  return (
    <div className="ast-stack">
      <KpiStrip items={[
        { label: 'Features in use', value: `${used} of ${rows.length}`, sub: 'At least one person' },
        { label: 'Most used', value: top && (top.users ?? 0) > 0 ? top.feature : '–', sub: top && (top.users ?? 0) > 0 ? `${count(top.users)} people` : undefined },
      ]} />
      <DataTable wide title="Who uses what" caption="People using each feature right now, on this network" csv="features"
        columns={[{ label: 'Feature' }, { label: 'Place', muted: true }, { label: 'People', align: 'end' }, { label: 'Detail', align: 'end', muted: true }]}
        rows={rows.map((row) => [row.feature, row.place, row.users == null ? '–' : row.users, row.detail ?? '—'])} />
    </div>
  );
}

/* ---------- Health ---------- */

type HealthData = {
  database: { ok: boolean; ms: number | null }; redis: { ok: boolean; ms: number | null };
  worker: { at: number | null; ageMinutes: number | null; engines: Array<{ id: string; error: string | null; at: number | null }> } | null;
  autoHalted: boolean | null; status: { state: string; affected: string[] } | null; retentionLastRun: number | null;
  builderClaim: { status: string; amountUsd: number | null; reason: string | null; at: number | null } | null; archiveErrors: number | null;
};
type HealthState = 'ok' | 'check' | 'waiting';
const STATE_WORD: Record<HealthState, string> = { ok: 'Healthy', check: 'Check', waiting: 'Waiting' };
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
function HealthView({ data }: { data: HealthData }) {
  const when = (ms: number | null | undefined) => (ms ? stamp(new Date(ms).toISOString()) : null);
  const engineErrors = data.worker?.engines.filter((e) => e.error) ?? [];
  const rows: Array<{ name: string; state: HealthState; value: string; detail?: string }> = [
    { name: 'Database', state: data.database.ok ? 'ok' : 'check', value: data.database.ok ? `Responding in ${data.database.ms} ms` : 'Not responding' },
    { name: 'Redis', state: data.redis.ok ? 'ok' : 'check', value: data.redis.ok ? `Responding in ${data.redis.ms} ms` : 'Not responding' },
    { name: 'Background worker', state: !data.worker ? 'check' : (data.worker.ageMinutes ?? 99) < 10 && !engineErrors.length ? 'ok' : 'check',
      value: data.worker?.ageMinutes != null ? `Last heartbeat ${data.worker.ageMinutes < 1 ? 'under a minute' : `${data.worker.ageMinutes} min`} ago` : 'No heartbeat',
      detail: engineErrors.map((e) => `${e.id}: ${e.error}`).join(' · ') || undefined },
    { name: 'Automatic trading', state: data.autoHalted == null ? 'waiting' : data.autoHalted ? 'check' : 'ok', value: data.autoHalted == null ? 'Unknown' : data.autoHalted ? 'Paused by auto-halt' : 'Running' },
    { name: 'Status page', state: !data.status ? 'waiting' : data.status.state === 'operational' ? 'ok' : 'check',
      value: data.status ? capital(data.status.state) : 'Unknown', detail: data.status?.affected.join(', ') || undefined },
    { name: 'Daily clean-up', state: !data.retentionLastRun ? 'waiting' : Date.now() - data.retentionLastRun < 26 * 3_600_000 ? 'ok' : 'check',
      value: data.retentionLastRun ? `Last run ${when(data.retentionLastRun)}` : 'First run within a day of this deploy' },
    { name: 'Builder fee claim', state: !data.builderClaim ? 'waiting' : data.builderClaim.status === 'failed' || data.builderClaim.status === 'refused' ? 'check' : 'ok',
      value: data.builderClaim ? `${capital(data.builderClaim.status)}${data.builderClaim.amountUsd != null ? ` · ${usd(data.builderClaim.amountUsd)}` : ''}${data.builderClaim.at ? ` · ${when(data.builderClaim.at)}` : ''}` : 'Checks hourly, claims about once a day',
      detail: data.builderClaim?.reason ?? undefined },
    { name: 'History archive', state: data.archiveErrors == null ? 'waiting' : data.archiveErrors === 0 ? 'ok' : 'check',
      value: data.archiveErrors == null ? 'Unknown' : data.archiveErrors === 0 ? 'Every account reads cleanly' : `${data.archiveErrors} accounts with a read error` },
  ];
  const issues = rows.filter((row) => row.state === 'check').length;
  return (
    <div className="ast-stack">
      <KpiStrip items={[
        { label: 'Systems', value: issues ? `${issues} to check` : 'All healthy', sub: `${rows.filter((r) => r.state === 'ok').length} healthy · ${rows.filter((r) => r.state === 'waiting').length} waiting for a first run` },
        { label: 'Database', value: data.database.ok ? `${data.database.ms} ms` : 'Down' },
        { label: 'Redis', value: data.redis.ok ? `${data.redis.ms} ms` : 'Down' },
        { label: 'Worker heartbeat', value: data.worker?.ageMinutes != null ? (data.worker.ageMinutes < 1 ? 'Just now' : `${data.worker.ageMinutes} min ago`) : '–' },
      ]} />
      <Card padding="none" className="ast-health">
        {rows.map((row) => {
          const Icon = row.state === 'ok' ? CircleCheck : row.state === 'check' ? CircleAlert : CircleHelp;
          return (
            <div key={row.name} className="ast-health-row">
              <span className="ast-health-name">{row.name}</span>
              <span className="ast-health-value">{row.value}{row.detail && <small>{row.detail}</small>}</span>
              <span className={cx('ast-state', `is-${row.state}`)}><Icon size={15} aria-hidden="true" />{STATE_WORD[row.state]}</span>
            </div>
          );
        })}
      </Card>
    </div>
  );
}

export const _testing = { total, axisFormat, product };
