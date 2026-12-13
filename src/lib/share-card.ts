import { inviteParam } from './invite-code';
import QRCode from 'qrcode';
import { appOrigin } from './site';
import { BRAND } from './brand';
import { WORDMARK_ARCT, WORDMARK_BOX, WORDMARK_FULL_BOX, WORDMARK_O, LOGO_COLORS, LOCKUP, drawMark, fillMarkets } from '../components/brand/logo-paths';

/** Shared drawing kit for Arcto's 1200x630 share images (perps calls). */
export const CARD_W = 1200;
export const CARD_H = 630;
/** Arcto type: Inter for the card's words; numbers in Inter with tabular, slashed-zero digits (the Inter Figures face). */
export const CARD_SANS = "Inter, system-ui, Arial, sans-serif";
export const CARD_MONO = "'Inter Figures', Inter, system-ui, Arial, sans-serif";
/** Aurora Night. `mint` is the accent and `teal` the aurora green (key names kept for the cards that use them). */
export const CARD_COLORS = { bg: '#1E1E1C', surface: '#262624', text: '#F3EEE3', text2: '#D8C8B3', text3: '#A39A8B', mint: '#6E95FF', teal: '#4CC38A', violet: '#2F6BFF', line: 'rgba(47, 107, 255, 0.12)' };

export type CardCtx = CanvasRenderingContext2D & { letterSpacing?: string };

export async function createCardCanvas() {
  const canvas = document.createElement('canvas');
  canvas.width = CARD_W;
  canvas.height = CARD_H;
  const ctx = canvas.getContext('2d') as CardCtx | null;
  if (!ctx) throw new Error('Image generation is unavailable in this browser.');
  await Promise.all([
    document.fonts?.load(`700 44px ${CARD_SANS}`), document.fonts?.load(`600 20px ${CARD_SANS}`), document.fonts?.load(`500 14px ${CARD_MONO}`),
  ].map((loading) => loading?.catch(() => undefined)));
  return { canvas, ctx };
}

export function font(ctx: CardCtx, weight: number, size: number, mono = false) {
  ctx.font = `${weight} ${size}px ${mono ? CARD_MONO : CARD_SANS}`;
}

export function text(ctx: CardCtx, value: string, x: number, y: number, color: string, maxWidth?: number) {
  ctx.fillStyle = color;
  if (maxWidth) ctx.fillText(value, x, y, maxWidth); else ctx.fillText(value, x, y);
  return Math.min(ctx.measureText(value).width, maxWidth ?? Infinity);
}

export function pill(ctx: CardCtx, x: number, y: number, w: number, h: number, fill: string, stroke?: string) {
  ctx.beginPath(); ctx.roundRect(x, y, w, h, h / 2); ctx.fillStyle = fill; ctx.fill();
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1; ctx.stroke(); }
}

/** Canvas, aurora glow, fading grid and the Arcto logo top-left. */
export function drawCardBackground(ctx: CardCtx, accent = 'rgba(47, 107, 255, 0.16)') {
  ctx.save();
  ctx.beginPath(); ctx.rect(0, 0, CARD_W, CARD_H); ctx.clip();
  ctx.fillStyle = CARD_COLORS.bg; ctx.fillRect(0, 0, CARD_W, CARD_H);
  const glow = (x: number, y: number, r: number, color: string) => {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r); g.addColorStop(0, color); g.addColorStop(1, 'rgba(30, 30, 28, 0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, CARD_W, CARD_H);
  };
  glow(180, -60, 620, accent);
  glow(1180, 700, 560, 'rgba(94, 224, 168, 0.12)');
  glow(1240, 180, 420, 'rgba(47, 107, 255, 0.08)');
  const gridFade = ctx.createRadialGradient(600, 120, 40, 600, 120, 760);
  gridFade.addColorStop(0, 'rgba(47, 107, 255, 0.06)'); gridFade.addColorStop(1, 'rgba(47, 107, 255, 0)');
  ctx.strokeStyle = gridFade; ctx.lineWidth = 1;
  for (let x = 0; x <= CARD_W; x += 48) { ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, CARD_H); ctx.stroke(); }
  for (let y = 0; y <= CARD_H; y += 48) { ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(CARD_W, y + 0.5); ctx.stroke(); }
  ctx.restore();
  ctx.beginPath(); ctx.rect(0.5, 0.5, CARD_W - 1, CARD_H - 1); ctx.strokeStyle = 'rgba(47, 107, 255, 0.18)'; ctx.lineWidth = 1; ctx.stroke();

  drawWordmark(ctx, 64, 74, 26);
}

