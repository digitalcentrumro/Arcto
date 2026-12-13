import { assertNetwork, loadAccountState, loadFillsSince, loadPositions, loadShares, NOT_CONFIRMED } from '../engine/execute';
import { coinsAgainst } from '../engine/ownership';
import { ownShare } from '../engine/shares';
import { parseCloid, type RandomBytes } from '../engine/tags';
import type { EngineDeps, ModePosition, OrderPlan, PlanResult } from '../engine/types';
import { friendlyError, skipReason } from '../modes/rivals';
import { coinTicker } from './coins';
import {
  HARVEST_MIN_USD, harvestCloseShortPlan, harvestFundsOk, harvestGroupId, harvestShortPlan, harvestSpotHeld, harvestSplit, receivedCoins, UNIFIED_MODES, type SpotFill,
} from './harvest';
import { basis, floorSize, MAX_BASIS, shortFix } from './math';
import { buildResizePlan } from './shield';
import {
  freeUsdc, readAccountMode, readHedgeQuote, readPerpWithdrawable, readSpotBalances, sendSpotOrder, SPOT_MIN_USDC, SPOT_SLIPPAGE, tokenBalance, type SpotOrderResult,
} from './spot';

/**
 * F4 hedge engine · Harvest's two-leg actions (open, stop, rebalance). Perp orders go through the F3 engine (`submit`:
 * engine-client's mode actions for "harvest", which also record fills on the server); the spot leg goes through
 * spot.ts with the same network guard. Every read is fresh and fails closed. Nothing here runs on its own: the page
 * calls it on a tap, one action at a time.
 */

export type HedgeRunner = {
  /** engine-client createDepsLoader: the session account, this browser's trading key, this build's network. */
  deps: (context: { opening: boolean }) => Promise<EngineDeps>;
  /** engine-client mode actions' submit for "harvest" (F3 engine, records, refresh). */
  submit: (plan: OrderPlan) => Promise<PlanResult>;
  /** engine-client ENGINE_MAINNET_ALLOWED. */
  allowMainnet: boolean;
  minOrderUsd?: number;
  random?: RandomBytes;
  sleep?: (ms: number) => Promise<void>;
  /** Clock (tests): where the no-table ownership check starts its 30-day fills read. */
  now?: () => number;
};

export type HedgeOutcome = { tone: 'up' | 'down' | 'none'; text: string; spot?: SpotOrderResult; short?: PlanResult; sold?: SpotOrderResult };

const shortText = (error: unknown, fallback: string) => {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const first = text.split(/(?<=\.)\s/)[0]?.trim().replace(/\.$/, '');
  return first && first.length <= 80 ? first : fallback;
};

/** The perp leg's outcome in one line (the engine's warning first, else the leg). `unknown`: it may be open (not
 *  confirmed), so nothing may be undone or sold on its account. */
function shortLine(result: PlanResult): { ok: boolean; why: string; unknown?: boolean } {
  const leg = result.legs[0];
  if (leg && leg.status === 'filled') return { ok: true, why: '' };
  if ((leg?.status === 'error' && leg.message === NOT_CONFIRMED) || result.warnings?.some((line) => /not confirmed/i.test(line))) {
    return { ok: false, why: 'not confirmed', unknown: true };
  }
  const warning = result.warnings?.find((line) => line.trim());
  if (warning) return { ok: false, why: warning.trim().replace(/\.$/, '') };
  if (!leg) return { ok: false, why: 'Nothing placed' };
  if (leg.status === 'skipped') return { ok: false, why: skipReason(leg) };
  if (leg.status === 'error') return { ok: false, why: friendlyError(leg.message) };
  return { ok: false, why: 'Not filled' };
}

const CANT_CHECK_POSITIONS = 'Couldn’t check your positions. Try again.';

