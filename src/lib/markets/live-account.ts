import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import type { Account } from '../hyperliquid';
import type { Share } from './engine/shares';
import type { ModePosition } from './engine/types';
import {
  heldSizes, initialLiveState, liveShares, mergeModePositions, normalizeFunding, reduceLive, sameValue, selectAccount, selectOpenOrders,
  type ClearinghouseState, type LiveAction, type LiveFill, type LiveFunding, type LiveOpenOrder, type LiveState, type LiveStatus, type SpotBalance,
} from './live-account-state';

/**
 * FOUNDATION RULE (owner, 5 Dec 2026): every product reads the account (positions, balances, open orders, fills,
 * funding) through THIS module (`useLiveAccount`, or `getLive` / `subscribeLive` outside React). No per-page polling of
 * account data. Orders still go through the F3 engine (src/lib/markets/engine) and the server table rules
 * (/api/markets/positions); this feed is for what pages SHOW.
 *
 * One store per (address, network) per tab, reference-counted, on the page's ONE shared Hyperliquid websocket
 * (lib/perps-chart-shared.ts `subscriptions()`, which follows the build's network: testnet builds never read mainnet).
 * Per address it opens one set of subscriptions: allDexsClearinghouseState, spotState, openOrders (main dex + each HIP-3
 * dex the app shows that exists on this network), userFills, userFundings, userNonFundingLedgerUpdates. Hyperliquid pushes
 * positions, spot and orders about every 5 s and fills/ledger events at once; a new fill or ledger event also triggers one
 * quick REST read of positions + balances, so a trade shows within about a second.
 *
 * Fallback: when the positions feed can't open, or goes silent for more than 30 s, the store reads Hyperliquid's REST
 * API until the socket delivers again: positions + balances every 5 s, open orders + fills every 15 s (orders and fills
 * weigh 20 each against Hyperliquid's 1,200 per minute per IP). Quick reads after fills are at most one per 2 s. A
 * reconnect, or the tab becoming visible, triggers one REST resync (skipped when one finished under 2 s ago). The
 * last subscriber leaving (after a short grace, so a re-mount doesn't reconnect) unsubscribes everything.
 * Pure reducers and selectors: ./live-account-state.ts.
 */

export type { LiveFill, LiveFunding, LiveOpenOrder, LiveStatus, SpotBalance } from './live-account-state';

export type LiveAccount = {
  /** The address this snapshot is for (lower case), or null. */
  address: string | null;
  status: LiveStatus;
  /** Free money, account value, positions on every dex the app shows (same as lib/hyperliquid.ts loadAccount). */
  account: Account | null;
  /** Spot balances (spotClearinghouseState). */
  spotBalances: SpotBalance[] | null;
  /** Every open order on the main dex and the HIP-3 dexes shown, with cloids. */
  openOrders: LiveOpenOrder[] | null;
  /** Recent fills, newest first (at most MAX_FILLS). */
  fills: LiveFill[];
  /** Recent funding payments, newest first. */
  funding: LiveFunding[];
  /** Hyperliquid account mode (userAbstraction), undefined until read. */
  mode: string | null | undefined;
  /** The main dex's perps account value (the Balances row), null until known. */
  perpsMainValue: number | null;
  /** The perp dexes the feed has positions for ('' = main), null until known. */
  perpsDexes: string[] | null;
  /** Signed size held per perp coin (fills newer than the positions feed included), null until known. */
  held: Map<string, number> | null;
  /** Hyperliquid time of the newest deposit / withdrawal / transfer / vault move seen; 0 = none. */
  ledgerAt: number;
  /** Local time of the last change. */
  updatedAt: number;
};

export const EMPTY_LIVE: LiveAccount = Object.freeze({
  address: null, status: 'connecting', account: null, spotBalances: null, openOrders: null, fills: [], funding: [], mode: undefined,
  perpsMainValue: null, perpsDexes: null, held: null, ledgerAt: 0, updatedAt: 0,
}) as LiveAccount;

/* ---------- What the store needs (the real ones below; tests pass fakes) ---------- */

export type LiveSub = { unsubscribe(): Promise<void> };
type SubOptions = { onError?: (error: unknown) => void };
type User = { user: `0x${string}` };
/** The subset of @nktkas/hyperliquid's SubscriptionClient the store uses. */
export type LiveClient = {
  allDexsClearinghouseState(params: User, listener: (event: { clearinghouseStates: Array<[string, ClearinghouseState]> }) => void, options?: SubOptions): Promise<LiveSub>;
  spotState(params: User, listener: (event: { spotState: { balances: SpotBalance[] } }) => void, options?: SubOptions): Promise<LiveSub>;
  openOrders(params: User & { dex?: string }, listener: (event: { dex?: string; orders: LiveOpenOrder[] }) => void, options?: SubOptions): Promise<LiveSub>;
  userFills(params: User, listener: (event: { fills: LiveFill[]; isSnapshot?: true }) => void, options?: SubOptions): Promise<LiveSub>;
  userFundings(params: User, listener: (event: { fundings: unknown[]; isSnapshot?: true }) => void, options?: SubOptions): Promise<LiveSub>;
  userNonFundingLedgerUpdates(params: User, listener: (event: { nonFundingLedgerUpdates: Array<{ time: number }>; isSnapshot?: true }) => void, options?: SubOptions): Promise<LiveSub>;
};

