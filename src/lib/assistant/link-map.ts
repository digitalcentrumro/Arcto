import { ACCOUNT_SECTIONS, accountHref } from '../account-sections';
import { AUTOMATE_TABS, automateHref } from '../markets/automate-path';
import { basketsHref } from '../markets/baskets-path';
import { EARN_TABS, earnHref } from '../markets/earn-path';
import { HISTORY_TABS, historyHref } from '../markets/history-path';
import { PLACES } from '../markets/places';
import { modeById, type ModeId } from '../markets/registry';
import { SOCIAL_TABS, socialHref } from '../markets/social-path';
import { TRADE_PATH } from '../markets/trade-path';
import { TICKET_MODES } from '../markets/trade-screen';
import type { ArctoSite } from '../site';

/**
 * Arcto Assistant's map of the product (docs/ASSISTANT-PLAN.md, Phase 0): every place a user can be sent, its address
 * and what is there. Built from the same tab lists the app renders, so a renamed tab or a new one shows up here; the
 * assistant may only link to these addresses and to docs pages (isAssistantHref).
 *
 * Nothing here may point at operator pages (admin), or the API: the map is shown to the model as is.
 */
export type AssistantLink = {
  /** Stable id, e.g. "automate.shield". */
  id: string;
  site: ArctoSite;
  /** Path with query and hash, e.g. "/automate?tab=shield". */
  path: string;
  /** Where it is, in the words the UI uses: "Automate › Protect". */
  title: string;
  /** One line of what the user does there. */
  what: string;
  /** True when the page shows the user's own data and needs sign-in. */
  signIn?: boolean;
};

const tagline = (id: ModeId) => modeById(id)?.tagline ?? '';

const PLACE_WHAT: Record<string, string> = {
  positions: 'Every open trade in one list: result, room left, target and stop, close or add.',
  trade: 'Trade one coin Up or Down: now, at a price, in steps or over time; or A vs B.',
  baskets: 'Several coins in one trade: a ready-made theme, or your own.',
  automate: 'Rules that trade for you, timed trades, protection, price alerts and Lifeline.',
  earn: 'Collect funding with Harvest, or put money in ranked vaults with Mirror.',
  social: 'Crews, Duels, the weekly League, Copy trades and Gifts.',
};

const TRADE_WHEN: Record<string, { query: string; what: string }> = {
  now: { query: '', what: 'Open a trade at the market price.' },
  price: { query: '?when=price', what: 'Open a trade when the price reaches a level you set (limit order).' },
  steps: { query: '?when=steps', what: tagline('steps') || 'Buy in several steps as the price moves.' },
  time: { query: '?when=time', what: 'Spread one trade over a period of time (TWAP).' },
};

const AUTOMATE_MODE: Record<string, ModeId> = { autopilot: 'autopilot', moments: 'moments', shield: 'shield', alerts: 'ping', lifeline: 'lifeline' };
const EARN_MODE: Record<string, ModeId> = { harvest: 'harvest', mirror: 'mirror' };
const SOCIAL_MODE: Record<string, ModeId> = { crews: 'crews', showdown: 'showdown', climb: 'climb', treat: 'treat' };
const HISTORY_WHAT: Record<string, string> = {
  trades: 'Every closed trade, with its result and fees.',
  calendar: 'Your results day by day on a calendar.',
  insights: 'What your trades say about you.',
  tax: 'Your tax statement for a year, with a CSV download.',
};
const ACCOUNT_WHAT: Record<string, string> = {
  'acct-profile': 'Your username and public profile.',
  'acct-spaces': 'Your Spaces (separate wallets): add, rename, switch or remove one.',
  'acct-money': 'Balances, Add money (deposit), Withdraw, Move between Spaces, the Space address and Backup key.',
  'acct-security': 'Two-factor and which actions ask for its code, sign-in email or Google, saved withdrawal addresses, each Space’s daily loss limit, signed-in devices and recent security activity.',
  'acct-alerts': 'Push alerts on this device; price, trade and Telegram alerts are set in Automate › Alerts.',
  'acct-trading': 'The trading key (Set up trading) and whether Auto trading is on, with a link to Automate.',
  'acct-support': 'Your support tickets: open a new one, read replies, reply or close.',
  'acct-danger': 'Sign out other devices or everywhere, and Delete account (deleted 14 days later, once every Space is empty).',
};

