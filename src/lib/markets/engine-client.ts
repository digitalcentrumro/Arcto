import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { announceTrade } from '../../components/markets/modes/debut/live';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ExchangeClient, HttpTransport } from '@nktkas/hyperliquid';
import type { LocalAccount } from 'viem';
import { usePerpsAccount } from '../../components/perps-account/account-context';
import { loadGeo } from '../../components/markets/modes/debut/live';
import type { ModeAccount } from '../../components/markets/modes/rivals/market-data';
import {
  HIP3_DEXES, approvalStatus, approveTrading, attachArctoReferral, builderRefusedThisSession, ensureDexAbstraction, storedTradingAgent,
} from '../hyperliquid';
import { EMPTY_LIVE, getLive, liveModePositions, msSinceLiveFill, resyncLive, sameFields, useLiveSelect } from './live-account';
import { FRESH_ROW_MS, modeAccountOf } from './live-account-state';
import { ATTEST_VERSION, attestKey } from '../perps-attest';
import { friendlyWalletError } from '../wallet-errors';
import {
  cancelGroup as engineCancelGroup, closeGroup as engineCloseGroup, engineBuilder, executePlan as engineExecutePlan, legIsOpening, sdkExchange, sdkInfo,
  spendFreeOnFill,
} from './engine';
import type { EngineDeps, ModePosition, OrderPlan, PlanResult } from './engine';
import { hlHttpTransportOptions, hlNetwork, type HlNetwork } from './network';
import type { ModeId } from './registry';

/**
 * Browser wiring of the F3 order engine (docs/markets-engine.md "Wiring") for the mode pages (Rivals, Steps, Debut,
 * Cruise): deps from the perps account's session address + this browser's approved trading key, the position↔mode
 * route for THIS network, and a React hook the pages use. Nothing here places an order on its own.
 */

/**
 * Mainnet orders from the mode pages. OFF: the engine refuses mainnet (F11), so these modes trade only on a testnet build
 * (PUBLIC_HL_TESTNET=true). It is the ONLY place that decides it. ON since 12 Dec 2026 (owner, the mainnet switch, after
 * the testnet week: docs/testnet-week.md).
 */
export const ENGINE_MAINNET_ALLOWED = true;

/** A plan handed to another mode's actions (a page bug): refused before anything is signed. */
export const WRONG_MODE = 'This order belongs to another product.';
export const SETUP_FIRST = 'Set up trading first.';
export const POSITIONS_API = '/api/markets/positions';
/** Positions reads this soon after a new fill ask the server for a fresh view. */
export const FRESH_AFTER_FILL_MS = 30_000;

type Fetch = typeof fetch;

async function readJson<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok || !body) throw new Error(body?.error || `Positions ${response.status}`);
  return body;
}

/** GET the position↔mode rows for the session address on `network` (the route 400s without it). */
export async function fetchModePositions(network: HlNetwork['name'], fetchImpl: Fetch = fetch): Promise<ModePosition[]> {
  // Right after a fill the server's 20 s cache would show the trade before it: ask for a fresh read (server-capped).
  const fresh = msSinceLiveFill() < FRESH_AFTER_FILL_MS ? '&fresh=1' : '';
  const body = await readJson<{ positions?: ModePosition[] }>(await fetchImpl(`${POSITIONS_API}?network=${network}${fresh}`, { cache: 'no-store' }));
  return Array.isArray(body.positions) ? body.positions : [];
}

/** POST to the positions route; `network` is always added (required by the route). */
export async function postPositions<T>(network: HlNetwork['name'], body: Record<string, unknown>, fetchImpl: Fetch = fetch): Promise<T> {
  return readJson<T>(await fetchImpl(POSITIONS_API, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, network }),
  }));
}

export type EngineDepsInput = {
  /** The perps session address (= the Hyperliquid account). */
  address: `0x${string}`;
  /** This browser's approved trading key for `address` (lib/hyperliquid.ts storedTradingAgent). */
  wallet: LocalAccount;
  /** Default: the build's network (lib/markets/network.ts hlNetwork()). */
  network?: HlNetwork;
  /** Region rule: false → the engine skips that leg ('region'). Default: nothing allowed (fail closed). */
  allowedCoin?: (coin: string) => boolean;
  fetchImpl?: Fetch;
  dexes?: string[];
  /** Default: lib/hyperliquid.ts ensureDexAbstraction(address). */
  ensureHip3?: () => Promise<void>;
};