/** Hyperliquid REST reads used for the first paint fallback, resyncs and the polling fallback. */
export type LiveRest = {
  /** clearinghouseState of the main dex ('' — must not fail) and the given HIP-3 dexes (a failing dex is left out). */
  perps(user: `0x${string}`, dexes: readonly string[]): Promise<Array<[string, ClearinghouseState]>>;
  spot(user: `0x${string}`): Promise<SpotBalance[]>;
  /** frontendOpenOrders per dex ('' = main); a failing dex is left out. */
  orders(user: `0x${string}`, dexes: readonly string[]): Promise<Array<[string, LiveOpenOrder[]]>>;
  /** Recent fills (null = the latest page) or the fills since a time. */
  fills(user: `0x${string}`, since: number | null): Promise<LiveFill[]>;
  funding(user: `0x${string}`, since: number): Promise<unknown[]>;
  mode(user: `0x${string}`): Promise<string | null>;
};

export type LiveTiming = {
  /** No positions from the socket this long after starting → fallback. */
  connectTimeoutMs: number;
  /** Socket silent this long → fallback. */
  silentMs: number;
  /** REST polling while in fallback. */
  pollMs: number;
  /** Last subscriber gone: wait this long before closing (a re-mount keeps the feed). */
  graceMs: number;
  /** After a fill or ledger event: one REST read of positions + balances this soon (positions trail fills). */
  quickResyncMs: number;
  /** Quick reads are at most one per this long (a burst of fills is one read, not one per fill). */
  quickGapMs: number;
  /** Fallback polling: every Nth poll also reads open orders and fills (the others: positions + balances). */
  fullEvery: number;
  /** Listener notifications are batched this long (the socket sends positions, spot and orders together). */
  notifyMs: number;
  /** Watchdog tick (silence check, channel retries, non-unified account mode re-read). */
  tickMs: number;
  /** A failed channel is opened again after this long (at most MAX_CHANNEL_TRIES times). */
  retryMs: number;
  /** A non-unified account's mode is re-read this often (set-up in another tab makes it unified). */
  modeRecheckMs: number;
};
export const DEFAULT_TIMING: LiveTiming = {
  connectTimeoutMs: 8_000, silentMs: 30_000, pollMs: 5_000, graceMs: 3_000, quickResyncMs: 250, quickGapMs: 2_000, fullEvery: 3, notifyMs: 40, tickMs: 5_000, retryMs: 30_000, modeRecheckMs: 30_000,
};
const MAX_CHANNEL_TRIES = 5;
/** resyncAll skips a feed whose full REST read finished this recently. */
const RESYNC_ALL_SKIP_MS = 1_000;
/** A reconnect or the tab becoming visible skips the resync when a full read finished this recently. */
const RESYNC_EVENT_SKIP_MS = 2_000;
/** Channels every account has on every network (the main dex's orders channel is "orders:"). */
const CORE_CHANNELS = ['perps', 'spot', 'orders:', 'fills', 'funding', 'ledger'] as const;

export type LiveDeps = {
  /** The build's network name: part of the store key (a testnet tab never shares a mainnet feed). */
  network: string;
  /** HIP-3 dexes the app shows (their positions join the main dex's; their open orders are read). */
  dexes: readonly string[];
  client: () => LiveClient;
  rest: LiveRest;
  /** Account mode changes made in this tab (lib/hyperliquid.ts onAccountMode). */
  onMode?: (listener: (user: string, mode: string | null) => void) => () => void;
  /** The shared socket ('open' / 'close' events): a reconnect triggers one REST resync. */
  socket?: () => EventTarget | null;
  /** Tab visibility: becoming visible triggers one REST resync. */
  visibility?: { visible(): boolean; subscribe(listener: () => void): () => void };
  now?: () => number;
  timing?: Partial<LiveTiming>;
};

export type LiveStore = {
  /** Current snapshot (EMPTY_LIVE for no address / no feed). Same object until something changes. */
  get(address: string | null | undefined): LiveAccount;
  /** Adds a listener and holds the feed open until the returned function is called. */
  subscribe(address: string | null | undefined, listener: () => void): () => void;
  /** One REST read of everything now (after an action, or when a page wants to be sure). */
  resync(address: string | null | undefined): Promise<void>;
  resyncAll(): Promise<void>;
  /** Open subscriptions per address (diagnostics and tests). */
  channels(address: string | null | undefined): string[];
  /** Closes every feed (tests). */
  reset(): void;
};

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const noop = () => undefined;

