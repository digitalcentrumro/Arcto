import { accountOf } from './account-map';
import { recordNotification } from './notifications';
import { defaultPingDeps, type PingPush } from './markets-ping';
import { coinLabel } from '../components/markets/modes/ping/rules';
import { automateHref } from '../lib/markets/automate-path';
import type { LifelineEvent } from './markets-lifeline';
import type { ApEvent } from './markets-autopilot';
import type { CopyEvent } from './markets-mirror-copy';
import type { Moment } from './markets-moments';

/**
 * Push notifications for what Auto trading did while you were away (build 6, owner 7 Dec 2026): a Lifeline rescue (or
 * why it couldn't), a moment opening, closing or failing, an Autopilot rule firing, a copied trade or a copy stopping.
 * They go where alerts go (Alerts → "Where alerts go": this device's push and the linked Telegram chat), within the same
 * hourly cap per account, so nobody is flooded. Sent in the background: a slow push service never holds up the worker.
 *
 * Events are per Space (wallet); devices belong to the account, so the Space is mapped to its account first.
 */

const usd = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
const side = (isLong: boolean) => (isLong ? 'Up' : 'Down');

/** Pure: a Lifeline event → the push (null = nothing to say). */
export function lifelinePush(event: LifelineEvent): PingPush | null {
  const url = automateHref('lifeline');
  if (event.ok) return { title: `Lifeline added ${usd(event.usd)} to ${coinLabel(event.coin)}`, body: 'Your trade ends further away now.', url, tag: `lifeline-${event.coin}` };
  return { title: `Lifeline couldn’t help ${coinLabel(event.coin)}`, body: event.note.slice(0, 120), url, tag: `lifeline-${event.coin}` };
}

/** Pure: a moment's new status → the push. */
export function momentPush(moment: Pick<Moment, 'label' | 'coin' | 'isLong' | 'usd' | 'status' | 'note' | 'id'> & Partial<Pick<Moment, 'closeAfterMin'>>): PingPush | null {
  const url = automateHref('moments');
  const what = `${side(moment.isLong)} ${usd(moment.usd)} on ${coinLabel(moment.coin)}`;
  const tag = `moment-${moment.id}`;
  switch (moment.status) {
    // Owner, 7 Dec 2026: "closes itself after the news" read like it had closed. Say it's open now, and when it will close.
    case 'open': return { title: `${moment.label}: your trade is open`, body: `${what} is open now. It will close by itself ${moment.closeAfterMin ? `${moment.closeAfterMin} min after the event` : 'after the event'}.`, url, tag };
    case 'done': return { title: `${moment.label}: your trade closed`, body: what, url, tag };
    case 'failed': return { title: `${moment.label}: couldn’t trade`, body: (moment.note || 'Check the moment for details.').slice(0, 120), url, tag };
    case 'missed': return { title: `${moment.label}: missed`, body: 'Auto trading wasn’t running in time, so nothing was opened.', url, tag };
    default: return null;
  }
}

/** Pure: an Autopilot event → the push. */
export function autopilotPush(event: ApEvent): PingPush {
  const url = automateHref('autopilot');
  return event.ok
    ? { title: `Autopilot opened ${coinLabel(event.coin)}`, body: event.note.slice(0, 120) || 'Your rule fired.', url, tag: `autopilot-${event.ruleId}` }
    : { title: `Autopilot couldn’t open ${coinLabel(event.coin)}`, body: event.note.slice(0, 120), url, tag: `autopilot-${event.ruleId}` };
}

/** Pure: a copy event → the push (Mirror copy or Follow a trader). */
export function copyPush(event: CopyEvent, kind: 'mirror-copy' | 'trader-copy'): PingPush {
  const url = kind === 'mirror-copy' ? '/earn?tab=mirror' : '/social';
  const what = event.coin ? coinLabel(event.coin) : 'Your copy';
  return {
    title: event.ok ? `Copied: ${what}${event.usd ? ` ${usd(event.usd)}` : ''}` : `Copy: ${what}`,
    body: event.note.slice(0, 120),
    url, tag: `${kind}-${event.coin || 'state'}`,
  };
}

export type Notifier = (wallet: string, payload: PingPush | null) => void;

/** Sends `payload` to the devices and Telegram of the account that owns `wallet` (background; never throws). */
export const notifyWallet: Notifier = (wallet, payload) => {
  if (!payload) return;
  void (async () => {
    const deps = defaultPingDeps();
    if (!deps) return;
    const account = (await accountOf(wallet, { lenient: true }).catch(() => wallet.toLowerCase())) || wallet.toLowerCase();
    await recordNotification(account, { kind: payload.url.startsWith('/earn') || payload.url.startsWith('/social') ? 'copy' : 'auto', title: payload.title, body: payload.body, url: payload.url });
    if (!(await deps.pushAllowed(account).catch(() => false))) return;
    await deps.push(account, payload).catch(() => false);
  })().catch(() => undefined);
};
