import { createHmac } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { localEnv } from './sign-in';

/**
 * The test account's authenticator (owner, 8 Dec 2026: two-factor on the test account, codes made by the suite). The
 * secret is Privy's TOTP setup key, kept in .env.local as PRIVY_TEST_TOTP_SECRET (e2e/tools/enroll-2fa.spec.ts saves it)
 * and never printed. RFC 6238: HMAC-SHA1, 30-second steps, 6 digits.
 */
export const TOTP_ENV = 'PRIVY_TEST_TOTP_SECRET';

function base32(secret: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = secret.replace(/[\s=-]/g, '').toUpperCase();
  let bits = '';
  for (const char of clean) {
    const value = alphabet.indexOf(char);
    if (value < 0) throw new Error('The TOTP secret is not base32.');
    bits += value.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

/** The 6-digit code for `secret` at `now` (ms). */
export function totp(secret: string, now = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 1000 / 30)));
  const hmac = createHmac('sha1', base32(secret)).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code = (hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, '0');
}

export const testTotpSecret = () => localEnv(TOTP_ENV);

/** The last 30 s step a code was handed out for: Privy refuses a code used twice (and counts it toward its limit). */
let lastStep = -1;

/** A code for the test account, never one already used, valid for at least `minLeftMs` (waits for the next step). */
export async function testAccountCode(minLeftMs = 5_000): Promise<string> {
  const secret = testTotpSecret();
  if (!secret) throw new Error(`${TOTP_ENV} is not set: run npx playwright test --project=tools (enroll-2fa).`);
  for (;;) {
    const now = Date.now();
    const step = Math.floor(now / 30_000);
    const left = 30_000 - (now % 30_000);
    if (step !== lastStep && left >= minLeftMs) { lastStep = step; return totp(secret, now); }
    await new Promise((resolve) => setTimeout(resolve, left + 250));
  }
}

/** Saves the secret to .env.local once (never printed). */
export function saveTestTotpSecret(secret: string) {
  const current = readFileSync('.env.local', 'utf8');
  if (new RegExp(`^${TOTP_ENV}=`, 'm').test(current)) throw new Error(`${TOTP_ENV} is already in .env.local.`);
  appendFileSync('.env.local', `${current.endsWith('\n') ? '' : '\n'}# The test account's authenticator (e2e/totp.ts; owner, 8 Dec 2026)\n${TOTP_ENV}=${secret}\n`);
}
