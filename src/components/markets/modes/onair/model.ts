import { BRAND } from '../../../../lib/brand';
import { fmtPct, fmtSignedUsd } from '../../../../lib/markets/hub-ui';
import { modeById, type ModeId } from '../../../../lib/markets/registry';
import { marketName, paceText } from '../clips/model';

/**
 * On air (Markets plan §4 "On air", §6.7 F6; P2): the pure part, shared by the server (server/markets-onair.ts), the
 * overlay page (/og/onair/<token>, an OBS browser source), its poller and the settings page's preview. No React, no
 * Node: plain data and one HTML string renderer (every text escaped), so OBS, the preview and the server draw the
 * same overlay.
 *
 * The overlay shows the streamer's open calls made in this app (positions the app's mode table attributes to a mode;
 * "other" positions never appear): market, side, pace, live result %, and $ only when the streamer shows amounts (off by
 * default; the server strips the dollars before anything public sees them). A delay (0/30/60/120 s) shows what was true
 * that long ago, entries and exits alike, so viewers can't front-run. The QR and short link open the Calls ticket on
 * the featured call's market and side with the streamer's invite; viewers pick their own size.
 */

export type OnairTheme = 'night' | 'day';
export type OnairCorner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
export type OnairLayout = 'compact' | 'full';
export type CallSide = 'up' | 'down';

