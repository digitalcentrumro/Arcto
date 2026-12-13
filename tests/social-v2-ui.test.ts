import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  copySpaceName, defaultSpace, followPct, MAX_SPACES, NEW_SPACE, sortFollows, spaceChoices, type FollowRow,
} from '../src/components/social/follow-api';
import {
  SOCIAL_NAMES, SOCIAL_TABS, socialHref, socialModeFrom, socialOpensLive, socialTabFrom,
} from '../src/lib/markets/social-path';
import { modeAt } from '../src/lib/markets/places';
import { botHandle, linkSteps } from '../src/components/markets/modes/crews/telegram';
import { tailSummary } from '../src/components/social/TailNote';
import { AllowCopyRow, ALLOW_COPY_LINE } from '../src/components/identity/ProfileSettings';
import { List } from '../src/components/ui';

/** Social v2 UI: tabs and old links, Follow rules, crew Telegram steps, the tail note, merged products. */
const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

describe('Social tabs (v2 names, old links kept)', () => {
  it('Crews · Duels · League · Following · Gifts', () => {
    expect(SOCIAL_TABS.map((t) => t.label)).toEqual(['Crews', 'Duels', 'League', 'Copy trades', 'Gifts']);
    expect(SOCIAL_NAMES.showdown).toBe('Duels');
    expect(socialHref('following')).toBe('/social?tab=following');
  });

  it('old ids, new words and merged products all open a tab', () => {
    const tab = (value: string) => socialTabFrom(`?tab=${value}`);
    expect([tab('crews'), tab('showdown'), tab('climb'), tab('treat'), tab('following')]).toEqual(['crews', 'showdown', 'climb', 'treat', 'following']);
    expect([tab('duels'), tab('league'), tab('gifts'), tab('Gift'), tab('follow')]).toEqual(['showdown', 'climb', 'treat', 'treat', 'following']);
    expect([tab('onair'), tab('clips'), tab('feed'), tab('nope'), socialTabFrom('')]).toEqual(['crews', 'crews', 'crews', 'crews', 'crews']);
    expect(socialOpensLive('?tab=onair')).toBe(true);
    expect(socialOpensLive('?tab=crews')).toBe(false);
  });

  it('link previews and mode_view still name the product an address shows', () => {
    expect(socialModeFrom('?tab=onair')).toBe('onair');
    expect(socialModeFrom('?tab=clips')).toBe('clips');
    expect(socialModeFrom('?tab=duels')).toBe('showdown');
    expect(socialModeFrom('?tab=following')).toBeNull();
    expect(modeAt('/social', '?tab=league')?.id).toBe('climb');
    expect(modeAt('/social', '?tab=following')).toBeNull();
    expect(modeAt('/social', '?tab=treat&gift=7')?.id).toBe('treat');
  });
});

describe('Follow a trader', () => {
  const row = (over: Partial<FollowRow>): FollowRow => ({ id: 'a', leader: 'frost', budgetUsd: 250, lossLimitPct: 20, status: 'active', realizedUsd: 0, note: null, createdAt: 1, ...over });

  it('results in % of the budget; running first, newest first', () => {
    expect(followPct(row({ realizedUsd: 25 }))).toBe(10);
    expect(followPct(row({ realizedUsd: -50, budgetUsd: 100 }))).toBe(-50);
    expect(followPct(row({ budgetUsd: 0 }))).toBeNull();
    const sorted = sortFollows([row({ id: 's', status: 'stopped', createdAt: 9 }), row({ id: 'a1', createdAt: 2 }), row({ id: 'c', status: 'stopping', createdAt: 5 }), row({ id: 'a2', createdAt: 3 })]);
    expect(sorted.map((f) => f.id)).toEqual(['a2', 'a1', 'c', 's']);
  });

  it('a new Space by default while there is room; the server’s Space name rules', () => {
    const wallets = [{ address: '0xAAA', name: 'Main' }, { address: '0xBBB', name: 'Space 2' }];
    expect(spaceChoices(wallets)).toEqual([{ id: NEW_SPACE, label: 'New Space' }, { id: '0xaaa', label: 'Main' }, { id: '0xbbb', label: 'Space 2' }]);
    expect(defaultSpace(wallets, '0xBBB')).toBe(NEW_SPACE);
    const full = Array.from({ length: MAX_SPACES }, (_, i) => ({ address: `0x${i}`, name: `S${i}` }));
    expect(spaceChoices(full).some((c) => c.id === NEW_SPACE)).toBe(false);
    expect(defaultSpace(full, '0x3')).toBe('0x3');
    expect(copySpaceName('frost_orca42')).toBe('Copy frost_orca42');
    expect(copySpaceName('a_very_long_name_xyz').length).toBeLessThanOrEqual(20);
    expect(copySpaceName('a@b')).toBe('Copy ab');
  });

  it('"Allow copying" says what followers see in one line, off until loaded', () => {
    const client = new QueryClient();
    const html = renderToStaticMarkup(h(QueryClientProvider, { client }, h(List, null, h(AllowCopyRow, { isPublic: false }))));
    expect(html).toMatch(/Allow copying/);
    expect(html).toMatch(/role="switch"[^>]*aria-checked="false"/);
    expect(ALLOW_COPY_LINE).toMatch(/never \$/);
    expect(ALLOW_COPY_LINE.split(/\s+/).length).toBeLessThanOrEqual(14);
  });
});

