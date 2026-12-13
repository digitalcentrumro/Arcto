import { motion } from 'motion/react';

/** The lit pill behind the page you're on in the header nav: one shared layout id, so it slides from link to link. */
export default function NavPill({ reduced }: { reduced: boolean }) {
  return reduced
    ? <span className="lp-nav-pill" aria-hidden="true" />
    : <motion.span layoutId="lp-nav-pill" className="lp-nav-pill" aria-hidden="true" transition={{ type: 'spring', stiffness: 520, damping: 42, mass: 0.9 }} />;
}
