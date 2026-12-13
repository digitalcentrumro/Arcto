import { BRAND } from '../../../../../lib/brand';
import { fmtPrice } from '../../../../../lib/markets/hub-ui';
import { LOCKUP, LOCKUP_BOX, LOGO_COLORS, WORDMARK_ARCT, WORDMARK_BOX, WORDMARK_O, drawMark, fillMarkets } from '../../../../brand/logo-paths';
import { CLIP_COLORS, dateText, heldText, paceText, sideText } from '../model';
import {
  TIMELINE, drawProgress, easeOutBack, easeOutCubic, partialPath, phase, priceRange, resultWords, sceneTone,
  type PricePoint, type VideoFormat, type VideoScene,
} from './scene';

/**
 * One frame of a Clips video on a 2D canvas (Canvas 2D API only, so the same code draws the page preview, the
 * WebCodecs frames and the MediaRecorder fallback). Coordinates are the format's own pixels (1920×1080 or 1080×1080);
 * a preview scales the context first. Same look as the still card (pages/og/clip/_card.ts): Instrument Sans + Geist
 * Mono, the card's colours, the ridge along the bottom, hairlines instead of boxes.
 */

export type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const SANS = "Inter, system-ui, sans-serif";
const MONO = "'Inter Figures', Inter, system-ui, sans-serif";
/** The fonts a frame uses (load them before drawing: document.fonts.load). */
export const VIDEO_FONTS = [`700 64px ${SANS}`, `500 34px ${SANS}`, `700 160px ${MONO}`, `500 40px ${MONO}`];

type Box = { x: number; y: number; w: number; h: number };
type Layout = {
  pad: number;
  logoH: number;
  headerY: number;
  marketY: number; marketSize: number;
  bigY: number; bigSize: number; bigMax: number;
  secondY: number; secondSize: number;
  chart: Box;
  factsY: number; factsW: number; factLabel: number; factValue: number;
  footY: number; footSize: number;
  markSize: number; lineWidth: number;
};

function layoutOf(format: VideoFormat): Layout {
  if (format.id === 'square') {
    return {
      pad: 90, logoH: 46, headerY: 84,
      marketY: 236, marketSize: 58,
      bigY: 390, bigSize: 150, bigMax: 900,
      secondY: 462, secondSize: 50,
      chart: { x: 90, y: 520, w: 900, h: 290 },
      factsY: 858, factsW: 900, factLabel: 20, factValue: 34,
      footY: 1016, footSize: 24,
      markSize: 22, lineWidth: 5,
    };
  }
  return {
    pad: 120, logoH: 52, headerY: 96,
    marketY: 320, marketSize: 66,
    bigY: 520, bigSize: 172, bigMax: 760,
    secondY: 608, secondSize: 60,
    chart: { x: 960, y: 250, w: 840, h: 600 },
    factsY: 760, factsW: 720, factLabel: 22, factValue: 38,
    footY: 990, footSize: 26,
    markSize: 24, lineWidth: 5.5,
  };
}

const setFont = (ctx: Ctx, weight: number, size: number, mono: boolean) => { ctx.font = `${weight} ${Math.round(size)}px ${mono ? MONO : SANS}`; };

function text(ctx: Ctx, value: string, x: number, y: number, color: string, align: CanvasTextAlign = 'left') {
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.fillText(value, x, y);
}

/** Paths from SVG strings (absent outside browsers: tests draw no logo). */
const makePath = (d: string): Path2D | null => (typeof Path2D === 'undefined' ? null : new Path2D(d));
let logoPaths: { arct: Path2D | null; o: Path2D | null } | null = null;

/** The logo (blue summit tile, then "arcto") with its top-left at (x, y), the tile `height` tall. Returns its width. */
function drawWordmark(ctx: Ctx, theme: 'day' | 'night', x: number, y: number, height: number): number {
  const scale = height / LOCKUP_BOX.height;
  const width = LOCKUP_BOX.width * scale;
  logoPaths ??= { arct: makePath(WORDMARK_ARCT), o: makePath(WORDMARK_O) };
  if (!logoPaths.arct || !logoPaths.o) return width;
  drawMark(ctx, theme, x, y, height);
  ctx.save();
  ctx.translate(x + (LOCKUP.mark + LOCKUP.gap) * scale, y);
  ctx.scale(scale, scale);
  ctx.translate(-WORDMARK_BOX.x, -LOCKUP_BOX.y);
  ctx.fillStyle = LOGO_COLORS[theme].ink;
  ctx.fill(logoPaths.arct);
  ctx.fill(logoPaths.o);
  fillMarkets(ctx as unknown as Parameters<typeof fillMarkets>[0], theme);
  ctx.restore();
  return width;
}

