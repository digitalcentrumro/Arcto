import { randomBytes } from 'node:crypto';
import { database } from './db';
import { cached } from './redis';
import { freeStart, type FreeStartScope } from './free-start';
import { ensureBuilderFillsSchema } from './builder-fills';
import { accountMap, IDENTITY_ACCOUNT_MAP } from './account-map';
import { inviteCodeFromHex } from '../lib/invite-code';
import {
  builderTenths, effectiveTier, FREE_PERPS_USD, INVITE_QUALIFY_USD, invitePerkDaysLeft, invitePerkEnd, tierForVolume, tierProgress, tierRule,
  type PerpsTier,
} from '../lib/fee-rules';

/**
 * A Hyperliquid address's perps fee tier, free volume and invites (owner, 4 Dec 2026; lib/fee-rules.ts has the rules).
 * Per address (wallet model v3: no accounts). Served by GET /api/fees/tier; the browser sets its builder fee
 * from it (lib/hyperliquid.ts refreshFeeTier).
 *
 * Volume and fees come from Arcto's Hyperliquid builder fills (arcto_builder_fills, one row per day and wallet,
 * server/builder-fills.ts), so they lag by about a day. Perps only: the Spot part of each row is left out of volume.
 * Tier, volume and free volume are public data (anyone can read them for any address); the invite part (own code,
 * inviter, invited friends) only goes to the wallet signed in as that address.
 *
 * Phase 6b (docs/phase6-wallets-design.md "6b"): our tier, free volume and invites are per ACCOUNT. Any wallet resolves
 * to its account (server/account-map.ts, strict: when the wallet table can't be read this throws and the route serves
 * Standard); volume and fees are summed over all the account's wallets; the invite code is the account's; the inviter and
 * invited friends are found on any of its wallets; a friend's volume is summed over the friend's wallets. Hyperliquid's own
 * fee tiers stay per wallet (their side).
 */
export type FriendStatus = 'joined' | 'traded' | 'qualified';
export type FeeTierInfo = {
  /** True when the session wallet is this address: the invite part is filled in. */
  signedIn: boolean;
  /** The Hyperliquid address the tier is for (lower-case), or null (signed out, or a Solana session without ?address). */
  address: string | null;
  tier: PerpsTier; tierName: string; earnedTier: PerpsTier;
  rates: { perpTenths: number; aloTenths: number; hip3Tenths: number; hip3GrowthTenths: number; spotSellTenths: number; twapTenths: number };
  volume30dUsd: number;
  next: { tier: PerpsTier; name: string; needUsd: number; leftUsd: number; progress: number } | null;
  feesThisMonthUsd: number;
  free: { limitUsd: number; usedUsd: number; leftUsd: number; invited: boolean };
  perk: { active: boolean; tier: PerpsTier | null; until: string | null; daysLeft: number };
  invite: { code: string | null; handle: string | null; path: string | null; invitedBy: string | null };
  friends: { count: number; traded: number; qualified: number; list: Array<{ name: string; status: FriendStatus; qualifiedAt: string | null }> };
  asOf: string;
};

const DAY_MS = 86_400_000;
/** At most this many invited friends are checked (newest first). */
const MAX_FRIENDS = 200;
const ratesFor = (tier: PerpsTier): FeeTierInfo['rates'] => ({
  perpTenths: builderTenths({ tier }), aloTenths: builderTenths({ tier, postOnly: true }),
  hip3Tenths: builderTenths({ kind: 'hip3' }), hip3GrowthTenths: builderTenths({ kind: 'hip3', growthMode: true }),
  spotSellTenths: builderTenths({ kind: 'spot' }), twapTenths: builderTenths({ kind: 'twap' }),
});

/** What a signed-out visitor sees: Standard, the plain free start. */
export function signedOutTier(now = Date.now()): FeeTierInfo {
  return {
    signedIn: false, address: null, tier: 'standard', tierName: tierRule('standard').name, earnedTier: 'standard', rates: ratesFor('standard'),
    volume30dUsd: 0, next: nextOf(0), feesThisMonthUsd: 0,
    free: { limitUsd: FREE_PERPS_USD, usedUsd: 0, leftUsd: FREE_PERPS_USD, invited: false },
    perk: { active: false, tier: null, until: null, daysLeft: 0 },
    invite: { code: null, handle: null, path: null, invitedBy: null },
    friends: { count: 0, traded: 0, qualified: 0, list: [] },
    asOf: new Date(now).toISOString(),
  };
}