/** Harvest's side of the perp coin, from a fresh read (fail closed). */
type PerpCheck = {
  /** Harvest's own short: its SHARE of the coin's trade (coins, positive; 0 = none). Read only when asked (`share`). */
  short: number;
  /** The coin's whole position (signed coins, 0 = none). */
  position: number;
  /** The engine's line when a new short would go against the coin's trade or its waiting opening orders ("You're Up on
   *  ETH. Pick Up, or close it first."); null = a short may open or add. */
  against: string | null;
  /** The server's table was read (false: closing only, the share came from the account's own fills). */
  fromTable: boolean;
};

/**
 * Harvest's side of the perp coin (shares, docs/phase1-shares-design.md): several products may hold the coin, all in the
 * same direction; Harvest only ever touches its OWN share (engine/shares.ts, from the account's fills), and a new short
 * is refused only when the coin's trade (or its waiting opening orders) points Up.
 *
 * `closing` (Stop, a reduce-only rebalance): closes never depend on the server's read budget (engine rule). When the
 * table can't be read (429, budget), Harvest's share comes from the account's own fills alone: a trade whose opening fill
 * isn't in the last 30 days is unproven (throws). With the table, such a trade is Harvest's only when Harvest is its one
 * row; when Harvest is one of several rows on it, nothing is proven (throws: never sell the coins and leave a short).
 * Opening and adding stay fail closed on the table.
 */
async function perpCheck(deps: EngineDeps, perp: string, options: { closing?: boolean; share?: boolean; now?: number } = {}): Promise<PerpCheck> {
  const stateRead = loadAccountState(deps.info, deps.address, []);
  stateRead.catch(() => undefined); // awaited below; never an unhandled rejection while the table is read
  let rows: ModePosition[] | null = null;
  try {
    if (!deps.positions) throw new Error(CANT_CHECK_POSITIONS);
    const answer = await deps.positions();
    if (!Array.isArray(answer)) throw new Error(CANT_CHECK_POSITIONS);
    rows = answer;
  } catch (error) {
    if (!options.closing) throw error;
  }
  const { positions, openOrders } = await stateRead;
  const against = coinsAgainst([{ coin: perp, side: 'down' }], positions, openOrders)[0]?.message ?? null;
  const position = positions.find((p) => p.coin === perp && p.size !== 0)?.size ?? 0;
  const fromTable = rows !== null;
  if (!options.share || !position) return { short: 0, position, against, fromTable };
  const { shares, unattributed } = await loadShares(deps.info, deps.address, { coins: [perp], positions, rows: rows ?? [], now: options.now ?? Date.now() });
  if (unattributed.has(perp)) {
    if (!rows || rows.some((row) => row.coin === perp && row.mode === 'harvest')) throw new Error(CANT_CHECK_POSITIONS);
    return { short: 0, position, against, fromTable };
  }
  const share = ownShare(shares, perp, 'harvest', harvestGroupId(perp));
  return { short: share && share.size < 0 ? Math.abs(share.size) : 0, position, against, fromTable };
}

/**
 * Start (or add to) a Harvest: buy the coin on spot with half the amount, then open a 1× short sized to the coins
 * received. Refused before any order when: the network isn't allowed, the coin isn't hedgeable here, spot and perp
 * prices are more than 1% apart, the perp coin's trade (or its waiting opening orders) points Up, or the spot USDC
 * doesn't cover the purchase. Another product's short on the same coin is fine: Harvest adds its own share.
 */