type Entry = {
  key: string;
  address: `0x${string}`;
  state: LiveState;
  snapshot: LiveAccount | null;
  listeners: Set<() => void>;
  refs: number;
  closed: boolean;
  startedAt: number;
  /** Local time of the last socket event on any channel. */
  lastWsAt: number;
  modeAt: number;
  subs: Map<string, LiveSub>;
  opening: Set<string>;
  tries: Map<string, { count: number; at: number }>;
  /** HIP-3 dexes that exist on this network (from the positions feed): only those get an orders channel. */
  knownDexes: Set<string> | null;
  timers: { notify?: ReturnType<typeof setTimeout>; quick?: ReturnType<typeof setTimeout>; grace?: ReturnType<typeof setTimeout>; tick?: ReturnType<typeof setInterval>; poll?: ReturnType<typeof setInterval> };
  cleanups: Array<() => void>;
  resyncing: Promise<void> | null;
  resyncAgain: boolean;
  /** The queued read must be a full one. */
  againFull: boolean;
  socketDropped: boolean;
  fundingReadAt: number;
  /** Local time the last full REST read finished (resyncAll skips a feed read moments ago). */
  fullReadAt: number;
  /** Local time the last quick read was started (quick reads are at most one per quickGapMs). */
  quickAt: number;
  /** Fallback polls so far (every fullEvery-th one is a full read). */
  polls: number;
};

