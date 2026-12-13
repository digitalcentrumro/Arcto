/**
 * What an invite gives the invited friend (rework plan 4.3, owner 4 Dec 2026): no money, only free perps volume. Shared by
 * the invite banner, the welcome pop-up, onboarding, link previews and the invite card image.
 */
import { FREE_PERPS_INVITED_USD } from './fee-rules';
import { BRAND } from './brand';

export const INVITED_FREE_PERPS_USD = FREE_PERPS_INVITED_USD;
/** "first $25,000 of perps volume with no Arcto fee" (Hyperliquid's own fee still applies, so not "free"). */
export const INVITE_PERK = `first $${INVITED_FREE_PERPS_USD.toLocaleString('en-US')} of perps volume with no ${BRAND.name} fee`;
/** "$25K of perps with no Arcto fee" (cards and short lines) */
export const INVITE_PERK_SHORT = `$${INVITED_FREE_PERPS_USD / 1000}K of perps with no ${BRAND.name} fee`;
