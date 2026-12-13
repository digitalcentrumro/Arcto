import type { APIRoute } from 'astro';
import { cacheGet, cacheSet } from '../../server/redis';
import { BRAND } from '../../lib/brand';

type ServiceState = 'operational' | 'degraded' | 'outage' | 'unknown';
type DayStatus = { date: string; state: ServiceState; incidentDetails?: string[] };
type ServiceUptime = {
  id: string;
  service: string;
  state: ServiceState;
  history: DayStatus[];
  reportedUptimePercent?: number;
  /** 'arcto' = our own app, API and website (Better Stack); 'provider' = a service we rely on. (Group id kept for the
   *  Status page's shape.) */
  group: 'arcto' | 'provider';
};

/** Our own status page (Better Stack). Its public index.json has each component's live state and history. */
const STATUS_PAGE_URL = (process.env.STATUS_PAGE_URL || `https://status.${BRAND.domain}`).replace(/\/$/, '');

type BetterStackResource = { type?: string; attributes?: { public_name?: string; position?: number; availability?: number; status?: string; status_history?: Array<{ day?: string; status?: string }> } };

function betterStackState(status?: string): ServiceState {
  if (status === 'operational') return 'operational';
  if (status === 'degraded' || status === 'maintenance') return 'degraded';
  if (status === 'downtime') return 'outage';
  return 'unknown';
}

/** Our own components from the status page; empty if the page can't be read (providers still show). */
async function readOwnStatus(): Promise<ServiceUptime[]> {
  try {
    const response = await fetch(`${STATUS_PAGE_URL}/index.json`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(6_000) });
    if (!response.ok) return [];
    const body = await response.json() as { included?: BetterStackResource[] };
    return (body.included ?? [])
      .filter((item) => item.type === 'status_page_resource' && item.attributes?.public_name)
      .sort((a, b) => (a.attributes?.position ?? 0) - (b.attributes?.position ?? 0))
      .map((item, index) => {
        const attributes = item.attributes!;
        const history = (attributes.status_history ?? []).slice(-HISTORY_DAYS).map((day) => ({ date: String(day.day), state: betterStackState(day.status) }));
        const monitored = history.filter((day) => day.state !== 'unknown').length;
        return {
          id: `arcto-${index}`, service: attributes.public_name!, state: betterStackState(attributes.status), history, group: 'arcto' as const,
          ...(monitored && typeof attributes.availability === 'number' ? { reportedUptimePercent: attributes.availability * 100 } : {}),
        };
      });
  } catch {
    return [];
  }
}
type StatusPageComponent = { id?: string; name?: string; status?: string };
type StatusPageIncident = {
  name?: string;
  impact?: string;
  status?: string;
  created_at?: string;
  started_at?: string;
  resolved_at?: string | null;
  components?: { name?: string }[];
  incident_updates?: { body?: string; created_at?: string; affected_components?: { name?: string }[] }[];
};
type StatusPageData = {
  status?: { indicator?: string };
  components?: StatusPageComponent[];
  incidents?: StatusPageIncident[];
};

const HISTORY_DAYS = 90;
const CACHE_MS = 60_000;

const STATUS_SOURCES = [
  {
    id: 'swap-routing',
    service: 'Relay (deposits)',
    baseUrl: 'https://status.relay.link',
    component: /^api$/i,
  },
  {
    id: 'wallet-connectivity',
    service: 'Wallet connectivity',
    // Privy (sign-in and Arcto wallets). Its page is not Statuspage: the component list lives at components.json and
    // nests children (Embedded wallets sits under Wallet infrastructure); it has no incidents.json.
    baseUrl: 'https://status.privy.io',
    summaryPath: 'components',
    component: /^(?:apis|sdks|embedded wallets|wallet creation|wallet transactions|wallet connectors)$/i,
  },
  {
    id: 'blockchain-rpc',
    service: 'Blockchain RPC',
    baseUrl: 'https://status.alchemy.com',
    component: /^(?:ethereum|solana|base|arbitrum(?: one)?|optimism|polygon(?: pos)?|robinhood(?: chain)?|hyperliquid(?: evm)?)(?:\s+(?:mainnet|network|rpc(?: nodes)?))?$/i,
  },
  {
    id: 'perps-trading',
    service: 'Perpetuals trading',
    baseUrl: 'https://hyperliquid.statuspage.io',
    component: /^(?:api|hyperliquid l1)$/i,
  },
] as const;

