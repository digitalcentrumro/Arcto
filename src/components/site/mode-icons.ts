import {
  ArrowsDownUp, Basket, BellRinging, BookOpenText, Broadcast, CalendarStar, ChatsCircle, CirclesThreePlus, Coins, Copy,
  FileText, FilmSlate, Gift, Lifebuoy, Robot, Scales, ShieldCheck, Sparkle, Stairs, Sword, Trophy, Waves, type Icon,
} from '@phosphor-icons/react';
import type { ModeId } from '../../lib/markets/registry';
import { PLACE_ICONS, PRODUCT_ICONS } from '../ui/place-icons';

/**
 * One Phosphor glyph per mode for the presentation page's GlassIcon tiles (v3 round 3: never a thin outline icon in a
 * dark square). Shares the kit's place / product glyphs (ui/place-icons.ts) where a mode has one.
 */
export const MODE_GLASS: Record<ModeId, Icon> = {
  calls: PLACE_ICONS.trade ?? ArrowsDownUp,
  packs: PLACE_ICONS.baskets ?? Basket,
  rivals: Scales,
  steps: Stairs,
  debut: Sparkle,
  blend: CirclesThreePlus,
  moments: PRODUCT_ICONS.moments ?? CalendarStar,
  cruise: Waves,
  harvest: PRODUCT_ICONS.harvest ?? Coins,
  mirror: PRODUCT_ICONS.mirror ?? Copy,
  autopilot: PRODUCT_ICONS.autopilot ?? Robot,
  shield: PRODUCT_ICONS.protect ?? ShieldCheck,
  lifeline: PRODUCT_ICONS.lifeline ?? Lifebuoy,
  ping: PRODUCT_ICONS.alerts ?? BellRinging,
  crews: PRODUCT_ICONS.crews ?? ChatsCircle,
  showdown: PRODUCT_ICONS.duels ?? Sword,
  climb: PRODUCT_ICONS.league ?? Trophy,
  treat: PRODUCT_ICONS.gifts ?? Gift,
  onair: Broadcast,
  clips: FilmSlate,
  logbook: BookOpenText,
  taxpack: FileText,
};
