import { accountHref } from '../lib/account-sections';
import { configuredOrigins } from '../lib/site';
import { sendInboxEmail, sendUserEmail } from './notify';
import { primaryVerifiedEmail } from './privy-email';
import { categoryLabel, STATUS_LABELS, supportStore, type SupportDeps, type SupportNotifier, type SupportStore, type Ticket } from './support';

/**
 * Wiring for Support Tickets (rules in server/support.ts): the store, the clock, the verified email and who hears about
 * what. Tests replace any piece with setSupportApiForTests.
 */
const supportLink = () => `${configuredOrigins().app}${accountHref('acct-support')}`;
const shortAddress = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

const liveNotifier: SupportNotifier = {
  async team(ticket, message, kind) {
    const fields: Array<[string, string]> = [
      ['Ticket', `${ticket.ref} · ${categoryLabel(ticket.category)} · ${STATUS_LABELS[ticket.status]}`],
      ['Title', ticket.subject],
      [kind === 'new' ? 'Message' : 'New message from the user', message],
      ['Account', ticket.account],
      ['Opened from', [ticket.source === 'assistant' ? 'Arcto Assistant' : 'Account › Support', ticket.diagnostics.page, ticket.diagnostics.browser, ticket.diagnostics.appVersion].filter(Boolean).join(' · ')],
    ];
    if (ticket.diagnostics.space) fields.push(['Space', ticket.diagnostics.space]);
    // Replying by email reaches the user directly; until Admin (Phase 3) that's the way to answer.
    await sendInboxEmail(`[${ticket.ref}] ${kind === 'new' ? 'New ticket' : 'Reply'}: ${ticket.subject}`, fields, ticket.contactEmail ?? undefined);
  },
  async user(ticket, kind) {
    await import('./push');
    const { deliverAlert } = await import('./alert-delivery');
    const title = kind === 'reply' ? 'Arcto Support replied' : `Ticket ${STATUS_LABELS[ticket.status].toLowerCase()}`;
    await deliverAlert({ address: ticket.account, namespace: 'eip155' },
      { subject: title, lines: [`${ticket.ref}: ${ticket.subject}`], url: accountHref('acct-support'), pushKind: 'support', pushTag: `support-${ticket.ref}` }).catch(() => false);
    if (!ticket.contactEmail) return;
    const lead = kind === 'reply'
      ? `We replied to your ticket ${ticket.ref} (“${ticket.subject}”).`
      : `Your ticket ${ticket.ref} (“${ticket.subject}”) is now ${STATUS_LABELS[ticket.status].toLowerCase()}.`;
    await sendUserEmail(ticket.contactEmail, `[${ticket.ref}] ${title}`, [lead, 'Sign in to read it and reply. Replies to this email are not read.'],
      { href: supportLink(), label: 'Open your tickets' });
  },
  async received(ticket) {
    if (!ticket.contactEmail) return;
    await sendUserEmail(ticket.contactEmail, `[${ticket.ref}] We got your ticket`,
      [`Thanks, we got your ticket ${ticket.ref} (“${ticket.subject}”).`, `We’ll answer in your account and let you know here. Account ${shortAddress(ticket.account)}.`],
      { href: supportLink(), label: 'Open your tickets' });
  },
};

const live = (store: SupportStore): SupportDeps => ({
  store,
  now: Date.now,
  contactEmail: (did) => primaryVerifiedEmail(did),
  notify: liveNotifier,
});

let override: Partial<SupportDeps> | null = null;
export function setSupportApiForTests(api: Partial<SupportDeps> | null) { override = api; }

/** The rules' dependencies, or null when there is no store (routes answer 503: fail closed). */
export function supportDeps(): SupportDeps | null {
  const store = override?.store ?? supportStore();
  if (!store) return null;
  return { ...live(store), ...(override ?? {}), store };
}

export type { Ticket };
