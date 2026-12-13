import { motion, useReducedMotion } from 'motion/react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, type CSSProperties } from 'react';
import { RefreshCw } from 'lucide-react';
import { CheckCircle, CloudSlash, HourglassMedium, Question, Warning } from '@phosphor-icons/react';
import GlassEmpty from './positions/GlassEmpty';
import { useToast } from './ToastProvider';
import { Button, Card, Figure, GlassIcon, Kicker, Skeleton, cx } from './ui';

type ServiceState = 'operational' | 'degraded' | 'outage' | 'unknown';
type ServiceUptime = {
  id: string;
  service: string;
  state: ServiceState;
  history: { date: string; state: ServiceState; incidentDetails?: string[] }[];
  reportedUptimePercent?: number;
  group?: 'arcto' | 'provider';
};
type UptimeResponse = {
  checkedAt: string;
  services: ServiceUptime[];
  statusPageUrl?: string;
};

const stateLabels: Record<ServiceState, string> = {
  operational: 'Operational',
  degraded: 'Degraded',
  outage: 'Outage',
  unknown: 'No data',
};

export async function loadUptime(): Promise<UptimeResponse> {
  const response = await fetch('/api/uptime');
  if (!response.ok) throw new Error('Status could not load. Try again in a moment.');
  return response.json() as Promise<UptimeResponse>;
}

/** Index of the first day with real data: earlier "unknown" days are before tracking started, not gaps. */
function firstTrackedDay(history: ServiceUptime['history']) {
  const index = history.findIndex((day) => day.state !== 'unknown');
  return index < 0 ? history.length : index;
}

/** Days since tracking started, and how many of them had no incident. */
function trackedDays(history: ServiceUptime['history']) {
  const tracked = history.slice(firstTrackedDay(history));
  return { days: tracked.length, clear: tracked.filter((day) => day.state === 'operational').length };
}

const dayText = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });

function UptimeGraph({ history, service }: { history: ServiceUptime['history']; service: string }) {
  const last = history.length - 1;
  const tracked = firstTrackedDay(history);
  return (
    <div className="uptime-graph" role="img" aria-label={`${service}: reported service history for the last ${history.length} days`}>
      {history.map(({ date, state, incidentDetails }, index) => (
        <span
          key={date}
          className={`uptime-day uptime-day-${index < tracked ? 'pre' : state}${index < 12 ? ' tip-start' : index > last - 12 ? ' tip-end' : ''}`}
          style={{ '--d': index } as CSSProperties}
          data-tip={[
            `${dayText(date)} (UTC day): ${index < tracked ? 'Before tracking started' : state === 'operational' ? 'No incident reported' : stateLabels[state]}`,
            ...(incidentDetails || []),
          ].join('\n')}
          aria-hidden="true"
        />
      ))}
    </div>
  );
}

export function overallStatus(services: ServiceUptime[]) {
  if (services.some((service) => service.state === 'outage')) return { tone: 'outage', title: 'Partial outage', detail: 'Some services are down right now.' };
  if (services.some((service) => service.state === 'degraded')) return { tone: 'degraded', title: 'Degraded performance', detail: 'Some services are slower than usual.' };
  if (services.every((service) => service.state === 'unknown')) return { tone: 'unknown', title: 'Status unavailable', detail: 'No service has reported in yet.' };
  return { tone: 'operational', title: 'All systems operational', detail: 'The app and every provider are working normally.' };
}

/** Who runs each service (its mark is drawn in the text colour: public/integrations/*). */
const PROVIDERS: Record<string, { name: string; logo: string }> = {
  'perps-trading': { name: 'Hyperliquid', logo: '/integrations/hyperliquid.svg' },
  'swap-routing': { name: 'Relay', logo: '/integrations/relay-mark.svg' },
  'wallet-connectivity': { name: 'Privy', logo: '/integrations/privy-mark.svg' },
  'blockchain-rpc': { name: 'Alchemy', logo: '/integrations/alchemy.svg' },
};

