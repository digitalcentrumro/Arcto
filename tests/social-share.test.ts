import { describe, expect, it, vi } from 'vitest';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  canShowUsd, cardModel, channelHref, channelsFor, displayLink, fallbackPath, isTailable, shareFileName, shareHeadline, shareText, sheetTitle, tailBody, usdShown,
  type ShareTarget,
} from '../src/components/share/share-model';
import { resolveShareLink, TAIL_API } from '../src/components/share/share-client';
import { ShareButton, targetOf, type ShareButtonProps } from '../src/components/share/useShare';
import ShareSheet from '../src/components/share/ShareSheet';
import { callTarget } from '../src/components/perps-app/ShareCall';

/** Social v2 Share sheet: the pure model, the link resolution, the drop-in button (server render, no DOM). */
const trade: ShareTarget = { kind: 'trade', coin: 'BTC', side: 'up', pct: 4.23, usd: 12.5, leverage: 5 };
const result: ShareTarget = { kind: 'result', coin: 'xyz:TSLA', side: 'down', pct: -1.3, usd: -3 };
const basket: ShareTarget = { kind: 'basket', coins: ['BTC', 'ETH', 'SOL', 'HYPE'], sides: ['up', 'up', 'down', 'up'], pack: 'majors', pct: 2.1 };
const gift: ShareTarget = { kind: 'link', card: 'gift', url: 'https://app.arcto.markets/social?tab=treat&gift=7#0xkey', title: '$10 to trade with', private: true };
const invite: ShareTarget = { kind: 'link', card: 'invite', url: 'https://app.arcto.markets/social?tab=crews&join=AB12', title: 'Frost crew', line: '3 of 20 members.' };

