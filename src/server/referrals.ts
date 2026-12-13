import type { Pool } from 'pg';
import { accountMap, type AccountMap } from './account-map';

/**
 * Phase 6b (docs/phase6-wallets-design.md "6b"): invites belong to the ACCOUNT, not to one wallet. The rules behind
 * POST /api/referrals (route: src/pages/api/referrals.ts), over an account map (server/account-map.ts) so tests run them
 * without a database. Every check here is strict: when the wallet table can't be read they throw (the route answers 503)
 * rather than let a second wallet use its own account's code or apply an invite after the account already traded.
 *
 *  - Own code: the inviter's code is "yours" when its owner resolves to your account (any wallet of it).
 *  - Attribution: stored under the account (the route keys it by sessionAccount()); every wallet of an invited account
 *    gets the invite perk (server/free-start.ts addressInvited / fee-tier.ts read it over all wallets).
 *  - "Before the first trade": no fill on ANY wallet of the account.
 */

type Queryable = Pick<Pool, 'query'>;
const EVM = /^0x[0-9a-f]{40}$/i;

/** The account an address belongs to (strict). Non-EVM addresses are their own account. */
export async function inviteAccount(address: string, map: AccountMap = accountMap()): Promise<string> {
  return map.accountOf(address);
}

/**
 * True when the invite code's owner (`inviterAddress`, the address on its arcto_referral_profiles row) is the same account
 * as `userAddress`. Namespaces must match (a Solana code is never an EVM account's own unless the address is the same).
 */
export async function isOwnInvite(inviter: { address: string; namespace: string }, user: { address: string; namespace: string }, map: AccountMap = accountMap()): Promise<boolean> {
  if (inviter.namespace !== user.namespace) return false;
  if (user.namespace !== 'eip155') return inviter.address === user.address;
  const accounts = await map.accountsOf([inviter.address, user.address]);
  return accounts.get(inviter.address.toLowerCase()) === accounts.get(user.address.toLowerCase());
}

/** Every EVM wallet of the address's account (strict), lower case. */
async function evmWallets(address: string, map: AccountMap): Promise<string[]> {
  if (!EVM.test(address)) return [];
  return (await map.walletsOf(address)).filter((w) => EVM.test(w)).map((w) => w.toLowerCase());
}

/**
 * True once any wallet of the account traded perps through the app (a fill with our builder code, arcto_builder_fills;
 * missing table = no trades yet). Throws when the wallet table can't be read.
 */
export async function accountHasTraded(db: Queryable, address: string, map: AccountMap = accountMap()): Promise<boolean> {
  const wallets = await evmWallets(address, map);
  if (!wallets.length) return false;
  const { rowCount } = await db.query('SELECT 1 FROM arcto_builder_fills WHERE address = ANY($1::text[]) AND fills > 0 LIMIT 1', [wallets])
    .catch(() => ({ rowCount: 0 }));
  return Boolean(rowCount);
}

/**
 * The invite code applied to the account (on the account key or, for rows made before phase 6b, any of its wallets), or
 * null. Throws when the wallet table can't be read.
 */
export async function accountAppliedCode(db: Queryable, user: { address: string; namespace: string }, map: AccountMap = accountMap()): Promise<string | null> {
  const wallets = user.namespace === 'eip155' ? await evmWallets(user.address, map) : [];
  const keys = wallets.length ? wallets : [user.address];
  const { rows } = await db.query(`SELECT referral_id FROM arcto_referral_attributions WHERE referred_address = ANY($1::text[]) AND referred_namespace=$2
    ORDER BY attributed_at LIMIT 1`, [keys, user.namespace]);
  return rows[0]?.referral_id == null ? null : String(rows[0].referral_id);
}
