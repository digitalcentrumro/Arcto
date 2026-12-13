/*
 * Arcto logo geometry (v4, owner 7 Dec 2026: "Concept B"). Shared by the React logo (ArctoLogo.tsx), the server link
 * previews (server/og-image.ts, pages/og/clip) and the canvas share cards / clip videos.
 *  - The mark: an "A" drawn as a summit (no crossbar, a snow line under the peak) in white on an Electric Blue tile.
 *  - The wordmark: "arcto" outlined from Inter Display (opsz 32) 700 at -0.045em, so it never waits on font loading.
 *    Units: 100 = one em; the baseline is y = 0. Regenerate from the font rather than editing by hand.
 *  - The lockup: mark + wordmark, the mark 1.5em tall and centred on the letters.
 */
export const WORDMARK_VIEWBOX = '3.1 -65.6 219.1 66.8';
export const WORDMARK_BOX = { x: 3.1, y: -65.6, width: 219.1, height: 66.8 } as const;
/** "arct" */
export const WORDMARK_ARCT = 'M20.9 0.9Q15.7 0.9 11.7 -0.8Q7.7 -2.5 5.4 -6Q3.1 -9.4 3.1 -14.5Q3.1 -18.9 4.7 -21.8Q6.3 -24.7 9.1 -26.5Q11.9 -28.3 15.6 -29.2Q19.2 -30.1 23.3 -30.5Q28 -31 30.8 -31.4Q33.6 -31.8 34.8 -32.7Q36 -33.5 36 -35.2V-35.5Q36 -37.4 35 -38.9Q34 -40.3 32.1 -41.1Q30.2 -41.9 27.6 -41.9Q24.9 -41.9 22.9 -41.1Q20.8 -40.3 19.7 -38.8Q18.5 -37.2 18.3 -35.2H4.8Q5.1 -40.6 7.9 -44.5Q10.8 -48.4 15.8 -50.5Q20.9 -52.6 28 -52.6Q33.3 -52.6 37.4 -51.4Q41.5 -50.2 44.4 -47.9Q47.2 -45.6 48.7 -42.4Q50.2 -39.1 50.2 -35V0H36.1V-7.3H35.9Q34.6 -4.8 32.6 -2.9Q30.6 -1.1 27.7 -0.1Q24.8 0.9 20.9 0.9ZM24.8 -9.1Q28.3 -9.1 30.8 -10.4Q33.4 -11.7 34.7 -13.9Q36.1 -16.1 36.1 -18.8V-24Q35.5 -23.7 34.4 -23.4Q33.4 -23.1 32 -22.8Q30.7 -22.5 29.1 -22.2Q27.5 -21.9 25.7 -21.7Q23.3 -21.3 21.3 -20.5Q19.3 -19.7 18.1 -18.3Q16.9 -17 16.9 -14.9Q16.9 -13.1 17.9 -11.8Q18.9 -10.5 20.7 -9.8Q22.4 -9.1 24.8 -9.1ZM55.9 0V-51.6H69.7V-42.8H69.9Q71.3 -47.4 74.3 -49.7Q77.3 -51.9 82.4 -51.9Q83.7 -51.9 84.8 -51.9Q85.8 -51.8 86.7 -51.8V-39.5Q85.9 -39.6 84.1 -39.7Q82.3 -39.8 80.5 -39.8Q77.6 -39.8 75.2 -38.5Q72.9 -37.1 71.6 -34.5Q70.2 -31.8 70.2 -27.9V0ZM112.3 1.2Q104.5 1.2 98.7 -2.2Q92.9 -5.6 89.6 -11.7Q86.4 -17.8 86.4 -25.7Q86.4 -33.7 89.6 -39.8Q92.9 -45.9 98.7 -49.3Q104.5 -52.7 112.3 -52.7Q117.4 -52.7 121.7 -51.2Q125.9 -49.7 129.1 -47Q132.3 -44.3 134.3 -40.5Q136.2 -36.8 136.5 -32.3H122.6Q122.3 -34.3 121.5 -35.9Q120.7 -37.5 119.4 -38.7Q118.1 -39.8 116.4 -40.5Q114.7 -41.1 112.5 -41.1Q108.9 -41.1 106.3 -39.2Q103.7 -37.3 102.3 -33.9Q100.9 -30.5 100.9 -25.7Q100.9 -21.1 102.3 -17.6Q103.7 -14.2 106.3 -12.3Q108.9 -10.5 112.5 -10.5Q114.7 -10.5 116.4 -11.1Q118.1 -11.7 119.3 -12.9Q120.6 -14 121.4 -15.7Q122.2 -17.4 122.5 -19.4H136.5Q136.3 -14.9 134.4 -11.2Q132.5 -7.4 129.3 -4.6Q126.1 -1.9 121.8 -0.4Q117.4 1.2 112.3 1.2ZM169.3 -51.6V-40.3H135.5V-51.6ZM144.4 -65.6H158.7V-15.9Q158.7 -13.3 159.8 -12.3Q160.9 -11.3 163.8 -11.3Q165 -11.3 166.7 -11.3Q168.4 -11.3 169.3 -11.3V0Q168 0 165.7 0Q163.3 0 160.9 0Q152.4 0 148.4 -3.3Q144.4 -6.7 144.4 -13.7Z';
/** "o" (kept apart from "arct" so a card can colour it on its own; the v4 logo draws it in ink like the rest). */
export const WORDMARK_O = 'M196 1.2Q188.2 1.2 182.3 -2.2Q176.4 -5.6 173.1 -11.6Q169.8 -17.7 169.8 -25.7Q169.8 -33.8 173.1 -39.9Q176.4 -46 182.3 -49.3Q188.2 -52.7 196 -52.7Q203.8 -52.7 209.7 -49.3Q215.6 -46 218.9 -39.9Q222.2 -33.8 222.2 -25.7Q222.2 -17.7 218.9 -11.6Q215.6 -5.6 209.7 -2.2Q203.8 1.2 196 1.2ZM196 -10.5Q199.5 -10.5 202.1 -12.3Q204.7 -14.1 206.2 -17.6Q207.7 -21 207.7 -25.7Q207.7 -30.6 206.2 -34Q204.7 -37.4 202.1 -39.2Q199.5 -41 196 -41Q192.5 -41 189.9 -39.2Q187.2 -37.4 185.8 -34Q184.3 -30.6 184.3 -25.7Q184.3 -21 185.8 -17.5Q187.2 -14.1 189.9 -12.3Q192.5 -10.5 196 -10.5Z';