function nextOf(volume: number): FeeTierInfo['next'] {
  const progress = tierProgress(volume);
  return progress ? { tier: progress.next, name: progress.nextName, needUsd: progress.needUsd, leftUsd: progress.leftUsd, progress: progress.progress } : null;
}

/**
 * Pure: when a friend qualified for the inviter perk, from their fee-paying perps days (oldest first): the end of the day
 * their cumulative volume reached INVITE_QUALIFY_USD, or null.
 */
export function qualifiedAt(days: Array<{ day: string; volumeUsd: number }>): number | null {
  let total = 0;
  for (const row of [...days].sort((a, b) => a.day.localeCompare(b.day))) {
    total += Math.max(0, Number(row.volumeUsd) || 0);
    if (total >= INVITE_QUALIFY_USD) return Date.parse(`${row.day}T00:00:00Z`) + DAY_MS;
  }
  return null;
}

/** "0x12…abcd" (or a Solana address shortened the same way). */
const masked = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;

type Db = NonNullable<ReturnType<typeof database>>;

type Friend = { address: string; namespace: string; attributedAt: Date };

/** One invited friend's status and qualifying time, over all the friend's wallets. Only volume after the invite counts. */
async function friendStatus(db: Db, friend: Friend, wallets: readonly string[] = [friend.address]) {
  const hl = wallets.filter((w) => /^0x[0-9a-f]{40}$/i.test(w)).map((w) => w.toLowerCase());
  const { rows } = hl.length ? await db.query(`SELECT to_char(day,'YYYY-MM-DD') AS day,
        SUM(volume_usd - spot_volume_usd) FILTER (WHERE full_fee_usd - spot_fee_usd > 0)::float8 AS paid, SUM(fills)::int AS fills
      FROM arcto_builder_fills WHERE address = ANY($1) AND day >= $2::date GROUP BY day ORDER BY day`, [hl, friend.attributedAt.toISOString().slice(0, 10)])
    : { rows: [] as any[] };
  const at = qualifiedAt(rows.map((row: any) => ({ day: String(row.day), volumeUsd: Number(row.paid) || 0 })));
  const traded = rows.some((row: any) => Number(row.fills) > 0);
  const status: FriendStatus = at ? 'qualified' : traded ? 'traded' : 'joined';
  return { status, qualifiedAtMs: at };
}

/** The address's invite code (ARCTO-…, or the PICO-… one made before the Arcto move), made on first use. */
export async function inviteCodeFor(db: Db, address: string, namespace = 'eip155') {
  await db.query(`INSERT INTO arcto_referral_profiles (address,namespace,referral_id,public_opt_in,public_opted_in_at)
    VALUES ($1,$2,$3,true,now()) ON CONFLICT (address,namespace) DO NOTHING`, [address, namespace, inviteCodeFromHex(randomBytes(5).toString('hex'))]).catch(() => undefined);
  const { rows } = await db.query('SELECT referral_id FROM arcto_referral_profiles WHERE address=$1 AND namespace=$2', [address, namespace]);
  return (rows[0]?.referral_id as string | undefined) ?? null;
}

/** Pure: a Hyperliquid address from a query value, lower-case, or null. */
export function hlAddress(raw: unknown): string | null {
  const value = String(raw ?? '').trim();
  return /^0x[0-9a-fA-F]{40}$/.test(value) ? value.toLowerCase() : null;
}

/**
 * The tier, free volume and (with `withInvites`, only for the caller's own wallets) invites of one Hyperliquid address.
 * `scope: 'account'` (default) sums the whole account (phase 6b); `scope: 'address'` reads the address alone, as before
 * 6b (public view: never shows which wallets share an account, never the invite part). Cached 60 s per address and view.
 */