export const DELAYS = [0, 30, 60, 120] as const;
export type OnairDelay = (typeof DELAYS)[number];
export const THEMES: readonly OnairTheme[] = ['night', 'day'];
export const CORNERS: readonly OnairCorner[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
export const LAYOUTS: readonly OnairLayout[] = ['compact', 'full'];

/** What the streamer chooses. Amounts hidden and a 30 s delay unless they change it. */
export type OnairStyle = { delaySeconds: OnairDelay; showUsd: boolean; theme: OnairTheme; corner: OnairCorner; layout: OnairLayout };
export const DEFAULT_STYLE: OnairStyle = { delaySeconds: 30, showUsd: false, theme: 'night', corner: 'bottom-left', layout: 'full' };

export const isDelay = (value: unknown): value is OnairDelay => typeof value === 'number' && (DELAYS as readonly number[]).includes(value);
export const isTheme = (value: unknown): value is OnairTheme => value === 'night' || value === 'day';
export const isCorner = (value: unknown): value is OnairCorner => typeof value === 'string' && (CORNERS as readonly string[]).includes(value);
export const isLayout = (value: unknown): value is OnairLayout => value === 'compact' || value === 'full';

/** The secret overlay token (24 random bytes, base64url) and the public join id (6 random bytes, base64url). */
export const TOKEN_RE = /^[A-Za-z0-9_-]{32}$/;
export const JOIN_RE = /^[A-Za-z0-9_-]{8}$/;
export const isToken = (value: unknown): value is string => typeof value === 'string' && TOKEN_RE.test(value);
export const isJoinId = (value: unknown): value is string => typeof value === 'string' && JOIN_RE.test(value);

/** Calls shown: the full layout lists up to this many (newest first); compact shows the featured one only. */
export const MAX_CALLS_SHOWN = 5;

/* ---------- Snapshots (server side, kept for the delay) ---------- */

/** One open call as the server saw it at a snapshot (dollars always here; stripped for the public). */
export type SnapCall = {
  coin: string;
  side: CallSide;
  /** Leverage ("pace"), null when Hyperliquid didn't give one. */
  leverage: number | null;
  /** Unrealised result in USD (price move on the position). */
  pnlUsd: number;
  /** pnlUsd over the margin put in (entry value / leverage), in %. Null when the margin isn't known. */
  pct: number | null;
  mode: ModeId | null;
  /** When the app's row says it opened (ms); the newest is the featured call. */
  openedAt: number;
};
export type Snapshot = { at: number; calls: SnapCall[] };

/** A row of the app's share table (only modes, never "other"). `size` / `entryPx`: the share's own, when the server read
 *  the fills (signed coins; phase 1, several products may share one coin's trade). */
export type AppRow = { coin: string; mode: ModeId; openedAt: number; size?: number; entryPx?: number };
/** A position from clearinghouseState. */
export type HeldPosition = { coin: string; size: number; entryPx: number; leverage: number | null; unrealizedPnl: number | null };

const finite = (value: unknown): number | null => {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : Number.NaN;
  return Number.isFinite(n) ? n : null;
};

/** Pure: clearinghouseState answers → open positions (anything unreadable is left out). */
export function positionsFromStates(states: readonly unknown[]): HeldPosition[] {
  const out: HeldPosition[] = [];
  for (const state of states) {
    const list = state && typeof state === 'object' ? (state as { assetPositions?: unknown }).assetPositions : null;
    if (!Array.isArray(list)) continue;
    for (const entry of list as Array<{ position?: Record<string, unknown> }>) {
      const position = entry?.position;
      const coin = typeof position?.coin === 'string' ? position.coin : '';
      const size = finite(position?.szi);
      const entryPx = finite(position?.entryPx);
      if (!coin || size == null || size === 0 || entryPx == null || entryPx <= 0) continue;
      const lev = finite((position?.leverage as { value?: unknown } | undefined)?.value);
      out.push({ coin, size, entryPx, leverage: lev != null && lev > 0 && lev <= 200 ? lev : null, unrealizedPnl: finite(position?.unrealizedPnl) });
    }
  }
  return out;
}

/**
 * Pure: the open calls to show. Only coins the app's table gives to a mode AND that Hyperliquid still holds (a row
 * whose position is gone shows nothing). Live result from the mid price when there is one, else Hyperliquid's own
 * unrealised figure from the read. Newest first.
 */
export function buildCalls(rows: readonly AppRow[], positions: readonly HeldPosition[], mids: ReadonlyMap<string, number> | null): SnapCall[] {
  const held = new Map(positions.map((position) => [position.coin, position]));
  const out: SnapCall[] = [];
  const byCoin = new Map<string, AppRow[]>();
  for (const row of rows) byCoin.set(row.coin, [...(byCoin.get(row.coin) ?? []), row]);
  for (const [coin, coinRows] of byCoin) {
    const position = held.get(coin);
    if (!position) continue;
    const mid = mids?.get(coin);
    // Shares (phase 1): each product's call is its own share (size, entry) when the rows carry it. Rows without sizes on a
    // coin several products share: one call for the whole trade (no product named), never the trade once per product.
    const sized = coinRows.filter((row) => typeof row.size === 'number' && Number.isFinite(row.size) && row.size !== 0 && Math.sign(row.size) === Math.sign(position.size));
    const calls: Array<{ row: AppRow; size: number; entryPx: number; mode: ModeId | null }> = sized.length
      ? sized.map((row) => ({ row, size: row.size!, entryPx: row.entryPx && row.entryPx > 0 ? row.entryPx : position.entryPx, mode: row.mode }))
      : [{ row: coinRows.reduce((last, row) => (row.openedAt > last.openedAt ? row : last)), size: position.size, entryPx: position.entryPx, mode: new Set(coinRows.map((row) => row.mode)).size === 1 ? coinRows[0].mode : null }];
    for (const call of calls) {
      const part = Math.min(1, Math.abs(call.size) / Math.abs(position.size));
      const pnl = mid != null && mid > 0 ? call.size * (mid - call.entryPx) : position.unrealizedPnl == null ? null : position.unrealizedPnl * part;
      if (pnl == null || !Number.isFinite(pnl)) continue;
      const margin = position.leverage ? (Math.abs(call.size) * call.entryPx) / position.leverage : null;
      out.push({
        coin,
        side: position.size > 0 ? 'up' : 'down',
        leverage: position.leverage,
        pnlUsd: pnl,
        pct: margin && margin > 0 ? (pnl / margin) * 100 : null,
        mode: call.mode && modeById(call.mode) ? call.mode : null,
        openedAt: call.row.openedAt,
      });
    }
  }
  return out.sort((a, b) => b.openedAt - a.openedAt);
}

/** Pure: the snapshot the overlay shows with this delay (the newest at least `delaySeconds` old), or null (not yet). */
export function delayedSnapshot(history: readonly Snapshot[], now: number, delaySeconds: number): Snapshot | null {
  const cutoff = now - delaySeconds * 1000;
  let best: Snapshot | null = null;
  for (const snap of history) if (snap.at <= cutoff && (!best || snap.at > best.at)) best = snap;
  return best;
}

/** Pure: snapshots newer than `keepMs` (plus the newest older one, so a long delay always has something), sorted. */
export function trimHistory(history: readonly Snapshot[], now: number, keepMs: number): Snapshot[] {
  const sorted = [...history].filter((snap) => snap && Number.isFinite(snap.at)).sort((a, b) => a.at - b.at);
  const firstKept = sorted.findIndex((snap) => snap.at >= now - keepMs);
  if (firstKept === -1) return sorted.slice(-1);
  return sorted.slice(Math.max(0, firstKept - 1));
}

/* ---------- The public view (what the overlay draws) ---------- */

export type OverlayCall = {
  coin: string;
  market: string;
  side: CallSide;
  pace: string | null;
  pct: number | null;
  /** Null when the streamer hides amounts (never sent then). */
  pnlUsd: number | null;
  mode: string | null;
  featured: boolean;
};

export type OverlayJoin = { url: string; short: string; label: string; qr: { size: number; path: string } };

export type OverlayView = {
  on: boolean;
  network: 'mainnet' | 'testnet';
  /** The streamer's public name, only when their public profile is on. */
  name: string | null;
  style: OnairStyle;
  /** The time of the data shown (ms), null while waiting for the first delayed snapshot. */
  asOf: number | null;
  /** On, but no snapshot is old enough for the delay yet. */
  waiting: boolean;
  /** The data shown is much older than it should be (Hyperliquid busy): drawn dimmed. */
  stale: boolean;
  calls: OverlayCall[];
  join: OverlayJoin | null;
};

/** Data older than delay + this is "stale". */
export const STALE_AFTER_MS = 45_000;

/** Pure: a snapshot → the public calls (dollars removed when hidden; the newest is featured). */
export function publicCalls(snapshot: Snapshot | null, showUsd: boolean): OverlayCall[] {
  if (!snapshot) return [];
  return snapshot.calls.slice(0, MAX_CALLS_SHOWN).map((call, index) => ({
    coin: call.coin,
    market: marketName(call.coin).slice(0, 16),
    side: call.side,
    pace: call.leverage ? paceText(call.leverage) : null,
    pct: call.pct != null && Number.isFinite(call.pct) ? call.pct : null,
    pnlUsd: showUsd && Number.isFinite(call.pnlUsd) ? call.pnlUsd : null,
    mode: call.mode ? modeById(call.mode)?.name ?? null : null,
    featured: index === 0,
  }));
}

/** The Trade ticket a viewer lands on (phase 5: /trade, was /calls): that market and side, with the streamer's invite
 *  (or just the invite). */
export function joinPath(call: Pick<SnapCall, 'coin' | 'side'> | null, invite: string | null, callsPath = '/trade'): string {
  const params = new URLSearchParams();
  if (call && /^[A-Za-z0-9:]{1,40}$/.test(call.coin)) { params.set('market', call.coin); params.set('call', call.side); }
  if (invite && /^[A-Za-z0-9_-]{2,40}$/.test(invite)) params.set('ref', invite);
  const query = params.toString();
  return query ? `${callsPath}?${query}` : callsPath;
}

/* ---------- Rendering (HTML string; every text escaped) ---------- */

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (char) => ESCAPES[char]);