function build(): AssistantLink[] {
  const links: AssistantLink[] = [
    { id: 'app.home', site: 'app', path: '/', title: 'Markets', what: 'The app home: live markets and a way into every place.' },
  ];
  for (const place of PLACES) {
    links.push({ id: `place.${place.id}`, site: 'app', path: place.path, title: place.name, what: PLACE_WHAT[place.id] ?? place.inside, signIn: place.id === 'positions' || undefined });
  }
  for (const mode of TICKET_MODES) {
    const when = TRADE_WHEN[mode.id];
    if (when) links.push({ id: `trade.${mode.id}`, site: 'app', path: `${TRADE_PATH}${when.query}`, title: `Trade › ${mode.label}`, what: when.what });
  }
  links.push(
    { id: 'trade.versus', site: 'app', path: `${TRADE_PATH}?what=versus`, title: 'Trade › A vs B', what: tagline('rivals') },
    { id: 'trade.new', site: 'app', path: `${TRADE_PATH}?list=new`, title: 'Trade › New listings', what: tagline('debut') },
    { id: 'trade.stocks', site: 'app', path: `${TRADE_PATH}?lev=1`, title: 'Trade › Stocks & gold', what: tagline('cruise') },
    { id: 'baskets.ready', site: 'app', path: basketsHref('ready'), title: 'Baskets › Ready-made', what: tagline('packs') },
    { id: 'baskets.build', site: 'app', path: basketsHref('build'), title: 'Baskets › Build your own', what: tagline('blend') },
  );
  for (const tab of AUTOMATE_TABS) links.push({ id: `automate.${tab.id}`, site: 'app', path: automateHref(tab.id), title: `Automate › ${tab.label}`, what: tagline(AUTOMATE_MODE[tab.id]) });
  for (const tab of EARN_TABS) links.push({ id: `earn.${tab.id}`, site: 'app', path: earnHref(tab.id), title: `Earn › ${tab.label}`, what: tagline(EARN_MODE[tab.id]) });
  for (const tab of SOCIAL_TABS) {
    const what = tab.id === 'following' ? 'Follow traders and copy their trades.' : tagline(SOCIAL_MODE[tab.id]);
    links.push({ id: `social.${tab.id}`, site: 'app', path: socialHref(tab.id), title: `Social › ${tab.label}`, what });
  }
  for (const tab of HISTORY_TABS) links.push({ id: `history.${tab.id}`, site: 'app', path: historyHref(tab.id), title: tab.id === 'trades' ? 'History' : `History › ${tab.label}`, what: HISTORY_WHAT[tab.id] ?? '', signIn: true });
  links.push({ id: 'account', site: 'app', path: accountHref(), title: 'Account', what: 'Your account: sign in, Spaces, money, security and alerts.', signIn: true });
  for (const section of ACCOUNT_SECTIONS) links.push({ id: `account.${section.id.replace('acct-', '')}`, site: 'app', path: accountHref(section.id), title: `Account › ${section.label}`, what: ACCOUNT_WHAT[section.id] ?? '', signIn: true });
  links.push(
    { id: 'main.home', site: 'main', path: '/', title: 'Arcto website', what: 'What Arcto is, in one page.' },
    { id: 'main.docs', site: 'main', path: '/docs', title: 'Docs', what: 'Guides for every part of the app.' },
    { id: 'main.status', site: 'main', path: '/uptime', title: 'Status', what: 'Whether Arcto and Hyperliquid are up right now.' },
  );
  // A default tab shares its place's address (/trade is Trade › Now): keep the first, the place.
  const seen = new Set<string>();
  return links.filter((link) => {
    const key = `${link.site} ${link.path}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export const ASSISTANT_LINKS: readonly AssistantLink[] = build();

const byKey = new Map(ASSISTANT_LINKS.map((link) => [`${link.site} ${link.path}`, link]));

export const assistantLinkById = (id: string) => ASSISTANT_LINKS.find((link) => link.id === id) ?? null;

/** A full URL for a link: the site's origin plus the path. */
export const assistantUrl = (link: Pick<AssistantLink, 'site' | 'path'>, origins: Record<ArctoSite, string>) => `${origins[link.site]}${link.path}`;

/** The map as the model reads it: one markdown line per place, grouped by site. */
export function linkMapForPrompt(origins: Record<ArctoSite, string>): string {
  const line = (link: AssistantLink) => `- [${link.title}](${assistantUrl(link, origins)}): ${link.what}${link.signIn ? ' (sign-in needed)' : ''}`;
  return [
    `App (${origins.app}):`,
    ...ASSISTANT_LINKS.filter((link) => link.site === 'app').map(line),
    '',
    `Website (${origins.main}):`,
    ...ASSISTANT_LINKS.filter((link) => link.site === 'main').map(line),
    `- Docs pages: ${origins.main}/docs/<page>, for example ${origins.main}/docs/account/withdraw (anchors allowed).`,
  ].join('\n');
}

const COIN = /^[A-Za-z0-9:._-]{1,32}$/;
const USERNAME = /^[A-Za-z0-9_]{1,32}$/;

/**
 * True when the assistant may show this link: one of our two origins, and an address from the map (hash ignored for
 * docs), a docs page that exists, a coin on Trade (?market=), or a public profile (/p/<name>). Anything else is dropped
 * from the answer: a model can be talked into writing any URL.
 */
export function isAssistantHref(href: string, origins: Record<ArctoSite, string>, docIds: ReadonlySet<string>): boolean {
  let url: URL;
  try { url = new URL(href); } catch { return false; }
  if (url.username || url.password) return false;
  // Locally both sites share one origin: an address is fine when either site has it.
  const sites = (Object.keys(origins) as ArctoSite[]).filter((name) => new URL(origins[name]).origin === url.origin);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  return sites.some((site) => {
    if (site === 'main' && path.startsWith('/docs/')) return !url.search && docIds.has(path.slice('/docs/'.length));
    if (site === 'app' && path === TRADE_PATH && [...url.searchParams.keys()].join() === 'market') return COIN.test(url.searchParams.get('market') ?? '');
    if (site === 'app' && path.startsWith('/p/')) return !url.search && !url.hash && USERNAME.test(path.slice(3));
    return byKey.has(`${site} ${path}${url.search}${url.hash}`) || (!url.hash && byKey.has(`${site} ${path}${url.search}`));
  });
}
