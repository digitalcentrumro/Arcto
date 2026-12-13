import type { APIRoute } from 'astro';
import type { Pool } from 'pg';
import { randomBytes } from 'node:crypto';
import { database, ensureDatabaseSchema } from '../../server/db';
import { takeRateLimitToken } from '../../server/rate-limit';
import { TURNSTILE_ERROR, verifyTurnstile } from '../../server/turnstile';
import { clientIp } from '../../server/client-ip';
import { inviteCodeFromHex, inviteCodeVariants, isInviteCode, normalizeInvite, sameInvite } from '../../lib/invite-code';
import { BRAND } from '../../lib/brand';
import { sessionAccount } from '../../server/session';
import { AccountMapUnavailable } from '../../server/account-map';
import { accountAppliedCode, accountHasTraded, isOwnInvite } from '../../server/referrals';

/**
 * Invites (owner, 4 Dec 2026; lib/fee-rules.ts): no money. An invited Hyperliquid address gets its first $25,000 of perps
 * volume free; the inviter gets a fee-tier perk (GET /api/fees/tier). Wallet model v3 (no accounts): invite codes
 * (ARCTO-…; codes made before the Arcto move are PICO-… and still work, lib/invite-code.ts) belong to the signed-in
 * account, and an invite applies to the signed-in account. Rules: one inviter per account, set before its first perps
 * trade, never its own code. Codes only (usernames were removed).
 */
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
const referralId = () => inviteCodeFromHex(randomBytes(5).toString('hex'));
type Wallet = { address: string; namespace: string };

/** The signed-in wallet's invite code and how many wallets it invited. No money, no leaderboard. */
export const GET: APIRoute = async ({ request, clientAddress }) => {
  const { retryAfterSeconds } = takeRateLimitToken('referrals-read', clientIp(request, clientAddress), { globalCapacity: 2400, globalPerSecond: 40, clientCapacity: 30, clientPerSecond: 0.5 });
  if (retryAfterSeconds) return json({ error: 'Busy. Try again shortly.' }, 429);
  const db = database();
  if (!db) return json({ error: 'Invite storage is not configured yet.' }, 503);
  await ensureDatabaseSchema();
  const user = await sessionAccount(request).catch(() => null);
  if (!user) return json({ authenticated: false, profile: null });
  const profile = await ensureInviteProfile(db, user);
  const invited = await db.query('SELECT COUNT(*)::int AS count FROM arcto_referral_attributions WHERE referrer_address=$1 AND referrer_namespace=$2', [user.address, user.namespace]);
  // `handle` stays null (usernames were removed); kept so older app versions read the same shape.
  return json({ authenticated: true, profile: { ...profile, handle: null, address: user.address, namespace: user.namespace, referredWallets: Number(invited.rows[0]?.count) || 0 } });
};

/** The wallet's invite profile (its ARCTO-… code, or the PICO-… one it already had), made on first use. */
export async function ensureInviteProfile(db: Pool, user: Wallet) {
  await db.query(`INSERT INTO arcto_referral_profiles (address,namespace,referral_id,public_opt_in,public_opted_in_at)
    VALUES ($1,$2,$3,true,now()) ON CONFLICT (address,namespace) DO UPDATE SET updated_at=now()`, [user.address, user.namespace, referralId()]);
  const { rows } = await db.query('SELECT referral_id AS "referralId", public_opt_in AS "publicOptIn", created_at AS "createdAt" FROM arcto_referral_profiles WHERE address=$1 AND namespace=$2', [user.address, user.namespace]);
  return rows[0] as { referralId: string; publicOptIn: boolean; createdAt: string };
}

export const POST: APIRoute = async ({ request, clientAddress }) => {
  let body: any;
  try { body = await request.json(); } catch { return json({ error: 'Invalid request.' }, 400); }
  // The welcome status is a read (on the read budget), so it never uses up the few writes a new wallet needs right
  // after it (applying an invite).
  const { retryAfterSeconds } = body?.action === 'welcome-status'
    ? takeRateLimitToken('referrals-read', clientIp(request, clientAddress), { globalCapacity: 2400, globalPerSecond: 40, clientCapacity: 30, clientPerSecond: 0.5 })
    : takeRateLimitToken('referrals-write', clientIp(request, clientAddress), { globalCapacity: 12, globalPerSecond: 0.15, clientCapacity: 4, clientPerSecond: 0.03 });
  if (retryAfterSeconds) return json({ error: 'Please wait a moment and try again.' }, 429);
  const db = database();
  if (!db) return json({ error: 'Invite storage is not configured yet.' }, 503);
  await ensureDatabaseSchema();

  const user = await sessionAccount(request).catch(() => null);
  if (!user) return json({ error: 'Sign in to manage invites.' }, 401);
  try {
    return await referralAction(db, user, body, request, clientAddress);
  } catch (error) {
    // Phase 6b: every check is per account (server/referrals.ts, strict). The wallet table unreadable: refuse, never guess.
    if (error instanceof AccountMapUnavailable) return json({ error: 'Invites are unavailable right now. Try again shortly.' }, 503);
    throw error;
  }
};

/** The POST actions, per ACCOUNT (phase 6b): any wallet of the account counts for "own code", "applied" and "traded". */
async function referralAction(db: Pool, user: Wallet, body: any, request: Request, clientAddress: string) {
  // The welcome pop-up: can this account still use an invite code (once, before its first trade)?
  if (body?.action === 'welcome-status') {
    const [appliedCode, traded] = await Promise.all([accountAppliedCode(db, user), accountHasTraded(db, user.address)]);
    return json({ referral: { appliedCode, canApply: !appliedCode && !traded } });
  }
  if (body?.action === 'attribute') {
    if (!(await verifyTurnstile(body.turnstileToken, clientIp(request, clientAddress)))) return json({ error: TURNSTILE_ERROR }, 403);
    const invite = normalizeInvite(body.referralId);
    const code = invite && isInviteCode(invite) ? invite : null;
    if (!code) return json({ error: `Enter an invite code (like ${BRAND.invitePrefix}-1A2B3C4D5E).` }, 400);
    // PICO-1A2B3C4D5E and ARCTO-1A2B3C4D5E are the same invite: found under whichever prefix it was made with.
    const inviter = await db.query('SELECT address,namespace,referral_id FROM arcto_referral_profiles WHERE referral_id = ANY($1) ORDER BY created_at LIMIT 1', [inviteCodeVariants(code)]);
    if (!inviter.rows[0]) return json({ error: 'We couldn’t find that invite code.' }, 404);
    // Phase 6b: a code of ANY wallet of this account is its own.
    if (await isOwnInvite({ address: String(inviter.rows[0].address), namespace: String(inviter.rows[0].namespace) }, user)) return json({ error: 'You cannot use your own invite code.' }, 400);
    const existing = await accountAppliedCode(db, user);
    if (existing) return sameInvite(existing, code) ? json({ ok: true, alreadyAttributed: true }) : json({ error: 'An invite can only be applied once to a wallet.' }, 409);
    if (await accountHasTraded(db, user.address)) return json({ error: `Invites must be applied before your first trade on ${BRAND.name}.` }, 409);
    await db.query(`INSERT INTO arcto_referral_attributions (referred_address,referred_namespace,referrer_address,referrer_namespace,referral_id)
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT (referred_address,referred_namespace) DO NOTHING`, [user.address, user.namespace, inviter.rows[0].address, inviter.rows[0].namespace, String(inviter.rows[0].referral_id)]);
    return json({ ok: true, attributed: true });
  }
  return json({ error: 'Unknown referral action.' }, 400);
}
