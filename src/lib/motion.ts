import { useReducedMotion, type Transition, type Variants } from 'motion/react';

/**
 * Arcto motion presets (UI kit, v2 step 1). One vocabulary for every moving thing in the app: short, decisive ease-out,
 * small distances, nothing bouncy. With prefers-reduced-motion every preset collapses to a plain, very short fade.
 *
 *   fade    scrims, swaps of content in place
 *   rise    content arriving (cards, rows, page sections): 6px up
 *   window  centred windows (Sheet): 8px up + 0.98 scale in, quicker out
 *   menu    menus, popovers, tooltips: 4px from the trigger side
 *   toast   toasts: in from the right, out to the right
 *
 * Use with motion components: `<motion.div {...motionProps('rise', reduced)} />`, or the hook `useMotionPreset('rise')`.
 * The CSS side reads the same numbers from base.css (--ease-out, --t-fast 120ms, --t-base 200ms).
 */

/** cubic-bezier(.16, 1, .3, 1): the app's --ease-out. */
export const EASE_OUT = [0.16, 1, 0.3, 1] as const;
/** Exits accelerate away: cubic-bezier(.4, 0, 1, 1). */
export const EASE_IN = [0.4, 0, 1, 1] as const;

/** Seconds (motion's unit). fast = --t-fast, base = --t-base. */
export const DURATION = { instant: 0.08, fast: 0.12, base: 0.2, slow: 0.32 } as const;

export const transitions = {
  fast: { duration: DURATION.fast, ease: EASE_OUT },
  base: { duration: DURATION.base, ease: EASE_OUT },
  slow: { duration: DURATION.slow, ease: EASE_OUT },
  exit: { duration: DURATION.fast, ease: EASE_IN },
  /** Shared-layout movers (the Tabs / Segmented underline). */
  slide: { type: 'tween', duration: DURATION.base, ease: EASE_OUT },
} satisfies Record<string, Transition>;

export type MotionPreset = 'fade' | 'rise' | 'window' | 'menu' | 'toast';

const PRESETS: Record<MotionPreset, Variants> = {
  fade: {
    hidden: { opacity: 0, transition: transitions.exit },
    shown: { opacity: 1, transition: transitions.base },
  },
  rise: {
    hidden: { opacity: 0, y: 6, transition: transitions.exit },
    shown: { opacity: 1, y: 0, transition: transitions.slow },
  },
  window: {
    hidden: { opacity: 0, y: 8, scale: 0.98, transition: transitions.exit },
    shown: { opacity: 1, y: 0, scale: 1, transition: { duration: 0.22, ease: EASE_OUT } },
  },
  menu: {
    hidden: { opacity: 0, y: -4, transition: transitions.exit },
    shown: { opacity: 1, y: 0, transition: transitions.fast },
  },
  toast: {
    hidden: { opacity: 0, x: 16, transition: transitions.exit },
    shown: { opacity: 1, x: 0, transition: transitions.base },
  },
};

/** Reduced motion: no travel, no scale; a fade short enough to read as a cut. */
const REDUCED: Variants = {
  hidden: { opacity: 0, transition: { duration: DURATION.instant } },
  shown: { opacity: 1, transition: { duration: DURATION.instant } },
};

export function variantsFor(preset: MotionPreset, reduced: boolean | null | undefined): Variants {
  return reduced ? REDUCED : PRESETS[preset];
}

/** Props for a motion component that enters on mount and leaves inside <AnimatePresence>. */
export function motionProps(preset: MotionPreset, reduced: boolean | null | undefined) {
  return { initial: 'hidden', animate: 'shown', exit: 'hidden', variants: variantsFor(preset, reduced) } as const;
}

/** motionProps() with the visitor's prefers-reduced-motion setting. */
export function useMotionPreset(preset: MotionPreset) {
  return motionProps(preset, useReducedMotion());
}

/** A list that rises in one row after another (rows of a List, cards of a grid). Delay per child in seconds. */
export function staggerProps(reduced: boolean | null | undefined, step = 0.035) {
  return {
    initial: 'hidden',
    animate: 'shown',
    variants: { hidden: {}, shown: { transition: { staggerChildren: reduced ? 0 : step } } } satisfies Variants,
  } as const;
}
