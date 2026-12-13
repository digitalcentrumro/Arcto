import { describe, expect, it } from 'vitest';
import {
  BACKUP_LINES, describeEvent, deviceLabel, mfaMethodsLabel, nextUsernameChange, normalizeUsername, parseMe, parseSecurity, shortAddress,
  shortDate, shortError, statusFromCheck, timeAgo, usernameHint, usernameReady, usernameSaveError,
} from '../src/components/perps-account/account-ui';

const NOW = Date.parse('2026-12-05T12:00:00Z');
const UA_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const UA_EDGE = `${UA_WIN} Edg/131.0`;
const UA_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1';
const UA_MAC_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_2) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15';
const UA_LINUX_FF = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
const UA_ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';

describe('username hints (client side only; the server decides)', () => {
  it('normalizes', () => {
    expect(normalizeUsername('  @Frost_Orca42 ')).toBe('frost_orca42');
  });
  it('passes good names', () => {
    for (const name of ['abc', 'frost_orca42', 'a1b', 'x'.repeat(20), 'Trader_9']) expect(usernameHint(name)).toBeNull();
  });
  it('flags the basic rules with one short line', () => {
    expect(usernameHint('')).toBeNull();
    expect(usernameHint('ab')).toBe('At least 3 characters');
    expect(usernameHint('x'.repeat(21))).toBe('At most 20 characters');
    expect(usernameHint('a-b')).toBe('Letters, numbers and _ only');
    expect(usernameHint('héllo')).toBe('Letters, numbers and _ only');
    expect(usernameHint('12345')).toBe('Add a letter');
    expect(usernameHint('_abc')).toBe('No _ at the start or end');
    expect(usernameHint('abc_')).toBe('No _ at the start or end');
    expect(usernameHint('a__b')).toBe('No double _');
  });
  it('knows reserved names and brand prefixes', () => {
    expect(usernameHint('admin')).toBe('Reserved');
    expect(usernameHint('arc_to')).toBe('Reserved');
    expect(usernameHint('arcto_fan')).toBe('Reserved');
    expect(usernameHint('support_desk')).toBe('Reserved');
  });
});

describe('availability answers', () => {
  it('maps the check route', () => {
    expect(statusFromCheck(200, { available: true, username: 'abc' })).toEqual({ state: 'available' });
    expect(statusFromCheck(200, { available: false, username: 'abc' })).toEqual({ state: 'taken', message: 'Taken' });
    expect(statusFromCheck(200, { available: false, error: 'Taken.' })).toEqual({ state: 'taken', message: 'Taken' });
    expect(statusFromCheck(200, { available: false, error: 'That username is taken.' })).toEqual({ state: 'taken', message: 'Taken' });
    expect(statusFromCheck(200, { available: false, error: 'That username is reserved.' })).toEqual({ state: 'invalid', message: 'Reserved' });
    expect(statusFromCheck(200, { available: false, error: 'Use only letters, numbers and _.' })).toEqual({ state: 'invalid', message: 'Use only letters, numbers and _' });
    expect(statusFromCheck(400, { error: 'Too short' })).toEqual({ state: 'invalid', message: 'Too short' });
    expect(statusFromCheck(401, {}).state).toBe('error');
    expect(statusFromCheck(429, {}).state).toBe('error');
    expect(statusFromCheck(503, null).state).toBe('error');
    expect(statusFromCheck(0, null).state).toBe('error');
    expect(statusFromCheck(200, {}).state).toBe('error');
  });
  it('maps the save route', () => {
    expect(usernameSaveError(409, {})).toEqual({ state: 'taken', message: 'Taken' });
    expect(usernameSaveError(400, { error: 'That username is reserved.' })).toEqual({ state: 'invalid', message: 'Reserved' });
    expect(usernameSaveError(429, { error: 'You can change your username again on 2026-12-28.', nextAt: '2026-12-28T10:00:00Z' }, NOW)).toEqual({ state: 'error', message: 'Next change 28 Dec' });
    expect(usernameSaveError(429, { error: 'Your username was just changed. Try again later.' }, NOW)).toEqual({ state: 'error', message: 'Changed recently. Try later' });
    expect(shortError('Something odd.')).toBe('Something odd');
    expect(usernameSaveError(500, {}).state).toBe('error');
  });
  it('only available or unchanged names can be saved', () => {
    expect(usernameReady({ state: 'available' })).toBe(true);
    expect(usernameReady({ state: 'same' })).toBe(true);
    for (const state of ['idle', 'checking'] as const) expect(usernameReady({ state })).toBe(false);
    expect(usernameReady({ state: 'taken', message: 'Taken' })).toBe(false);
  });
});