export async function openHarvest(run: HedgeRunner, input: { token: string; totalUsd: number }): Promise<HedgeOutcome> {
  const minOrderUsd = run.minOrderUsd ?? 10;
  if (!(input.totalUsd >= HARVEST_MIN_USD)) return { tone: 'down', text: `From $${HARVEST_MIN_USD}` };
  let deps: EngineDeps;
  try {
    deps = await run.deps({ opening: true });
    assertNetwork(deps, { allowMainnet: run.allowMainnet });
  } catch (error) { return { tone: 'down', text: shortText(error, 'Couldn’t start. Try again') }; }

  let quote: Awaited<ReturnType<typeof readHedgeQuote>>;
  try {
    quote = await readHedgeQuote(deps.info, input.token);
    const gap = basis(quote.spotPx, quote.perpPx);
    if (gap === null || gap > MAX_BASIS) return { tone: 'down', text: 'Spot and perp prices are apart. Try later' };
    // Same direction only: a short on a coin whose trade (or its waiting orders) points Up is refused, before any order.
    const { against } = await perpCheck(deps, quote.link.perp);
    if (against) return { tone: 'down', text: against };
  } catch (error) { return { tone: 'down', text: shortText(error, 'Couldn’t check. Try again') }; }
  const { link } = quote;
  const spotUsd = harvestSplit(input.totalUsd).spotUsd;

  // One USDC balance for spot and perps (Hyperliquid's unified account): the trading key sets it, as the app already does
  // before HIP-3 orders. Then the USDC must cover BOTH legs (purchase with its slippage, the short's margin, fees) before
  // anything is bought: a purchase whose short can't be paid for would leave the coins unhedged.
  await deps.ensureHip3?.().catch(() => undefined);
  let before: number;
  try {
    const [balances, mode] = await Promise.all([readSpotBalances(deps.info, deps.address), readAccountMode(deps.info, deps.address)]);
    const perpFreeUsd = UNIFIED_MODES.has(mode) ? null : await readPerpWithdrawable(deps.info, deps.address);
    if (!harvestFundsOk({ mode, spotFreeUsd: freeUsdc(balances), perpFreeUsd, totalUsd: input.totalUsd, spotSlippage: SPOT_SLIPPAGE })) {
      return { tone: 'down', text: 'Not enough USDC on Hyperliquid' };
    }
    before = tokenBalance(balances, link.tokenIndex);
  } catch (error) { return { tone: 'down', text: shortText(error, 'Couldn’t read your balance. Try again') }; }

  const groupId = harvestGroupId(link.perp);
  let spot: SpotOrderResult;
  try {
    spot = await sendSpotOrder(deps, { link, side: 'buy', size: spotUsd / quote.spotPx, refPx: quote.spotPx, groupId }, { allowMainnet: run.allowMainnet, random: run.random, sleep: run.sleep });
  } catch (error) { return { tone: 'down', text: shortText(error, 'Couldn’t buy. Try again') }; }
  // An unknown outcome may have bought the coins: send the user to look (the page shows Harvest's tagged coins).
  if (spot.status !== 'filled') return { tone: 'down', text: spot.message === NOT_CONFIRMED ? `${coinTicker(link.perp)} purchase not confirmed: check Harvest` : friendlyError(spot.message), spot };

  const after = await readSpotBalances(deps.info, deps.address).then((balances) => tokenBalance(balances, link.tokenIndex)).catch(() => null);
  const coins = receivedCoins(spot.size, before, after);
  const plan = harvestShortPlan(link.perp, coins, link.perpSzDecimals);
  const ticker = coinTicker(link.perp);
  // From here the coins are bought: any failure of the short leaves them UNHEDGED, and the line says so plainly (the page
  // then offers "Open the short" or Stop, which sells Harvest's coins).
  const unhedged = (why: string) => `${ticker} bought, not hedged: ${why}`;
  if (!plan || (plan.legs[0].size ?? 0) * quote.perpPx < minOrderUsd) return { tone: 'down', text: unhedged('hedge under $10'), spot };
  let short: PlanResult;
  try { short = await run.submit(plan); } catch (error) {
    return { tone: 'down', text: unhedged(shortText(error, 'hedge not sent').toLowerCase()), spot };
  }
  const line = shortLine(short);
  const planned = plan.legs[0].size ?? 0;
  const leg0 = short.legs[0];
  const shorted = leg0?.status === 'filled' ? (leg0.size == null ? planned : Math.abs(Number(leg0.size) || 0)) : 0;
  if (line.ok && shorted < planned * 0.95) return { tone: 'none', text: `${ticker} bought, partly hedged: Rebalance`, spot, short };
  if (line.ok) return { tone: 'up', text: `Harvesting ${ticker}${short.network === 'testnet' ? ' · testnet' : ''}`, spot, short };
  if (line.unknown) return { tone: 'down', text: `${ticker} bought, hedge not confirmed: check Harvest`, spot, short };
  return { tone: 'down', text: unhedged(line.why), spot, short };
}

