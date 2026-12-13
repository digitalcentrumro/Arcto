import { keccak256, stringToBytes } from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';

/**
 * A gift's secret, the part of its link after "#" (never sent to any server). Since 8 Dec 2026 it is 16 random bytes,
 * base64url: 22 characters (owner: the old 66-character key made links "ugly"). The one-time claim key the contract
 * knows is derived from it on the device: keccak256("arcto-gift-v1:" + secret). 128 bits can't be guessed, and nothing
 * on-chain changes: the escrow only ever sees the derived key's address and signatures.
 * Links made before then carry the claim key itself (0x + 64 hex); those still work as they are.
 */
export const SHORT_SECRET_RE = /^[A-Za-z0-9_-]{22}$/;
export const LEGACY_KEY_RE = /^0x[0-9a-f]{64}$/;
const DOMAIN = 'arcto-gift-v1:';
/** secp256k1's group order: a private key must be below it (and not 0). */
const ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

export const isGiftSecret = (value: unknown): value is string =>
  typeof value === 'string' && (SHORT_SECRET_RE.test(value) || LEGACY_KEY_RE.test(value));

/** The claim private key a secret stands for (a legacy link's secret IS the key). Throws on anything else. */
export function claimPrivateKey(secret: string): `0x${string}` {
  if (LEGACY_KEY_RE.test(secret)) return secret as `0x${string}`;
  if (!SHORT_SECRET_RE.test(secret)) throw new Error('Invalid gift link.');
  return keccak256(stringToBytes(`${DOMAIN}${secret}`));
}

export const claimAccount = (secret: string): PrivateKeyAccount => privateKeyToAccount(claimPrivateKey(secret));

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** A fresh secret whose derived key is valid (a hash at or above the curve order is ~2^-128 likely: drawn again). */
export function newGiftSecret(random: (bytes: Uint8Array) => Uint8Array = (b) => crypto.getRandomValues(b)): string {
  for (;;) {
    const secret = base64url(random(new Uint8Array(16)));
    const key = BigInt(claimPrivateKey(secret));
    if (key > 0n && key < ORDER) return secret;
  }
}