/** The mark, in a 100×100 tile: the summit, and the snow line under it. Both are round-capped strokes. */
export const MARK = {
  rx: 27,
  peak: 'M23 75L50 23L77 75',
  peakWidth: 12.5,
  snow: 'M43.5 61L50 54.5L56.5 61',
  snowWidth: 7,
  snowOpacity: 0.55,
} as const;

/**
 * ".markets", in continuation of "arcto" (owner, 9 Dec 2026: the logo reads "arcto.markets", lower case, everywhere;
 * ".markets" smaller than "arcto"): Inter 500 at 0.58em on the same baseline, 3 units after the "o", its dot drawn from
 * Inter Display 700 so it still reads at that size (the logo colours it Electric Blue). Generated from the fonts like
 * "arcto"; regenerate rather than editing by hand.
 */
export const WORDMARK_DOT = 'M232.3 0.5Q230.3 0.5 228.9 -0.9Q227.5 -2.3 227.5 -4.3Q227.5 -6.3 228.9 -7.7Q230.3 -9.1 232.3 -9.1Q234.3 -9.1 235.7 -7.7Q237.1 -6.3 237.1 -4.3Q237.1 -2.3 235.7 -0.9Q234.3 0.5 232.3 0.5Z';
export const WORDMARK_MARKETS = 'M244.7 0L244.7 -31.1L250.6 -31.1L250.7 -24.1L250.2 -24.1Q250.9 -26.6 252.3 -28.3Q253.7 -30 255.6 -30.8Q257.5 -31.6 259.6 -31.6Q263 -31.6 265.3 -29.5Q267.5 -27.4 268.2 -23.9L267.4 -23.9Q268 -26.3 269.5 -28.1Q271 -29.8 273.1 -30.7Q275.2 -31.6 277.7 -31.6Q280.5 -31.6 282.8 -30.4Q285 -29.2 286.4 -26.8Q287.7 -24.4 287.7 -20.8L287.7 0L281.5 0L281.5 -20.2Q281.5 -23.4 279.8 -24.8Q278 -26.3 275.6 -26.3Q273.6 -26.3 272.2 -25.4Q270.8 -24.6 270 -23.1Q269.2 -21.7 269.2 -19.7L269.2 0L263.2 0L263.2 -20.6Q263.2 -23.2 261.5 -24.7Q259.9 -26.3 257.4 -26.3Q255.6 -26.3 254.1 -25.4Q252.6 -24.6 251.7 -23Q250.8 -21.5 250.8 -19.1L250.8 0ZM303.9 0.6Q300.9 0.6 298.5 -0.5Q296.1 -1.5 294.7 -3.6Q293.3 -5.7 293.3 -8.8Q293.3 -11.5 294.3 -13.2Q295.3 -14.9 297 -15.9Q298.8 -16.9 300.9 -17.4Q303.1 -17.9 305.3 -18.1Q308.2 -18.5 309.9 -18.7Q311.6 -18.9 312.4 -19.4Q313.2 -19.9 313.2 -21L313.2 -21.2Q313.2 -22.8 312.5 -24Q311.8 -25.2 310.4 -25.9Q309.1 -26.5 307.1 -26.5Q305.1 -26.5 303.6 -25.9Q302.1 -25.3 301.2 -24.2Q300.3 -23.2 300 -22L294.1 -23.1Q294.9 -25.9 296.8 -27.8Q298.6 -29.7 301.3 -30.6Q304 -31.5 307.1 -31.5Q309.3 -31.5 311.4 -31Q313.6 -30.4 315.4 -29.2Q317.2 -28 318.2 -26Q319.3 -23.9 319.3 -20.8L319.3 0L313.3 0L313.3 -4.3L313.1 -4.3Q312.5 -3.1 311.3 -2Q310.1 -0.8 308.3 -0.1Q306.5 0.6 303.9 0.6ZM305.2 -4.3Q307.8 -4.3 309.6 -5.3Q311.4 -6.3 312.3 -7.9Q313.2 -9.5 313.2 -11.3L313.2 -15.2Q312.9 -14.9 312 -14.7Q311.1 -14.4 310 -14.2Q308.9 -14 307.7 -13.8Q306.6 -13.7 305.7 -13.6Q304 -13.3 302.5 -12.8Q301.1 -12.3 300.2 -11.3Q299.3 -10.3 299.3 -8.7Q299.3 -7.3 300.1 -6.3Q300.8 -5.3 302.2 -4.8Q303.5 -4.3 305.2 -4.3ZM326.5 0L326.5 -31.1L332.5 -31.1L332.5 -26.1L332.7 -26.1Q333.6 -28.6 335.7 -30Q337.7 -31.5 340.5 -31.5Q341.1 -31.5 341.8 -31.4Q342.5 -31.4 343 -31.4L343 -25.5Q342.6 -25.6 341.7 -25.7Q340.8 -25.8 339.7 -25.8Q337.8 -25.8 336.1 -25Q334.5 -24.1 333.6 -22.5Q332.7 -20.9 332.7 -18.7L332.7 0ZM353.2 -10.5L353.2 -17.9L354.1 -17.9L366.6 -31.1L374.1 -31.1L359.8 -16.1L358.8 -16.1ZM347.5 0L347.5 -42.2L353.6 -42.2L353.6 0ZM367.4 0L356.1 -14.7L360.3 -19L375 0ZM392 0.7Q387.4 0.7 384.1 -1.3Q380.8 -3.4 379 -7Q377.2 -10.6 377.2 -15.4Q377.2 -20.1 379 -23.8Q380.8 -27.4 384 -29.5Q387.2 -31.6 391.5 -31.6Q394.4 -31.6 396.9 -30.6Q399.5 -29.6 401.4 -27.7Q403.4 -25.7 404.5 -22.7Q405.6 -19.8 405.6 -15.7L405.6 -13.7L380.4 -13.7L380.4 -18.4L402.4 -18.4L399.6 -16.9Q399.6 -19.7 398.7 -21.9Q397.7 -24 395.9 -25.3Q394.1 -26.5 391.6 -26.5Q389 -26.5 387.1 -25.2Q385.3 -24 384.3 -21.9Q383.3 -19.9 383.3 -17.3L383.3 -14.4Q383.3 -11.2 384.4 -9Q385.5 -6.8 387.4 -5.6Q389.4 -4.4 392.1 -4.4Q393.9 -4.4 395.3 -5Q396.8 -5.5 397.8 -6.5Q398.8 -7.6 399.3 -9L405.1 -8.1Q404.5 -5.5 402.6 -3.5Q400.8 -1.6 398.1 -0.4Q395.4 0.7 392 0.7ZM425.1 -31.1L425.1 -26.1L407.9 -26.1L407.9 -31.1ZM412.8 -38.8L418.9 -38.8L418.9 -8.4Q418.9 -6.5 419.7 -5.7Q420.4 -4.9 422.3 -4.9Q422.8 -4.9 423.6 -5Q424.4 -5 425 -5.1L425.7 -0.1Q424.8 0.1 423.7 0.2Q422.6 0.3 421.6 0.3Q417.3 0.3 415 -1.8Q412.8 -3.9 412.8 -7.8ZM441.5 0.7Q438.1 0.7 435.4 -0.4Q432.7 -1.4 431 -3.4Q429.3 -5.4 428.8 -8.4L434.7 -9.2Q435.2 -6.7 437 -5.5Q438.7 -4.3 441.5 -4.3Q444.5 -4.3 446.2 -5.5Q448 -6.7 448 -8.5Q448 -10 446.8 -11Q445.7 -12 443.6 -12.4L438.4 -13.6Q434 -14.6 431.9 -16.8Q429.7 -18.9 429.7 -22.3Q429.7 -25.1 431.2 -27.1Q432.7 -29.2 435.4 -30.4Q438.1 -31.5 441.7 -31.5Q445.1 -31.5 447.6 -30.5Q450.1 -29.4 451.6 -27.5Q453.1 -25.6 453.6 -23L448 -22.2Q447.5 -24 446 -25.4Q444.5 -26.7 441.7 -26.7Q439.2 -26.7 437.5 -25.5Q435.9 -24.4 435.9 -22.6Q435.9 -21 437 -20.1Q438.2 -19.1 440.6 -18.5L445.7 -17.4Q450.1 -16.4 452.1 -14.3Q454.2 -12.3 454.2 -9Q454.2 -6.1 452.6 -3.9Q451 -1.8 448.1 -0.5Q445.3 0.7 441.5 0.7Z';
/** "arcto.markets" across, same top and height as WORDMARK_BOX (the lockup centres the mark on it). */
export const WORDMARK_FULL_BOX = { x: 3.1, y: -65.6, width: 451.1, height: 66.8 } as const;
export const WORDMARK_FULL_VIEWBOX = `${WORDMARK_FULL_BOX.x} ${WORDMARK_FULL_BOX.y} ${WORDMARK_FULL_BOX.width} ${WORDMARK_FULL_BOX.height}`;

