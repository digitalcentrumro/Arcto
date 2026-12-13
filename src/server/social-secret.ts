import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';

/**
 * Social v2 signing keys. Every one is derived (HKDF, its own label) from the existing SERVER_KEY_SECRET (32+ bytes,
 * hex or base64; the same parsing as server-key.ts), so no new secret has to be set and no two uses share a key.
 * Missing or too short = null: every caller FAILS CLOSED (no tail link is made or trusted, no Telegram group is linked).
 */
export type SocialKeyLabel = 'arcto-social-tail-v1' | 'arcto-crew-telegram-v1';

let override: Buffer | null | undefined;
/** Tests: a fixed root secret (null = none; undefined = back to the environment). */
export function setSocialSecretForTests(secret: Buffer | null | undefined) { override = secret; }

function rootSecret(): Buffer | null {
  if (override !== undefined) return override;
  const raw = (process.env.SERVER_KEY_SECRET || (import.meta.env as Record<string, string | undefined>)?.SERVER_KEY_SECRET || '').trim();
  if (!raw) return null;
  const bytes = /^[0-9a-f]+$/i.test(raw) && raw.length % 2 === 0 ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  return bytes.length >= 32 ? bytes : null;
}

/** The derived key for one use, or null (fail closed). */
export function socialKey(label: SocialKeyLabel): Buffer | null {
  const root = rootSecret();
  return root ? Buffer.from(hkdfSync('sha256', root, Buffer.alloc(0), label, 32)) : null;
}

/** base64url HMAC-SHA256 of `message`, cut to `bytes`. */
export function macOf(key: Buffer, message: string, bytes: number): string {
  return createHmac('sha256', key).update(message).digest().subarray(0, bytes).toString('base64url');
}

/** Timing-safe compare of two base64url MACs. */
export function macEqual(a: string, b: string): boolean {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}