/** The card's ridge (1200×630 path), scaled to the frame's width along the bottom edge. */
const RIDGE: Array<[number, number]> = [[0, 52], [120, 88], [210, 66], [350, 124], [460, 84], [540, 100], [690, 48], [810, 92], [940, 60], [1060, 106], [1200, 52]];

function drawBackground(ctx: Ctx, scene: VideoScene, format: VideoFormat) {
  const c = CLIP_COLORS[scene.card.theme];
  const { width: W, height: H } = format;
  ctx.fillStyle = c.bg;
  ctx.fillRect(0, 0, W, H);
  const won = sceneTone(scene) === 'up';
  const glow = (cx: number, cy: number, r: number, color: string) => {
    const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    gradient.addColorStop(0, color);
    gradient.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, W, H);
  };
  glow(W * 0.1, -H * 0.1, Math.max(W, H) * 0.55, won ? c.glowB : c.glowA);
  glow(W * 0.96, H * 0.08, Math.max(W, H) * 0.46, c.glowA);
  const k = W / 1200;
  ctx.beginPath();
  ctx.moveTo(0, H);
  for (const [x, up] of RIDGE) ctx.lineTo(x * k, H - up * k);
  ctx.lineTo(W, H);
  ctx.closePath();
  ctx.fillStyle = c.ridge;
  ctx.fill();
}

/** Up / Down arrow (the card's path), `size` square with its top-left at (x, y). */
function drawArrow(ctx: Ctx, up: boolean, color: string, x: number, y: number, size: number) {
  const s = size / 24;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.4;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  if (up) { ctx.moveTo(7, 17); ctx.lineTo(17, 7); ctx.moveTo(9, 7); ctx.lineTo(17, 7); ctx.lineTo(17, 15); }
  else { ctx.moveTo(7, 7); ctx.lineTo(17, 17); ctx.moveTo(17, 9); ctx.lineTo(17, 17); ctx.lineTo(9, 17); }
  ctx.stroke();
  ctx.restore();
}

/** One size for the counting result: the widest text it shows on any frame fits (no jumping sizes). */
const bigSizes = new WeakMap<VideoScene, Map<string, number>>();
function bigSize(ctx: Ctx, scene: VideoScene, layout: Layout): number {
  const key = `${layout.bigSize}:${layout.bigMax}`;
  const known = bigSizes.get(scene)?.get(key);
  if (known) return known;
  setFont(ctx, 700, layout.bigSize, true);
  let widest = 0;
  for (let i = 0; i <= 40; i++) widest = Math.max(widest, ctx.measureText(resultWords(scene.card, i / 40).big).width);
  const size = widest > layout.bigMax ? Math.floor(layout.bigSize * (layout.bigMax / widest)) : layout.bigSize;
  const map = bigSizes.get(scene) ?? new Map<string, number>();
  map.set(key, size);
  bigSizes.set(scene, map);
  return size;
}