const GROUPS: { id: NonNullable<ServiceUptime['group']>; name: string }[] = [
  { id: 'arcto', name: 'Arcto' },
  { id: 'provider', name: 'Providers' },
];

/**
 * Status (v3 "Polar"): the overall state as the page title (a status pill beside it, "Check again"), the numbers in one
 * card (services up, uptime, days with incidents, checked at), then each group of services in a card: a status dot, the
 * name, the last 90 days as slim bars (hover = the day and its incidents), uptime and the state in words. Calm: no rings,
 * no glow; colour always with a word.
 */
export default function UptimePage() {
  const notify = useToast();
  const reduced = useReducedMotion();
  const query = useQuery({
    queryKey: ['arcto', 'service-uptime'],
    queryFn: loadUptime,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: 1,
  });
  useEffect(() => {
    if (query.isError) notify(query.error instanceof Error ? query.error.message : 'Status could not load.', 'error');
  }, [notify, query.error, query.isError]);

  const services = query.data?.services || [];
  const overall = services.length ? overallStatus(services) : null;
  const reported = services.map((service) => service.reportedUptimePercent).filter((value): value is number => typeof value === 'number');
  const averageUptime = reported.length ? reported.reduce((sum, value) => sum + value, 0) / reported.length : null;
  const tone = overall?.tone ?? (query.isPending ? 'loading' : 'unknown');
  const up = services.filter((service) => service.state === 'operational').length;
  // Calendar days on which any service reported an incident (each day counted once).
  const incidentDays = new Set(services.flatMap((service) => service.history.slice(firstTrackedDay(service.history))
    .filter((day) => day.state === 'degraded' || day.state === 'outage').map((day) => day.date))).size;
  const span = services[0]?.history.length ?? 90;
  // Our own services were added to monitoring later than the providers: say since when, instead of showing a long gap.
  const firstTracked = services
    .filter((service) => service.history.length && service.history[0].state === 'unknown')
    .map((service) => service.history[firstTrackedDay(service.history)]?.date)
    .filter((date): date is string => Boolean(date))
    .sort()[0];
  const trackingSince = firstTracked ? new Date(`${firstTracked}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : null;
  const checked = query.data?.checkedAt ? new Date(query.data.checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : null;
  const groups = GROUPS.map((group) => ({ ...group, services: services.filter((service) => (service.group ?? 'provider') === group.id) })).filter((group) => group.services.length);

  const title = overall ? overall.title : query.isPending ? 'Checking every system…' : 'Status unavailable';
  const lead = overall ? overall.detail : query.isPending ? 'Checking each service now.' : 'Status could not load. Try again in a moment.';

  return (
    <section className={cx('st-v3', `st-tone-${tone}`)} aria-labelledby="uptime-title">
      <Card padding="none" className="st-hero" aria-label="Overall status">
        <div className="st-hero-main">
          <GlassIcon icon={tone === 'loading' ? HourglassMedium : tone === 'operational' ? CheckCircle : tone === 'unknown' ? Question : Warning}
            hue={tone === 'operational' ? 'var(--up)' : tone === 'degraded' ? 'var(--warn)' : tone === 'outage' ? 'var(--down)' : 'var(--text-3)'} size="xl" className="st-hero-icon" />
          <Kicker tone="accent">Status</Kicker>
          <h1 id="uptime-title" className="st-hero-title">{title}</h1>
          <p className="st-hero-lead" role="status">{lead}</p>
          <Button variant="secondary" icon={RefreshCw} loading={query.isFetching} onClick={() => void query.refetch()}>{query.isFetching ? 'Checking…' : 'Check again'}</Button>
        </div>
        <dl className="st-stats">
          <div><dt>Services up</dt><dd className="num">{overall ? <><Figure value={up} className="is-display" /><small> / {services.length}</small></> : <Skeleton width={64} height={26} />}</dd></div>
          <div><dt>Uptime</dt><dd className="num">{overall ? (averageUptime == null ? '–' : <Figure value={averageUptime / 100} format={{ style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2 }} className="is-display" />) : <Skeleton width={90} height={26} />}</dd></div>
          <div><dt>Days with an incident</dt><dd className="num">{overall ? <><Figure value={incidentDays} className="is-display" /><small> in {span} days</small></> : <Skeleton width={64} height={26} />}</dd></div>
          <div><dt>Checked</dt><dd className="num">{checked ?? (query.isPending ? <Skeleton width={64} height={26} /> : '–')}</dd></div>
        </dl>
      </Card>

      {query.isError && !query.data && (
        <Card padding="none">
          <GlassEmpty icon={CloudSlash} hue="var(--text-3)" title="Status could not load." action={<Button variant="primary" onClick={() => void query.refetch()}>Try again</Button>} />
        </Card>
      )}

      {query.isPending && !query.data && (
        <Card padding="none" className="st-card" aria-busy="true">
          <ul className="st-list">
            {[0, 1, 2, 3].map((row) => (
              <li className="st-row" key={row} aria-hidden="true">
                <span className="st-row-name"><Skeleton shape="circle" width={10} /><Skeleton width={140} height={15} /></span>
                <Skeleton width="100%" height={28} />
                <Skeleton width={60} height={15} />
                <Skeleton width={96} height={26} />
              </li>
            ))}
          </ul>
          <span className="ui-sr">Loading service status…</span>
        </Card>
      )}

      {groups.map((group, groupIndex) => (
        <section key={group.id} className="st-group" aria-labelledby={`st-${group.id}`}>
          <h2 id={`st-${group.id}`} className="st-group-title">{group.name}<span className="num">{group.services.length}</span></h2>
          <Card padding="none" className="st-card">
            <ul className="st-list" aria-busy={query.isFetching}>
              {group.services.map((service, index) => {
                const days = trackedDays(service.history);
                const uptime = typeof service.reportedUptimePercent === 'number' ? `${service.reportedUptimePercent.toFixed(2)}%` : null;
                return (
                  <motion.li key={service.id} className={`st-row st-state-${service.state}`}
                    initial={reduced ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.36, ease: [0.22, 1, 0.36, 1], delay: (groupIndex * 4 + index) * 0.04 }}>
                    <span className="st-row-name">
                      <span className="st-logo" aria-hidden="true">
                        {PROVIDERS[service.id] ? <i style={{ ['--logo' as string]: `url(${PROVIDERS[service.id].logo})` }} /> : <b>{service.service.slice(0, 1)}</b>}
                        <em />
                      </span>
                      <span>
                        <h3>{service.service}</h3>
                        <small>
                          {PROVIDERS[service.id]?.name ?? 'Arcto'}
                          {days.days > 0 && days.days < service.history.length && service.history[firstTrackedDay(service.history)] && <> · since {dayText(service.history[firstTrackedDay(service.history)].date)}</>}
                        </small>
                      </span>
                    </span>
                    <div className="st-row-graph"><UptimeGraph history={service.history} service={service.service} /></div>
                    <span className="st-row-uptime num" title={uptime ? 'Uptime reported by the provider' : 'Days without an incident since tracking started'}>
                      {uptime ?? `${days.clear}/${days.days}`}<small>{uptime ? 'uptime' : 'days clear'}</small>
                    </span>
                    <span className="st-row-state">{stateLabels[service.state]}</span>
                  </motion.li>
                );
              })}
            </ul>
          </Card>
        </section>
      ))}

      {services.length > 0 && (
        <footer className="st-foot">
          <div className="st-legend" role="group" aria-label="History graph legend">
            <span>Last {span} days</span>
            <span><i className="uptime-day-operational" />No incident</span>
            <span><i className="uptime-day-degraded" />Degraded</span>
            <span><i className="uptime-day-outage" />Outage</span>
            <span><i className="uptime-day-unknown" />No data</span>
            {trackingSince && <span><i className="uptime-day-pre" />Before tracking started ({trackingSince})</span>}
          </div>
        </footer>
      )}
    </section>
  );
}
