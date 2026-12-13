/**
 * Perps app: every sentence the screen says, in plain English (no "long", "short", "liquidation" without
 * meaning). Pure functions only.
 */

import { BRAND } from '../brand';
import { displayMinus } from '../minus';
import { formatDate, formatNumber } from '../intl-cache';

const usd2 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usd0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

/** $12.50; $12,340 from $10,000 (cents stop mattering); −$3.00 with a real minus sign. */
export function money(value: number) {
  const safe = Number.isFinite(value) ? value : 0;
  return displayMinus(Math.abs(safe) >= 10_000 ? usd0.format(safe) : usd2.format(safe));
}

/** +$12.50 / −$3.00 (a real minus sign); tiny amounts read as $0.00. */
export function signedMoney(value: number) {
  if (!Number.isFinite(value) || Math.abs(value) < 0.005) return usd2.format(0);
  return `${value > 0 ? '+' : '−'}${money(Math.abs(value))}`;
}

/** A fraction as a percent: 0.193 → "19%", 0.045 → "4.5%", 0.004 → "0.4%". */
export function percent(fraction: number) {
  const value = Math.abs(fraction * 100);
  if (!Number.isFinite(value)) return '0%';
  return `${value >= 10 ? Math.round(value) : value >= 1 ? Number(value.toFixed(1)) : Number(value.toFixed(2))}%`;
}

/** A percent number with its sign: 24.81 → "+24.8%", −3 → "−3.0%". */
export function signedPercent(value: number) {
  if (!Number.isFinite(value) || Math.abs(value) < 0.05) return '0%';
  const digits = Math.abs(value) >= 100 ? 0 : 1;
  return `${value > 0 ? '+' : '−'}${Math.abs(value).toFixed(digits)}%`;
}

/** Prices the way people read them: 97,420 · 3,612.5 · 0.04213. */
export function price(value: number) {
  if (!Number.isFinite(value) || value <= 0) return '—';
  return value >= 1000 ? formatNumber(value, 'en-US', { maximumFractionDigits: 1 }) : formatNumber(value, 'en-US', { maximumSignificantDigits: 5 });
}

/** The price going your way / against you. */
export const yourWay = (isLong: boolean) => (isLong ? 'rises' : 'falls');
export const againstYou = (isLong: boolean) => (isLong ? 'falls' : 'rises');

/** "BTC goes up" */
export function callLine(coin: string, isLong: boolean) {
  return `${coin} goes ${isLong ? 'up' : 'down'}`;
}

/** What-if strip rows: "BTC rises 5%" → "+$12.50". */
export function whatIfLabel(coin: string, isLong: boolean, move: number, good: boolean) {
  return `${coin} ${good ? yourWay(isLong) : againstYou(isLong)} ${percent(move)}`;
}

/** "if BTC falls 19%" (the end point of a fresh call). */
export function worstWhen(coin: string, isLong: boolean, move: number) {
  return `if ${coin} ${againstYou(isLong)} ${percent(move)}`;
}

/** "Moves like $250 of BTC" */
export function movesLike(notional: number, coin: string) {
  return `moves like ${money(notional)} of ${coin}`;
}

/** Pace line under a pace choice: "BTC can fall 19%". */
export function paceRoom(coin: string, isLong: boolean, move: number) {
  return `${coin} can ${isLong ? 'fall' : 'rise'} ${percent(move)}`;
}

/** Open trade: how much room it has left, in words. */
export function roomLine(coin: string, isLong: boolean, room: number | null) {
  if (room == null) return '';
  if (room < 0.01) return 'At the edge · it can end any moment';
  return `${coin} can ${isLong ? 'fall' : 'rise'} ${percent(room)} more before it ends`;
}

/** Tone of a profit number for colouring. */
export function tone(value: number): 'up' | 'down' | 'flat' {
  if (!Number.isFinite(value) || Math.abs(value) < 0.005) return 'flat';
  return value > 0 ? 'up' : 'down';
}

/** Target profit / stop loss summary: "Target profit +$25 · Stop loss −$10" / "No target or stop". */
export function finishLine(goalUsd: number | null, floorUsd: number | null) {
  const parts = [goalUsd != null && goalUsd > 0 ? `Target profit ${signedMoney(goalUsd)}` : '', floorUsd != null && floorUsd !== 0 ? `Stop loss ${signedMoney(-Math.abs(floorUsd))}` : ''].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'No target or stop';
}

/** Cash out sheet: "You get back about $62.40". */
export function cashOutLine(stake: number, pnl: number) {
  return `You get back about ${money(Math.max(0, stake + pnl))}`;
}

/** Toast after opening: "You’re in · BTC Up · $50". */
export function openedToast(coin: string, isLong: boolean, stake: number) {
  return `You’re in · ${coin} ${isLong ? 'Up' : 'Down'} · ${money(stake)}`;
}

/** Toast after closing: "Cashed out · +$12.40". */
export function closedToast(pnl: number) {
  return `Cashed out · ${signedMoney(pnl)}`;
}

/** Share card headline: "I went Up on BTC". */
export function brag(coin: string, isLong: boolean) {
  return `I went ${isLong ? 'Up' : 'Down'} on ${coin}`;
}

/** The post that goes with a share card (short, under X's free limit). */
export function sharePost(input: { coin: string; isLong: boolean; pnl: number; pct: number | null; open: boolean }) {
  const result = input.pct != null ? `${signedMoney(input.pnl)} (${signedPercent(input.pct)})` : signedMoney(input.pnl);
  const lead = `${brag(input.coin, input.isLong)} with @${BRAND.social.x}: ${result}${input.open ? ' and counting' : ''}`;
  return `${lead}\n\nMake your own trade 👇`;
}

/** "2 min ago", "3 h ago", "Yesterday", "4 Dec". */
export function ago(time: number, now = Date.now()) {
  const minutes = Math.max(0, Math.round((now - time) / 60_000));
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  if (hours < 48) return 'Yesterday';
  return formatDate(time, 'en-GB', { day: 'numeric', month: 'short' });
}

/**
 * Why a finish line can't be used, in plain words (or null). Same checks as lib/tpsl-check.ts, without the jargon:
 * a goal must be on the winning side of the price, a floor on the losing side and before the trade's end point.
 */
export function finishProblem(kind: 'goal' | 'floor', px: number, isLong: boolean, mark: number, endPx: number | null) {
  if (!(px > 0)) return 'Enter an amount';
  if (kind === 'goal' && (isLong ? px <= mark : px >= mark)) return `Target profit already passed · pick more than now`;
  if (kind === 'floor' && (isLong ? px >= mark : px <= mark)) return `Stop loss already passed · cash out instead`;
  if (kind === 'floor' && endPx && (isLong ? px <= endPx : px >= endPx)) return `Stop loss must come before the trade ends (${price(endPx)})`;
  return null;
}
