import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import satori from 'satori';
import { Resvg } from '@resvg/resvg-js';
import { BRAND } from '../lib/brand';
import { lockupSvg } from '../components/brand/logo-paths';

/**
 * Server-made 1200x630 share images (link previews on X, Telegram, Discord) in the same look as the in-app canvas
 * cards (src/lib/share-card.ts): Charcoal Night canvas, a soft aurora glow, the Arcto logo (summit tile + wordmark).
 * Rendered with satori → SVG → resvg → PNG. Fonts are static TTF cuts in assets/og-fonts (Inter 500, Inter Display
 * 700, JetBrains Mono 500; SIL OFL): satori can't read the app's variable WOFF2 files. The static images in public/og
 * come from the same frame: scripts/render-og.mjs.
 */
export const OG_W = 1200;
export const OG_H = 630;
/** Charcoal Night (Arcto v4). `mint` is the accent (kept as the key's name for older callers). */
const C = {
  bg: '#1E1E1C', surface: '#262624', text: '#F3EEE3', text2: '#D8C8B3', text3: '#A39A8B',
  mint: '#6E95FF', accent: '#6E95FF', green: '#4CC38A', violet: '#2F6BFF', line: '#3A3833',
};
export const BAND_COLORS = { good: '#4CC38A', caution: '#E8B04B', risky: '#FF7A6B', unknown: '#A39A8B' } as const;

type Node = { type: string; props: Record<string, unknown> & { style?: Record<string, unknown>; children?: unknown } };
export const h = (type: string, style: Record<string, unknown>, ...children: unknown[]): Node =>
  ({ type, props: { style: { display: 'flex', ...style }, children: children.length === 1 ? children[0] : children } });

let fonts: Promise<Array<{ name: string; data: Buffer; weight: 500 | 700; style: 'normal' }>> | null = null;
function loadFonts() {
  const dir = join(process.cwd(), 'assets', 'og-fonts');
  fonts ??= Promise.all([
    readFile(join(dir, 'Inter-500.ttf')).then((data) => ({ name: 'Inter', data, weight: 500 as const, style: 'normal' as const })),
    readFile(join(dir, 'InterDisplay-700.ttf')).then((data) => ({ name: 'Inter', data, weight: 700 as const, style: 'normal' as const })),
    readFile(join(dir, 'JetBrainsMono-500.ttf')).then((data) => ({ name: 'JetBrains Mono', data, weight: 500 as const, style: 'normal' as const })),
  ]).catch((error) => { fonts = null; throw error; });
  return fonts;
}

const WORDMARK_H = 52;
const WORDMARK = lockupSvg('night', WORDMARK_H);
const WORDMARK_W = Math.round(Number(/width="([\d.]+)"/.exec(WORDMARK)?.[1] ?? 144));
const WORDMARK_SRC = `data:image/svg+xml;base64,${Buffer.from(WORDMARK).toString('base64')}`;

/** The Arcto wordmark and the product label on one baseline. */
export function logo(product: string = BRAND.product): Node {
  return h('div', { alignItems: 'center', gap: 14 },
    { type: 'img', props: { src: WORDMARK_SRC, width: WORDMARK_W, height: WORDMARK_H } },
    h('div', { fontSize: 27, fontWeight: 500, color: C.text3, letterSpacing: -0.5, lineHeight: 1, paddingBottom: 1 }, product),
  );
}

/**
 * Card frame: Charcoal Night canvas with a soft aurora glow (Electric Blue top left, green bottom right), logo top-left,
 * the content, and a footer line bottom-left. `accent` tints the top-left glow (e.g. a safety band colour).
 */
export function frame(content: Node, footer: string, accent = 'rgba(47, 107, 255, 0.16)', height = OG_H): Node {
  return h('div', {
    width: OG_W, height, boxSizing: 'border-box', flexDirection: 'column', justifyContent: 'space-between', padding: '52px 64px',
    backgroundColor: C.bg, color: C.text, fontFamily: 'Inter',
    backgroundImage: [
      `radial-gradient(circle at 12% -12%, ${accent}, rgba(30, 30, 28,0) 55%)`,
      'radial-gradient(circle at 88% 118%, rgba(94, 224, 168,0.16), rgba(30, 30, 28,0) 48%)',
      'radial-gradient(circle at 104% 30%, rgba(47, 107, 255,0.12), rgba(30, 30, 28,0) 42%)',
    ].join(', '),
    // Square, fully opaque edges: rounded transparent corners show up white in Telegram, X and Discord previews,
    // which add their own rounding anyway.
    overflow: 'hidden',
  },
    logo(),
    h('div', { width: '100%', flexGrow: 1, alignItems: 'center' }, content),
    h('div', { fontSize: 22, color: C.text3, fontFamily: 'Inter' }, footer),
  );
}

export const colors = C;

export async function renderPng(tree: Node, size: { width: number; height: number } = { width: OG_W, height: OG_H }): Promise<Buffer> {
  const svg = await satori(tree as never, { width: size.width, height: size.height, fonts: await loadFonts() });
  return new Resvg(svg, { fitTo: { mode: 'width', value: size.width } }).render().asPng();
}

export function pngResponse(png: Buffer, maxAgeSeconds: number) {
  return new Response(new Uint8Array(png), { headers: { 'Content-Type': 'image/png', 'Cache-Control': `public, max-age=${maxAgeSeconds}, s-maxage=${maxAgeSeconds}` } });
}
