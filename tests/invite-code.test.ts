import { describe, expect, it } from 'vitest';
import { inviteCodeFromHex, inviteCodeVariants, inviteParam, isInviteCode, normalizeInvite, sameInvite } from '../src/lib/invite-code';

describe('invite codes and usernames', () => {
  it('normalises the generated code to its ARCTO- form; old PICO- codes are not invites', () => {
    expect(normalizeInvite('arcto-1a2b3c4d5e')).toBe('ARCTO-1A2B3C4D5E');
    expect(normalizeInvite(' ARCTO-1A2B3C4D5E ')).toBe('ARCTO-1A2B3C4D5E');
    expect(isInviteCode('ARCTO-1A2B3C4D5E')).toBe(true);
    expect(isInviteCode('PICO-1A2B3C4D5E')).toBe(false);
    expect(isInviteCode('ARCTOS-1A2B3C4D5E')).toBe(false);
  });
  it('one stored spelling per code; same invite regardless of letter case', () => {
    expect(inviteCodeFromHex('1a2b3c4d5e')).toBe('ARCTO-1A2B3C4D5E');
    expect(inviteCodeVariants('arcto-1a2b3c4d5e')).toEqual(['ARCTO-1A2B3C4D5E']);
    expect(inviteCodeVariants('pico-1a2b3c4d5e')).toEqual([]);
    expect(inviteCodeVariants('gabriel')).toEqual([]);
    expect(sameInvite('arcto-1a2b3c4d5e', 'ARCTO-1A2B3C4D5E')).toBe(true);
    expect(sameInvite('ARCTO-1A2B3C4D5E', 'ARCTO-1A2B3C4D5F')).toBe(false);
    expect(sameInvite(null, null)).toBe(false);
  });
  it('accepts a username with or without @', () => {
    expect(normalizeInvite('@Gabriel_7')).toBe('gabriel_7');
    expect(normalizeInvite('gabriel')).toBe('gabriel');
    expect(isInviteCode('gabriel')).toBe(false);
  });
  it('rejects anything else', () => {
    expect(normalizeInvite('')).toBeNull();
    expect(normalizeInvite('ab')).toBeNull();
    expect(normalizeInvite('12345')).toBeNull();
    expect(normalizeInvite('has space')).toBeNull();
    expect(normalizeInvite('PICO-XYZ')).toBeNull();
    expect(normalizeInvite('ARCTO-XYZ')).toBeNull();
    expect(normalizeInvite(null)).toBeNull();
  });
  it('links use the username when there is one, else the code', () => {
    expect(inviteParam({ referralId: 'ARCTO-1A2B3C4D5E', handle: 'gabriel' })).toBe('gabriel');
    expect(inviteParam({ referralId: 'ARCTO-1A2B3C4D5E', handle: null })).toBe('ARCTO-1A2B3C4D5E');
    expect(inviteParam(null)).toBeNull();
  });
});
