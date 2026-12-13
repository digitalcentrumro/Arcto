/**
 * Docs presentation data: icons, the icon per section, and the popular links on the docs home.
 * Content itself lives in src/content/docs; ids below are entry ids (folder/file).
 */
import type { DocSection } from '../../content.config';
import {
  ArrowsDownUp, Compass, EnvelopeSimple, Lifebuoy, Palette, Percent, Pulse, ShieldCheck, Storefront, UsersThree, Wallet, type Icon as PhosphorIcon,
} from '@phosphor-icons/react';

/** Inner SVG markup for a 24×24, stroke-based icon. */
export const ICONS = {
  home: '<path d="M4 10.5 12 4l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1z"/>',
  start: '<circle cx="12" cy="12" r="8.5"/><path d="m15.5 8.5-2.2 4.8-4.8 2.2 2.2-4.8z"/>',
  trading: '<path d="M5 8h13l-3.5-3.5"/><path d="M19 16H6l3.5 3.5"/>',
  safety: '<path d="M12 3.5 19 6v5.5c0 4.3-2.9 7.6-7 9-4.1-1.4-7-4.7-7-9V6z"/><path d="m9 12 2.2 2.2L15.5 10"/>',
  alerts: '<path d="M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5L19 18H5z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0"/>',
  trust: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/><path d="M12 14.5v2"/>',
  help: '<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.6a2.5 2.5 0 1 1 3.4 2.3c-.6.3-1 .8-1 1.5v.4"/><path d="M12 16.8v.2"/>',
  perps: '<path d="M4 18 9 12l3.5 3L20 7"/><path d="M15 7h5v5"/>',
  account: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>',
  fees: '<circle cx="12" cy="12" r="8.5"/><path d="M14.5 9.2c-.5-.8-1.4-1.2-2.5-1.2-1.5 0-2.5.8-2.5 1.9 0 2.6 5 1.4 5 4.2 0 1.1-1.1 1.9-2.5 1.9-1.1 0-2.1-.4-2.6-1.2"/><path d="M12 6.5V8M12 16v1.5"/>',
  external: '<path d="M14 5h5v5"/><path d="M19 5 11 13"/><path d="M17 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h4"/>',
  arrow: '<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
  status: '<path d="M3 12h4l2.5-6 5 12 2.5-6h4"/>',
  mail: '<rect x="3.5" y="5.5" width="17" height="13" rx="2.5"/><path d="m4.5 7 7.5 6 7.5-6"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
  moon: '<path d="M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10z"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  community: '<circle cx="9" cy="9" r="3.2"/><path d="M3.5 19c.6-3 2.8-4.6 5.5-4.6s4.9 1.6 5.5 4.6"/><path d="M15.5 6.2a3 3 0 0 1 0 5.6M17 14.6c1.9.5 3.1 2 3.5 4.4"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 7.6v.1"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  /** The Arcto summit: the Branding kit's section. */
  brand: '<path d="M5 19 12 5l7 14"/><path d="m10 14 2-2 2 2"/>',
} as const;
export type IconName = keyof typeof ICONS;

/** Each section's icon and signature hue (arcto.css --hue-*: data-hue on the element). */
export const SECTION_META: Record<DocSection, { icon: IconName; hue: string; glyph: PhosphorIcon }> = {
  'Getting started': { icon: 'start', hue: 'trade', glyph: Compass },
  Trading: { icon: 'trading', hue: 'trade', glyph: ArrowsDownUp },
  Markets: { icon: 'perps', hue: 'baskets', glyph: Storefront },
  'Account & money': { icon: 'account', hue: 'positions', glyph: Wallet },
  Fees: { icon: 'fees', hue: 'trade', glyph: Percent },
  'Trust & security': { icon: 'trust', hue: 'automate', glyph: ShieldCheck },
  Help: { icon: 'help', hue: 'social', glyph: Lifebuoy },
  Brand: { icon: 'brand', hue: 'history', glyph: Palette },
};

/** GlassIcon glyphs (v3 round 3) for the docs home's "The basics" card and its help strip. */
export const DOCS_GLYPHS = { basics: Compass, contact: EnvelopeSimple, status: Pulse, community: UsersThree } as const;

/** Minutes to read a Markdown page (about 220 words a minute, at least 1). */
export function readingMinutes(markdown: string): number {
  const words = markdown.replace(/```[\s\S]*?```/g, ' ').replace(/[#>*_`|\-\[\]()]/g, ' ').split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 220));
}

/**
 * The ## and ### headings of a Markdown page, with the same ids Astro gives them (github-slugger rules: lower case, spaces
 * to hyphens, punctuation dropped). Feeds the docs search window, so a search can land on a section, not just a page.
 */
export function docHeadings(markdown: string): Array<{ text: string; slug: string }> {
  const seen = new Map<string, number>();
  const out: Array<{ text: string; slug: string }> = [];
  let fenced = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    const match = /^(#{2,3})\s+(.+?)\s*#*\s*$/.exec(line);
    if (!match) continue;
    const text = match[2].replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '').trim();
    const base = text.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s/g, '-');
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    out.push({ text, slug: count ? `${base}-${count}` : base });
  }
  return out;
}