describe('formatting', () => {
  it('shortens addresses', () => {
    expect(shortAddress('0x7a3F9c21D4b8E0a6c5F1e2B3d4C5a6B7c8D9e0F1')).toBe('0x7a3F…e0F1');
    expect(shortAddress('0x7a3F9c21D4b8E0a6c5F1e2B3d4C5a6B7c8D9e0F1', 8, 6)).toBe('0x7a3F9c…D9e0F1');
    expect(shortAddress(null)).toBe('');
    expect(shortAddress('0x1234')).toBe('0x1234');
  });
  it('says how long ago in one short word', () => {
    expect(timeAgo(new Date(NOW - 20_000).toISOString(), NOW)).toBe('now');
    expect(timeAgo(new Date(NOW - 5 * 60_000).toISOString(), NOW)).toBe('5m');
    expect(timeAgo(new Date(NOW - 3 * 3_600_000).toISOString(), NOW)).toBe('3h');
    expect(timeAgo(new Date(NOW - 4 * 86_400_000).toISOString(), NOW)).toBe('4d');
    expect(timeAgo('2026-10-04T08:00:00Z', NOW)).toBe('4 Oct');
    expect(timeAgo('2025-10-04T08:00:00Z', NOW)).toBe('4 Oct 2025');
    expect(timeAgo(new Date(NOW + 60_000).toISOString(), NOW)).toBe('now');
    expect(timeAgo(null, NOW)).toBe('');
    expect(timeAgo('garbage', NOW)).toBe('');
  });
  it('formats dates', () => {
    expect(shortDate('2027-01-04T00:00:00Z', NOW)).toBe('4 Jan 2027');
    expect(shortDate('2026-12-24T00:00:00Z', NOW)).toBe('24 Dec');
  });
  it('gives the next username change only when it is in the future', () => {
    expect(nextUsernameChange('2026-12-28T00:00:00Z', NOW)).toBe('28 Dec');
    expect(nextUsernameChange('2026-12-01T00:00:00Z', NOW)).toBeNull();
    expect(nextUsernameChange(null, NOW)).toBeNull();
  });
  it('names devices from user agents', () => {
    expect(deviceLabel(UA_WIN)).toBe('Chrome · Windows');
    expect(deviceLabel(UA_EDGE)).toBe('Edge · Windows');
    expect(deviceLabel(UA_IPHONE)).toBe('Safari · iPhone');
    expect(deviceLabel(UA_MAC_SAFARI)).toBe('Safari · Mac');
    expect(deviceLabel(UA_LINUX_FF)).toBe('Firefox · Linux');
    expect(deviceLabel(UA_ANDROID)).toBe('Chrome · Android');
    expect(deviceLabel('Work laptop')).toBe('Work laptop');
    // As the server stores them (server/perps-accounts.ts deviceLabel).
    expect(deviceLabel('Chrome on Windows')).toBe('Chrome · Windows');
    expect(deviceLabel('Safari on macOS')).toBe('Safari · Mac');
    expect(deviceLabel('Browser on unknown device')).toBe('Browser');
    expect(deviceLabel('')).toBe('Unknown device');
    expect(deviceLabel(null)).toBe('Unknown device');
  });
  it('lists two-factor methods in plain words', () => {
    expect(mfaMethodsLabel(['totp', 'passkey'])).toBe('Authenticator app · Passkey');
    expect(mfaMethodsLabel([])).toBe('');
  });
});

