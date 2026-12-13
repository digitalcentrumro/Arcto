import type { ReactNode } from 'react';
import type { AvatarId } from '../../lib/identity';
import AvatarGlyph from '../identity/AvatarGlyph';
import { cx } from '../ui';
import { Orb } from '../ui/Orb';
import '../../styles/identity.css';
import '../../styles/markets-social.css';

/**
 * A person on the Social pages: the picked avatar (AvatarGlyph) when they have one, else a generated Orb (ui/Orb.tsx)
 * seeded by the name, so the same name always looks the same. `me` rings it in the accent. Decorative next to a visible name (aria-hidden).
 *
 *   <Avatar name="frosty" />  ·  <Avatar name={you} me size="lg" />
 */
const HUES = 4;
const PIXELS = { sm: 20, md: 28, lg: 40, xl: 56, xxl: 72 } as const;
export type AvatarSize = keyof typeof PIXELS;

export function avatarHue(name: string): number {
  let hash = 0;
  for (const char of name.toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % HUES;
}

export function initials(name: string): string {
  const clean = name.replace(/^0x/i, '').replace(/[^\p{L}\p{N} ._-]/gu, '').trim();
  if (!clean) return '?';
  const words = clean.split(/[\s._-]+/).filter(Boolean);
  const letters = words.length > 1 ? `${words[0][0]}${words[1][0]}` : clean.slice(0, 2);
  return letters.toUpperCase();
}

/** A person without a picked avatar: the kit's generated Orb (v3 round 3; no initials discs). `me` rings it in the accent. */
export default function Avatar({ name, me = false, size = 'md', className }: { name: string; me?: boolean; size?: AvatarSize; className?: string }) {
  return <Orb seed={name.replace(/^@/, '') || '?'} size={PIXELS[size]} letter={PIXELS[size] >= 28} className={cx('so-avatar', `so-avatar-${size}`, me && 'is-me', className)} />;
}

/**
 * Avatar + name, as one inline unit (the same shape as identity/PublicName, so rows line up): the picked avatar when
 * the person has one, else their initials. `me` shows "You" in the accent.
 */
export function Person({ name, avatar, me = false, size = 'sm', children }: { name: string; avatar?: AvatarId | null; me?: boolean; size?: AvatarSize; children?: ReactNode }) {
  return (
    <span className={cx('so-person', `is-${size}`, me && 'is-me')}>
      {avatar ? <AvatarGlyph id={avatar} size={PIXELS[size]} /> : <Avatar name={name} me={me} size={size} />}
      <span className="so-person-name">{me ? 'You' : name}</span>
      {children}
    </span>
  );
}

/** Only the face (the picked avatar or the initials), for a stack of crew members. */
export function Face({ name, avatar, me = false, size = 'md' }: { name: string; avatar?: AvatarId | null; me?: boolean; size?: AvatarSize }) {
  return (
    <span className={cx('so-face', me && 'is-me')} title={me ? 'You' : name}>
      {avatar ? <AvatarGlyph id={avatar} size={PIXELS[size]} /> : <Avatar name={name} me={me} size={size} />}
    </span>
  );
}