export function createLiveAccountStore(deps: LiveDeps): LiveStore {
  const timing: LiveTiming = { ...DEFAULT_TIMING, ...(deps.timing ?? {}) };
  const now = deps.now ?? (() => Date.now());
  const entries = new Map<string, Entry>();
  const keyOf = (address: string) => `${deps.network}:${address.toLowerCase()}`;
  const hip3 = [...new Set(deps.dexes.filter((dex) => dex && dex !== 'spot'))];

  const buildSnapshot = (entry: Entry): LiveAccount => {
    const { state } = entry;
    const main = state.perps?.['']?.state;
    return {
      address: entry.address.toLowerCase(),
      status: state.status,
      account: selectAccount(state, hip3),
      spotBalances: state.spot,
      openOrders: selectOpenOrders(state),
      fills: state.fills,
      funding: state.funding,
      mode: state.mode,
      perpsMainValue: main ? Number(main.marginSummary.accountValue) : null,
      perpsDexes: state.perps ? Object.keys(state.perps).sort() : null,
      held: heldSizes(state),
      ledgerAt: state.ledgerAt,
      updatedAt: state.updatedAt,
    };
  };

  const snapshotOf = (entry: Entry): LiveAccount => {
    entry.snapshot ??= buildSnapshot(entry);
    return entry.snapshot;
  };

  const notify = (entry: Entry) => {
    if (entry.timers.notify !== undefined || entry.closed) return;
    entry.timers.notify = setTimeout(() => {
      entry.timers.notify = undefined;
      if (entry.closed) return;
      for (const listener of [...entry.listeners]) { try { listener(); } catch { /* a page's listener never stops the feed */ } }
    }, timing.notifyMs);
  };

  const dispatch = (entry: Entry, action: LiveAction) => {
    if (entry.closed) return;
    const next = reduceLive(entry.state, action);
    if (next === entry.state) return;
    entry.state = next;
    // Hyperliquid pushes positions, spot and orders every ~5 s even when nothing changed: an unchanged value keeps its
    // object, and a snapshot with nothing new is not a change at all (no page re-renders, no derived value rebuilt).
    const before = entry.snapshot;
    const shared = shareSnapshot(before, buildSnapshot(entry));
    entry.snapshot = shared;
    if (shared !== before) notify(entry);
  };

  const setStatus = (entry: Entry, status: LiveStatus) => {
    if (entry.state.status === status) return;
    dispatch(entry, { type: 'status', status, at: now() });
    if (status === 'fallback') startPolling(entry); else stopPolling(entry);
  };

  /* ---------- REST ---------- */

  /** One REST read. `full`: also open orders, new fills and (once a minute) funding; otherwise positions + balances. */
  const resync = (entry: Entry, full = true): Promise<void> => {
    if (entry.closed) return Promise.resolve();
    // One read at a time; a call during one runs once more after it (full when any caller asked for full) and
    // resolves when that one is done.
    if (entry.resyncing) {
      entry.resyncAgain = true;
      entry.againFull ||= full;
      return entry.resyncing.then(() => entry.resyncing ?? undefined);
    }
    const user = entry.address;
    const at = now();
    const dexes = ['', ...(entry.knownDexes ? hip3.filter((dex) => entry.knownDexes!.has(dex)) : hip3)];
    const reads: Array<Promise<unknown>> = [
      deps.rest.perps(user, dexes.filter(Boolean)).then((states) => dispatch(entry, { type: 'perps', states, at })),
      deps.rest.spot(user).then((balances) => dispatch(entry, { type: 'spot', balances, at })),
    ];
    if (entry.state.mode === undefined) reads.push(readMode(entry));
    if (full) {
      reads.push(deps.rest.orders(user, dexes).then((list) => { for (const [dex, orders] of list) dispatch(entry, { type: 'orders', dex, orders, at }); }));
      const newest = entry.state.fills[0]?.time;
      reads.push(deps.rest.fills(user, entry.state.fillsKnown && newest ? newest : null).then((fills) => dispatch(entry, { type: 'fills', fills, at })));
      if (!entry.state.fundingKnown || at - entry.fundingReadAt > 60_000) {
        entry.fundingReadAt = at;
        const since = entry.state.funding[0]?.time ?? at - 7 * 86_400_000;
        reads.push(deps.rest.funding(user, since).then((rows) => dispatch(entry, { type: 'funding', funding: normalizeFunding(rows), at })));
      }
    }
    const run = Promise.all(reads.map((read) => read.catch(noop))).then(noop).finally(() => {
      entry.resyncing = null;
      if (full) entry.fullReadAt = now();
      if (entry.resyncAgain && !entry.closed) {
        const again = entry.againFull;
        entry.resyncAgain = false;
        entry.againFull = false;
        void resync(entry, again);
      }
    });
    entry.resyncing = run;
    return run;
  };

  const readMode = (entry: Entry) => {
    entry.modeAt = now();
    return deps.rest.mode(entry.address).then((mode) => dispatch(entry, { type: 'mode', mode, at: now() }), noop);
  };

  const quickResync = (entry: Entry) => {
    if (entry.timers.quick !== undefined || entry.closed) return;
    const wait = Math.max(timing.quickResyncMs, entry.quickAt + timing.quickGapMs - now());
    entry.timers.quick = setTimeout(() => { entry.timers.quick = undefined; entry.quickAt = now(); void resync(entry, false); }, wait);
  };
  /** A reconnect or the tab coming back: one full read, unless one finished moments ago. */
  const resyncSoon = (entry: Entry) => { if (now() - entry.fullReadAt >= RESYNC_EVENT_SKIP_MS) void resync(entry, true); };

  const startPolling = (entry: Entry) => {
    if (entry.timers.poll !== undefined || entry.closed) return;
    entry.polls = 0;
    void resync(entry, true);
    entry.timers.poll = setInterval(() => {
      if (deps.visibility && !deps.visibility.visible()) return;
      entry.polls += 1;
      void resync(entry, entry.polls % Math.max(1, timing.fullEvery) === 0);
    }, timing.pollMs);
  };
  const stopPolling = (entry: Entry) => {
    if (entry.timers.poll === undefined) return;
    clearInterval(entry.timers.poll);
    entry.timers.poll = undefined;
  };

  /* ---------- Socket channels ---------- */

  /** A socket event on any channel; `core` (positions) also says the socket is live. */
  const heard = (entry: Entry, core: boolean) => {
    entry.lastWsAt = now();
    if (core && entry.state.status !== 'live') setStatus(entry, 'live');
  };

  const open = (entry: Entry, name: string, start: (options: SubOptions) => Promise<LiveSub>, retry = true) => {
    if (entry.closed || entry.subs.has(name) || entry.opening.has(name)) return;
    const tries = entry.tries.get(name) ?? { count: 0, at: 0 };
    if (tries.count >= (retry ? MAX_CHANNEL_TRIES : 1)) return;
    entry.tries.set(name, { count: tries.count + 1, at: now() });
    entry.opening.add(name);
    const failed = () => {
      entry.opening.delete(name);
      entry.subs.delete(name);
      if (name === 'perps' && !entry.closed) setStatus(entry, 'fallback');
    };
    let opening: Promise<LiveSub>;
    try {
      opening = start({ onError: failed });
    } catch { failed(); return; }
    opening.then((sub) => {
      entry.opening.delete(name);
      if (entry.closed) { void sub.unsubscribe().catch(noop); return; }
      entry.subs.set(name, sub);
      entry.tries.set(name, { count: 0, at: now() });
    }, failed);
  };

  const ordersChannel = (entry: Entry, dex: string) => open(entry, `orders:${dex}`, (options) => client().openOrders(
    dex ? { user: entry.address, dex } : { user: entry.address },
    (event) => { heard(entry, false); dispatch(entry, { type: 'orders', dex, orders: Array.isArray(event?.orders) ? event.orders : [], at: now() }); },
    options,
  ), dex === '');

  let clientCache: LiveClient | null = null;
  const client = () => (clientCache ??= deps.client());

  const openChannels = (entry: Entry) => {
    const user = entry.address;
    open(entry, 'perps', (options) => client().allDexsClearinghouseState({ user }, (event) => {
      const states = Array.isArray(event?.clearinghouseStates) ? event.clearinghouseStates : [];
      // Only HIP-3 dexes that exist on this network get an orders channel: subscribing to a missing one (e.g. `io` on
      // testnet) makes Hyperliquid close the whole shared socket.
      if (!entry.knownDexes) {
        entry.knownDexes = new Set(states.map(([dex]) => dex));
        for (const dex of hip3) if (entry.knownDexes.has(dex)) ordersChannel(entry, dex);
      }
      const wanted = new Set(['', ...hip3]);
      dispatch(entry, { type: 'perps', states: states.filter(([dex]) => wanted.has(dex)), at: now(), replace: true });
      heard(entry, true);
    }, options));
    open(entry, 'spot', (options) => client().spotState({ user }, (event) => {
      heard(entry, false);
      if (Array.isArray(event?.spotState?.balances)) dispatch(entry, { type: 'spot', balances: event.spotState.balances, at: now() });
    }, options));
    ordersChannel(entry, '');
    if (entry.knownDexes) for (const dex of hip3) if (entry.knownDexes.has(dex)) ordersChannel(entry, dex);
    open(entry, 'fills', (options) => client().userFills({ user }, (event) => {
      heard(entry, false);
      const fills = Array.isArray(event?.fills) ? event.fills : [];
      dispatch(entry, { type: 'fills', fills, at: now() });
      if (!event?.isSnapshot && fills.length) { quickResync(entry); lastLiveFillAt = Date.now(); }
    }, options));
    open(entry, 'funding', (options) => client().userFundings({ user }, (event) => {
      heard(entry, false);
      dispatch(entry, { type: 'funding', funding: normalizeFunding(event?.fundings), at: now() });
    }, options));
    open(entry, 'ledger', (options) => client().userNonFundingLedgerUpdates({ user }, (event) => {
      heard(entry, false);
      const rows = Array.isArray(event?.nonFundingLedgerUpdates) ? event.nonFundingLedgerUpdates : [];
      const newest = rows.reduce((max, row) => Math.max(max, Number(row?.time) || 0), 0);
      if (newest > 0) dispatch(entry, { type: 'ledger', time: newest, at: now() });
      if (!event?.isSnapshot && rows.length) quickResync(entry);
    }, options));
  };

  const tick = (entry: Entry) => {
    if (entry.closed) return;
    const t = now();
    const { status } = entry.state;
    if (status === 'live' && t - entry.lastWsAt > timing.silentMs) setStatus(entry, 'fallback');
    if (status === 'connecting' && t - entry.startedAt > timing.connectTimeoutMs) setStatus(entry, 'fallback');
    // Channels that failed are opened again (HIP-3 orders channels never are: see openChannels).
    const due = CORE_CHANNELS.some((name) => {
      const tries = entry.tries.get(name);
      return Boolean(tries) && !entry.subs.has(name) && !entry.opening.has(name) && t - tries!.at >= timing.retryMs;
    });
    if (due) openChannels(entry);
    if (entry.state.mode !== undefined && entry.state.mode !== 'unifiedAccount' && entry.state.mode !== 'portfolioMargin' && t - entry.modeAt > timing.modeRecheckMs) void readMode(entry);
  };

  /* ---------- Lifecycle ---------- */

  const start = (address: `0x${string}`): Entry => {
    const entry: Entry = {
      key: keyOf(address), address, state: initialLiveState(), snapshot: null, listeners: new Set(), refs: 0, closed: false,
      startedAt: now(), lastWsAt: 0, modeAt: 0, subs: new Map(), opening: new Set(), tries: new Map(), knownDexes: null, timers: {}, cleanups: [],
      resyncing: null, resyncAgain: false, againFull: false, socketDropped: false, fundingReadAt: 0, fullReadAt: 0, quickAt: 0, polls: 0,
    };
    entries.set(entry.key, entry);
    void readMode(entry);
    if (deps.onMode) {
      entry.cleanups.push(deps.onMode((user, mode) => { if (user.toLowerCase() === address.toLowerCase()) { entry.modeAt = now(); dispatch(entry, { type: 'mode', mode, at: now() }); } }));
    }
    try {
      openChannels(entry);
    } catch { setStatus(entry, 'fallback'); }
    const socket = (() => { try { return deps.socket?.() ?? null; } catch { return null; } })();
    if (socket) {
      const onClose = () => { entry.socketDropped = true; };
      const onOpen = () => { if (entry.socketDropped) { entry.socketDropped = false; resyncSoon(entry); } };
      socket.addEventListener('close', onClose);
      socket.addEventListener('open', onOpen);
      entry.cleanups.push(() => { socket.removeEventListener('close', onClose); socket.removeEventListener('open', onOpen); });
    }
    if (deps.visibility) entry.cleanups.push(deps.visibility.subscribe(() => { if (deps.visibility!.visible()) resyncSoon(entry); }));
    entry.timers.tick = setInterval(() => tick(entry), timing.tickMs);
    return entry;
  };

  const stop = (entry: Entry) => {
    entry.closed = true;
    entries.delete(entry.key);
    for (const timer of [entry.timers.notify, entry.timers.quick, entry.timers.grace]) if (timer !== undefined) clearTimeout(timer);
    if (entry.timers.tick !== undefined) clearInterval(entry.timers.tick);
    if (entry.timers.poll !== undefined) clearInterval(entry.timers.poll);
    entry.timers = {};
    for (const cleanup of entry.cleanups.splice(0)) { try { cleanup(); } catch { /* already gone */ } }
    for (const sub of entry.subs.values()) void sub.unsubscribe().catch(noop);
    entry.subs.clear();
    entry.listeners.clear();
  };

  const valid = (address: string | null | undefined): address is `0x${string}` => typeof address === 'string' && ADDRESS_RE.test(address);
  const find = (address: string | null | undefined) => (valid(address) ? entries.get(keyOf(address)) : undefined);

  return {
    get: (address) => {
      const entry = find(address);
      return entry ? snapshotOf(entry) : EMPTY_LIVE;
    },
    subscribe: (address, listener) => {
      if (!valid(address)) return noop;
      const entry = find(address) ?? start(address.toLowerCase() as `0x${string}`);
      if (entry.timers.grace !== undefined) { clearTimeout(entry.timers.grace); entry.timers.grace = undefined; }
      entry.refs += 1;
      entry.listeners.add(listener);
      let done = false;
      return () => {
        if (done) return;
        done = true;
        entry.listeners.delete(listener);
        entry.refs -= 1;
        if (entry.refs > 0 || entry.closed) return;
        if (timing.graceMs <= 0) { stop(entry); return; }
        entry.timers.grace = setTimeout(() => { entry.timers.grace = undefined; if (entry.refs <= 0) stop(entry); }, timing.graceMs);
      };
    },
    resync: (address) => { const entry = find(address); return entry ? resync(entry, true) : Promise.resolve(); },
    // After a trade (announceTrade): a feed the action itself just read (engine refresh → resync) is not read twice.
    resyncAll: () => Promise.all([...entries.values()].filter((entry) => now() - entry.fullReadAt > RESYNC_ALL_SKIP_MS).map((entry) => resync(entry, true))).then(noop),
    channels: (address) => { const entry = find(address); return entry ? [...entry.subs.keys()].sort() : []; },
    reset: () => { for (const entry of [...entries.values()]) stop(entry); },
  };
}