/** Lockup proportions, in wordmark units (100 = one em). */
export const LOCKUP = { mark: 150, gap: 35 } as const;
const LOCKUP_CENTRE = WORDMARK_BOX.y + WORDMARK_BOX.height / 2;
export const LOCKUP_BOX = {
  x: 0,
  y: +(LOCKUP_CENTRE - LOCKUP.mark / 2).toFixed(1),
  // The lockup reads "arcto.markets" (owner, 9 Dec 2026).
  width: +(LOCKUP.mark + LOCKUP.gap + WORDMARK_FULL_BOX.width).toFixed(1),
  height: LOCKUP.mark,
} as const;

/** Brand colours of the logo: Charcoal Night and Cream Day share the Electric Blue tile. */
export const LOGO_COLORS = {
  day: { ink: '#111111', soft: '#6A6358', mark: '#2F6BFF', markInk: '#FFFFFF', bg: '#F3EEE3' },
  night: { ink: '#F3EEE3', soft: '#A39A8B', mark: '#2F6BFF', markInk: '#FFFFFF', bg: '#1E1E1C' },
} as const;

/** ".markets" after the wordmark (its dot in the mark's blue, the letters a step softer), in wordmark units. */
function marketsSvg(theme: 'day' | 'night') {
  const c = LOGO_COLORS[theme];
  return `<path d="${WORDMARK_DOT}" fill="${c.mark}"/><path d="${WORDMARK_MARKETS}" fill="${c.soft}"/>`;
}

