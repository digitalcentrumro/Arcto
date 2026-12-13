/**
 * Admin in the browser (docs/ASSISTANT-PLAN.md, Phase 3): calls /api/admin/*. Every answer other than 2xx is an error
 * with the server's one line; a 404 from the guard means "not the admin" (the page then goes home).
 */
import { stepUpHeaders, type StepUpProof } from '../../lib/step-up';

export class AdminGone extends Error { constructor() { super('Not found.'); this.name = 'AdminGone'; } }
export class NeedsMfa extends Error { constructor(message: string) { super(message); this.name = 'NeedsMfa'; } }

/** Every admin change carries a step-up proof (perps.stepUp('admin.…', reason)); reads don't. */
export async function adminFetch<T = Record<string, unknown>>(path: string, init: RequestInit & { stepUp?: StepUpProof | null } = {}): Promise<T> {
  const { stepUp, ...rest } = init;
  const headers: Record<string, string> = { ...(rest.body ? { 'content-type': 'application/json' } : {}), ...stepUpHeaders(stepUp) };
  const response = await fetch(`/api/admin/${path}`, { credentials: 'same-origin', ...rest, headers });
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (response.status === 404 && body.error === 'Not found.') throw new AdminGone();
  if (response.status === 401 && (body.needsStepUp || body.needsMfa)) throw new NeedsMfa(String(body.error ?? 'Confirm again.'));
  if (!response.ok) throw new Error(typeof body.error === 'string' ? body.error : 'That didn’t work. Try again.');
  return body as T;
}

export type Status = 'open' | 'in_progress' | 'waiting_on_you' | 'resolved' | 'unresolved' | 'closed_by_user';
export type AdminTicket = {
  ref: string; subject: string; status: Status; statusLabel: string; categoryLabel: string; closed: boolean; source: 'manual' | 'assistant';
  account: string; username?: string | null; supportUnread: boolean; contactEmail: string | null; messageCount: number;
  diagnostics: { page?: string; appVersion?: string; browser?: string; space?: string };
  createdAt: string; updatedAt: string; closedAt: string | null;
};
export type AdminMessage = { id: number; author: 'user' | 'support' | 'assistant' | 'note'; body: string; createdAt: string };
export type AdminAccount = { address: string; did: string; username: string | null; createdAt: string; mfaOn: boolean; profilePublic: boolean };
export type SpaceView = {
  wallet: string; name: string; main: boolean; perpsUsd: number | null; spotUsdc: number | null; positions: number | null; openOrders: number | null;
  autoTrading: { active: boolean; validUntil: number | null } | null;
};
export type UserProfile = {
  account: AdminAccount; network: string; spaces: SpaceView[];
  events: Array<{ kind: string; source: string; device: string | null; country: string | null; createdAt: string; detail: Record<string, unknown> | null }>;
  tickets: AdminTicket[];
  log: LogRow[];
};
export type LogRow = { id: number; at: string; action: string; account: string | null; ticket: string | null; detail: Record<string, unknown> };
export type Overview = {
  accounts: number; newAccounts7d: number; network: string;
  tickets: { needsReply: number; inProgress: number; waiting: number; closed7d: number; total: number };
  ai: { configured: boolean; spentUsd: number | null };
  deletions?: { scheduled: number; held: number };
};

export const STATUS_OPTIONS: Array<{ value: Status; label: string }> = [
  { value: 'open', label: 'Open' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'waiting_on_you', label: 'Waiting on user' },
  { value: 'resolved', label: 'Closed · resolved' },
  { value: 'unresolved', label: 'Closed · unresolved' },
];

export const QUEUE_TABS = [
  { value: 'needs_reply', label: 'Needs reply' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'waiting', label: 'Waiting on user' },
  { value: 'closed', label: 'Closed' },
  { value: 'all', label: 'All' },
] as const;
export type QueueTab = (typeof QUEUE_TABS)[number]['value'];

/** Saved replies: a start, edited before sending. */
export const SAVED_REPLIES: Array<{ label: string; text: string }> = [
  { label: 'Need details', text: 'Thanks for writing. To look into this, can you send the time it happened (with your time zone), the coin and amount, and which Space you were using?' },
  { label: 'Withdrawal timing', text: 'Withdrawals from Hyperliquid to Arbitrum usually arrive within a few minutes, and Hyperliquid charges a $1 fee. Your History shows each withdrawal. If it still hasn’t arrived after 30 minutes, reply here with the time and the last 6 characters of the address.' },
  { label: 'Deposit timing', text: 'Deposits are routed through Relay and usually arrive within a few minutes, depending on the network. If it still hasn’t arrived, reply with the network, the amount and the transaction hash.' },
  { label: 'Never share codes', text: 'Please never share your two-factor codes, wallet key or backup with anyone, including us. We will never ask for them.' },
  { label: 'Solved, closing', text: 'Glad that’s sorted. I’ll close this ticket; reply here within 14 days if anything comes back.' },
];

export const usd = (value: number | null) => (value == null ? '–' : `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
export const short = (address: string) => (address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address);
export function stamp(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) ? date.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
}
