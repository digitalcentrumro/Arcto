/**
 * The worker's live line to Hyperliquid (build 2/3, owner 7 Dec 2026: "everything must be instant").
 *
 *  - Prices: `allMids` per dex, pushed on every change. The worker's engines read them instead of polling REST every
 *    3 s (no REST weight; price triggers fire within a second). Stale or missing → the worker falls back to REST.
 *  - Fills: the public `trades` stream per coin. Every trade names both sides (`users: [buyer, seller]`), so one
 *    market-wide subscription per coin sees the fills of ANY address we watch (Auto accounts, copy leaders) without
 *    Hyperliquid's per-user subscriptions (capped at 10 users per IP).
 *
 * One connection (Node's built-in WebSocket), a ping every 30 s (Hyperliquid drops a quiet connection after 60 s),
 * reconnect with backoff, and every subscription sent again after a reconnect. Never throws into the worker.
 *
 * A watchdog (owner, 12 Dec 2026: the worker's line was found dead for days, neither open nor closed, so it never
 * reconnected and the engines ran on slow REST reads): an attempt not open within CONNECT_TIMEOUT_MS, or an open line
 * silent for SILENT_MS (a live one always hears the answer to its ping), is dropped and a new one opened; each time is
 * logged and counted (heartbeat `stream.reconnects`).
 */

export type Trade = { coin: string; users: [string, string]; time: number };
export type StreamDeps = {
  url: string;
  /** Called for each trade of a watched coin (both users lower-cased). */
  onTrade?: (trade: Trade) => void;
  log?: (line: string) => void;
  /** Tests: a WebSocket constructor. */
  socket?: new (url: string) => WebSocketLike;
  now?: () => number;
};
export type WebSocketLike = {
  readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: 'open' | 'message' | 'close' | 'error', listener: (event: { data?: unknown }) => void): void;
};

const PING_MS = 30_000;
/** An attempt that is not open by then is dropped and tried again. */
export const CONNECT_TIMEOUT_MS = 20_000;
/** An open line that hears nothing for this long (two pings unanswered and more) is dropped and opened again. */
export const SILENT_MS = 75_000;
const WATCHDOG_MS = 5_000;
/** Most subscriptions on the one connection (Hyperliquid allows 1,000 per IP; the rest stays on REST polling). */
export const MAX_SUBSCRIPTIONS = 900;

const subKey = (sub: Record<string, string>) => JSON.stringify(sub);

export class HlStream {
  private ws: WebSocketLike | null = null;
  private wanted = new Map<string, Record<string, string>>();
  private sent = new Set<string>();
  private retryMs = 1_000;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** When the current attempt started, and when the line last heard anything. */
  private attemptAt = 0;
  private heardAt = 0;
  /** Lines dropped and opened again (closed by Hyperliquid, timed out or gone silent). */
  reconnects = 0;
  private readonly now: () => number;
  /** Mid price by coin ("BTC", "xyz:GOLD") and when its dex was last updated. */
  readonly mids = new Map<string, number>();
  private readonly dexAt = new Map<string, number>();
  messages = 0;
  connectedAt = 0;

  constructor(private readonly deps: StreamDeps) { this.now = deps.now ?? Date.now; }

