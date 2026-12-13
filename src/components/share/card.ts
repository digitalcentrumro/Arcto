import { CARD_COLORS, CARD_H, CARD_W, canvasToBlob, createCardCanvas, drawCardBackground, drawQr, font, shortLink, text } from '../../lib/share-card';
import { BRAND } from '../../lib/brand';
import type { CardModel, CardTone } from './share-model';

/**
 * The Share sheet's card image (1200×630 PNG), drawn in the browser with the same kit as the call / clip cards
 * (lib/share-card.ts: Aurora Night background, wordmark, QR). Always the dark Arcto look: a fixed image, not themed.
 * Big % in the up / down colour, one plain line of facts, the link (and its QR unless the link is private).
 */
const UP = '#4CC38A';
const DOWN = '#FF7A6B';
const TONE: Record<CardTone, string> = { up: UP, down: DOWN, flat: CARD_COLORS.text, accent: CARD_COLORS.mint };
const GLOW: Record<CardTone, string> = {
  up: 'rgba(94, 224, 168, 0.16)', down: 'rgba(255, 100, 124, 0.12)', flat: 'rgba(47, 107, 255, 0.12)', accent: 'rgba(47, 107, 255, 0.18)',
};

export const SHARE_CARD = { width: CARD_W, height: CARD_H } as const;

export async function drawShareCard(model: CardModel, link: string): Promise<Blob> {
  const { canvas, ctx } = await createCardCanvas();
  drawCardBackground(ctx, GLOW[model.tone]);
  const wide = model.qr ? 760 : CARD_W - 128;
  const color = TONE[model.tone];

  font(ctx, 700, 13); ctx.letterSpacing = '2.4px';
  text(ctx, model.kicker.toUpperCase(), 64, 152, model.tone === 'accent' ? CARD_COLORS.mint : CARD_COLORS.text3, wide);
  ctx.letterSpacing = '0px';

  if (model.big) {
    font(ctx, 600, 40); ctx.letterSpacing = '-0.8px';
    text(ctx, model.headline, 64, 206, CARD_COLORS.text, wide);
    font(ctx, 700, 124); ctx.letterSpacing = '-5px';
    const width = text(ctx, model.big, 58, 338, color, wide);
    if (model.usd) {
      font(ctx, 600, 40); ctx.letterSpacing = '-1px';
      text(ctx, model.usd, 58 + width + 28, 338, color, Math.max(80, wide - width - 28));
    }
  } else {
    // Link cards: the title is the big line.
    font(ctx, 700, model.legs.length ? 56 : 72); ctx.letterSpacing = '-2.4px';
    text(ctx, model.headline, 62, 268, model.tone === 'accent' ? CARD_COLORS.text : color, wide);
  }
  ctx.letterSpacing = '0px';

  if (model.legs.length) {
    // A basket: its coins with ↗ / ↘ in one row.
    let x = 64;
    for (const leg of model.legs) {
      font(ctx, 650, 28);
      const name = `${leg.coin}${leg.side ? (leg.side === 'up' ? ' ↗' : ' ↘') : ''}`;
      const w = text(ctx, name, x, 452, leg.side === 'down' ? DOWN : leg.side === 'up' ? UP : CARD_COLORS.text, 220);
      x += w + 34;
      if (x > 64 + wide - 60) break;
    }
  } else if (model.facts.length === 1 && !model.facts[0][0]) {
    font(ctx, 500, 28);
    text(ctx, model.facts[0][1], 64, model.big ? 452 : 330, CARD_COLORS.text2, wide);
  } else {
    model.facts.forEach(([label, value], index) => {
      const x = 64 + index * 230;
      font(ctx, 700, 12); ctx.letterSpacing = '2px'; text(ctx, label, x, 410, CARD_COLORS.text3, 210); ctx.letterSpacing = '0px';
      font(ctx, 650, 30); text(ctx, value, x, 452, CARD_COLORS.text, 210);
    });
  }

  ctx.beginPath(); ctx.moveTo(64, 520.5); ctx.lineTo(CARD_W - 64, 520.5); ctx.strokeStyle = CARD_COLORS.line; ctx.lineWidth = 1; ctx.stroke();
  font(ctx, 600, 22);
  text(ctx, `${model.cta} · ${BRAND.fullName}`, 64, 566, CARD_COLORS.text, CARD_W - 128);
  font(ctx, 500, 17, true);
  // A private link (a gift's claim key) never goes into the picture: only the site.
  text(ctx, model.qr ? shortLink(link).replace(/\?.*$/, '') : BRAND.domain, 64, 596, CARD_COLORS.mint, CARD_W - 128);
  if (model.qr) drawQr(ctx, link, CARD_W - 64 - 220, 150, 220, 'Scan to open');
  return canvasToBlob(canvas);
}