describe('crew Telegram and the tail note', () => {
  it('three plain steps with the bot and the command', () => {
    expect(botHandle(null)).toBe('@arctomarketbot');
    expect(botHandle('@otherbot')).toBe('@otherbot');
    expect(linkSteps('arctomarketbot', '/link ABC123')).toEqual(['Add @arctomarketbot to your Telegram group', 'Send /link ABC123 in the group', 'Done: crew trades show up there']);
  });

  it('what a tail link shows', () => {
    const plan = { kind: 'trade' as const, legs: [{ coin: 'BTC', side: 'up' as const, leverage: 5, weight: 1 }], order: 'market' as const, href: '', tailed: '' };
    const tail = { kind: 'trade' as const, legs: [{ coin: 'BTC', side: 'up' as const, entry: 97000, leverage: 5, weight: 1 }], pct: 4.2, pack: null, sharedAt: 0, usd: null, sharer: null };
    expect(tailSummary({ tail, plan })).toBe('Up on BTC · 5×');
    expect(tailSummary({ tail: { ...tail, kind: 'basket', legs: [...tail.legs, { coin: 'xyz:TSLA', side: 'down', entry: null, leverage: null, weight: 0.5 }] }, plan })).toBe('a basket of BTC, TSLA');
  });
});

describe('merges (plan step 5)', () => {
  it('one Share sheet everywhere: ShareCall draws it; crews, duels, gifts and the creator page use ShareButton', () => {
    expect(read('src/components/perps-app/ShareCall.tsx')).toMatch(/<ShareSheet target=\{target\}/);
    for (const file of ['src/components/markets/modes/crews/index.tsx', 'src/components/markets/modes/showdown/index.tsx', 'src/components/markets/modes/treat/index.tsx', 'src/components/identity/ProfilePage.tsx']) {
      expect(read(file), file).toMatch(/<ShareButton /);
    }
  });

  it('gifts are shared privately; claims are signed here and relayed (no HYPE)', () => {
    const treat = read('src/components/markets/modes/treat/index.tsx');
    expect(treat).toMatch(/card="gift" private/);
    expect(treat).toMatch(/prepareClaim\(/);
    expect(treat).toMatch(/relayOnServer</);
    expect(treat).toMatch(/takeKeyFromAddress\(window\)/);
  });

  it('On air lives on the creator page as Go live; UI names are Duels and League', () => {
    expect(read('src/components/identity/ProfilePage.tsx')).toMatch(/<GoLiveSheet /);
    expect(read('src/components/identity/GoLiveSheet.tsx')).toMatch(/<OnairMode /);
    const showdown = read('src/components/markets/modes/showdown/index.tsx');
    expect(showdown).not.toMatch(/main="showdown"|No showdowns|Your showdowns/);
    expect(read('src/components/markets/modes/climb/index.tsx')).not.toMatch(/>(Join|Leave) Climb</);
  });

  it('results in % on social screens: no dollar figure next to other people', () => {
    for (const file of ['src/components/identity/ProfilePage.tsx', 'src/components/social/TailNote.tsx']) {
      expect(read(file), file).not.toMatch(/signedMoney|fmtSignedUsd|toFixed\(2\)/);
    }
  });
});

describe('Social intros (v2 polish: no empty void)', () => {
  it('an Example preview of people and % results, labelled "Example", with the kit Empty under it', async () => {
    const { ExamplePeople, SocialIntro, SOCIAL_EXAMPLES } = await import('../src/components/social/SocialIntro');
    const html = renderToStaticMarkup(h(SocialIntro, { mode: 'crews', ...SOCIAL_EXAMPLES.crews, title: 'Start a crew, then share its invite link' }));
    expect(html).toContain('Example · ');
    expect(html).toContain('aria-label="Example: ');
    expect(html).toContain(SOCIAL_EXAMPLES.crews.line);
    expect(html).toContain('+4.2%');
    expect(html).toContain('−0.9%');
    expect(html).toContain('Start a crew, then share its invite link');
    expect(html).not.toMatch(/\$\d/);
    const ranked = renderToStaticMarkup(h(ExamplePeople, { people: SOCIAL_EXAMPLES.climb.people, caption: 'x' }));
    expect(ranked).toContain('Moving up');
    expect(ranked).toContain('>You<');
  });

  it('Crews, Duels, League and Copy trades open on their intro (one secondary action at most)', () => {
    const files = {
      crews: 'src/components/markets/modes/crews/index.tsx',
      showdown: 'src/components/markets/modes/showdown/index.tsx',
      climb: 'src/components/markets/modes/climb/index.tsx',
      following: 'src/components/social/FollowingMode.tsx',
    } as const;
    for (const [id, file] of Object.entries(files)) {
      const source = read(file);
      expect(source, id).toContain(`SOCIAL_EXAMPLES.${id}`);
      expect(source, id).toMatch(/<SocialIntro mode="/);
      expect(source, id).not.toMatch(/variant="primary"[^>]*>Sign in/);
    }
    expect(read('src/components/markets/modes/crews/index.tsx')).not.toContain('<ShellEmpty mode="crews" title="Sign in to trade with your friends" />');
  });
});