  start() {
    this.stopped = false;
    this.connect();
    if (!this.watchdog) {
      this.watchdog = setInterval(() => this.check(), WATCHDOG_MS);
      (this.watchdog as { unref?: () => void }).unref?.();
    }
  }
  stop() {
    this.stopped = true;
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.watchdog) { clearInterval(this.watchdog); this.watchdog = null; }
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    try { this.ws?.close(); } catch { /* closed */ }
    this.ws = null;
  }

  /** The watchdog: a stuck attempt, a silent line or a lost retry never leaves the worker without its live line. */
  check() {
    if (this.stopped) return;
    const now = this.now();
    const ws = this.ws;
    if (!ws) { if (!this.retryTimer) this.retry(); return; }
    if (ws.readyState !== 1 && now - this.attemptAt > CONNECT_TIMEOUT_MS) this.drop(`not open after ${Math.round((now - this.attemptAt) / 1000)} s`);
    else if (ws.readyState === 1 && now - this.heardAt > SILENT_MS) this.drop(`silent for ${Math.round((now - this.heardAt) / 1000)} s`);
  }

  /** Forgets this line (its late events are ignored) and opens a new one. */
  private drop(why: string) {
    const ws = this.ws;
    this.ws = null;
    this.deps.log?.(`[hl-stream] dropped: ${why}; opening a new line`);
    try { ws?.close(); } catch { /* already gone */ }
    this.retry();
  }

  /** Dexes whose prices to stream ('' = main). */
  setDexes(dexes: Iterable<string>) {
    for (const dex of dexes) this.want(dex ? { type: 'allMids', dex } : { type: 'allMids' });
  }
  /** Coins whose trades to stream (fill detection). Only ever adds (a coin once watched stays watched). */
  setTradeCoins(coins: Iterable<string>) {
    for (const coin of coins) this.want({ type: 'trades', coin });
  }
  /**
   * This dex's prices are current: the connection is open and the dex's snapshot arrived on it. Hyperliquid sends allMids
   * only when a price moves (a quiet market sends nothing), so age alone can't tell stale from calm.
   */
  freshDex(dex: string): boolean { return this.open && (this.dexAt.get(dex) ?? 0) >= this.connectedAt && this.connectedAt > 0; }
  get subscriptions() { return this.wanted.size; }
  get open() { return this.ws?.readyState === 1; }

  private want(sub: Record<string, string>) {
    const key = subKey(sub);
    if (this.wanted.has(key) || this.wanted.size >= MAX_SUBSCRIPTIONS) return;
    this.wanted.set(key, sub);
    this.flush();
  }

  private flush() {
    if (!this.ws || this.ws.readyState !== 1) return;
    for (const [key, sub] of this.wanted) {
      if (this.sent.has(key)) continue;
      this.sent.add(key);
      try { this.ws.send(JSON.stringify({ method: 'subscribe', subscription: sub })); } catch { this.sent.delete(key); }
    }
  }

  private connect() {
    if (this.stopped) return;
    const Socket = this.deps.socket ?? (globalThis as unknown as { WebSocket?: new (url: string) => WebSocketLike }).WebSocket;
    if (!Socket) { this.deps.log?.('[hl-stream] no WebSocket in this runtime: prices stay on REST'); return; }
    let ws: WebSocketLike;
    try { ws = new Socket(this.deps.url); } catch { this.retry(); return; }
    this.ws = ws;
    this.sent.clear();
    this.connectedAt = 0;
    this.attemptAt = this.now();
    ws.addEventListener('open', () => {
      if (this.ws !== ws) return;
      this.retryMs = 1_000;
      this.connectedAt = this.now();
      this.heardAt = this.connectedAt;
      this.deps.log?.(`[hl-stream] open (${this.wanted.size} subscriptions)`);
      this.flush();
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => { try { ws.send(JSON.stringify({ method: 'ping' })); } catch { /* reconnects on close */ } }, PING_MS);
      (this.pingTimer as { unref?: () => void }).unref?.();
    });
    ws.addEventListener('message', (event) => { if (this.ws === ws) { this.heardAt = this.now(); this.onMessage(event.data); } });
    ws.addEventListener('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.deps.log?.(`[hl-stream] closed; retrying in ${Math.round(this.retryMs / 1000)} s`);
      this.retry();
    });
    ws.addEventListener('error', () => { try { ws.close(); } catch { /* closing */ } });
  }

  private retry() {
    if (this.stopped || this.retryTimer) return;
    if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; }
    this.reconnects += 1;
    const wait = this.retryMs;
    this.retryMs = Math.min(30_000, this.retryMs * 2);
    this.retryTimer = setTimeout(() => { this.retryTimer = null; this.connect(); }, wait);
    (this.retryTimer as { unref?: () => void }).unref?.();
  }

  /** Exported for tests through `handle`. */
  handle(raw: unknown) { this.onMessage(raw); }

  private onMessage(raw: unknown) {
    let message: { channel?: string; data?: unknown };
    try { message = JSON.parse(typeof raw === 'string' ? raw : String(raw)); } catch { return; }
    this.messages += 1;
    if (message.channel === 'allMids') {
      const mids = (message.data as { mids?: Record<string, string> } | undefined)?.mids;
      if (!mids || typeof mids !== 'object') return;
      const now = this.now();
      for (const [coin, value] of Object.entries(mids)) {
        if (coin.startsWith('@') || coin.includes('/')) continue;
        const px = Number(value);
        if (!(px > 0)) continue;
        this.mids.set(coin, px);
        const colon = coin.indexOf(':');
        this.dexAt.set(colon > 0 ? coin.slice(0, colon) : '', now);
      }
      return;
    }
    if (message.channel === 'trades' && Array.isArray(message.data)) {
      for (const trade of message.data as Array<{ coin?: unknown; users?: unknown; time?: unknown; px?: unknown }>) {
        if (typeof trade?.coin !== 'string' || !Array.isArray(trade.users) || trade.users.length !== 2) continue;
        // The last trade is the newest price there is (allMids can lag it on a quiet book).
        const px = Number(trade.px);
        if (px > 0 && this.mids.has(trade.coin)) this.mids.set(trade.coin, px);
        const users = [String(trade.users[0]).toLowerCase(), String(trade.users[1]).toLowerCase()] as [string, string];
        try { this.deps.onTrade?.({ coin: trade.coin, users, time: Number(trade.time) || this.now() }); } catch { /* a consumer's error never stops the stream */ }
      }
    }
  }
}
