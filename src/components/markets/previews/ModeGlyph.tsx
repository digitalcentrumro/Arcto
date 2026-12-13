import {
  ArrowUpDown, Blend, BellRing, Bot, BookOpen, CalendarClock, ChartNoAxesColumnIncreasing, Clapperboard, FileText, Gift, LifeBuoy,
  Mountain, Package, Radio, Scale, ShieldCheck, Sparkles, Sprout, Swords, Users, Vault, Waves, type LucideIcon,
} from 'lucide-react';
import type { ModeId } from '../../../lib/markets/registry';
import { Icon } from '../../ui';

/**
 * One Lucide mark per mode (v2 redesign: the kit's icon set everywhere), for previews with no live data, empty states,
 * search results and compact rows. Drawn, never data: no made-up charts or numbers.
 */
export const MODE_ICONS: Record<ModeId, LucideIcon> = {
  calls: ArrowUpDown,
  packs: Package,
  rivals: Scale,
  steps: ChartNoAxesColumnIncreasing,
  debut: Sparkles,
  blend: Blend,
  moments: CalendarClock,
  cruise: Waves,
  harvest: Sprout,
  mirror: Vault,
  autopilot: Bot,
  shield: ShieldCheck,
  lifeline: LifeBuoy,
  ping: BellRing,
  crews: Users,
  showdown: Swords,
  climb: Mountain,
  treat: Gift,
  onair: Radio,
  clips: Clapperboard,
  logbook: BookOpen,
  taxpack: FileText,
};

export default function ModeGlyph({ mode, size = 48, className = '' }: { mode: ModeId; size?: number; className?: string }) {
  // Big marks keep a fine line (1.5 px on screen at any size), small ones the kit's usual weight.
  const big = size >= 28;
  return <Icon icon={MODE_ICONS[mode]} size={size} strokeWidth={big ? 1.5 : 1.75} absoluteStrokeWidth={big} className={`mk-glyph ${className}`.trim()} />;
}