let cached: { expiresAt: number; rows: ServiceUptime[] } | undefined;
/** Visitors arriving while a check runs share it (12 upstream calls once, not once per visitor). */
let checking: Promise<ServiceUptime[]> | null = null;

function normalizeState(value?: string): ServiceState {
  switch (value?.toLowerCase()) {
    case 'operational':
    case 'none':
      return 'operational';
    case 'degraded_performance':
    case 'partial_outage':
    case 'minor':
    case 'maintenance':
    case 'under_maintenance':
      return 'degraded';
    case 'major_outage':
    case 'full_outage':
    case 'critical':
    case 'major':
      return 'outage';
    default:
      return 'unknown';
  }
}

async function readStatusPage(baseUrl: string, path: string): Promise<StatusPageData> {
  const response = await fetch(`${baseUrl}/api/v2/${path}.json`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(7_000),
  });
  if (!response.ok) throw new Error('Status feed unavailable');
  return response.json() as Promise<StatusPageData>;
}

function utcDate(date: Date) {
  return date.toISOString().slice(0, 10);
}

function makeHistory(allIncidents: StatusPageIncident[], incidents: StatusPageIncident[], now: Date): DayStatus[] {
  const firstDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  firstDay.setUTCDate(firstDay.getUTCDate() - (HISTORY_DAYS - 1));
  const lastIncident = allIncidents.reduce<Date | null>((oldest, incident) => {
    const created = new Date(incident.started_at || incident.created_at || '');
    if (!Number.isFinite(created.getTime())) return oldest;
    return !oldest || created < oldest ? created : oldest;
  }, null);
  const historyIsComplete = Boolean(lastIncident && lastIncident <= firstDay);

  return Array.from({ length: HISTORY_DAYS }, (_, index) => {
    const day = new Date(firstDay);
    day.setUTCDate(day.getUTCDate() + index);
    const start = day.getTime();
    const end = start + 86_400_000;
    let state: ServiceState = historyIsComplete || (lastIncident && start >= lastIncident.getTime()) ? 'operational' : 'unknown';
    const incidentDetails: string[] = [];

    for (const incident of incidents) {
      const incidentStart = Date.parse(incident.started_at || incident.created_at || '');
      const incidentEnd = incident.resolved_at ? Date.parse(incident.resolved_at) : now.getTime();
      if (!Number.isFinite(incidentStart) || incidentStart >= end || incidentEnd <= start) continue;
      const next = normalizeState(incident.impact || (incident.status === 'resolved' ? 'minor' : 'major'));
      if (next === 'outage' || (next === 'degraded' && state !== 'outage')) state = next;
      const title = incident.name?.trim();
      const dayUpdates = (incident.incident_updates || [])
        .filter((update) => {
          const updatedAt = Date.parse(update.created_at || '');
          return Number.isFinite(updatedAt) && updatedAt >= start && updatedAt < end;
        })
        .map((update) => update.body?.replace(/\s+/g, ' ').trim())
        .filter((body): body is string => Boolean(body));
      const detail = [title || 'Provider incident', ...dayUpdates.slice(-1)]
        .filter(Boolean)
        .join(' — ')
        .slice(0, 240);
      if (!incidentDetails.includes(detail)) incidentDetails.push(detail);
    }
    return { date: utcDate(day), state, ...(incidentDetails.length ? { incidentDetails } : {}) };
  });
}

