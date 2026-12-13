import { describe, expect, it } from 'vitest';
import { ACCOUNT_SECTIONS } from '../src/lib/account-sections';
import { ASSISTANT_LINKS, assistantLinkById, isAssistantHref, linkMapForPrompt } from '../src/lib/assistant/link-map';
import { automateTabFrom } from '../src/lib/markets/automate-path';
import { earnTabFrom } from '../src/lib/markets/earn-path';
import { historyTabFrom } from '../src/lib/markets/history-path';
import { modeAt } from '../src/lib/markets/places';
import { socialTabFrom } from '../src/lib/markets/social-path';
import { ticketModeFrom, ticketWhatFrom } from '../src/lib/markets/trade-screen';
import { DEFAULT_SITE_ORIGINS, resolveRoute } from '../src/lib/site';

const origins = DEFAULT_SITE_ORIGINS;
const docIds = new Set(['account/withdraw', 'trading/fees']);
const split = (path: string) => {
  const url = new URL(path, 'https://x.test');
  return { pathname: url.pathname, search: url.search, hash: url.hash };
};

describe('assistant link map', () => {
  it('has unique ids and addresses', () => {
    expect(new Set(ASSISTANT_LINKS.map((link) => link.id)).size).toBe(ASSISTANT_LINKS.length);
    expect(new Set(ASSISTANT_LINKS.map((link) => `${link.site} ${link.path}`)).size).toBe(ASSISTANT_LINKS.length);
  });

  it('every address is served by the site it names, as is (no redirect)', () => {
    for (const link of ASSISTANT_LINKS) {
      const { pathname, search } = split(link.path);
      const target = resolveRoute(pathname, search);
      if (pathname === '/') { expect(target, link.id).toBeNull(); continue; }
      expect(target, link.id).toEqual({ site: link.site, path: pathname, search });
    }
  });

  it('every tab address opens that tab', () => {
    for (const link of ASSISTANT_LINKS) {
      const [group, tab] = link.id.split('.');
      const { search, hash } = split(link.path);
      if (group === 'automate') expect(automateTabFrom(search), link.id).toBe(tab);
      if (group === 'earn') expect(earnTabFrom(search), link.id).toBe(tab);
      if (group === 'social') expect(socialTabFrom(search), link.id).toBe(tab);
      if (group === 'history') expect(historyTabFrom(search), link.id).toBe(tab);
      if (group === 'account' && tab) expect(ACCOUNT_SECTIONS.some((section) => `#${section.id}` === hash), link.id).toBe(true);
    }
    expect(ticketModeFrom(split(assistantLinkById('trade.steps')!.path).search)).toBe('steps');
    expect(ticketModeFrom(split(assistantLinkById('trade.price')!.path).search)).toBe('price');
    expect(ticketModeFrom(split(assistantLinkById('trade.time')!.path).search)).toBe('time');
    expect(ticketWhatFrom(split(assistantLinkById('trade.versus')!.path).search)).toBe('versus');
    expect(modeAt('/trade', '?list=new')?.id).toBe('debut');
    expect(modeAt('/trade', '?lev=1')?.id).toBe('cruise');
    expect(modeAt('/baskets', '?tab=build')?.id).toBe('blend');
  });

  it('every link says what is there', () => {
    for (const link of ASSISTANT_LINKS) expect(link.what.trim().length, link.id).toBeGreaterThan(8);
  });

  it('never names operator pages, the API or the beta gate', () => {
    const text = linkMapForPrompt(origins);
    expect(text).not.toMatch(/\/(admin|api|access|dev-markets)\b/i);
    for (const link of ASSISTANT_LINKS) expect(link.path).not.toMatch(/admin|\/api\/|\/access/i);
  });

  it('prompt text lists both sites with full URLs', () => {
    const text = linkMapForPrompt(origins);
    expect(text).toContain(`[Automate › Protect](${origins.app}/automate?tab=shield)`);
    expect(text).toContain(`[Account › Danger zone](${origins.app}/account#acct-danger)`);
    expect(text).toContain(`[Status](${origins.main}/uptime)`);
  });
});

describe('isAssistantHref', () => {
  const ok = (href: string) => isAssistantHref(href, origins, docIds);

  it('accepts mapped addresses, docs pages, coins and profiles', () => {
    expect(ok(`${origins.app}/automate?tab=shield`)).toBe(true);
    expect(ok(`${origins.app}/account#acct-security`)).toBe(true);
    expect(ok(`${origins.app}/positions/`)).toBe(true);
    expect(ok(`${origins.main}/docs/account/withdraw`)).toBe(true);
    expect(ok(`${origins.main}/docs/account/withdraw#fees`)).toBe(true);
    expect(ok(`${origins.app}/trade?market=BTC`)).toBe(true);
    expect(ok(`${origins.app}/p/satoshi_1`)).toBe(true);
    expect(ok(`${origins.main}/uptime`)).toBe(true);
  });

  it('refuses everything else', () => {
    expect(ok('https://evil.example/automate')).toBe(false);
    expect(ok(`${origins.app}/admin`)).toBe(false);
    expect(ok(`${origins.app}/api/perps-account/me`)).toBe(false);
    expect(ok(`${origins.app}/access`)).toBe(false);
    expect(ok(`${origins.main}/docs/not/a-page`)).toBe(false);
    expect(ok(`${origins.app}/automate?tab=shield&next=https://evil.example`)).toBe(false);
    expect(ok(`${origins.app}/account#anything`)).toBe(false);
    expect(ok(`${origins.app}/trade?market=<script>`)).toBe(false);
    expect(ok(`${origins.app}/p/../admin`)).toBe(false);
    expect(ok(`https://user:pass@${new URL(origins.app).host}/trade`)).toBe(false);
    expect(ok('javascript:alert(1)')).toBe(false);
    expect(ok('/trade')).toBe(false);
    // Docs live on the website only.
    expect(ok(`${origins.app}/docs/account/withdraw`)).toBe(false);
  });
});

describe('isAssistantHref · local dev (one origin for both sites)', () => {
  it('accepts app and website addresses on the shared origin', () => {
    const local = { main: 'http://localhost:4400', app: 'http://localhost:4400' };
    expect(isAssistantHref('http://localhost:4400/trade', local, docIds)).toBe(true);
    expect(isAssistantHref('http://localhost:4400/uptime', local, docIds)).toBe(true);
    expect(isAssistantHref('http://localhost:4400/docs/account/withdraw', local, docIds)).toBe(true);
    expect(isAssistantHref('http://localhost:4400/admin', local, docIds)).toBe(false);
  });
});