/* ---------- The tab's store (real socket + REST) ---------- */

let tabStore: LiveStore | null = null;
let tabStoreLoading: Promise<LiveStore> | null = null;

/**
 * The real store is built lazily from lib/hyperliquid.ts + lib/perps-chart-shared.ts (the SDK). Pages that already load
 * the SDK get it synchronously after the first call; light pages (the app shell) can `await liveStore()`.
 */
export function liveStore(): Promise<LiveStore> {
  if (tabStore) return Promise.resolve(tabStore);
  tabStoreLoading ??= Promise.all([import('../hyperliquid'), import('../perps-chart-shared')]).then(([hl, shared]) => {
    tabStore ??= createLiveAccountStore(realDeps(hl, shared));
    return tabStore;
  });
  return tabStoreLoading;
}

type HlModule = typeof import('../hyperliquid');
type SharedModule = typeof import('../perps-chart-shared');

/** The real deps (exported for a live smoke check; pages use liveStore()). */
export function realDeps(hl: Pick<HlModule, 'hlInfo' | 'HL_NETWORK' | 'HIP3_DEXES' | 'onAccountMode' | 'accountMode'>, shared: Pick<SharedModule, 'subscriptions'>): LiveDeps {
  const info = hl.hlInfo;
  return {
    network: hl.HL_NETWORK.name,
    dexes: hl.HIP3_DEXES,
    client: () => shared.subscriptions() as unknown as LiveClient,
    socket: () => ((shared.subscriptions() as unknown as { config_?: { transport?: { socket?: EventTarget } } }).config_?.transport?.socket ?? null),
    onMode: hl.onAccountMode,
    visibility: typeof document === 'undefined' ? undefined : {
      visible: () => document.visibilityState === 'visible',
      subscribe: (listener) => { document.addEventListener('visibilitychange', listener); return () => document.removeEventListener('visibilitychange', listener); },
    },
    rest: {
      perps: async (user, dexes) => {
        const [main, ...others] = await Promise.all([
          info.clearinghouseState({ user }),
          ...dexes.map((dex) => info.clearinghouseState({ user, dex }).catch(() => null)),
        ]);
        return [['', main] as [string, ClearinghouseState], ...dexes.flatMap((dex, i) => (others[i] ? [[dex, others[i]] as [string, ClearinghouseState]] : []))];
      },
      spot: async (user) => (await info.spotClearinghouseState({ user })).balances,
      orders: async (user, dexes) => (await Promise.all(dexes.map((dex) => (dex ? info.frontendOpenOrders({ user, dex }) : info.frontendOpenOrders({ user }))
        .then((orders) => [dex, orders as LiveOpenOrder[]] as [string, LiveOpenOrder[]], () => null))))
        .filter((row): row is [string, LiveOpenOrder[]] => row !== null),
      fills: async (user, since) => (since ? info.userFillsByTime({ user, startTime: since }) : info.userFills({ user })) as Promise<LiveFill[]>,
      funding: (user, since) => info.userFunding({ user, startTime: since }) as Promise<unknown[]>,
      mode: (user) => hl.accountMode(user),
    },
  };
}

