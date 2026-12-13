import { useQuery } from '@tanstack/react-query';
import { Crown, Medal, Star } from '@phosphor-icons/react';
import type { FeeTierResponse } from '../lib/hyperliquid';
import type { PerpsTier } from '../lib/fee-rules';
import { cx } from './ui/cx';

/**
 * A trader's fee tier (Standard · Pro · Elite, lib/fee-rules.ts) as a small badge: the header's account button, its menu
 * and the public profile (owner, 7 Dec 2026: "show user Tier on his Profile and Profile button on header"). The tier is
 * the account's for your own Spaces and the address's own for anyone else (GET /api/fees/tier?address=, public data).
 */
export type TierInfo = Pick<FeeTierResponse, 'tier' | 'tierName' | 'earnedTier' | 'volume30dUsd' | 'next' | 'perk'>;

export function useTier(address: string | null | undefined) {
  return useQuery({
    queryKey: ['arcto', 'fee-tier', address?.toLowerCase() ?? null],
    queryFn: async (): Promise<TierInfo | null> => {
      const response = await fetch(`/api/fees/tier?address=${encodeURIComponent(address!)}`, { cache: 'no-store' });
      if (!response.ok) return null;
      return await response.json() as TierInfo;
    },
    enabled: Boolean(address && /^0x[0-9a-fA-F]{40}$/.test(address)),
    staleTime: 5 * 60_000,
  });
}

const GLYPH: Record<PerpsTier, typeof Star> = { standard: Medal, pro: Star, elite: Crown };
const NAME: Record<PerpsTier, string> = { standard: 'Standard', pro: 'Pro', elite: 'Elite' };

export function TierBadge({ tier, size = 'sm', className, title }: { tier: PerpsTier; size?: 'xs' | 'sm'; className?: string; title?: string }) {
  const Glyph = GLYPH[tier] ?? Medal;
  return (
    <span className={cx('tier-badge', `is-${tier}`, `is-${size}`, className)} title={title ?? `${NAME[tier] ?? tier} tier`}>
      <Glyph weight="fill" aria-hidden="true" />
      {NAME[tier] ?? tier}
    </span>
  );
}

/**
 * The tier as a small medal on an avatar's corner (the header's account button, its menu): the glyph only, tinted per
 * tier, with the name for hover and screen readers.
 */
export function TierMark({ tier, className }: { tier: PerpsTier; className?: string }) {
  const Glyph = GLYPH[tier] ?? Medal;
  const name = `${NAME[tier] ?? tier} tier`;
  return (
    <span className={cx('tier-mark', `is-${tier}`, className)} title={name} role="img" aria-label={name}>
      <Glyph weight="fill" aria-hidden="true" />
    </span>
  );
}