describe('share model', () => {
  it('tail requests match POST /api/social/tail; link cards make none', () => {
    expect(tailBody(trade)).toEqual({ kind: 'trade', coin: 'BTC', showUsd: false });
    expect(tailBody(result)).toEqual({ kind: 'result', coin: 'xyz:TSLA', side: 'down', showUsd: false });
    expect(tailBody(basket)).toEqual({ kind: 'basket', coins: ['BTC', 'ETH', 'SOL', 'HYPE'], pack: 'majors', showUsd: false });
    expect(tailBody({ kind: 'basket', coins: ['BTC', 'ETH'] })).toEqual({ kind: 'basket', coins: ['BTC', 'ETH'], showUsd: false });
    expect(tailBody(invite)).toBeNull();
    expect(tailBody(invite, true)).toBeNull();
    expect(isTailable(trade)).toBe(true);
    expect(isTailable(invite)).toBe(false);
  });

  it('showUsd is sent true only when the profile is public AND Amounts is on', () => {
    for (const [pub, on, want] of [[true, true, true], [true, false, false], [false, true, false], [false, false, false]] as const) {
      expect(usdShown(trade, pub, on)).toBe(want);
      expect(tailBody(trade, usdShown(trade, pub, on))).toEqual({ kind: 'trade', coin: 'BTC', showUsd: want });
    }
    // No dollars to show (basket without usd) or a link card: never.
    expect(usdShown(basket, true, true)).toBe(false);
    expect(usdShown(invite, true, true)).toBe(false);
    // Only a real true counts.
    expect(tailBody(trade, 'yes' as unknown as boolean)).toMatchObject({ showUsd: false });
  });

  it('plain links when no tail link can be made, with the invite code', () => {
    expect(fallbackPath(trade, 'ARCTO-AB12')).toBe('/trade?market=BTC&call=up&ref=ARCTO-AB12');
    expect(fallbackPath(result)).toBe('/trade?market=xyz%3ATSLA&call=down');
    expect(fallbackPath(basket, 'ARCTO-AB12')).toBe('/baskets?tab=ready&pack=majors&ref=ARCTO-AB12');
    expect(fallbackPath(basket, 'bad code!')).toBe('/baskets?tab=ready&pack=majors');
    expect(fallbackPath(invite)).toBe(invite.kind === 'link' ? invite.url : '');
  });

  it('percent first; dollars only when public and switched on; never on link cards', () => {
    expect(canShowUsd(trade, false)).toBe(false);
    expect(canShowUsd(trade, true)).toBe(true);
    expect(canShowUsd({ kind: 'trade', coin: 'BTC', side: 'up', pct: 1 }, true)).toBe(false);
    expect(canShowUsd(invite, true)).toBe(false);
    expect(shareText(trade)).toBe('I’m Up on BTC (+4.2%) on @arctomarkets. Tail it:');
    expect(shareText(trade)).not.toMatch(/\$/);
    expect(shareText(trade, true)).toBe('I’m Up on BTC (+4.2% · +$12.50) on @arctomarkets. Tail it:');
    expect(shareText(result)).toBe('TSLA Down: −1.3%. Traded on @arctomarkets.');
    expect(shareText(invite)).toBe('Frost crew. 3 of 20 members.');
    const card = cardModel(trade);
    expect(card).toMatchObject({ kicker: 'Open trade', headline: 'BTC Up', big: '+4.2%', tone: 'up', usd: null, qr: true });
    expect(card.facts).toEqual([['SIDE', 'Up'], ['PACE', '5×'], ['STATUS', 'Open']]);
    expect(cardModel(trade, true).usd).toBe('+$12.50');
    expect(cardModel(result)).toMatchObject({ kicker: 'Closed trade', headline: 'TSLA Down', big: '−1.3%', tone: 'down' });
  });

  it('baskets name their coins; gifts are private (no X, no QR); file names are plain', () => {
    expect(shareHeadline(basket)).toBe('BTC, ETH, SOL +1');
    expect(cardModel(basket).legs).toEqual([{ coin: 'BTC', side: 'up' }, { coin: 'ETH', side: 'up' }, { coin: 'SOL', side: 'down' }, { coin: 'HYPE', side: 'up' }]);
    expect(channelsFor(trade)).toEqual(['copy', 'x', 'telegram', 'whatsapp', 'image']);
    expect(channelsFor(gift)).toEqual(['copy', 'telegram', 'whatsapp', 'image']);
    expect(cardModel(gift).qr).toBe(false);
    expect(cardModel(invite)).toMatchObject({ kicker: 'Crew invite', big: null, tone: 'accent', qr: true });
    expect(shareFileName(trade)).toBe('arcto-btc-up.png');
    expect(shareFileName(result)).toBe('arcto-tsla-down.png');
    expect(shareFileName(gift)).toBe('arcto-gift.png');
    expect(sheetTitle(gift)).toBe('Send your gift');
    expect(sheetTitle(basket)).toBe('Share this basket');
  });

  it('channel links carry the text and the link', () => {
    const url = 'https://app.arcto.markets/trade?market=BTC&call=up';
    expect(channelHref('x', 'Hi', url)).toBe(`https://x.com/intent/post?text=Hi&url=${encodeURIComponent(url)}`);
    expect(channelHref('telegram', 'Hi', url)).toBe(`https://t.me/share/url?url=${encodeURIComponent(url)}&text=Hi`);
    expect(channelHref('whatsapp', 'Hi', url)).toBe(`https://wa.me/?text=${encodeURIComponent(`Hi\n${url}`)}`);
    expect(displayLink('https://app.arcto.markets/trade?market=BTC&call=up&tail=' + 'x'.repeat(200))).toMatch(/^app\.arcto\.markets\/trade\?market=BTC.*…x{12}$/);
    expect(displayLink(gift.kind === 'link' ? gift.url : '')).not.toMatch(/0xkey/);
  });

  it('the old ShareCall shape maps onto targets', () => {
    expect(callTarget({ coin: 'BTC', market: 'BTC', isLong: true, pnl: 5, pct: 10, open: true, pace: '5×', entryPx: 1 }))
      .toEqual({ kind: 'trade', coin: 'BTC', side: 'up', pct: 10, usd: 5, leverage: 5 });
    expect(callTarget({ coin: 'TSLA', market: 'xyz:TSLA', isLong: false, pnl: -2, pct: null, open: false, stake: 40, entryPx: 1, exitPx: 2 }))
      .toEqual({ kind: 'result', coin: 'xyz:TSLA', side: 'down', pct: -5, usd: -2 });
  });
});