/** The store when it is loaded (null in the server render, or while the SDK chunk loads: subscribeLive waits for it). */
function ensureStore(): LiveStore | null {
  return tabStore ?? null;
}

/** For tests: the store every exported helper uses (null = back to the real one on next use). */
export function setLiveStoreForTests(store: LiveStore | null) {
  tabStore?.reset();
  tabStore = store;
  tabStoreLoading = store ? Promise.resolve(store) : null;
}

/* ---------- Non-React API ---------- */

/** The current snapshot for `address` (EMPTY_LIVE before the feed is open). */
export function getLive(address: string | null | undefined): LiveAccount {
  return tabStore ? tabStore.get(address) : EMPTY_LIVE;
}

/** Holds the feed for `address` open and calls `listener` on every change. Returns the unsubscribe. */
export function subscribeLive(address: string | null | undefined, listener: () => void): () => void {
  if (!address || !ADDRESS_RE.test(address)) return noop;
  let off: (() => void) | null = null;
  let cancelled = false;
  const store = ensureStore();
  if (store) off = store.subscribe(address, listener);
  else if (typeof window !== 'undefined') {
    void liveStore().then((loaded) => { if (!cancelled) { off = loaded.subscribe(address, listener); listener(); } }).catch(noop);
  }
  return () => { cancelled = true; off?.(); off = null; };
}