async function readRelayApiHistory(componentId: string, now: Date): Promise<{ history: DayStatus[]; uptimePercent: number } | null> {
  try {
    const response = await fetch('https://status.relay.link', {
      headers: { accept: 'text/html' },
      signal: AbortSignal.timeout(7_000),
    });
    if (!response.ok) return null;
    // The public status page includes its published component uptime and
    // impact timeline in its server-rendered page data. This provides the
    // component-level history that summary/incidents.json do not expose.
    const html = (await response.text()).replace(/\\"/g, '"');
    const escapedId = componentId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const uptimePattern = new RegExp(`"component_id":"${escapedId}","data_available_since":"([^"]+)","status_page_component_group_id":"[^"]*","uptime":"([0-9.]+)"`);
    const uptimeMatch = html.match(uptimePattern);
    if (!uptimeMatch) return null;
    const dataAvailableSince = Date.parse(uptimeMatch[1]);
    const uptimePercent = Number(uptimeMatch[2]);
    if (!Number.isFinite(dataAvailableSince) || !Number.isFinite(uptimePercent)) return null;

    const impactPattern = new RegExp(`"component_id":"${escapedId}","end_at":"([^"]*)","id":"[^"]*","start_at":"([^"]+)","status":"([^"]+)"`, 'g');
    const impacts = [...html.matchAll(impactPattern)].map((match) => ({
      startAt: Date.parse(match[2]),
      endAt: match[1] === '$undefined' ? now.getTime() : Date.parse(match[1]),
      state: normalizeState(match[3]),
    })).filter((impact) => Number.isFinite(impact.startAt) && Number.isFinite(impact.endAt));

    const firstDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    firstDay.setUTCDate(firstDay.getUTCDate() - (HISTORY_DAYS - 1));
    const history = Array.from({ length: HISTORY_DAYS }, (_, index) => {
      const day = new Date(firstDay);
      day.setUTCDate(day.getUTCDate() + index);
      const start = day.getTime();
      const end = start + 86_400_000;
      let state: ServiceState = start >= dataAvailableSince ? 'operational' : 'unknown';
      for (const impact of impacts) {
        if (impact.startAt >= end || impact.endAt <= start) continue;
        if (impact.state === 'outage' || (impact.state === 'degraded' && state !== 'outage')) state = impact.state;
      }
      return { date: utcDate(day), state };
    });
    return { history, uptimePercent };
  } catch {
    return null;
  }
}


/**
 * Privy's status page (Instatus) publishes each component's 90-day uptime and every outage in its server-rendered page
 * data ("componentsUptime": { <component id>: { uptime: "100.0", outages: [{ from, to, status }] } }). Owner, 4 Dec
 * 2026: Wallet Connectivity's uptime comes from Privy (it came from Reown before). The figure is the average of the
 * matched components; a day is degraded or down when any of them had an outage that day.
 */
async function readInstatusHistory(baseUrl: string, componentIds: string[], now: Date): Promise<{ history: DayStatus[]; uptimePercent: number } | null> {
  try {
    if (!componentIds.length) return null;
    const response = await fetch(baseUrl, { headers: { accept: 'text/html' }, signal: AbortSignal.timeout(7_000) });
    if (!response.ok) return null;
    const html = (await response.text()).slice(0, 4_000_000).replace(/\\"/g, '"');
    const key = '"componentsUptime":{';
    const at = html.indexOf(key);
    if (at < 0) return null;
    // The object right after the key, by matching braces.
    let depth = 0;
    let end = -1;
    for (let i = at + key.length - 1; i < html.length; i += 1) {
      const char = html[i];
      if (char === '{') depth += 1;
      else if (char === '}') { depth -= 1; if (depth === 0) { end = i + 1; break; } }
    }
    if (end < 0) return null;
    type Outage = { from?: string; to?: string | null; status?: string };
    const all = JSON.parse(html.slice(at + key.length - 1, end)) as Record<string, { uptime?: string; outages?: Outage[] }>;
    const mine = componentIds.map((id) => all[id]).filter((row): row is { uptime?: string; outages?: Outage[] } => Boolean(row));
    const uptimes = mine.map((row) => Number(row.uptime)).filter(Number.isFinite);
    if (!uptimes.length) return null;
    const uptimePercent = Math.round((uptimes.reduce((sum, value) => sum + value, 0) / uptimes.length) * 1000) / 1000;
    const since = Date.parse((html.match(/"startDate":"([^"]+)"/) ?? [])[1] ?? '');

    const stateOf = (status?: string): ServiceState => (status === 'MAJOROUTAGE' ? 'outage' : 'degraded');
    const label = (status?: string) => (status === 'MAJOROUTAGE' ? 'Major outage' : status === 'PARTIALOUTAGE' ? 'Partial outage' : status === 'UNDERMAINTENANCE' ? 'Maintenance' : 'Degraded performance');
    const hhmm = (time: number) => new Date(time).toISOString().slice(11, 16);
    const outages = mine.flatMap((row) => row.outages ?? []).map((outage) => ({
      start: Date.parse(outage.from ?? ''), end: outage.to ? Date.parse(outage.to) : now.getTime(), status: outage.status,
    })).filter((outage) => Number.isFinite(outage.start) && Number.isFinite(outage.end));

    const firstDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    firstDay.setUTCDate(firstDay.getUTCDate() - (HISTORY_DAYS - 1));
    const history = Array.from({ length: HISTORY_DAYS }, (_, index) => {
      const day = new Date(firstDay);
      day.setUTCDate(day.getUTCDate() + index);
      const start = day.getTime();
      const dayEnd = start + 86_400_000;
      let state: ServiceState = !Number.isFinite(since) || dayEnd > since ? 'operational' : 'unknown';
      const incidentDetails: string[] = [];
      for (const outage of outages) {
        if (outage.start >= dayEnd || outage.end <= start) continue;
        const next = stateOf(outage.status);
        if (next === 'outage' || state !== 'outage') state = next;
        const detail = `Privy: ${label(outage.status)}, ${hhmm(Math.max(outage.start, start))}–${hhmm(Math.min(outage.end, dayEnd - 60_000))} UTC`;
        if (!incidentDetails.includes(detail)) incidentDetails.push(detail);
      }
      return { date: utcDate(day), state, ...(incidentDetails.length ? { incidentDetails } : {}) };
    });
    return { history, uptimePercent };
  } catch {
    return null;
  }
}

function selectServiceState(page: StatusPageData, componentMatcher: RegExp): ServiceState {
  const matching = (page.components || []).filter((component) => component.name && componentMatcher.test(component.name));
  const states = matching.map((component) => normalizeState(component.status));
  if (states.includes('outage')) return 'outage';
  if (states.includes('degraded')) return 'degraded';
  if (states.includes('operational')) return 'operational';
  // The page-level summary may be degraded by another component. Never use it
  // as a substitute for the specific service component being displayed.
  return 'unknown';
}

async function readService(source: (typeof STATUS_SOURCES)[number], now: Date): Promise<ServiceUptime> {
  try {
    const [summary, incidentResponse] = await Promise.all([
      readStatusPage(source.baseUrl, 'summaryPath' in source ? source.summaryPath : 'summary'),
      readStatusPage(source.baseUrl, 'incidents').catch(() => ({ incidents: [] })),
    ]);
    // Child components (Privy nests them) count like top-level ones.
    const components = (summary.components || [])
      .flatMap((component) => [component, ...((component as { children?: typeof component[] }).children ?? [])])
      .filter((component) => component.name && source.component.test(component.name));
    const state = selectServiceState({ ...summary, components }, source.component);
    const allIncidents = incidentResponse.incidents || [];
    const incidents = allIncidents.filter((incident) => {
      const incidentTitle = incident.name || '';
      if (source.id === 'blockchain-rpc' && /\b(devnet|testnet|sepolia|holesky|goerli)\b/i.test(incidentTitle)) return false;
      if (source.id === 'blockchain-rpc' && /\b(data api|token\/portfolio api|streaming|websocket|grpc|bundler)\b/i.test(incidentTitle)) return false;
      const affectedNames = [
        ...(incident.components || []).map((component) => component.name),
        ...(incident.incident_updates || []).flatMap((update) => (update.affected_components || []).map((component) => component.name)),
      ].filter((name): name is string => Boolean(name));
      if (affectedNames.length) return affectedNames.some((name) => source.component.test(name));

      // Some status feeds omit affected-component IDs. For those, use a chain
      // named in the incident headline; an unrelated network must not color
      // this service's history graph.
      return source.id === 'swap-routing' && /\bapi\b/i.test(incidentTitle);
    });
    const service: ServiceUptime = { id: source.id, service: source.service, state, history: makeHistory(allIncidents, incidents, now), group: 'provider' };
    if (source.id === 'swap-routing') {
      const apiComponent = components.find((component) => component.name?.toLowerCase() === 'api');
      if (apiComponent?.id) {
        const published = await readRelayApiHistory(apiComponent.id, now);
        if (published) {
          const incidentDetailsByDate = new Map(service.history.map((day) => [day.date, day.incidentDetails]));
          service.history = published.history.map((day) => ({
            ...day,
            ...(incidentDetailsByDate.get(day.date)?.length ? { incidentDetails: incidentDetailsByDate.get(day.date) } : {}),
          }));
          service.reportedUptimePercent = published.uptimePercent;
        }
      }
    }
    if (source.id === 'wallet-connectivity') {
      const published = await readInstatusHistory(source.baseUrl, components.map((component) => component.id).filter((id): id is string => Boolean(id)), now);
      if (published) {
        service.history = published.history;
        service.reportedUptimePercent = published.uptimePercent;
      }
    }
    return service;
  } catch {
    return {
      id: source.id,
      service: source.service,
      state: 'unknown',
      history: makeHistory([], [], now).map((day) => ({ ...day, state: 'unknown' })),
      group: 'provider',
    };
  }
}

/**
 * One list in a fixed order with consistent names. Keys are the names as they arrive (lowercased): our own components
 * from our status page and the provider rows above. Anything unknown goes at the end under its own name.
 */
const DISPLAY: Array<[string, string]> = [
  ['relay (deposits)', 'Relay (Deposits)'],
  ['perpetuals trading', 'Perpetuals Trading'],
  ['wallet connectivity', 'Wallet Connectivity'],
  ['blockchain rpc', 'Blockchain RPC'],
  ['api and backend', 'API and Backend'],
  ['website', 'Website'],
];
const ORDER = ['Perpetuals Trading', 'Relay (Deposits)', 'Wallet Connectivity', 'Blockchain RPC', 'API and Backend', 'Website'];
function displayOrder(rows: ServiceUptime[]) {
  const named = rows.map((row) => ({ ...row, service: DISPLAY.find(([key]) => key === row.service.trim().toLowerCase())?.[1] ?? row.service }));
  const rank = (name: string) => { const index = ORDER.indexOf(name); return index < 0 ? ORDER.length : index; };
  return named.sort((a, b) => rank(a.service) - rank(b.service));
}

/**
 * `?summary=1`: one overall state for the footer's status line, without the 90-day history. Our own components decide
 * an outage; any degraded component (ours or a provider's) makes it 'degraded'.
 */
function summarize(rows: ServiceUptime[], checkedAt: string) {
  const own = rows.filter((row) => row.group === 'arcto');
  const state: ServiceState = own.some((row) => row.state === 'outage') ? 'outage'
    : rows.some((row) => row.state === 'degraded' || row.state === 'outage') ? 'degraded'
      : rows.some((row) => row.state === 'operational') ? 'operational' : 'unknown';
  const affected = rows.filter((row) => row.state === 'degraded' || row.state === 'outage').map((row) => row.service);
  return Response.json({ checkedAt, state, affected }, { headers: { 'cache-control': 'public, max-age=60' } });
}

export const GET: APIRoute = async ({ url }) => {
  const now = new Date();
  const summary = url.searchParams.get('summary') === '1';
  if (cached && cached.expiresAt > now.getTime()) {
    if (summary) return summarize(cached.rows, new Date(cached.expiresAt - CACHE_MS).toISOString());
    return Response.json({ checkedAt: new Date(cached.expiresAt - CACHE_MS).toISOString(), services: cached.rows, statusPageUrl: STATUS_PAGE_URL }, {
      headers: { 'cache-control': 'private, max-age=30' },
    });
  }

  // Shared across server instances (Redis when configured).
  const shared = await cacheGet<{ expiresAt: number; rows: ServiceUptime[] }>('uptime:v5').catch(() => null);
  if (shared && shared.expiresAt > now.getTime()) {
    cached = shared;
    if (summary) return summarize(shared.rows, new Date(shared.expiresAt - CACHE_MS).toISOString());
    return Response.json({ checkedAt: new Date(shared.expiresAt - CACHE_MS).toISOString(), services: shared.rows, statusPageUrl: STATUS_PAGE_URL }, {
      headers: { 'cache-control': 'private, max-age=30' },
    });
  }
  checking ??= (async () => {
    const [own, providers] = await Promise.all([
      readOwnStatus(),
      Promise.all(STATUS_SOURCES.map((source) => readService(source, now))),
    ]);
    return displayOrder([...own, ...providers.map((service) => ({ ...service, group: 'provider' as const }))]);
  })().finally(() => { checking = null; });
  const services = await checking;
  cached = { expiresAt: now.getTime() + CACHE_MS, rows: services };
  void cacheSet('uptime:v5', cached, Math.ceil(CACHE_MS / 1000)).catch(() => undefined);
  if (summary) return summarize(services, now.toISOString());
  return Response.json({
    checkedAt: now.toISOString(),
    services,
    statusPageUrl: STATUS_PAGE_URL,
  }, { headers: { 'cache-control': 'private, max-age=30' } });
};