describe('share links', () => {
  const deps = (response: { ok: boolean; body: unknown }) => {
    const fetch = vi.fn(async () => ({ ok: response.ok, json: async () => response.body }) as Response);
    return { fetch: fetch as unknown as typeof globalThis.fetch, referral: async () => 'https://app.arcto.markets/?ref=ARCTO-AB12', toUrl: (p: string) => `https://app.arcto.markets${p}`, calls: fetch };
  };

  it('signed in: the tail link from the server', async () => {
    const d = deps({ ok: true, body: { token: 't', link: '/trade?market=BTC&call=up&tail=t', expiresAt: 1 } });
    expect(await resolveShareLink(trade, true, d)).toEqual({ url: 'https://app.arcto.markets/trade?market=BTC&call=up&tail=t', tail: true, note: null });
    expect(d.calls).toHaveBeenCalledWith(TAIL_API, expect.objectContaining({ method: 'POST', body: JSON.stringify({ kind: 'trade', coin: 'BTC', showUsd: false }) }));
  });

  it('Amounts on with a public profile asks the server to store the dollars', async () => {
    const d = deps({ ok: true, body: { token: 't', link: '/trade?market=BTC&call=up&tail=t', expiresAt: 1 } });
    await resolveShareLink(trade, true, d, usdShown(trade, true, true));
    expect(d.calls).toHaveBeenCalledWith(TAIL_API, expect.objectContaining({ body: JSON.stringify({ kind: 'trade', coin: 'BTC', showUsd: true }) }));
  });

  it('a refusal (not in this Space) falls back to the plain link with the invite code and keeps the reason', async () => {
    const d = deps({ ok: false, body: { error: 'Open BTC first.' } });
    expect(await resolveShareLink(trade, true, d)).toEqual({ url: 'https://app.arcto.markets/trade?market=BTC&call=up&ref=ARCTO-AB12', tail: false, note: 'Open BTC first.' });
  });

  it('signed out asks nothing; link cards are shared as given', async () => {
    const d = deps({ ok: true, body: {} });
    expect((await resolveShareLink(trade, false, d)).tail).toBe(false);
    expect(await resolveShareLink(invite, true, d)).toEqual({ url: invite.kind === 'link' ? invite.url : '', tail: false, note: null });
    expect(d.calls).not.toHaveBeenCalled();
  });
});

describe('ShareButton', () => {
  it('its own props never reach the target', () => {
    const props: ShareButtonProps = { kind: 'trade', coin: 'BTC', side: 'up', pct: 1, look: 'button', label: 'Share', size: 'md', className: 'x' };
    expect(targetOf(props)).toEqual({ kind: 'trade', coin: 'BTC', side: 'up', pct: 1 });
  });

  it('renders a quiet icon by default, a labelled button on request, and no sheet until clicked', () => {
    const icon = renderToStaticMarkup(h(ShareButton, { kind: 'result', coin: 'ETH', side: 'down', pct: -1 }));
    expect(icon).toMatch(/class="ui-iconbutton ui-iconbutton-sm"/);
    expect(icon).toMatch(/aria-label="Share"/);
    expect(icon).not.toMatch(/ui-sheet/);
    const button = renderToStaticMarkup(h(ShareButton, { kind: 'link', card: 'invite', url: 'https://x.test', title: 'Crew', look: 'primary', label: 'Invite friends' }));
    expect(button).toMatch(/ui-button-primary/);
    expect(button).toMatch(/Invite friends/);
    expect(renderToStaticMarkup(h(ShareSheet, { target: null, onClose: () => undefined }))).toBe('');
  });
});
