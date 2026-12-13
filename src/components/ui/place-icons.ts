import {
  ArrowsDownUp, Basket, ChartLineUp, ClockCounterClockwise, Lightning, Plant, UserCircle, UsersThree, BookOpenText,
  Robot, CalendarStar, ShieldCheck, BellRinging, Lifebuoy, Coins, Copy, ChatsCircle, Sword, Trophy, Gift, Storefront,
  type Icon,
} from '@phosphor-icons/react';

/**
 * One glyph per place and per product (v3 round 3), for GlassIcon tiles and menus, so every page names the same thing
 * with the same picture. Places pair with their hue (`--hue-<place>`).
 */
export const PLACE_ICONS: Record<'markets' | 'trade' | 'baskets' | 'positions' | 'automate' | 'earn' | 'social' | 'history' | 'account' | 'docs', Icon> = {
  markets: Storefront,
  trade: ArrowsDownUp,
  baskets: Basket,
  positions: ChartLineUp,
  automate: Lightning,
  earn: Plant,
  social: UsersThree,
  history: ClockCounterClockwise,
  account: UserCircle,
  docs: BookOpenText,
};

export const PRODUCT_ICONS: Record<string, Icon> = {
  autopilot: Robot,
  moments: CalendarStar,
  protect: ShieldCheck,
  alerts: BellRinging,
  lifeline: Lifebuoy,
  harvest: Coins,
  mirror: Copy,
  crews: ChatsCircle,
  duels: Sword,
  league: Trophy,
  copy: Copy,
  gifts: Gift,
};