/** One REST read of `address`'s feed now (after an action). No feed open: nothing to do. */
export function resyncLive(address: string | null | undefined): Promise<void> {
  return tabStore ? tabStore.resync(address) : Promise.resolve();
}

/** Every open feed reads REST once now (lib/.../debut/live.ts announceTrade, after any trade). */
export function resyncAllLive(): Promise<void> {
  return tabStore ? tabStore.resyncAll() : Promise.resolve();
}

/** The subscriptions open for `address` in this tab (one set per address). */
export function liveChannels(address: string | null | undefined): string[] {
  return tabStore ? tabStore.channels(address) : [];
}

/**
 * Shares per mode for display: the server's rows merged with what the live feed shows (one row per share, sized from the
 * feed's fills; closed shares dropped; tagged fills / resting orders not listed yet added). See live-account-state.ts
 * mergeModePositions.
 */
export function liveModePositions(address: string | null | undefined, rows: readonly ModePosition[], live: LiveAccount = getLive(address), at = Date.now()): ModePosition[] {
  const mine = live.address === address?.toLowerCase();
  return mergeModePositions({
    rows, address: address ?? null, held: mine ? live.held : null, fills: live.fills, orders: live.openOrders, dexes: mine ? live.perpsDexes : null, now: at,
    positions: mine ? live.account?.positions ?? null : null,
  });
}

/**
 * Every held coin's shares from the live feed of `address` (live-account-state.ts liveShares): what Calls, Packs and the
 * Positions page close and protect. `rows` (the server's share rows, optional) decide coins whose opening fill is older
 * than the feed's fills. null while the feed doesn't know the positions (or is another account's).
 */
export function liveSharesOf(address: string | null | undefined, live: LiveAccount = getLive(address), rows?: readonly ModePosition[] | null): Map<string, Share[]> | null {
  if (!address || live.address !== address.toLowerCase()) return null;
  return liveShares({ address, held: live.held, fills: live.fills, positions: live.account?.positions ?? null, rows });
}

/**
 * Pure: `next` with every value equal to `prev`'s replaced by `prev`'s object; `prev` itself when nothing but the time
 * changed (so useSyncExternalStore sees no change and memos keyed on account / held / orders keep their value).
 */
export function shareSnapshot(prev: LiveAccount | null, next: LiveAccount): LiveAccount {
  if (!prev || prev.address !== next.address) return next;
  let changed = false;
  const out = { ...next } as Record<string, unknown>;
  for (const key of Object.keys(next) as Array<keyof LiveAccount>) {
    if (key === 'updatedAt') continue;
    if (sameValue(prev[key], next[key])) out[key] = prev[key];
    else changed = true;
  }
  return changed ? out as LiveAccount : prev;
}

/* ---------- React ---------- */