const delayText = (seconds: number) => (seconds >= 60 ? `${seconds / 60} min delay` : `${seconds} s delay`);
const toneClass = (value: number | null) => (value == null ? '' : Number(value.toFixed(2)) > 0 ? ' is-up' : Number(value.toFixed(2)) < 0 ? ' is-down' : '');
/** QR path: only "M", "h", "v", "z", digits and spaces (it is put into an attribute). */
const safePath = (path: string) => (/^[MhvVHz0-9 .-]*$/.test(path) ? path : '');

function callHtml(call: OverlayCall): string {
  const arrow = call.side === 'up' ? 'M5 11 8 5l3 6' : 'M5 5l3 6 3-6';
  return `<li class="oa-call is-${call.side}${call.featured ? ' is-featured' : ''}">`
    + `<span class="oa-mkt">${escapeHtml(call.market)}</span>`
    + `<span class="oa-side"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="${arrow}"/></svg>${call.side === 'up' ? 'Up' : 'Down'}</span>`
    + `<span class="oa-pace">${call.pace ? escapeHtml(call.pace) : ''}</span>`
    + `<span class="oa-pct${toneClass(call.pct)}">${call.pct == null ? '–' : escapeHtml(fmtPct(call.pct))}</span>`
    + (call.pnlUsd != null ? `<span class="oa-usd${toneClass(call.pnlUsd)}">${escapeHtml(fmtSignedUsd(call.pnlUsd))}</span>` : '')
    + '</li>';
}

