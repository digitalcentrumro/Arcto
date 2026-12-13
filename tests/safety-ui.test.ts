import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  addAddress, destinationReady, isReady, limitText, loadSafety, NO_TOKEN_LINE, parseSafety, readyDue, readyText, relabelAddress, removeAddress, resetSafetyForTests,
  retryLine, setLimit, shortAddr,
} from '../src/components/perps-account/safety-client';
import { AddressBookList } from '../src/components/perps-account/AddressBook';
import { limitFromChoice } from '../src/components/perps-account/LossLimitSheet';
import { describeEvent } from '../src/components/perps-account/account-ui';
import { protectLine, SHIELD_HREF, shieldedCoins } from '../src/components/markets/modes/shield/ProtectCoinsRow';
import type { ModePosition } from '../src/lib/markets/engine/types';

/** Safety in the browser (Arcto v2 step 6): parsing, wording, the shared store's calls, the Shield toggle's line. */

const NOW = Date.UTC(2026, 11, 6, 15, 0, 0);
const A = '0x4444444444444444444444444444444444444444';
const B = '0x5555555555555555555555555555555555555555';

afterEach(() => { vi.unstubAllGlobals(); resetSafetyForTests(); });

describe('safety client · parsing and wording', () => {
  it('parses GET /safety, dropping anything malformed', () => {
    expect(parseSafety({
      mfaOn: true,
      addresses: [{ address: A, label: 'Ledger', createdAt: 'x', readyAt: '2026-12-07T15:00:00.000Z', ready: false }, { address: 'bad', readyAt: 'x' }, null],
      spaces: [{ wallet: A, name: 'Main', main: true, limitUsd: 100, nextLimitUsd: null, nextFrom: null }, { wallet: 'no' }],
    })).toEqual({
      mfaOn: true,
      addresses: [{ address: A, label: 'Ledger', createdAt: 'x', readyAt: '2026-12-07T15:00:00.000Z', ready: false }],
      spaces: [{ wallet: A, name: 'Main', main: true, limitUsd: 100, nextLimitUsd: null, nextFrom: null }],
    });
    expect(parseSafety(null)).toEqual({ mfaOn: false, addresses: [], spaces: [] });
  });
  it('"Ready in 23 h", minutes under an hour, Ready once the time has come', () => {
    const at = (ms: number) => ({ readyAt: new Date(NOW + ms).toISOString(), ready: false });
    expect(readyText(at(22.5 * 3_600_000), NOW)).toBe('Ready in 23 h');
    expect(readyText(at(40 * 60_000), NOW)).toBe('Ready in 40 min');
    // The clock says the time has come but the server hasn't: not usable, "Ready soon" (display only).
    expect(readyText(at(-1), NOW)).toBe('Ready soon');
    expect(readyText({ ...at(22.5 * 3_600_000), ready: true }, NOW)).toBe('Ready');
    expect(readyText({ readyAt: 'x', ready: true }, NOW)).toBe('Ready');
    expect(shortAddr(A)).toBe('0x4444…4444');
  });
  it('ready = the server flag only, never the device clock', () => {
    const past = new Date(NOW - 86_400_000).toISOString();
    const future = new Date(NOW + 86_400_000).toISOString();
    expect(isReady({ ready: false })).toBe(false);
    expect(isReady({ ready: true })).toBe(true);
    expect(isReady({ ready: 'true' as unknown as boolean })).toBe(false);
    expect(readyDue([{ readyAt: past, ready: false }], NOW)).toBe(true);
    expect(readyDue([{ readyAt: future, ready: false }, { readyAt: past, ready: true }], NOW)).toBe(false);
  });
  it('limit wording', () => {
    expect(limitText({ limitUsd: null, nextLimitUsd: null, nextFrom: null })).toEqual({ now: 'Off', next: null });
    expect(limitText({ limitUsd: 100, nextLimitUsd: 250, nextFrom: '2026-12-07T00:00:00.000Z' })).toEqual({ now: '$100 a day', next: '$250 from 00:00 UTC' });
    expect(limitText({ limitUsd: 100, nextLimitUsd: null, nextFrom: '2026-12-07T00:00:00.000Z' }).next).toBe('Off from 00:00 UTC');
  });
  it('loss limit choices', () => {
    expect(limitFromChoice('off', '')).toBeNull();
    expect(limitFromChoice('50', '')).toBe(50);
    expect(limitFromChoice('100', '7')).toBe(100);
    expect(limitFromChoice('custom', '75.5')).toBe(75.5);
    expect(limitFromChoice('custom', '5')).toBeUndefined();
    expect(limitFromChoice('custom', '')).toBeUndefined();
  });
  it('security history lines for the new events', () => {
    expect(describeEvent({ kind: 'withdraw_address_added', detail: { address: A } })).toEqual({ label: 'Withdrawal address added 0x4444…4444', tone: 'warn', icon: 'book' });
    expect(describeEvent({ kind: 'withdraw_address_removed', detail: {} }).label).toBe('Withdrawal address removed');
    expect(describeEvent({ kind: 'loss_limit_set', detail: { limitUsd: 100, applies: 'now' } }).label).toBe('Loss limit $100 a day');
    expect(describeEvent({ kind: 'loss_limit_set', detail: { limitUsd: 0, applies: 'tomorrow' } }).label).toBe('Loss limit off from 00:00 UTC');
    expect(describeEvent({ kind: 'loss_limit_reached', detail: {} })).toMatchObject({ label: 'Daily loss limit reached', icon: 'gauge' });
  });
});