/** EngineDeps for one call: signer and info API on the SAME network (both carry isTestnet), the route on that network. */
export function buildEngineDeps(input: EngineDepsInput): EngineDeps {
  const network = input.network ?? hlNetwork();
  const fetchImpl = input.fetchImpl ?? ((...args: Parameters<Fetch>) => fetch(...args));
  const transport = new HttpTransport(hlHttpTransportOptions(network));
  return {
    address: input.address,
    network: network.name,
    exchange: sdkExchange(new ExchangeClient({ transport, wallet: input.wallet })),
    info: sdkInfo(transport),
    positions: () => fetchModePositions(network.name, fetchImpl),
    // Each claim carries its side when known (withClaimSides): the server refuses only claims against the coin's trade.
    claim: async (claims: Array<{ coin: string; cloid: string; side?: 'up' | 'down' }>) => {
      // Refusals keep the server's reason and one-line message (withClaimSides hands them to the page).
      const body = await postPositions<{ refused?: ClaimRefusal[] }>(network.name, { action: 'claim', claims }, fetchImpl);
      return { refused: Array.isArray(body.refused) ? body.refused : [] };
    },
    release: async (cloids) => { await postPositions(network.name, { action: 'release', cloids }, fetchImpl); },
    builder: engineBuilder(),
    onFill: spendFreeOnFill,
    ensureHip3: input.ensureHip3 ?? (() => ensureDexAbstraction(input.address)),
    allowedCoin: input.allowedCoin ?? (() => false),
    dexes: input.dexes ?? HIP3_DEXES,
  };
}

/** A claim the server refused (phase 1: only against the coin's trade): `message` is the line to show ("You're Up on
 *  BTC. Pick Up, or close it first." / "Cancel the open orders on BTC first."). */
export type ClaimRefusal = { coin: string; ownerMode: ModeId | 'other'; reason?: string; side?: 'up' | 'down'; message?: string };

/**
 * Phase 1 shares: the engine claims (coin, cloid); the server needs each claim's SIDE to refuse only claims against the
 * coin's trade. The side is the plan's opening leg on that coin ('up' = long). A coin with opening legs both ways gets no
 * side (the server decides; the engine refuses such a plan anyway). `refusals` (optional) collects the server's message
 * per refused coin: the engine itself only knows "in use" (see withRefusalMessages).
 */
export function withClaimSides(deps: EngineDeps, plan: OrderPlan, refusals?: Map<string, string>, coinLeverage?: (coin: string) => number | null | undefined): EngineDeps {
  const claim = deps.claim;
  if (!claim || !Array.isArray(plan?.legs)) return deps;
  const sides = new Map<string, 'up' | 'down' | null>();
  for (const leg of plan.legs) {
    if (!legIsOpening(leg)) continue;
    const known = sides.get(leg.coin);
    sides.set(leg.coin, known === undefined || known === leg.side ? leg.side : null);
  }
  const money = planClaimMoney(plan, coinLeverage);
  const sided = async (claims: Array<{ coin: string; cloid: string }>) => {
    const answer = await claim(claims.map((item) => {
      const side = sides.get(item.coin);
      return { ...item, ...(side ? { side } : {}), ...(money.get(item.coin) ?? {}) };
    }) as Array<{ coin: string; cloid: string }>);
    for (const item of (answer?.refused ?? []) as ClaimRefusal[]) {
      if (refusals && item && typeof item.coin === 'string' && typeof item.message === 'string' && item.message) refusals.set(item.coin, item.message);
    }
    return answer;
  };
  return { ...deps, claim: sided };
}

/**
 * Pure: each coin's own money for its claim (display only, stored on the share): the leverage the share acts like and,
 * when every opening leg on the coin is a market leg with an amount, what the user puts in. A coin already held at a
 * LOWER isolated leverage (`coinLeverage`) keeps it (the order's size gives margin at the coin's leverage), so the share
 * acts at that one and its money is the order value ÷ it. Legs with mixed leverages say nothing; ladders (sizes, resting
 * orders that may fill in part) say only their leverage: the page works the money out of the share's filled size.
 */