/** The overlay's inner HTML (the page and the preview wrap it). Empty string when off. */
export function overlayHtml(view: OverlayView): string {
  if (!view.on) return '';
  const { style } = view;
  const calls = style.layout === 'compact' ? view.calls.filter((call) => call.featured) : view.calls;
  const head = '<header class="oa-head"><span class="oa-dot" aria-hidden="true"></span><b>Live</b>'
    + (view.name ? `<span class="oa-name">${escapeHtml(view.name)}</span>` : '')
    + (view.network === 'testnet' ? '<span class="oa-tag">Testnet</span>' : '')
    + (style.delaySeconds > 0 ? `<span class="oa-tag">${escapeHtml(delayText(style.delaySeconds))}</span>` : '')
    + '</header>';
  const body = view.waiting
    ? `<p class="oa-empty">Trades show after the ${escapeHtml(delayText(style.delaySeconds).replace(' delay', ''))} delay</p>`
    : calls.length
      ? `<ol class="oa-calls${style.showUsd ? ' has-usd' : ''}">${calls.map(callHtml).join('')}</ol>`
      : '<p class="oa-empty">No open trades</p>';
  const join = view.join
    ? `<footer class="oa-join"><svg class="oa-qr" viewBox="-2 -2 ${view.join.qr.size + 4} ${view.join.qr.size + 4}" role="img" aria-label="QR code: ${escapeHtml(view.join.short)}" shape-rendering="crispEdges">`
      + `<rect x="-2" y="-2" width="${view.join.qr.size + 4}" height="${view.join.qr.size + 4}" fill="#fff"/><path fill="#08121f" d="${safePath(view.join.qr.path)}"/></svg>`
      + `<span class="oa-join-text"><b>${escapeHtml(view.join.label)}</b><span class="oa-link">${escapeHtml(view.join.short)}</span><i>${escapeHtml(BRAND.name)} · your own size</i></span></footer>`
    : '';
  return `<section class="oa" data-theme="${style.theme}" data-layout="${style.layout}" data-corner="${style.corner}"${view.stale ? ' data-stale="true"' : ''} aria-label="Live">${head}${body}${join}</section>`;
}

/** "Join this call" when a call is featured, else a plain invite. */
export const joinLabel = (hasCall: boolean) => (hasCall ? 'Join this trade' : `Trade on ${BRAND.name}`);
/** The short link as shown (no scheme). */
export const shortLinkText = (url: string) => url.replace(/^https?:\/\//, '');