export type LiveActivity = 'fills' | 'funding' | 'ledger' | 'mode' | 'positions';
/** A short key that changes when the account has new activity of these kinds (a fill, a payment, a deposit…). */
export function liveActivityKey(live: LiveAccount, kinds: readonly LiveActivity[]): string {
  if (!live.address) return '';
  return kinds.map((kind) => {
    if (kind === 'fills') return live.fills[0] ? `${live.fills[0].tid}:${live.fills[0].time}` : '';
    if (kind === 'funding') return live.funding[0] ? `${live.funding[0].time}:${live.funding[0].coin}` : '';
    if (kind === 'ledger') return live.ledgerAt ? String(live.ledgerAt) : '';
    if (kind === 'mode') return live.mode === undefined ? '' : String(live.mode);
    return live.held ? [...live.held.keys()].sort().join(',') : '';
  }).join('|');
}

/**
 * Runs `run` when the account has new activity of these kinds (not on the first read). For data the feed doesn't carry
 * itself (vault equity, paged fill history, server views): read again when something happened, instead of polling.
 */
/** When this tab last saw a new fill of the account (positions reads right after it skip the server's short cache). */
let lastLiveFillAt = 0;
export const msSinceLiveFill = () => Date.now() - lastLiveFillAt;

export function useOnLiveActivity(live: LiveAccount, kinds: readonly LiveActivity[], run: () => void) {
  useActivityEffect(live.address, liveActivityKey(live, kinds), run);
}

function useActivityEffect(address: string | null, key: string, run: () => void) {
  const last = useRef<{ address: string | null; key: string } | null>(null);
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    const before = last.current;
    last.current = { address, key };
    if (!before || before.address !== address) return;
    // Each part must have been known before (a first snapshot arriving is not "new activity").
    const was = before.key.split('|');
    const now = key.split('|');
    if (now.some((part, i) => was[i] && part !== was[i])) runRef.current();
  }, [key, address]);
}

/**
 * Runs `run` when `address` has new activity of these kinds, WITHOUT redrawing on every feed update (owner, 9 Dec 2026,
 * performance audit: with a trade open, Hyperliquid pushes new P/L every few seconds and every page that read the whole
 * account redrew in full just to compare an activity key).
 */
export function useLiveActivity(address: string | null | undefined, kinds: readonly LiveActivity[], run: () => void) {
  const key = useLiveSelect(address, (live) => `${live.address ?? ''}#${liveActivityKey(live, kinds)}`);
  const cut = key.indexOf('#');
  useActivityEffect(key.slice(0, cut) || null, key.slice(cut + 1), run);
}

/** Two picks with the same fields (each the same object or value). */
export function sameFields<T extends object>(a: T, b: T): boolean {
  if (a === b) return true;
  const keys = Object.keys(a) as Array<keyof T>;
  return keys.length === Object.keys(b).length && keys.every((key) => Object.is(a[key], b[key]));
}

/**
 * One part of the live account of `address`: the component redraws only when that part changes (`equal`, default
 * Object.is; the feed keeps every unchanged part the same object, see shareSnapshot). `select` must read only `live`.
 */
export function useLiveSelect<T>(address: string | null | undefined, select: (live: LiveAccount) => T, equal: (a: T, b: T) => boolean = Object.is): T {
  const key = address && ADDRESS_RE.test(address) ? address.toLowerCase() : null;
  const selectRef = useRef(select);
  selectRef.current = select;
  const equalRef = useRef(equal);
  equalRef.current = equal;
  const cache = useRef<{ live: LiveAccount; value: T } | null>(null);
  const subscribe = useCallback((listener: () => void) => {
    if (!key) return noop;
    return subscribeLive(key, listener);
  }, [key]);
  const pick = useCallback((live: LiveAccount): T => {
    const prev = cache.current;
    if (prev && prev.live === live) return prev.value;
    const value = selectRef.current(live);
    const kept = prev && equalRef.current(prev.value, value) ? prev.value : value;
    cache.current = { live, value: kept };
    return kept;
  }, []);
  const read = useCallback(() => pick(key ? getLive(key) : EMPTY_LIVE), [key, pick]);
  const empty = useCallback(() => pick(EMPTY_LIVE), [pick]);
  return useSyncExternalStore(subscribe, read, empty);
}

/** The live account of `address` (null: signed out → EMPTY_LIVE). Every product reads the account through this. */
export function useLiveAccount(address: string | null | undefined): LiveAccount {
  const key = address && ADDRESS_RE.test(address) ? address.toLowerCase() : null;
  const subscribe = useCallback((listener: () => void) => {
    if (!key) return noop;
    return subscribeLive(key, listener);
  }, [key]);
  const read = useCallback(() => (key ? getLive(key) : EMPTY_LIVE), [key]);
  return useSyncExternalStore(subscribe, read, () => EMPTY_LIVE);
}
