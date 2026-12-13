import type { ModeId } from '../registry';

/**
 * F3 order engine contract (Markets plan §6.3, P0b). Every mode builds an `OrderPlan` from what the user chose; ONE engine
 * (src/lib/markets/engine/*) turns it into Hyperliquid actions. Modes never call Hyperliquid order endpoints directly.
 *
 * Rules the engine enforces:
 * - every order carries a cloid whose prefix encodes its mode and whose check bytes bind it to the account (tags.ts);
 * - shares (phase 1, docs/phase1-shares-design.md): several (mode, group) shares may hold one coin's position, all in
 *   the SAME direction. An opening leg against the coin's trade (or its waiting opening orders) is refused ("You're Up
 *   on BTC. Pick Up, or close it first."); closes and TP/SL act only on the mode + group's own share (sized from the
 *   fills, shares.ts); the "other" share (opened outside the app) is never touched;
 * - isolated leverage is set on a coin BEFORE any opening order on it when the coin is free; a share joining an open
 *   trade uses the coin's leverage and gets isolated margin added so its margin is what the user put in;
 * - minimum order per leg from the registry (Hyperliquid $10, verify in the spike);
 * - network from the F11 switch (testnet first for anything new): mainnet only with allowMainnet, and the signer AND the
 *   info API must both state their network (isTestnet) and match it;
 * - plans with opening legs need deps.claim (claim-first); anything unreadable fails closed.
 */

export type Side = 'up' | 'down';

export type LegOrder =
  /** Market-style: IOC limit at a slippage-bounded price. */
  | { type: 'market'; slippageBps?: number }
  /** Resting limit (GTC), e.g. Steps. */
  | { type: 'limit'; price: number; postOnly?: boolean }
  /** Trigger (TP/SL) on the mode's own share: reduce-only, sized to the share after this plan's fills. */
  | { type: 'trigger'; triggerPrice: number; kind: 'tp' | 'sl'; market?: boolean;
      /** (E1 extension, optional) Re-price from the entry once this plan's opening leg on the coin has filled (or the
       *  position's entry): the trigger sits where the position has made (tp) / lost (sl) this many dollars. Calls. */
      pnlUsd?: number;
      /** (E1 extension, optional) Same, as a fraction of the entry price in the position's favour (tp) or against it
       *  (sl): 0.05 = 5%. Packs (target % ÷ leverage). `triggerPrice` stays the preview / fallback. */
      move?: number };

export type PlanLeg = {
  /** Hyperliquid coin, e.g. "BTC" or "xyz:GOLD". */
  coin: string;
  /** The order's direction: 'up' = buy, 'down' = sell. Opening legs: the position's side. Reduce-only and trigger legs:
   *  the closing direction ('down' closes a long). */
  side: Side;
  /** Margin put in, in USD (the user's amount for this leg). Size = marginUsd × leverage / price. */
  marginUsd?: number;
  /** Or an explicit size in coin units (ladders). Reduce-only and trigger legs: at most the mode + group's share (no size
   *  = the whole share). */
  size?: number;
  /** Isolated leverage for opening legs (1 = Cruise/Shield). */
  leverage?: number;
  reduceOnly?: boolean;
  order: LegOrder;
};

export type OrderPlan = {
  mode: ModeId;
  /** Groups legs that open/close together (Rivals pair, Packs basket); becomes part of every cloid. */
  groupId?: string;
  legs: PlanLeg[];
  /** Linked close: closing one leg closes the group (Rivals). */
  linkedClose?: boolean;
  /** Optional per-plan goal/floor in USD on the whole group (watched by the page in P1a, by the worker from P3). */
  goalUsd?: number;
  floorUsd?: number;
};

/** (E1 extension) `leg` = the leg's index in `plan.legs` (optional, always set by the engine). */
export type LegResult =
  | { status: 'filled' | 'resting' | 'placed'; coin: string; cloid: string; oid?: number; avgPx?: number; size?: number; leg?: number }
  | { status: 'skipped'; coin: string; reason: 'in-use' | 'below-minimum' | 'region' | 'not-listed'; ownerMode?: ModeId | 'other'; leg?: number }
  | { status: 'error'; coin: string; message: string; leg?: number; cloid?: string };

/** (E1 extensions, optional) `cancelled`: resting orders of the group cancelled by closeGroup / cancelGroup. `unbalanced`: a linked plan
 *  that could not be undone in full: these sizes (signed coins) are still open and the UI MUST say so ("Couldn't undo:
 *  close BTC"). `warnings`: one short line each (e.g. "BTC unprotected", "Old target on BTC not removed"). */
export type PlanResult = {
  mode: ModeId; groupId?: string; legs: LegResult[]; network: 'mainnet' | 'testnet'; cancelled?: number;
  unbalanced?: Array<{ coin: string; size: number }>;
  warnings?: string[];
};

/** One share of a coin (server table arcto_mode_positions: rows = shares, one open row per address, network, coin, mode,
 *  group; plan §6.3, §8, phase 1 decision 9). */
