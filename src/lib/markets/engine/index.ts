/**
 * F3 order engine (Markets plan §6.3, P0b): one API for every mode. Modes build an OrderPlan (types.ts); the engine
 * validates and sizes it (plan.ts), computes each coin's shares from the fills (shares.ts), decides each leg
 * (ownership.ts), tags every order (tags.ts) and sends it through the caller's signer (execute.ts). See
 * docs/markets-engine.md and docs/phase1-shares-design.md.
 */
export type * from './types';
export {
  CLOID_MARKER, MODE_CODES, cloidCheck, defaultRandom, isOurCloid, makeCloid, modeOfCloid, newGroupId, normalizeGroupId, parseCloid,
  type Cloid, type CloidParts, type RandomBytes,
} from './tags';
export {
  DEFAULT_SLIPPAGE_BPS, MAX_LEGS, MAX_RESTING_PER_COIN, MAX_SLIPPAGE_BPS, TRIGGER_SLIPPAGE, callPlan, clampLeverage, closePlan, hip3Dex,
  legIsOpening, packsPlanFromBucket, prepareLeg, splitMargin, triggerFromEntry, validatePlan,
  type EngineMarket, type OrderWire, type PrepareContext, type PreparedLeg,
} from './plan';
export {
  ADDS_NOT_CLOSES, FILLS_PAGE, FillsIncompleteError, dexesOnNetwork, GROUPED_MODES, HL_FILL_HISTORY_CAP, MAX_FILL_PAGES, NO_SHARE, ROW_GRACE_MS, UNKNOWN_FILLS_MS, cancelOrdersFirst, coinLabel, coinOwners, coinsAgainst, coinsInUse, fillsWindowStart, legacyTpslMessage, legDecision, openingFills, readFillsPaged, reconcile, wrongSideMessage,
  type CoinOwner, type HlFill, type HlOpenOrder, type HlPosition, type LegDecision,
} from './ownership';
export { computeShares, fillOpens, orderFills, ownShare, shareKey, shareOf, sharesOf, sharesSide, type Share, type SharesByCoin } from './shares';
export {
  BUILDER_SKIPPED, CANT_CHECK_GROUP, LEVERAGE_NOT_SET, LINKED_FILL_SHARE, NOT_CONFIRMED, PlanError, STATUS_RETRY_MS, assertNetwork, cancelGroup, closeGroup, crossMarginMessage, engineBuilder, executePlan, loadAccountState, loadEngineMarkets, loadFillsSince, loadPositions, loadShares, marginNotAdded, networkDexes,
  sdkExchange, sdkInfo, spendFreeOnFill, type AccountOrder, type BuilderQuery, type ExecuteOptions, type NetworkExchange, type NetworkInfo,
} from './execute';