/** ".markets" on a canvas already translated and scaled to wordmark units (share cards, clip videos). */
export function fillMarkets(ctx: Canvas2D, theme: 'day' | 'night') {
  if (typeof Path2D === 'undefined') return;
  const c = LOGO_COLORS[theme];
  ctx.fillStyle = c.mark;
  ctx.fill(new Path2D(WORDMARK_DOT));
  ctx.fillStyle = c.soft;
  ctx.fill(new Path2D(WORDMARK_MARKETS));
}

/** The mark's inner SVG (tile + summit) in a 100×100 box. */
function markInner(theme: 'day' | 'night', rounded = true) {
  const c = LOGO_COLORS[theme];
  return `<rect width="100" height="100" rx="${rounded ? MARK.rx : 0}" fill="${c.mark}"/>`
    + `<g fill="none" stroke="${c.markInk}" stroke-linecap="round" stroke-linejoin="round">`
    + `<path d="${MARK.peak}" stroke-width="${MARK.peakWidth}"/>`
    + `<path d="${MARK.snow}" stroke-width="${MARK.snowWidth}" opacity="${MARK.snowOpacity}"/></g>`;
}

/** The wordmark alone as a standalone SVG string, `height` px tall. */
export function wordmarkSvg(theme: 'day' | 'night', height: number) {
  const c = LOGO_COLORS[theme];
  const width = (height * WORDMARK_FULL_BOX.width) / WORDMARK_FULL_BOX.height;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width.toFixed(1)}" height="${height}" viewBox="${WORDMARK_FULL_VIEWBOX}">`
    + `<path d="${WORDMARK_ARCT}" fill="${c.ink}"/><path d="${WORDMARK_O}" fill="${c.ink}"/>${marketsSvg(theme)}</svg>`;
}