describe('security events', () => {
  it('has a plain line for every kind', () => {
    const kinds = ['signin_new_device', 'mfa_on', 'mfa_off', 'username_set', 'username_changed', 'sessions_revoked', 'withdraw_started', 'export_opened', 'auto_key_on', 'auto_key_off', 'wallet_mismatch'];
    for (const kind of kinds) {
      const line = describeEvent({ kind, detail: {} });
      expect(line.label.length).toBeGreaterThan(3);
      expect(line.label).not.toMatch(/mfa|evm|signature|_/i);
    }
  });
  it('uses details and tones', () => {
    expect(describeEvent({ kind: 'username_changed', detail: { from: 'a_b', to: 'frost' } }).label).toBe('Username changed to @frost');
    expect(describeEvent({ kind: 'username_set', detail: { to: 'frost' } }).label).toBe('Username set to @frost');
    expect(describeEvent({ kind: 'sessions_revoked', detail: { action: 'revoke-others', count: 2 } }).label).toBe('Other devices signed out');
    expect(describeEvent({ kind: 'sessions_revoked', detail: { action: 'revoke-all' } }).label).toBe('All devices signed out');
    expect(describeEvent({ kind: 'withdraw_started', detail: { amount: 1250.5 } }).label).toBe('Withdrawal $1,250.5');
    expect(describeEvent({ kind: 'mfa_off', detail: {} }).tone).toBe('alert');
    expect(describeEvent({ kind: 'export_opened', detail: {} }).tone).toBe('warn');
    expect(describeEvent({ kind: 'mfa_on', detail: {} }).tone).toBe('calm');
    expect(describeEvent({ kind: 'some_new_kind', detail: {} }).label).toBe('Some new kind');
  });
  it('parses the security route (camelCase or snake_case), current device first, newest events first', () => {
    const parsed = parseSecurity({
      sessions: [
        { id: 's2', device: UA_IPHONE, last_used_at: '2026-12-05T09:00:00Z', current: false },
        { id: 's3', device: UA_WIN, lastUsedAt: '2026-12-05T11:00:00Z' },
        { id: 's1', device: UA_WIN, lastUsedAt: '2026-12-01T00:00:00Z', current: true },
        null,
      ],
      events: [
        { id: 1, kind: 'mfa_on', detail: '{"x":1}', created_at: '2026-12-01T00:00:00Z' },
        { id: 2, kind: 'export_opened', detail: null, createdAt: '2026-12-04T00:00:00Z', device: UA_WIN, country: 'DE' },
        { id: 3, detail: {} },
      ],
    });
    expect(parsed.sessions.map((s) => s.id)).toEqual(['s1', 's3', 's2']);
    expect(parsed.sessions[2].lastUsedAt).toBe('2026-12-05T09:00:00Z');
    expect(parsed.events.map((e) => e.id)).toEqual(['2', '1']);
    expect(parsed.events[1].detail).toEqual({ x: 1 });
    expect(parsed.events[0].country).toBe('DE');
    expect(parseSecurity(null)).toEqual({ sessions: [], events: [] });
  });
  it('parses /me', () => {
    expect(parseMe({ canChangeUsernameAt: '2027-01-04T00:00:00Z', signInMethods: ['email', 'google', 'x'], mfa: { on: true, methods: ['totp', 'sms'] }, createdAt: '2026-12-01T00:00:00Z' }))
      .toEqual({ canChangeUsernameAt: '2027-01-04T00:00:00Z', signInMethods: ['email', 'google'], mfaMethods: ['totp'], createdAt: '2026-12-01T00:00:00Z' });
    expect(parseMe(undefined)).toEqual({ canChangeUsernameAt: null, signInMethods: [], mfaMethods: null, createdAt: null });
  });
});

describe('backup warning', () => {
  it('has exactly three short lines', () => {
    expect(BACKUP_LINES).toHaveLength(3);
    for (const line of BACKUP_LINES) expect(line.text.split(/\s+/).length).toBeLessThanOrEqual(12);
  });
});

describe('Back up key asks the code once (owner, 12 Dec 2026: it was asked twice)', () => {
  it("our own check runs only while two-factor is off; Privy's key window asks the one code", async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('../src/components/perps-account/BackupWallet.tsx', import.meta.url), 'utf8');
    expect(source).toMatch(/if \(!account\.mfaOn\) \{\s*const verified = await account\.requireMfa\(\);/);
    expect(source.match(/requireMfa\(\)/g) ?? []).toHaveLength(1);
  });
});