/**
 * The Arcto logo (Charcoal Night: the blue summit tile, then "arcto" in Cream) and the product label, on the baseline at
 * (x, baseline). `size` is the type size in px. Returns the drawn width.
 */
export function drawWordmark(ctx: CardCtx, x: number, baseline: number, size = 26, product: string = BRAND.product) {
  const scale = size / 100;
  const tile = LOCKUP.mark * scale;
  const centre = baseline + (WORDMARK_BOX.y + WORDMARK_BOX.height / 2) * scale;
  drawMark(ctx, 'night', x, centre - tile / 2, tile);
  const letters = x + tile + LOCKUP.gap * scale;
  ctx.save();
  ctx.translate(letters - WORDMARK_BOX.x * scale, baseline);
  ctx.scale(scale, scale);
  ctx.fillStyle = LOGO_COLORS.night.ink;
  ctx.fill(new Path2D(WORDMARK_ARCT));
  ctx.fill(new Path2D(WORDMARK_O));
  fillMarkets(ctx as unknown as Parameters<typeof fillMarkets>[0], 'night');
  ctx.restore();
  // "arcto.markets" (owner, 9 Dec 2026); another product's label ("Docs") after it, never "Markets" again.
  const markWidth = letters - x + WORDMARK_FULL_BOX.width * scale;
  if (!product || product === BRAND.product) return markWidth;
  font(ctx, 500, Math.round((size * 15) / 21)); ctx.letterSpacing = '-0.3px'; ctx.textBaseline = 'alphabetic';
  const labelWidth = text(ctx, product, x + markWidth + 10, baseline, CARD_COLORS.text3);
  ctx.letterSpacing = '0px';
  return markWidth + 10 + labelWidth;
}

/** QR code for a link, drawn as night-blue modules on a light tile, with a caption underneath. */
export function drawQr(ctx: CardCtx, url: string, x: number, y: number, size: number, caption?: string) {
  const qr = QRCode.create(url, { errorCorrectionLevel: 'M' });
  const count = qr.modules.size;
  const pad = 14;
  ctx.beginPath(); ctx.roundRect(x, y, size, size, 18);
  ctx.fillStyle = CARD_COLORS.text; ctx.fill();
  const cell = (size - pad * 2) / count;
  ctx.fillStyle = CARD_COLORS.bg;
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (qr.modules.get(row, col)) ctx.fillRect(x + pad + col * cell, y + pad + row * cell, Math.ceil(cell), Math.ceil(cell));
    }
  }
  if (caption) {
    font(ctx, 600, 15); ctx.textAlign = 'center';
    text(ctx, caption, x + size / 2, y + size + 28, CARD_COLORS.text2, size + 80);
    ctx.textAlign = 'left';
  }
}

export function canvasToBlob(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Could not create the image.')), 'image/png'));
}

export async function copyImage(blob: Blob) {
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
}

/** X compose window with the text prefilled; the link goes last so X renders its preview. */
export function xIntentUrl(postText: string, url: string) {
  return `https://x.com/intent/post?text=${encodeURIComponent(postText)}&url=${encodeURIComponent(url)}`;
}

/**
 * Phones and tablets: the native share sheet, which hands the image itself to the X app.
 * Returns false on desktops (no share sheet with images there), so the caller falls back to copy + paste.
 */
export async function shareImageNatively(blob: Blob, filename: string, postText: string, url: string) {
  if (typeof navigator === 'undefined' || !navigator.share || !window.matchMedia?.('(pointer: coarse)').matches) return false;
  const file = new File([blob], filename, { type: 'image/png' });
  if (!navigator.canShare?.({ files: [file] })) return false;
  try {
    await navigator.share({ files: [file], text: `${postText}\n${url}` });
    return true;
  } catch (error) {
    // The person closed the share sheet: that's a finished share flow, not a reason to open X.
    return error instanceof DOMException && error.name === 'AbortError';
  }
}

export function downloadImage(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url; link.download = filename;
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2_000);
}

/** The signed-in wallet's referral link, if it has a referral profile. */
export async function loadReferralLink(): Promise<string | null> {
  try {
    const response = await fetch('/api/referrals', { cache: 'no-store' });
    if (!response.ok) return null;
    const ref = inviteParam((await response.json())?.profile);
    // The app's root with the code: no redirect hop.
    return ref ? `${appOrigin()}/?ref=${ref}` : null;
  } catch {
    return null;
  }
}

export const shortLink = (url: string) => url.replace(/^https:\/\//, '');