export function planClaimMoney(plan: OrderPlan, coinLeverage?: (coin: string) => number | null | undefined): Map<string, { marginUsd?: number; leverage?: number }> {
  const byCoin = new Map<string, OrderPlan['legs']>();
  for (const leg of plan?.legs ?? []) if (legIsOpening(leg)) byCoin.set(leg.coin, [...(byCoin.get(leg.coin) ?? []), leg]);
  const out = new Map<string, { marginUsd?: number; leverage?: number }>();
  for (const [coin, legs] of byCoin) {
    const planned = legs[0]?.leverage;
    if (!(typeof planned === 'number' && Number.isFinite(planned) && planned >= 1) || legs.some((leg) => leg.leverage !== planned)) continue;
    let held: number | null | undefined = null;
    try { held = coinLeverage?.(coin); } catch { held = null; }
    const leverage = typeof held === 'number' && Number.isFinite(held) && held >= 1 && held < planned ? held : planned;
    const amounts = legs.every((leg) => leg.order?.type === 'market' && typeof leg.marginUsd === 'number' && Number.isFinite(leg.marginUsd) && leg.marginUsd > 0);
    const notional = amounts ? legs.reduce((sum, leg) => sum + leg.marginUsd! * planned, 0) : 0;
    out.set(coin, { leverage, ...(notional > 0 ? { marginUsd: Math.round((notional / leverage) * 100) / 100 } : {}) });
  }
  return out;
}

/**
 * The engine maps every refused claim to a leg skipped as 'in-use' (the stage A result type has no message). With the
 * server's line for that coin, such a leg becomes an error carrying it, so the page shows "You're Up on BTC…", never "in
 * use elsewhere". Other legs are unchanged.
 */
export function withRefusalMessages(result: PlanResult, refusals: ReadonlyMap<string, string>): PlanResult {
  if (!refusals.size || !Array.isArray(result?.legs)) return result;
  let changed = false;
  const legs = result.legs.map((leg) => {
    if (leg.status !== 'skipped' || leg.reason !== 'in-use' || !refusals.has(leg.coin)) return leg;
    changed = true;
    return { status: 'error' as const, coin: leg.coin, message: refusals.get(leg.coin)!, ...(leg.leg != null ? { leg: leg.leg } : {}) };
  });
  return changed ? { ...result, legs } : result;
}

/** What a deps call is for: `opening` = the plan opens or adds to a position (the region rule applies). */
export type DepsContext = { opening: boolean };

/**
 * The deps for one call from the session address and this browser's trading key. Region, fail closed: a plan with an
 * opening leg loads the location check and a no / a failed check skips every opening leg. A plan with NO opening leg
 * (closes, TP/SL, closeGroup, cancelGroup) never loads it and passes `allowedCoin: () => true`: getting out is never
 * blocked by a region answer.
 */
export function createDepsLoader(input: {
  address: () => `0x${string}` | null;
  network: HlNetwork;
  geo?: () => Promise<{ perpsAllowed: boolean }>;
  agent?: (address: `0x${string}`) => LocalAccount | null | undefined;
  fetchImpl?: Fetch;
  ensureHip3?: () => Promise<void>;
}): (context: DepsContext) => Promise<EngineDeps> {
  const geo = input.geo ?? loadGeo;
  const agent = input.agent ?? ((address: `0x${string}`) => storedTradingAgent(address));
  return async ({ opening }) => {
    const user = input.address();
    if (!user) throw new Error('Sign in first.');
    const wallet = agent(user);
    if (!wallet) throw new Error(SETUP_FIRST);
    let allowedCoin: (coin: string) => boolean = () => true;
    if (opening) {
      const allowed = await geo().then((answer) => answer?.perpsAllowed === true, () => false);
      allowedCoin = () => allowed;
    }
    return buildEngineDeps({
      address: user, wallet, network: input.network, allowedCoin,
      ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}), ...(input.ensureHip3 ? { ensureHip3: input.ensureHip3 } : {}),
    });
  };
}

/** The engine calls the actions use (tests pass mocks). */
export type EngineCalls = {
  executePlan: typeof engineExecutePlan;
  closeGroup: typeof engineCloseGroup;
  cancelGroup: typeof engineCancelGroup;
};
const REAL_ENGINE: EngineCalls = { executePlan: engineExecutePlan, closeGroup: engineCloseGroup, cancelGroup: engineCancelGroup };

export type ModeActions = {
  submit(plan: OrderPlan): Promise<PlanResult>;
  closeGroup(groupId: string): Promise<PlanResult>;
  cancelGroup(groupId: string): Promise<PlanResult>;
  busy(): boolean;
};

