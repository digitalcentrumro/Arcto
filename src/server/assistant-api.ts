import { getCollection } from 'astro:content';
import { arctoOrigins, type ArctoSite } from '../lib/site';
import { hlInfo } from './markets-positions';
import { serverKeyEnabled, serverKeyStatus } from './server-key';
import { supportDeps } from './support-api';
import { ticketView } from './support';
import { feedbackStore, systemPrompt, type DocEntry } from './assistant';
import { hlNetwork } from '../lib/markets/network';

/**
 * Wiring for /api/assistant/* (rules in server/assistant.ts). The docs are read once per process (they ship with the
 * build). Tests replace the outside pieces with setAssistantApiForTests.
 */
export type AssistantApi = {
  docs: () => Promise<DocEntry[]>;
  info: <T>(body: Record<string, unknown>) => Promise<T>;
  autoTrading: (wallet: string) => Promise<boolean | null>;
  status: () => Promise<{ state: string; affected: string[] } | null>;
  myTickets: (account: string) => Promise<Array<{ ref: string; subject: string; statusLabel: string; updatedAt: string }>>;
  dexes: () => string[];
};

let docsCache: Promise<DocEntry[]> | null = null;
async function readDocs(): Promise<DocEntry[]> {
  const order = ['Getting started', 'Trading', 'Markets', 'Account & money', 'Fees', 'Trust & security', 'Help'];
  const entries = await getCollection('docs');
  return entries
    .map((entry) => ({ id: entry.id, title: entry.data.title, description: entry.data.description, section: entry.data.section, body: entry.body ?? '', order: entry.data.order ?? 99 }))
    .sort((a, b) => order.indexOf(a.section) - order.indexOf(b.section) || a.order - b.order)
    .map(({ order: _order, ...doc }) => doc);
}

const live = (): AssistantApi => {
  const network = hlNetwork().name;
  return {
    docs: () => { docsCache ??= readDocs().catch((error) => { docsCache = null; throw error; }); return docsCache; },
    info: (body) => hlInfo(network, body),
    autoTrading: async (wallet) => (serverKeyEnabled() ? (await serverKeyStatus(wallet)).active : null),
    status: async () => {
      const { GET } = await import('../pages/api/uptime');
      const response = await (GET as unknown as (context: { url: URL }) => Promise<Response>)({ url: new URL('http://local/api/uptime?summary=1') });
      const body = await response.json() as { state?: string; affected?: string[] };
      return body.state ? { state: body.state, affected: Array.isArray(body.affected) ? body.affected : [] } : null;
    },
    myTickets: async (account) => {
      const deps = supportDeps();
      if (!deps) return [];
      const now = deps.now();
      return (await deps.store.list(account, 20)).map((ticket) => {
        const view = ticketView(ticket, now);
        return { ref: view.ref, subject: view.subject, statusLabel: view.statusLabel, updatedAt: view.updatedAt };
      });
    },
    dexes: () => String(process.env.PUBLIC_HIP3_DEXES || 'xyz,io').split(',').map((dex) => dex.trim()).filter(Boolean),
  };
};
let override: Partial<AssistantApi> | null = null;
export function setAssistantApiForTests(api: Partial<AssistantApi> | null) { override = api; promptCache.clear(); }
export const assistantApi = (): AssistantApi => ({ ...live(), ...(override ?? {}) });

/** The stable system prompt per pair of origins (the same text every turn, so the provider can cache it). */
const promptCache = new Map<string, string>();
export async function cachedSystemPrompt(origins: Record<ArctoSite, string>): Promise<{ prompt: string; docIds: Set<string> }> {
  const docs = await assistantApi().docs();
  const key = `${origins.main}|${origins.app}|${docs.length}`;
  let prompt = promptCache.get(key);
  if (!prompt) { prompt = systemPrompt(docs, origins); promptCache.set(key, prompt); }
  return { prompt, docIds: new Set(docs.map((doc) => doc.id)) };
}

export const publicOrigins = (url: URL) => arctoOrigins(url);
export const feedback = () => feedbackStore();
