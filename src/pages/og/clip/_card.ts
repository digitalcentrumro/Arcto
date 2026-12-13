import { BRAND } from '../../../lib/brand';
import { lockupSvg } from '../../../components/brand/logo-paths';
import { OG_H, OG_W, h, renderPng } from '../../../server/og-image';
import { CLIP_COLORS, cardTone, cardWords, dateText, heldText, paceText, sideText, type ClipCard, type ClipTheme } from '../../../components/markets/modes/clips/model';

/**
 * The Clips card image (1200×630): one closed call in Arctic Day or Aurora Night. Same render path as the other link
 * previews (server/og-image.ts: satori → resvg, bundled Inter + JetBrains Mono). The card is the user's real
 * result, losses included; testnet calls say "Testnet". Not a route (the leading "_").
 */

/** The card's colours live in the model (the browser's video frames use them too). */
export { CLIP_COLORS };

const WORDMARK_H = 48;
const wordmark = (theme: ClipTheme) => {
  const svg = lockupSvg(theme, WORDMARK_H);
  const width = Math.round(Number(/width="([\d.]+)"/.exec(svg)?.[1] ?? 137));
  return { src: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`, width };
};
const svgSrc = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
const img = (src: string, width: number, height: number, style: Record<string, unknown> = {}) => ({ type: 'img', props: { src, width, height, style } });

/** Up / Down arrow (a path: the bundled fonts have no arrow glyphs). */
const arrow = (up: boolean, color: string, size: number) => img(svgSrc(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">`
  + (up ? '<path d="M7 17 17 7M9 7h8v8"/>' : '<path d="M7 7l10 10M17 9v8H9"/>') + '</svg>',
), size, size);

/** A low mountain ridge along the bottom edge, behind everything (Arctic Day mountains, Aurora Night horizon). */
const ridge = (color: string) => `url(${svgSrc(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_W}" height="${OG_H}" viewBox="0 0 ${OG_W} ${OG_H}">`
  + `<path d="M0 ${OG_H}V578l120-36 90 22 140-58 110 40 80-16 150 52 120-44 130 32 120-46 140 54V${OG_H}Z" fill="${color}"/></svg>`,
)})`;

export function clipCardTree(card: ClipCard) {
  const c = CLIP_COLORS[card.theme];
  const result = cardTone(card);
  // Only a shown result (dollars or return) is painted as a win or a loss; a bare price move stays in the text colour.
  const tone = result === 'flat' ? c.text : result === 'up' ? c.up : c.down;
  const words = cardWords(card);
  const mark = wordmark(card.theme);
  const facts: Array<[string, string]> = [
    ...(card.leverage ? [['Pace', paceText(card.leverage)] as [string, string]] : []),
    ['Held', heldText(card.heldMs)],
    ['Closed', dateText(card.closedAt)],
    ...(card.liquidated ? [['Ended', 'Liquidated'] as [string, string]] : []),
  ];

  return h('div', {
    position: 'relative', width: OG_W, height: OG_H, boxSizing: 'border-box', flexDirection: 'column', justifyContent: 'space-between',
    padding: '52px 64px 48px', backgroundColor: c.bg, color: c.text, fontFamily: 'Inter', overflow: 'hidden',
    backgroundImage: [
      ridge(c.ridge),
      `radial-gradient(circle at 10% -10%, ${result === 'up' ? c.glowB : c.glowA}, rgba(0,0,0,0) 55%)`,
      `radial-gradient(circle at 96% 8%, ${c.glowA}, rgba(0,0,0,0) 46%)`,
    ].join(', '),
  },
    // Logo + "Markets", and the network / past-result tag.
    h('div', { width: '100%', justifyContent: 'space-between', alignItems: 'flex-end' },
      h('div', { alignItems: 'flex-end', gap: 12 },
        img(mark.src, mark.width, WORDMARK_H),
        h('div', { fontSize: 26, fontWeight: 500, color: c.text3, lineHeight: 1, paddingBottom: 1 }, BRAND.product),
      ),
      h('div', { fontSize: 22, fontFamily: 'Inter', color: card.network === 'testnet' ? c.accent : c.text3 }, card.network === 'testnet' ? 'Testnet' : 'Past result'),
    ),
    // Market and side, then the result.
    h('div', { flexDirection: 'column', gap: 10 },
      h('div', { alignItems: 'center', gap: 14, fontSize: 44, fontWeight: 700, letterSpacing: -1.2 },
        h('div', { color: c.text }, card.market),
        arrow(card.side === 'up', card.side === 'up' ? c.up : c.down, 40),
        h('div', { color: c.text2, fontWeight: 500 }, sideText(card.side)),
      ),
      h('div', { alignItems: 'flex-end', gap: 26 },
        h('div', { fontSize: 140, fontWeight: 700, letterSpacing: -6, lineHeight: 1, color: tone, fontFamily: 'Inter' }, words.big),
        words.second
          ? h('div', { flexDirection: 'column', paddingBottom: 12 },
            h('div', { fontSize: 50, fontWeight: 500, color: tone, fontFamily: 'Inter', letterSpacing: -1.5, lineHeight: 1 }, words.second),
            h('div', { fontSize: 22, color: c.text3, marginTop: 6 }, words.pctLabel))
          : h('div', { fontSize: 26, color: c.text3, paddingBottom: 18 }, words.pctLabel),
      ),
    ),
    // Facts, split by hairlines (no boxes); the domain under them.
    h('div', { flexDirection: 'column', gap: 22 },
      h('div', { borderTop: `1px solid ${c.line}`, paddingTop: 18 },
        ...facts.map(([label, value], index) => h('div', {
          flexDirection: 'column', gap: 6, paddingLeft: index ? 28 : 0, paddingRight: 28, borderLeft: index ? `1px solid ${c.line}` : 'none',
        },
          h('div', { fontSize: 18, color: c.text3, letterSpacing: 1.5, textTransform: 'uppercase' }, label),
          h('div', { fontSize: 30, fontWeight: 500, color: label === 'Ended' ? c.down : c.text, fontFamily: 'Inter' }, value),
        )),
      ),
      h('div', { fontSize: 22, color: c.text3, fontFamily: 'Inter' }, `${BRAND.domain} · perps on Hyperliquid`),
    ),
  );
}

export async function renderClipPng(card: ClipCard): Promise<Buffer> {
  return renderPng(clipCardTree(card));
}