/**
 * Stop a Harvest: close Harvest's short SHARE (engine, reduce-only, sized to the share), check it is gone, then sell
 * Harvest's own spot coins. If the share isn't fully closed, the coins are kept (never left short without the coins).
 * `since`: where Harvest's spot buys start (harvest.ts harvestFillsSince). Other products' shares of the coin stay.
 *
 * Never blocked by the server's read budget: without the table, the share comes from the account's own fills
 * (perpCheck `closing`). When Harvest holds no short any more, only its own leftover tagged coins are sold.
 */
export async function stopHarvest(run: HedgeRunner, input: { token: string; since: number }): Promise<HedgeOutcome> {
  let deps: EngineDeps;
  try {
    deps = await run.deps({ opening: false });
    assertNetwork(deps, { allowMainnet: run.allowMainnet });
  } catch (error) { return { tone: 'down', text: shortText(error, 'Couldn’t stop. Try again') }; }
  let quote: Awaited<ReturnType<typeof readHedgeQuote>>;
  let check: PerpCheck;
  try {
    quote = await readHedgeQuote(deps.info, input.token);
    check = await perpCheck(deps, quote.link.perp, { closing: true, share: true, now: run.now?.() });
  } catch (error) { return { tone: 'down', text: shortText(error, 'Couldn’t check. Try again') }; }
  const { link } = quote;
  const ticker = coinTicker(link.perp);
  const shortSize = check.short;

  let short: PlanResult | undefined;
  if (shortSize > 0) {
    const plan = harvestCloseShortPlan(link.perp, shortSize)!;
    try { short = await run.submit(plan); } catch (error) { return { tone: 'down', text: shortText(error, 'Couldn’t close the hedge. Try again') }; }
    const left = await loadPositions(deps.info, deps.address, []).then((list) => list.find((p) => p.coin === link.perp)?.size ?? 0).catch(() => null);
    if (left === null) return { tone: 'down', text: 'Couldn’t check the close: coins kept', short };
    // What other products hold short stays; more than that (less half a lot) means Harvest's share isn't all gone.
    const others = Math.max(0, -check.position - shortSize);
    if (Math.max(0, -left) > others + 10 ** -link.perpSzDecimals / 2) return { tone: 'down', text: `Hedge not fully closed: ${ticker} kept`, short };
  }

  let held: number;
  try {
    const [fills, balances] = await Promise.all([loadFillsSince(deps.info, deps.address, input.since), readSpotBalances(deps.info, deps.address)]);
    held = harvestSpotHeld(fills as unknown as SpotFill[], link, deps.address, tokenBalance(balances, link.tokenIndex));
  } catch {
    return { tone: 'none', text: shortSize > 0 ? `Hedge closed · couldn’t check ${link.token}: try Stop again` : `Couldn’t check ${link.token}. Try again`, short };
  }
  if (held * quote.spotPx < SPOT_MIN_USDC) {
    return held > 0
      ? { tone: 'none', text: `${shortSize > 0 ? 'Hedge closed · ' : ''}${link.token} left under $${SPOT_MIN_USDC}`, short }
      : { tone: shortSize > 0 ? 'up' : 'none', text: shortSize > 0 ? 'Harvest stopped' : 'Nothing to stop', short };
  }
  let sold: SpotOrderResult;
  try {
    sold = await sendSpotOrder(deps, { link, side: 'sell', size: held, refPx: quote.spotPx, groupId: harvestGroupId(link.perp) }, { allowMainnet: run.allowMainnet, random: run.random, sleep: run.sleep });
  } catch (error) { return { tone: 'none', text: `Hedge closed · ${shortText(error, 'sale not sent')}`, short }; }
  if (sold.status === 'filled') {
    // An IOC sale may fill in part: what is left (over the minimum) needs another Stop.
    const left = floorSize(held, link.spotSzDecimals) - Math.max(0, sold.size);
    if (left * quote.spotPx >= SPOT_MIN_USDC) return { tone: 'none', text: `Hedge closed · part of ${link.token} sold: Stop again`, short, sold };
    return { tone: 'up', text: `Harvest stopped${(short?.network ?? deps.network) === 'testnet' ? ' · testnet' : ''}`, short, sold };
  }
  return { tone: 'none', text: `Hedge closed · ${link.token} not sold: ${friendlyError(sold.message)}`, short, sold };
}