export async function feeTierFor(addressRaw: string, { withInvites = false, scope = 'account' }: { withInvites?: boolean; scope?: FreeStartScope } = {}, now = Date.now()): Promise<FeeTierInfo> {
  const address = hlAddress(addressRaw);
  if (!address) return signedOutTier(now);
  if (scope === 'address') withInvites = false;
  const db = database();
  if (!db) return { ...signedOutTier(now), signedIn: withInvites, address };
  // Phase 6b: the account and its wallets (strict: throws when unreadable; the route then serves Standard). The
  // per-address view maps every address to itself.
  const map = scope === 'address' ? IDENTITY_ACCOUNT_MAP : accountMap();
  const account = await map.accountOf(address);
  const wallets = await map.walletsOf(account);
  return cached(`fee-tier:v4:${scope}:${address}:${wallets.join(',')}:${withInvites ? 'own' : 'public'}`, 60, async () => {
    await ensureBuilderFillsSchema(db).catch(() => undefined);
    const empty = { rows: [] as any[] };
    const [totals, free, code, inviter, invited] = await Promise.all([
      db.query(`SELECT
          COALESCE(SUM(volume_usd - spot_volume_usd) FILTER (WHERE day > (now() AT TIME ZONE 'utc')::date - 30),0)::float8 AS volume,
          COALESCE(SUM(full_fee_usd) FILTER (WHERE day >= date_trunc('month', now() AT TIME ZONE 'utc')::date),0)::float8 AS fees
        FROM arcto_builder_fills WHERE address = ANY($1::text[])`, [wallets]),
      freeStart(address, { scope }),
      withInvites ? inviteCodeFor(db, account) : Promise.resolve(null),
      withInvites ? db.query(`SELECT referral_id FROM arcto_referral_attributions WHERE referred_address = ANY($1::text[]) AND referred_namespace='eip155'
        ORDER BY (referred_address = $2) DESC, attributed_at LIMIT 1`, [wallets, account]) : Promise.resolve(empty),
      // Friends invited by this account (on any of its wallets), newest first (the perk counts only for the inviter, so
      // public views skip it).
      db.query(`SELECT referred_address AS address, referred_namespace AS namespace, attributed_at AS "attributedAt"
        FROM arcto_referral_attributions WHERE referrer_address = ANY($1::text[]) AND referrer_namespace='eip155' ORDER BY attributed_at DESC LIMIT ${MAX_FRIENDS}`, [wallets]),
    ]);
    const volume30dUsd = Math.max(0, Number(totals.rows[0]?.volume) || 0);
    const earnedTier = tierForVolume(volume30dUsd);

    const friendRows: Friend[] = invited.rows.map((row: any) => ({ address: String(row.address), namespace: String(row.namespace), attributedAt: new Date(row.attributedAt) }));
    // Each friend's wallets (an unreadable table counts only the friend's own address: never more volume than is known).
    const friendWallets = await map.walletsOfAll(friendRows.map((f) => f.address), { lenient: true }).catch(() => new Map<string, string[]>());
    const statuses = await Promise.all(friendRows.map((friend) => friendStatus(db, friend, friendWallets.get(friend.address.toLowerCase()) ?? [friend.address])
      .catch(() => ({ status: 'joined' as FriendStatus, qualifiedAtMs: null }))));
    const perkEnd = invitePerkEnd(statuses.flatMap((item) => (item.qualifiedAtMs ? [item.qualifiedAtMs] : [])));
    const daysLeft = invitePerkDaysLeft(perkEnd, now);
    // Elite gets nothing extra; otherwise one tier up while the perk runs.
    const perkActive = daysLeft > 0 && earnedTier !== 'elite';
    const tier = effectiveTier(earnedTier, perkActive);
    return {
      signedIn: withInvites, address, tier, tierName: tierRule(tier).name, earnedTier, rates: ratesFor(tier),
      volume30dUsd, next: nextOf(volume30dUsd),
      feesThisMonthUsd: Math.max(0, Number(totals.rows[0]?.fees) || 0),
      free: { limitUsd: free.perpsLimitUsd, usedUsd: Math.min(free.perpsLimitUsd, free.perpsUsedUsd), leftUsd: free.perpsLeftUsd, invited: free.invited },
      perk: { active: perkActive, tier: perkActive ? tier : null, until: perkEnd && daysLeft > 0 ? new Date(perkEnd).toISOString() : null, daysLeft: perkActive ? daysLeft : 0 },
      invite: {
        code, handle: null,
        path: code ? `/?ref=${encodeURIComponent(code)}` : null,
        invitedBy: inviter.rows[0] ? String(inviter.rows[0].referral_id) : null,
      },
      friends: withInvites ? {
        count: friendRows.length,
        traded: statuses.filter((item) => item.status !== 'joined').length,
        qualified: statuses.filter((item) => item.status === 'qualified').length,
        list: friendRows.map((friend, i) => ({ name: masked(friend.address), status: statuses[i].status, qualifiedAt: statuses[i].qualifiedAtMs ? new Date(statuses[i].qualifiedAtMs!).toISOString() : null })),
      } : { count: 0, traded: 0, qualified: 0, list: [] },
      asOf: new Date(now).toISOString(),
    } satisfies FeeTierInfo;
  });
}
