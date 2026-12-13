/**
 * F0 brand layer (Markets plan §6.1, 5 Dec 2026): every user-visible name, domain, logo, social link and legal name
 * comes from here. Colours and fonts live in the F9 design tokens (src/styles/arcto.css).
 *
 * New code reads BRAND; tests/brand.test.ts fails when new Markets code hard-codes the brand.
 */
export const BRAND = {
  /** The product name, as users see it. */
  name: 'Arcto',
  /** The wordmark's product label, beside the logo on the same baseline. */
  product: 'Markets',
  /** "Arcto Markets": page titles, the installed app, link previews. */
  fullName: 'Arcto Markets',
  tagline: 'Find your true north.',
  domain: 'arcto.markets',
  origin: 'https://arcto.markets',
  /** Social handles (without @) and links. */
  social: {
    x: 'arctomarkets',
    xUrl: 'https://x.com/arctomarkets',
  },
  /** The name in the footer's copyright line. */
  legalName: 'Arcto',
  /** Hyperliquid API-wallet names (visible in Hyperliquid's own UI). */
  hlAgentName: 'Arcto',
  hlAutoAgentName: 'Arcto Auto',
  /** Prefix of new invite codes (old PICO- codes keep working). */
  invitePrefix: 'ARCTO',
  /** Browser storage key prefix ("arcto:theme"), and the cookie prefix for shared settings ("arcto_theme"). */
  storagePrefix: 'arcto:',
  cookiePrefix: 'arcto_',
  /** The safety score product. */
  safetyName: 'Arcto Safety',
} as const;

/** "Swap | Arcto Markets". */
export const pageTitle = (title: string) => `${title} | ${BRAND.fullName}`;