/**
 * Rebalance: bring Harvest's short SHARE back in line with its spot coins (more short when the spot leg is bigger, less
 * when it is smaller). The spot leg is never touched here. Fresh reads; refused on anything unreadable, except the
 * server's table for a reduce-only step (the share then comes from the account's own fills, perpCheck `closing`).
 */
export async function rebalanceHarvest(run: HedgeRunner, input: { token: string; since: number }): Promise<HedgeOutcome> {
  const minOrderUsd = run.minOrderUsd ?? 10;
  let deps: EngineDeps;
  try {
    deps = await run.deps({ opening: false });
    assertNetwork(deps, { allowMainnet: run.allowMainnet });
  } catch (error) { return { tone: 'down', text: shortText(error, 'Couldn’t rebalance. Try again') }; }
  let plan: OrderPlan | null;
  try {
    const quote = await readHedgeQuote(deps.info, input.token);
    // Shrinking the short is a close (never blocked by the server's read budget); growing it opens (needs the table).
    const check = await perpCheck(deps, quote.link.perp, { closing: true, share: true, now: run.now?.() });
    const [fills, balances] = await Promise.all([loadFillsSince(deps.info, deps.address, input.since), readSpotBalances(deps.info, deps.address)]);
    const spot = harvestSpotHeld(fills as unknown as SpotFill[], quote.link, deps.address, tokenBalance(balances, quote.link.tokenIndex));
    const fix = shortFix({ target: spot, short: check.short, price: quote.perpPx, perpSzDecimals: quote.link.perpSzDecimals, minOrderUsd });
    if (fix.kind === 'too-small') return { tone: 'none', text: 'Difference under the $10 minimum' };
    // Shrinking the hedge needs proof of where Harvest's coins went: with no Harvest-tagged fill on this pair in the read
    // (fills out of the window, or tags missing), "0 coins" is unknown, not zero — never unhedge on that.
    const tagged = (fills as unknown as SpotFill[]).some((fill) => fill?.coin === quote.link.pair && parseCloid(fill.cloid ?? null, deps.address)?.mode === 'harvest');
    if (fix.kind === 'reduce' && !tagged) return { tone: 'down', text: 'Couldn’t find Harvest’s coins. Try again' };
    if (fix.kind === 'add' && !check.fromTable) return { tone: 'down', text: shortText(CANT_CHECK_POSITIONS, 'Couldn’t check. Try again') };
    if (fix.kind === 'add' && check.against) return { tone: 'down', text: check.against };
    plan = buildResizePlan('harvest', quote.link.perp, fix, harvestGroupId(quote.link.perp));
  } catch (error) { return { tone: 'down', text: shortText(error, 'Couldn’t check. Try again') }; }
  if (!plan) return { tone: 'none', text: 'Legs already match' };
  try {
    const result = await run.submit(plan);
    const line = shortLine(result);
    return line.ok ? { tone: 'up', text: 'Rebalanced', short: result } : { tone: 'down', text: line.why, short: result };
  } catch (error) { return { tone: 'down', text: shortText(error, 'Couldn’t rebalance. Try again') }; }
}