/**
 * submit / closeGroup / cancelGroup for one mode, without React (no feature switch: every built mode trades): one call at
 * a time, always `allowMainnet: ENGINE_MAINNET_ALLOWED` (the testnet-first guard), records filled/resting opening orders
 * on the server, then `refresh()` (positions + account) after every call, even a failed one.
 */
export function createModeActions(mode: ModeId, options: {
  /** `opening`: the call may open a position (submit of a plan with an opening leg); closeGroup / cancelGroup never do. */
  deps: (context: DepsContext) => Promise<EngineDeps>;
  refresh: () => Promise<void> | void;
  engine?: EngineCalls;
  fetchImpl?: Fetch;
}): ModeActions {
  const engine = options.engine ?? REAL_ENGINE;
  let flight = false;
  const run = async (context: DepsContext, action: (deps: EngineDeps) => Promise<PlanResult>) => {
    if (flight) throw new Error('Busy. Try again in a moment.');
    flight = true;
    try {
      const deps = await options.deps(context);
      return await action(deps);
    } finally {
      flight = false;
      await Promise.resolve(options.refresh()).catch(() => undefined);
    }
  };
  const allowMainnet = ENGINE_MAINNET_ALLOWED;
  return {
    submit: (plan) => run({ opening: Array.isArray(plan?.legs) && plan.legs.some(legIsOpening) }, async (deps) => {
      if (plan.mode !== mode) throw new Error(WRONG_MODE);
      const refusals = new Map<string, string>();
      // The share's own money goes with its claim (display only); a coin held at a lower isolated leverage keeps it.
      const heldLeverage = (coin: string) => {
        const position = getLive(deps.address).account?.positions.find((p) => p.coin === coin && p.size !== 0);
        return position?.isolated ? position.leverage : null;
      };
      const result = withRefusalMessages(await engine.executePlan(plan, withClaimSides(deps, plan, refusals, heldLeverage), { allowMainnet }), refusals);
      // The server learns about each opening order that filled or rests (docs: "then post record"). Best effort. Only
      // legs the engine tied to an OPENING leg of this plan (a defined `leg` index): never a reduce-only or trigger leg.
      const records = result.legs.flatMap((leg) => {
        if ((leg.status !== 'filled' && leg.status !== 'resting') || !leg.cloid) return [];
        const planned = typeof leg.leg === 'number' ? plan.legs[leg.leg] : undefined;
        return planned && legIsOpening(planned) ? [leg.cloid] : [];
      });
      await Promise.all(records.map((cloid) => postPositions(deps.network, { action: 'record', cloid }, options.fetchImpl).catch(() => undefined)));
      return result;
    }),
    closeGroup: (groupId) => run({ opening: false }, (deps) => engine.closeGroup(mode, groupId, deps, { allowMainnet })),
    cancelGroup: (groupId) => run({ opening: false }, (deps) => engine.cancelGroup(mode, groupId, deps, { allowMainnet })),
    busy: () => flight,
  };
}

/* ---------- The hook ---------- */

const EMPTY_ROWS: ModePosition[] = [];

function readAttested(user: string | null) {
  if (!user) return false;
  try { return localStorage.getItem(attestKey(user)) === ATTEST_VERSION; } catch { return false; }
}

const positionsKey = (address: string | null, network: string) => ['arcto', 'mode-positions', network, address] as const;

export type ModeEngine = {
  /** Signed in, the trading key approved and the network allowed: submit can go. */
  ready: boolean;
  /** The build is on mainnet and ENGINE_MAINNET_ALLOWED is off: the mode trades on testnet only (page says so). */
  testnetOnly: boolean;
  signedIn: boolean;
  /** Signed in without an approved browser trading key: show "Set up trading". */
  needsSetup: boolean;
  /** The two approvals (builder fee + trading key), today's Calls flow; asks the location confirmation first. */
  setUp(): Promise<void>;
  settingUp: boolean;
  /** Why the last set-up failed, one short line. */
  setupError: string | null;
  submit(plan: OrderPlan): Promise<PlanResult>;
  closeGroup(groupId: string): Promise<PlanResult>;
  cancelGroup(groupId: string): Promise<PlanResult>;
  /** Position↔mode rows on the current network, for display: the server's rows merged with the live account feed
   *  (lib/markets/live-account.ts liveModePositions). Orders never read this: the engine reads the server table itself. */
  positions: ModePosition[];
  /** The account (free money, positions on every dex, resting orders incl. HIP-3) from the live account feed. Always
   *  null with `{ account: false }` (pages that read useLiveAccount themselves). */
  account: ModeAccount | null;
  refresh(): Promise<void>;
  /** The location confirmation (PerpsAttestDialog) before the first set-up. */
  attestOpen: boolean;
  confirmAttest(): void;
  cancelAttest(): void;
};