/** Mark + wordmark as a standalone SVG string (link previews, PNG exports). `height` is the mark's height in px. */
export function lockupSvg(theme: 'day' | 'night', height: number) {
  const c = LOGO_COLORS[theme];
  const width = (height * LOCKUP_BOX.width) / LOCKUP_BOX.height;
  const s = LOCKUP.mark / 100;
  const tx = LOCKUP.mark + LOCKUP.gap - WORDMARK_BOX.x;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width.toFixed(1)}" height="${height}" viewBox="${LOCKUP_BOX.x} ${LOCKUP_BOX.y} ${LOCKUP_BOX.width} ${LOCKUP_BOX.height}">`
    + `<g transform="translate(0 ${LOCKUP_BOX.y}) scale(${s})">${markInner(theme)}</g>`
    + `<g transform="translate(${tx} 0)"><g fill="${c.ink}"><path d="${WORDMARK_ARCT}"/><path d="${WORDMARK_O}"/></g>${marketsSvg(theme)}</g></svg>`;
}

/**
 * The app icon as a standalone SVG string. `pad` (0–0.4) shrinks the summit towards the centre for maskable icons;
 * `rounded` false fills the square edge to edge (home screens round it themselves). The tile is the same blue in both
 * themes; `theme` is kept for callers that pass it.
 */
export function iconSvg(theme: 'day' | 'night', size: number, { pad = 0, rounded = true }: { pad?: number; rounded?: boolean } = {}) {
  const c = LOGO_COLORS[theme];
  const scale = 1 - pad * 2;
  const offset = 50 - 50 * scale;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">`
    + `<rect width="100" height="100" rx="${rounded ? MARK.rx : 0}" fill="${c.mark}"/>`
    + `<g transform="translate(${offset} ${offset}) scale(${scale})" fill="none" stroke="${c.markInk}" stroke-linecap="round" stroke-linejoin="round">`
    + `<path d="${MARK.peak}" stroke-width="${MARK.peakWidth}"/>`
    + `<path d="${MARK.snow}" stroke-width="${MARK.snowWidth}" opacity="${MARK.snowOpacity}"/></g></svg>`;
}

type Canvas2D = Pick<CanvasRenderingContext2D, 'save' | 'restore' | 'translate' | 'scale' | 'fill' | 'stroke' | 'beginPath' | 'roundRect'>
  & { fillStyle: unknown; strokeStyle: unknown; lineWidth: number; lineCap: CanvasLineCap; lineJoin: CanvasLineJoin; globalAlpha: number };

/** Draws the mark on a 2D canvas with its top-left at (x, y), `size` px square. No-op where Path2D is missing. */
export function drawMark(ctx: Canvas2D, theme: 'day' | 'night', x: number, y: number, size: number) {
  if (typeof Path2D === 'undefined') return;
  const c = LOGO_COLORS[theme];
  const s = size / 100;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  ctx.beginPath(); ctx.roundRect(0, 0, 100, 100, MARK.rx);
  ctx.fillStyle = c.mark; ctx.fill();
  ctx.strokeStyle = c.markInk; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.lineWidth = MARK.peakWidth; ctx.stroke(new Path2D(MARK.peak));
  ctx.globalAlpha = MARK.snowOpacity; ctx.lineWidth = MARK.snowWidth; ctx.stroke(new Path2D(MARK.snow));
  ctx.restore();
}