function drawChart(ctx: Ctx, scene: VideoScene, layout: Layout, t: number, color: string) {
  const c = CLIP_COLORS[scene.card.theme];
  const { chart } = layout;
  const path = scene.path;
  if (path.length < 2) return;
  const [lo, hi] = priceRange(path);
  const t0 = path[0].t;
  const t1 = path[path.length - 1].t;
  const xOf = (point: PricePoint) => chart.x + (t1 > t0 ? ((point.t - t0) / (t1 - t0)) * chart.w : 0);
  const yOf = (px: number) => chart.y + chart.h - ((px - lo) / (hi - lo)) * chart.h;
  const p = drawProgress(t);

  // The entry level, dashed, across the whole chart.
  const entryY = yOf(scene.entryPx);
  ctx.save();
  ctx.strokeStyle = c.line;
  ctx.lineWidth = 2;
  ctx.setLineDash([10, 10]);
  ctx.beginPath();
  ctx.moveTo(chart.x, entryY);
  ctx.lineTo(chart.x + chart.w, entryY);
  ctx.stroke();
  ctx.restore();

  const drawn = partialPath(path, p);
  const head = drawn[drawn.length - 1];
  if (drawn.length >= 2) {
    // Area under the drawn line, fading to nothing.
    const area = ctx.createLinearGradient(0, chart.y, 0, chart.y + chart.h);
    area.addColorStop(0, withAlpha(color, 0.22));
    area.addColorStop(1, withAlpha(color, 0));
    ctx.beginPath();
    ctx.moveTo(xOf(drawn[0]), chart.y + chart.h);
    for (const point of drawn) ctx.lineTo(xOf(point), yOf(point.px));
    ctx.lineTo(xOf(head), chart.y + chart.h);
    ctx.closePath();
    ctx.fillStyle = area;
    ctx.fill();

    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = layout.lineWidth;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    drawn.forEach((point, index) => (index ? ctx.lineTo(xOf(point), yOf(point.px)) : ctx.moveTo(xOf(point), yOf(point.px))));
    ctx.stroke();
    ctx.restore();
  }

  // Entry mark: a ring at the opening fill, labelled.
  const entryX = xOf(path[0]);
  ctx.save();
  ctx.lineWidth = 4;
  ctx.strokeStyle = c.text2;
  ctx.fillStyle = c.bg;
  ctx.beginPath();
  ctx.arc(entryX, entryY, 10, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
  setFont(ctx, 500, layout.markSize, true);
  const entryAbove = entryY > chart.y + chart.h / 2;
  text(ctx, `Entry ${fmtPrice(scene.entryPx)}`, entryX, entryY + (entryAbove ? -28 : 28 + layout.markSize * 0.8), c.text3);

  // The moving head while drawing; the exit mark once the line lands.
  if (p < 1 && p > 0) {
    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = 24;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(xOf(head), yOf(head.px), 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  const pop = phase(t, TIMELINE.exitPop);
  if (p >= 1 && pop > 0) {
    const exit = path[path.length - 1];
    const x = xOf(exit);
    const y = yOf(exit.px);
    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = 28;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(0, 13 * easeOutBack(pop)), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.save();
    ctx.globalAlpha *= easeOutCubic(pop);
    setFont(ctx, 500, layout.markSize, true);
    // Opposite the side the line arrives from, so the label never sits on it.
    const prev = scene.path.length > 1 ? scene.path[scene.path.length - 2].px : scene.entryPx;
    const exitAbove = prev === scene.exitPx ? y > chart.y + chart.h / 2 : prev < scene.exitPx;
    text(ctx, `Exit ${fmtPrice(scene.exitPx)}`, x, y + (exitAbove ? -32 : 32 + layout.markSize * 0.8), c.text2, 'right');
    ctx.restore();
  }
}

/** "#4CC38A" + alpha → "rgba(…)" (colours here are 6-digit hex). */
export function withAlpha(hex: string, alpha: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function drawContent(ctx: Ctx, scene: VideoScene, format: VideoFormat, t: number) {
  const card = scene.card;
  const c = CLIP_COLORS[card.theme];
  const L = layoutOf(format);
  const { width: W } = format;
  const tone = sceneTone(scene);
  const color = tone === 'up' ? c.up : tone === 'down' ? c.down : c.text;
  const lineColor = tone === 'flat' ? c.accent : color;

  // Header: logo + product, and the network / past-result tag.
  const markW = drawWordmark(ctx, card.theme, L.pad, L.headerY - L.logoH, L.logoH);
  ctx.textBaseline = 'alphabetic';
  setFont(ctx, 500, L.logoH * 0.66, false);
  text(ctx, BRAND.product, L.pad + markW + 16, L.headerY - 1, c.text3);
  setFont(ctx, 500, L.logoH * 0.56, true);
  text(ctx, card.network === 'testnet' ? 'Testnet' : 'Past result', W - L.pad, L.headerY - 2, card.network === 'testnet' ? c.accent : c.text3, 'right');

  // Market and side.
  setFont(ctx, 700, L.marketSize, false);
  text(ctx, card.market, L.pad, L.marketY, c.text);
  const marketW = ctx.measureText(card.market).width;
  const arrowSize = L.marketSize * 0.9;
  drawArrow(ctx, card.side === 'up', card.side === 'up' ? c.up : c.down, L.pad + marketW + 18, L.marketY - arrowSize * 0.86, arrowSize);
  setFont(ctx, 500, L.marketSize, false);
  text(ctx, sideText(card.side), L.pad + marketW + 18 + arrowSize + 12, L.marketY, c.text2);

  // The result, counting with the line.
  const words = resultWords(card, drawProgress(t));
  const size = bigSize(ctx, scene, L);
  setFont(ctx, 700, size, true);
  text(ctx, words.big, L.pad, L.bigY, color);
  if (words.second) {
    setFont(ctx, 500, L.secondSize, true);
    text(ctx, words.second, L.pad, L.secondY, color);
    const secondW = ctx.measureText(words.second).width;
    setFont(ctx, 500, L.secondSize * 0.46, false);
    text(ctx, words.pctLabel, L.pad + secondW + 16, L.secondY, c.text3);
  } else {
    setFont(ctx, 500, L.secondSize * 0.5, false);
    text(ctx, words.pctLabel, L.pad, L.secondY, c.text3);
  }

  drawChart(ctx, scene, L, t, lineColor);

  // Facts, split by hairlines.
  const facts: Array<[string, string, string]> = [
    ...(card.leverage ? [['Leverage', paceText(card.leverage), c.text] as [string, string, string]] : []),
    ['Held', heldText(card.heldMs), c.text],
    ['Closed', dateText(card.closedAt), c.text],
    ...(card.liquidated ? [['Ended', 'Liquidated', c.down] as [string, string, string]] : []),
  ];
  const factsIn = easeOutCubic(phase(t, TIMELINE.factsIn));
  if (factsIn > 0) {
    ctx.save();
    ctx.globalAlpha *= factsIn;
    ctx.translate(0, (1 - factsIn) * 18);
    ctx.fillStyle = c.line;
    ctx.fillRect(L.pad, L.factsY, L.factsW, 2);
    let x = L.pad;
    facts.forEach(([label, value, valueColor], index) => {
      if (index) { ctx.fillStyle = c.line; ctx.fillRect(x, L.factsY + 24, 2, L.factLabel + L.factValue + 26); x += 30; }
      setFont(ctx, 500, L.factLabel, false);
      text(ctx, label.toUpperCase(), x, L.factsY + 24 + L.factLabel, c.text3);
      setFont(ctx, 500, L.factValue, true);
      text(ctx, value, x, L.factsY + 24 + L.factLabel + 14 + L.factValue, valueColor);
      setFont(ctx, 500, L.factValue, true);
      const valueW = ctx.measureText(value).width;
      setFont(ctx, 500, L.factLabel, false);
      x += Math.max(valueW, ctx.measureText(label.toUpperCase()).width) + 30;
    });
    ctx.restore();
  }

  setFont(ctx, 500, L.footSize, true);
  text(ctx, `${BRAND.domain} · perps on Hyperliquid`, L.pad, L.footY, c.text3);
}

/** The logo alone, centred (intro and outro), with the domain under it on the outro. */
function drawLogo(ctx: Ctx, scene: VideoScene, format: VideoFormat, alpha: number, scale: number, domain: boolean) {
  if (alpha <= 0) return;
  const c = CLIP_COLORS[scene.card.theme];
  const height = (format.id === 'square' ? 120 : 130) * scale;
  const width = (LOCKUP_BOX.width / LOCKUP_BOX.height) * height;
  ctx.save();
  ctx.globalAlpha = alpha;
  drawWordmark(ctx, scene.card.theme, (format.width - width) / 2, (format.height - height) / 2 - (domain ? 30 : 0), height);
  if (domain) {
    setFont(ctx, 500, 34, true);
    ctx.textBaseline = 'alphabetic';
    text(ctx, BRAND.domain, format.width / 2, format.height / 2 + height / 2 + 40, c.text2, 'center');
  }
  ctx.restore();
}

/** Draws the frame at `t` seconds (0 ≤ t ≤ 7). */
export function drawFrame(ctx: Ctx, scene: VideoScene, format: VideoFormat, t: number) {
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.setLineDash([]);
  drawBackground(ctx, scene, format);

  // Intro: the logo grows in, then gives way.
  if (t < TIMELINE.intro[1]) {
    const grow = easeOutCubic(phase(t, [0, 0.32]));
    const leave = phase(t, [0.42, 0.6]);
    drawLogo(ctx, scene, format, grow * (1 - leave), 0.94 + 0.06 * grow, false);
  }

  const contentIn = easeOutCubic(phase(t, TIMELINE.contentIn));
  const contentOut = phase(t, [TIMELINE.outro[0], TIMELINE.outro[0] + 0.22]);
  const alpha = contentIn * (1 - contentOut);
  if (alpha > 0) {
    ctx.save();
    ctx.globalAlpha = alpha;
    drawContent(ctx, scene, format, t);
    ctx.restore();
  }

  // Outro: the logo and the domain.
  const outro = easeOutCubic(phase(t, [TIMELINE.outro[0] + 0.12, TIMELINE.outro[0] + 0.4]));
  if (outro > 0) drawLogo(ctx, scene, format, outro, 0.96 + 0.04 * outro, true);
  ctx.restore();
}
