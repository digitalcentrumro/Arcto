import { describe, expect, it } from 'vitest';
import {
  callShareLink, modeShareLink, ogImageForPage, packShareLink, parseCallKey, profileShareLink, refCodeFromLink, shareRef,
} from '../src/server/share-links';
import { callCard, modeCard, packCard } from '../src/server/og-share-cards';
import { resolveRoute } from '../src/lib/site';
import { isPerpsAppPath, perpsSitePage } from '../src/components/markets/modes/index';

const CODE = 'ARCTO-0123456789';

describe('share links', () => {
  it('only invite codes ride in ref; usernames and junk are dropped', () => {
    const code = shareRef(CODE);
    expect(code).toMatch(/^ARCTO-/);
    expect(shareRef('frost_orca')).toBeNull();
    expect(shareRef('@frost')).toBeNull();
    expect(shareRef('<script>')).toBeNull();
    expect(refCodeFromLink(`https://perps.arcto.markets/?ref=${CODE}`)).toBe(code);
    expect(refCodeFromLink('https://perps.arcto.markets/?ref=frost')).toBeNull();
    expect(refCodeFromLink('not a url')).toBeNull();
  });
  it('builds each kind of link', () => {
    const code = shareRef(CODE)!;
    expect(callShareLink('BTC', 'up', CODE)).toBe(`/trade?market=BTC&call=up&ref=${code}`);
    expect(callShareLink('xyz:TSLA', 'down')).toBe('/trade?market=xyz%3ATSLA&call=down');
    expect(callShareLink('BTC/USD', 'up')).toBeNull();
    expect(packShareLink('Majors', 'frost')).toBe('/baskets?tab=ready&pack=majors');
    expect(modeShareLink('rivals', CODE)).toBe(`/trade?what=versus&ref=${code}`);
    expect(modeShareLink('tax-pack', CODE)).toBe(`/history?tab=tax&ref=${code}`);
    expect(modeShareLink('nope')).toBeNull();
    expect(profileShareLink('Frost_Orca', CODE)).toBe(`/p/frost_orca?ref=${code}`);
    expect(profileShareLink('a b')).toBeNull();
  });
  it('call keys', () => {
    expect(parseCallKey('BTC-up')).toEqual({ market: 'BTC', call: 'up' });
    expect(parseCallKey('xyz:TSLA-down')).toEqual({ market: 'xyz:TSLA', call: 'down' });
    expect(parseCallKey('BTC-sideways')).toBeNull();
  });
});

describe('og image for a page', () => {
  it('call / pack / mode cards come before the invite card', () => {
    expect(ogImageForPage('calls', `?market=BTC&call=up&ref=${CODE}`)).toBe('call/BTC-up');
    expect(ogImageForPage('calls', '?market=ETH&side=short')).toBe('call/ETH-down');
    expect(ogImageForPage('calls', '?market=ETH')).toBe('mode/calls');
    expect(ogImageForPage('packs', '?pack=majors')).toBe('pack/majors');
    expect(ogImageForPage('rivals', '')).toBe('mode/rivals');
    expect(ogImageForPage('', `?ref=${CODE}`)).toMatch(/^ref\/ARCTO-/);
    expect(ogImageForPage('account', '')).toBe('default');
    expect(ogImageForPage('p/frost', '?ref=frost')).toBe('default');
    expect(ogImageForPage('rivals', '', 'main')).toBe('default');
  });
  it('cards exist for known keys only', () => {
    expect(callCard('BTC-up')?.cacheKey).toContain('BTC-up');
    expect(callCard('BTC')).toBeNull();
    expect(packCard('majors')?.cacheKey).toContain('majors');
    expect(packCard('nope')).toBeNull();
    expect(modeCard('calls')).not.toBeNull();
    expect(modeCard('nope' as never)).toBeNull(); // unknown mode
  });
});

describe('profile routing', () => {
  it('/p/<name> is an app page the app opens without a reload', () => {
    expect(resolveRoute('/p/frost')).toMatchObject({ site: 'app', path: '/p/frost' });
    expect(resolveRoute('/p')).toMatchObject({ site: 'app', path: '/' });
    expect(perpsSitePage('/p/Frost', '')).toEqual({ kind: 'profile', name: 'frost' });
    expect(isPerpsAppPath('/p/frost')).toBe(true);
    expect(isPerpsAppPath('/p/x')).toBe(false);
  });
});