describe('safety client · calls', () => {
  it('sets a limit with POST {wallet, limitUsd} and re-reads; destinationReady re-reads the book (fails closed)', async () => {
    const calls: Array<{ url: string; body?: unknown }> = [];
    const book = { mfaOn: true, addresses: [{ address: A, label: '', readyAt: new Date(Date.now() - 1000).toISOString(), ready: true }, { address: B, label: '', readyAt: new Date(Date.now() + 3_600_000).toISOString(), ready: false }], spaces: [] };
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.includes('safety-limits')) return new Response(JSON.stringify({ applies: 'tomorrow', limit: {} }), { status: 200 });
      return new Response(JSON.stringify(book), { status: 200 });
    }));
    expect(await setLimit(A, null)).toEqual({ ok: true, applies: 'tomorrow' });
    expect(calls[0]).toEqual({ url: '/api/perps-account/safety-limits', body: { wallet: A, limitUsd: null } });
    expect(calls[1].url).toBe('/api/perps-account/safety');
    expect(await destinationReady(A.toUpperCase().replace('0X', '0x'))).toBe(true);
    expect(await destinationReady(B)).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    expect(await destinationReady(A)).toBe(false);
  });
  it('a refused write keeps the server line', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'Pick $10 to $1,000,000, or off.' }), { status: 400 })));
    expect(await setLimit(A, 1)).toMatchObject({ ok: false, error: 'Pick $10 to $1,000,000, or off.' });
    await loadSafety(true);
  });
});

const proof = (n: number) => ({ nonce: String(n).repeat(64), signature: `0x${'ab'.repeat(65)}` });

describe('safety client · server ready flag and step-up proof', () => {
  it('destinationReady trusts the server flag, not readyAt against this clock', async () => {
    const book = { mfaOn: true, spaces: [], addresses: [
      { address: A, label: '', readyAt: new Date(Date.now() - 86_400_000).toISOString(), ready: false },
      { address: B, label: '', readyAt: new Date(Date.now() + 86_400_000).toISOString(), ready: true },
    ] };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(book), { status: 200 })));
    expect(await destinationReady(A)).toBe(false);
    expect(await destinationReady(B)).toBe(true);
  });
  it('add and remove send the step-up proof (x-arcto-step-up); no proof sends nothing; renaming needs none', async () => {
    const seen: Array<{ headers: Record<string, string>; body: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      seen.push({ headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ addresses: [], instant: false }), { status: 200 });
    }));
    expect(await addAddress(A, 'Ledger', proof(1))).toEqual({ ok: true, instant: false });
    expect(await removeAddress(A, proof(2))).toEqual({ ok: true });
    expect(seen.map((call) => call.headers['x-arcto-step-up'])).toEqual([`${'1'.repeat(64)}.0x${'ab'.repeat(65)}`, `${'2'.repeat(64)}.0x${'ab'.repeat(65)}`]);
    expect(seen.map((call) => (call.body as { action: string }).action)).toEqual(['add', 'remove']);
    expect(await addAddress(A, '', null)).toEqual({ ok: false, error: NO_TOKEN_LINE });
    expect(await removeAddress(A, null)).toEqual({ ok: false, error: NO_TOKEN_LINE });
    expect(seen).toHaveLength(2);
    expect(await relabelAddress(A, 'Cold')).toEqual({ ok: true });
    expect(seen[2].headers['x-arcto-step-up']).toBeUndefined();
    await loadSafety(true);
  });
  it('a 401 shows the server line and asks to try again', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'Sign-in expired' }), { status: 401 })));
    expect(await addAddress(A, '', proof(3))).toMatchObject({ ok: false, error: 'Sign-in expired. Try again.' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
    expect(await removeAddress(A, proof(4))).toEqual({ ok: false, error: NO_TOKEN_LINE, status: 401 });
    expect(retryLine('Couldn’t confirm it’s you. Try again.')).toBe('Couldn’t confirm it’s you. Try again.');
    expect(retryLine('Session ended.')).toBe('Session ended. Try again.');
  });
});

describe('address book list', () => {
  it('shows each address with its name and when it is ready', () => {
    const html = renderToStaticMarkup(h(AddressBookList, { addresses: [
      { address: A, label: 'Ledger', createdAt: '', readyAt: new Date(Date.now() + 22.5 * 3_600_000).toISOString(), ready: false },
      { address: B, label: '', createdAt: '', readyAt: new Date(Date.now() - 1).toISOString(), ready: true },
    ] }));
    expect(html).toContain('Ledger');
    expect(html).toContain('Ready in 23 h');
    expect(html).toContain('0x5555…5555');
    expect(html).toContain('aria-label="Remove Ledger"');
  });
});

describe('Protect my coins (Shield toggle)', () => {
  const pos = (coin: string, mode: ModePosition['mode'], extra: Partial<ModePosition> = {}): ModePosition => ({ address: A, coin, mode, openedAt: 1, ...extra });
  it('counts Shield’s own coins only, and links to Automate → Shield', () => {
    expect(shieldedCoins([pos('ETH', 'shield'), pos('BTC', 'shield'), pos('BTC', 'shield'), pos('SOL', 'calls'), pos('HYPE', 'shield', { resting: true })])).toEqual(['BTC', 'ETH']);
    expect(shieldedCoins(null)).toEqual([]);
    expect(protectLine([])).toBe('Keeps today’s value of coins you hold');
    expect(protectLine(['BTC', 'ETH'])).toBe('BTC, ETH protected');
    expect(protectLine(['A', 'B', 'C', 'D'])).toBe('A, B +2 protected');
    expect(SHIELD_HREF).toBe('/automate?tab=shield');
  });
});
