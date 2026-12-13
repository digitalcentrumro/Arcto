import { describe, expect, it } from 'vitest';
import { checkUsername, nextUsernameChangeAt, RESERVED_USERNAMES, suggestUsername, usernameHeld, USERNAME_COOLDOWN_DAYS } from '../src/lib/usernames';
import { MODES } from '../src/lib/markets/registry';

const DAY = 86_400_000;
const bad = (name: unknown) => expect(checkUsername(name).ok, String(name)).toBe(false);

describe('username rules', () => {
  it('accepts 3–20 of a–z, 0–9 and _, stored lower-case, "@" dropped', () => {
    expect(checkUsername('Frost_Orca42')).toEqual({ ok: true, username: 'frost_orca42' });
    expect(checkUsername('@abc')).toEqual({ ok: true, username: 'abc' });
    expect(checkUsername('a'.repeat(20)).ok).toBe(true);
  });
  it('refuses wrong length, characters, no letter, and _ at the ends or doubled', () => {
    for (const name of ['ab', 'a'.repeat(21), 'abc-def', 'abc def', 'ábc', '12345', '___', '_abc', 'abc_', 'ab__cd', '', null, undefined]) bad(name);
  });
  it('reserves staff and brand words, with or without _', () => {
    for (const name of ['admin', 'Support', 'arcto', 'arc_to', 'arctobot', 'privy', 'hyperliquid', 'markets', 'perps', 'swaps', 'swap', 'trade', 'me', 'security', 'deleted']) bad(name);
  });
  it('reserves brand and staff prefixes', () => {
    for (const name of ['arcto_fan', 'admin1', 'support_bob', 'official_x', 'hyperliquid_whale', 'a_r_c_t_o_x']) bad(name);
    expect(checkUsername('apico').ok).toBe(true);
    expect(checkUsername('pico42').ok).toBe(true);
  });
  it('reserves every perps mode id, slug and name from the registry', () => {
    for (const mode of MODES) {
      bad(mode.id);
      bad(mode.slug.replace(/-/g, '_'));
      bad(mode.name.toLowerCase().replace(/\s+/g, '_'));
    }
    expect(RESERVED_USERNAMES.has('onair')).toBe(true);
    expect(RESERVED_USERNAMES.has('taxpack')).toBe(true);
    bad('on_air');
    bad('tax_pack');
  });
});

describe('username changes', () => {
  const now = Date.UTC(2026, 11, 5);
  it('no date yet (first pick done, first change free) → change now', () => {
    expect(nextUsernameChangeAt(null, now)).toBeNull();
  });
  it('30 days after a change', () => {
    const changed = new Date(now - 10 * DAY);
    expect(nextUsernameChangeAt(changed, now)?.getTime()).toBe(changed.getTime() + USERNAME_COOLDOWN_DAYS * DAY);
    expect(nextUsernameChangeAt(new Date(now - 30 * DAY), now)).toBeNull();
  });
  it('holds a released name for 30 days', () => {
    expect(usernameHeld(new Date(now - 29 * DAY), now)).toBe(true);
    expect(usernameHeld(new Date(now - 30 * DAY), now)).toBe(false);
  });
});

describe('suggested names', () => {
  it('are valid, stable per seed and attempt, and differ between attempts', () => {
    const seed = '0x1111111111111111111111111111111111111111';
    for (let attempt = 0; attempt < 10; attempt++) expect(checkUsername(suggestUsername(seed, attempt)).ok).toBe(true);
    expect(suggestUsername(seed, 0)).toBe(suggestUsername(seed, 0));
    expect(suggestUsername(seed, 0)).toMatch(/^[a-z]+_[a-z]+\d{2}$/);
    expect(suggestUsername(seed, 6)).toMatch(/^[a-z]+_[a-z]+\d{3,4}$/);
    expect(new Set(Array.from({ length: 5 }, (_, i) => suggestUsername(seed, i))).size).toBeGreaterThan(1);
  });
});