export type ModePosition = {
  address: string;
  coin: string;
  mode: ModeId | 'other';
  groupId?: string;
  /** 0 when unknown ("other" positions). */
  openedAt: number;
  /** (E1 extension, optional) The coin is claimed by the mode's resting orders (Steps), or by a claim made just before
   *  sending (claim-first), with no position yet. */
  resting?: boolean;
  /** (optional) How the server row was written. A 'claim' row on a held coin whose opening fill is not this plan's
   *  counts as "other" (the position was opened outside the app). */
  source?: 'claim' | 'fill' | 'resting' | 'reconcile';
  /** (shares, optional) Signed size in coins and entry of the share, from the fills (ownership.ts reconcile). Never
   *  stored: absent when the fills weren't read. */
  size?: number;
  entryPx?: number;
  /** (optional) What the user put in (USD) and the leverage the share acts like, stored on the row at its claim (adds
   *  accumulate). Display only, never used for orders; absent on older shares (the page shows the pro-rata part). */
  marginUsd?: number;
  leverage?: number;
  /** (optional) Hyperliquid TWAPs recorded on this share (server-verified twapIds): their slice fills, which carry no
   *  cloid, count as this share's (engine/shares.ts). */
  twapIds?: number[];
};

/** What the engine needs from the caller (the account's signer + network). */
export type EngineDeps = {
  /** The account address (from the perps session). */
  address: `0x${string}`;
  /** Signs Hyperliquid L1 actions with the browser trading key (existing lib/hyperliquid.ts flow): order, updateLeverage,
   *  updateIsolatedMargin (a share joining a coin at a higher leverage), cancel, cancelByCloid. MUST say its network
   *  as `exchange.isTestnet` (sdkExchange sets it from the SDK transport): the engine refuses a signer that doesn't.
   *  `apiUrl` (sdkExchange copies the transport's): when set, its host must be deps.network's Hyperliquid host. */
  exchange: ((action: unknown) => Promise<unknown>) & { isTestnet?: boolean; apiUrl?: string };
  /** Hyperliquid info API. MUST say its network as `info.isTestnet` (sdkInfo sets it from the transport): the engine
   *  refuses an info API that doesn't, or that is on the other network. `apiUrl` as for the signer. */
  info: (<T>(body: Record<string, unknown>) => Promise<T>) & { isTestnet?: boolean; apiUrl?: string };
  network: 'mainnet' | 'testnet';
  /* ---- E1 extensions (all optional) ---- */
  /** Markets for the plan's coins (the page already has them). Default: read from `info` (metaAndAssetCtxs). MUST come
   *  from the same network as `info` and the signer (asset ids and prices differ between mainnet and testnet). */
  markets?: (coins: string[]) => Promise<Map<string, import('./plan').EngineMarket>>;
  /** Open rows of the share table for this address (GET /api/markets/positions): which shares exist and since when
   *  (the fills read starts 1 s before a held coin's oldest row; 30 days back without one). Share sizes always come from
   *  the fills. Plans with opening legs fail closed when it can't be read; closes (no opening legs) and closeGroup go on
   *  without it, so our own server's read budget never blocks a close. */
  positions?: () => Promise<ModePosition[]>;
  /** Builder fee for one order (engineBuilder() in execute.ts wraps lib/hyperliquid.ts's rules). None = no builder; a
   *  throw or a malformed answer = no builder (never a failed order). */
  builder?: (order: import('./execute').BuilderQuery) => { b: `0x${string}`; f: number } | null | undefined;
  /** HIP-3 dexes the app shows (closeGroup reads the group's resting orders on all of them). Default: lib/hyperliquid.ts
   *  HIP3_DEXES. */
  dexes?: string[];
  /** Called once before a plan with HIP-3 legs (lib/hyperliquid.ts ensureDexAbstraction). Failures are ignored. */
  ensureHip3?: () => Promise<void>;
  /** False for coins the account may not trade (region rules): OPENING legs on them are skipped with reason 'region'
   *  (a throw counts as false). Closes and TP/SL on an open position always go. */
  allowedCoin?: (coin: string) => boolean;
  /** Claim-first (POST /api/markets/positions {action:'claim', network}): reserves this plan's share (coin, mode, group)
   *  before any order on a coin where it has no row yet; coins the server refuses are skipped ('in-use', with the
   *  server's ownerMode). REQUIRED for plans with opening legs (refused without). */
  claim?: (claims: Array<{ coin: string; cloid: string }>) => Promise<{ refused: Array<{ coin: string; ownerMode: ModeId | 'other' }> }>;
  /** Releases claims whose orders never filled or rested ({action:'release', network}). */
  release?: (cloids: string[]) => Promise<void>;
  /** After an opening order fills, with its filled value (spendFreeOnFill → lib/hyperliquid.ts spendFreePerps); also
   *  when an opening order RESTS, with its order value (`resting: true`), so a ladder can't use the free start twice.
   *  Errors thrown here are ignored. */
  onFill?: (fill: { coin: string; usd: number; opening: boolean; resting?: boolean }) => void;
};