/** placeholderData that keeps the previous answer only while it belongs to the same address (no other account's
 *  positions or money flash in after a switch). The address is the last part of the query key. */
export function sameAddressPlaceholder<T>(address: string | null) {
  return (previous: T | undefined, previousQuery?: { queryKey: readonly unknown[] } | null): T | undefined =>
    previousQuery && address && previousQuery.queryKey[previousQuery.queryKey.length - 1] === address ? previous : undefined;
}

/** One mode page's engine: deps, positions on this network, set-up, and the actions (see createModeActions).
 *  `account: false`: the page reads useLiveAccount itself (Debut, Cruise, Shield, Harvest). */
export function useModeEngine(mode: ModeId, options: { account?: boolean } = {}): ModeEngine {
  const withAccount = options.account !== false;
  const perps = usePerpsAccount();
  const queryClient = useQueryClient();
  const network = useMemo(() => hlNetwork(), []);
  const address = perps.signedIn && perps.address && /^0x[0-9a-fA-F]{40}$/.test(perps.address) ? perps.address : null;
  // F11: these modes trade on testnet only until the owner turns mainnet on (ENGINE_MAINNET_ALLOWED).
  const networkOk = network.isTestnet || ENGINE_MAINNET_ALLOWED;

  const approvals = useQuery({ queryKey: ['arcto', 'hl-approvals', address], queryFn: () => approvalStatus(address!), enabled: Boolean(address), staleTime: 60_000 });
  const keyApproved = Boolean(address && approvals.data?.agentApproved && (approvals.data.builderApproved || builderRefusedThisSession(address)));
  const needsSetup = Boolean(address && approvals.data && !keyApproved);

  const positionsQuery = useQuery({
    queryKey: positionsKey(address, network.name), queryFn: () => fetchModePositions(network.name),
    enabled: Boolean(address), refetchInterval: 30_000, staleTime: 10_000, placeholderData: sameAddressPlaceholder<ModePosition[]>(address),
  });
  // The account and what it holds: the live account feed (one websocket per tab), never a poll of its own.
  // Only the parts it reads (owner, 9 Dec 2026, performance audit): with `account: false` a P/L update every few seconds
  // no longer redraws the whole mode page.
  const live = useLiveSelect(address, (feed) => ({
    address: feed.address, held: feed.held, fills: feed.fills, openOrders: feed.openOrders, perpsDexes: feed.perpsDexes,
    account: withAccount ? feed.account : null,
  }), sameFields);
  const modeAccount = useMemo(() => (withAccount ? modeAccountOf(live.account, live.openOrders) : null), [withAccount, live.account, live.openOrders]);

  const refresh = useCallback(async () => {
    if (!address) return;
    // A reconcile now (POST sync) instead of the route's 20 s cached view: the orders just changed.
    const synced = await postPositions<{ positions?: ModePosition[] }>(network.name, { action: 'sync' }).catch(() => null);
    if (synced?.positions) queryClient.setQueryData(positionsKey(address, network.name), synced.positions);
    else await queryClient.invalidateQueries({ queryKey: positionsKey(address, network.name) });
    await resyncLive(address);
  }, [address, network.name, queryClient]);

  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const addressRef = useRef(address);
  addressRef.current = address;

  const actions = useMemo(() => createModeActions(mode, {
    // Region, fail closed for opening plans (same check as the pages); closes never wait on it (createDepsLoader).
    deps: createDepsLoader({ address: () => addressRef.current as `0x${string}` | null, network }),
    refresh: () => refreshRef.current(),
  }), [mode, network]);

  /* Set up trading: today's Calls flow (use-perps-data enable): location confirmation once, then approveTrading. */
  const [settingUp, setSettingUp] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [attestThen, setAttestThen] = useState<null | (() => void)>(null);
  const [attested, setAttested] = useState(false);
  useEffect(() => {
    setAttested(readAttested(address));
    if (!address || readAttested(address)) return;
    let alive = true;
    void fetch(`/api/geo?address=${address}&version=${ATTEST_VERSION}`).then((r) => (r.ok ? r.json() : null)).then((data) => {
      if (!alive || !data?.attested) return;
      try { localStorage.setItem(attestKey(address), ATTEST_VERSION); } catch { /* this visit only */ }
      setAttested(true);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [address]);

  // One set-up at a time, also across two clicks in the same render (state updates land a render later).
  const setUpFlight = useRef(false);
  const approve = useCallback(async () => {
    if (!address || setUpFlight.current) return;
    setUpFlight.current = true;
    setSettingUp(true);
    setSetupError(null);
    try {
      const client = await perps.walletClient();
      // The signer must be the account this page shows (a wallet switched in the meantime would approve the wrong one).
      if (client.account?.address?.toLowerCase() !== address.toLowerCase()) { setSetupError('Sign in again'); return; }
      await approveTrading(client as never, address, approvals.data ?? { builderApproved: false, agentApproved: false });
      // One balance for spot and trading (unified account): USDC sent to the account's spot side counts at once.
      await ensureDexAbstraction(address).catch(() => undefined);
      await queryClient.invalidateQueries({ queryKey: ['arcto', 'hl-approvals'] });
      void attachArctoReferral(address);
    } catch (cause) { setSetupError(friendlyWalletError(cause)); }
    finally { setUpFlight.current = false; setSettingUp(false); }
  }, [address, approvals.data, perps, queryClient]);

  const setUp = useCallback(async () => {
    if (!address) { perps.login(); return; }
    if (settingUp || setUpFlight.current) return;
    if (attested) { await approve(); return; }
    setAttestThen(() => () => { void approve(); });
  }, [address, attested, approve, perps, settingUp]);

  const confirmAttest = useCallback(() => {
    const next = attestThen;
    setAttestThen(null);
    if (address) {
      setAttested(true);
      try { localStorage.setItem(attestKey(address), ATTEST_VERSION); } catch { /* ask again next time */ }
      void fetch('/api/geo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address, version: ATTEST_VERSION }) }).catch(() => undefined);
    }
    next?.();
  }, [attestThen, address]);

  // After any action every page reads again at once (announceTrade); what shows comes from the live feed below.
  const closeGroup = useCallback(async (groupId: string) => {
    const result = await actions.closeGroup(groupId);
    announceTrade();
    return result;
  }, [actions]);
  const submit = useCallback(async (plan: OrderPlan) => {
    const result = await actions.submit(plan);
    announceTrade();
    return result;
  }, [actions]);
  // Display: the server's rows, minus coins the live feed shows closed, plus tagged fills / resting orders not listed
  // yet: an open or a close shows within a second, without timing overlays.
  const rawPositions = address ? positionsQuery.data ?? EMPTY_ROWS : EMPTY_ROWS;
  // Keyed on what the merge reads (not the whole snapshot): positions keep their identity while nothing they show changed.
  const { address: liveAddress, held, fills, openOrders, perpsDexes } = live;
  // A row kept only for being fresh (FRESH_ROW_MS) is looked at again when that runs out.
  const [freshTick, setFreshTick] = useState(0);
  useEffect(() => {
    const at = Date.now();
    const left = rawPositions.filter((row) => row.openedAt > 0 && at - row.openedAt < FRESH_ROW_MS).map((row) => row.openedAt + FRESH_ROW_MS - at);
    if (!left.length) return;
    const timer = window.setTimeout(() => setFreshTick((n) => n + 1), Math.min(...left) + 50);
    return () => window.clearTimeout(timer);
  }, [rawPositions, freshTick]);
  const shownPositions = useMemo(() => liveModePositions(address, rawPositions, { ...EMPTY_LIVE, address: liveAddress, held, fills, openOrders, perpsDexes }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [address, rawPositions, liveAddress, held, fills, openOrders, perpsDexes, freshTick]);

  return {
    ready: Boolean(address && keyApproved && networkOk),
    testnetOnly: !networkOk,
    signedIn: Boolean(address),
    needsSetup,
    setUp,
    settingUp,
    setupError,
    submit,
    closeGroup,
    cancelGroup: actions.cancelGroup,
    positions: shownPositions,
    account: address && withAccount ? modeAccount : null,
    refresh,
    attestOpen: Boolean(attestThen),
    confirmAttest,
    cancelAttest: () => setAttestThen(null),
  };
}
