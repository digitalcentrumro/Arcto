# Markets order engine (F3, P0b)

One way for every mode to place Hyperliquid orders (plan `docs/markets-plan-2026-12-05.md` §6.3, §8). Modes build an
`OrderPlan` (`src/lib/markets/engine/types.ts`); the engine does the rest. Modes never call Hyperliquid order
endpoints directly.

## Files

| File | What |
|---|---|
| `src/lib/markets/engine/tags.ts` | cloids (16 bytes): `0xA7` marker · mode code · 7-byte group · leg · **4-byte nonce** · **2 address check bytes** (`keccak256(address ‖ bytes 0–13)[0:2]`). A cloid copied from another account never passes; a random cloid from another app passes about once in 2^24. `makeCloid`, `parseCloid(cloid, address)`, `newGroupId`, `normalizeGroupId` (any string → 14 hex). Mode codes are fixed forever (`MODE_CODES`). |
| `plan.ts` | Pure: `validatePlan` (garbage in → a refusal, never a TypeError), `splitMargin`, `prepareLeg` (size = margin × leverage ÷ price, today's `roundSize`/`roundPrice`, min per leg from the registry, IOC ± slippage, GTC/ALO, reduce-only, TP/SL), builders `packsPlanFromBucket`, `callPlan`, `closePlan`. |
| `ownership.ts` | Pure: who owns a coin (`coinOwners`), may a leg go (`legDecision`), server `reconcile`, paged fills reader `readFillsPaged`. |
| `execute.ts` | `executePlan(plan, deps, options)`, `closeGroup(mode, groupId, deps)`, `cancelGroup(mode, groupId, deps)`, `engineBuilder(...)`, SDK adapters `sdkExchange(client)`, `sdkInfo(transport)`. |
| `src/server/markets-positions.ts` | Table `pico_mode_positions` (own schema, additive), reconcile with Hyperliquid, `claimCoins`, `releaseClaims`, `recordFromCloid`, weight budget. |
| `src/pages/api/markets/positions.ts` | Route for the session address only (below). |

## Network (F11)

- Mainnet only with `{ allowMainnet: true }`; testnet first for anything new.
- The signer **and** the info API must both state their network (`exchange.isTestnet`, `info.isTestnet`: `sdkExchange` /
  `sdkInfo` copy it from the SDK transport) and match `deps.network`. Missing or different → refused before any read.
- **Host check**: `sdkExchange` / `sdkInfo` also copy the transport's `apiUrl`; when set, its host must be
  `deps.network`'s (`api.hyperliquid-testnet.xyz` / `api.hyperliquid.xyz`, from `src/lib/markets/network.ts`). A
  transport flagged testnet but pointed at the mainnet host (or any other host) → refused before any read.
- **No vaults**: `sdkExchange` refuses (when built and on every send) a client with `defaultVaultAddress` or a
  `multiSigUser`, and any action carrying `vaultAddress`: every order is for the signed-in account itself.
- **HIP-3 dexes per network**: a configured dex the network doesn't have is never read (`io` answers HTTP 500 on
  testnet). The engine filters every dex list (the plan's dexes, `deps.dexes ?? HIP3_DEXES` in closeGroup/cancelGroup,
  the re-read after a close) by `perpDexs` (`networkDexes`, one weight-20 read per info API, cached 10 minutes; an
  unreadable answer throws); the server does the same in `markets-positions.ts` (`knownDexes`, one budget unit, cached
  10 minutes per network). The browser's own account/market reads outside the engine (lib/hyperliquid.ts callers, e.g.
  engine-client's account view) still use `HIP3_DEXES` as configured: set `PUBLIC_HIP3_DEXES=xyz` on a testnet build.
- `deps.markets` (asset ids, prices) must come from the same network; the engine can't check it.
- The route needs `network` on every call (GET `?network=`, POST body `network`): missing or invalid → **400** (no
  mainnet default). The engine's `deps.claim` / `deps.release` callers add it.

## Ownership: one coin, one mode per account

Hyperliquid keeps one position per coin and a TP/SL acts on the whole position, so a coin held by one mode is never
touched by another, and a position opened outside the app ("other") is never touched at all (not even closed).

- A held coin is attributed by the **fill that opened it** (userFillsByTime from 1 s before its row; 30 days back with no
  row): a matching row → the row; our cloid → that mode; anything else → `other`.
- No opening fill in the read: a row → its mode, **except a `claim` row** (claim-first, never confirmed): its order never
  opened this position → `other`.
- No position: our tagged opening orders claim the coin for their mode + group (Steps); untagged opening orders →
  `other` — **any order that isn't reduce-only counts as opening, triggers included**; a fresh row (< 60 s) holds it;
  reduce-only orders (leftover TP/SL, closes) never claim.
- **Grouped modes** (Packs, Rivals, Steps, Blend) share a coin only within one group: opening, closing and TP/SL legs on a
  coin another group holds are `in-use`. Closes and TP/SL go only on the mode's own position, in the closing direction.
- **Same mode, two tabs**: a fresh table row with no position yet (a claim) of another group of the same mode is in use,
  unless the plan is that group. The server refuses the second claim too (below).

## Fills reads (paged, fail closed)

`userFillsByTime` returns at most **2,000** fills per call, oldest first. Both readers (engine `loadFillsSince`, server
reconcile and record) page from the last fill's time until a page has fewer than 2,000 (duplicates at the boundary
millisecond are dropped by `tid`). Past **5 pages**, at Hyperliquid's **10,000-fill** history, or with a full page that
makes no progress, the read **throws**: `executePlan` is refused, the server reconcile writes nothing and keeps the
previous view (or answers 502 without one).

## executePlan, step by step

1. `validatePlan`; network guard; **plans with opening legs need `deps.claim`** (refused without).
2. Read markets, positions and open orders (main dex + the plan's HIP-3 dexes), the table (`deps.positions`) and — when a
   plan coin is held — the fills. Decide each leg: `skipped / in-use / ownerMode`, `below-minimum`, `not-listed`,
   `region`, or an error (`no-position`, `wrong-side`). Anything unreadable throws — **except the table for a plan with
   no opening legs** (closes, TP/SL): it goes on with no rows and ownership comes from the fills alone (our cloid of
   this mode/group in the opening fill; anything else stays `other`), so our own server's read budget never blocks a
   close. **Region** (`deps.allowedCoin`) applies to **opening legs only** (a throw = not allowed); closes and TP/SL on an
   open position always go.
3. **Claim-first**: free coins are reserved on the server (`deps.claim`; the table's unique index is the lock). Refused
   coins are skipped as in use; a claim that can't be made at all skips its legs.
4. **Leftover rule**: on a coin that opens from nothing, our own leftover reduce-only orders (address-checked cloids) are
   cancelled first; untagged or other-app reduce-only orders refuse the leg: "Cancel the open orders on {coin} first."
   (never cancelled for them).
5. Isolated leverage (`updateLeverage isCross:false`, only an `ok` answer counts) on every coin that opens, before any
   order. On an add it also changes the existing position's leverage (one leverage per coin on Hyperliquid). Refused →
   the coin's opening legs get `Leverage not set.` (linked: `Not sent: {coin} leverage not set.`).
6. One order action per leg (a linked pair: both in ONE action), each with its cloid and the builder fee (`deps.builder`
   is wrapped: a throw or a malformed answer = no builder, never a failed order; `engineBuilder` catches its own storage
   errors). An order with no answer is looked up by cloid (`orderStatus`), asked again after **1.5 s**; Hyperliquid
   still doesn't know it → "Not placed."; `orderStatus` itself fails, or an answer we can't read → **"Not confirmed."**
   (`NOT_CONFIRMED`) and the warning "{coin} not confirmed" — in a linked batch an unknown cloid stays "Not confirmed."
   and the account check decides. Ended without a fill → `Not filled.`. **Action-level refusals** (`{status:'err'}`):
   one naming the builder (approval revoked, fee above it) → the same action (same cloids) is sent once more without
   the builder, warning `Builder fee skipped`; any other → every order of the action gets that text (≤ 80 characters)
   as its error, no lookups.
7. **Linked plans** (Rivals, `linkedClose`): one opening leg per coin (validatePlan refuses more), opening legs are
   market orders only; a leg refused before sending stops the
   whole plan. A leg counts as open only at **≥ 99%** of its size; otherwise every filled amount is closed again (2%,
   then 5% slippage), the account is **read again** to verify the undo, what is still open is closed once more, and
   whatever is left (or can't be checked) is returned in `unbalanced` — the UI must say so ("Couldn't undo: close BTC").
8. Claims whose coin got nothing are released (`deps.release`). Holding = filled, resting, **placed**
   (`waitingForFill` / `waitingForTrigger`), **not confirmed**, or unbalanced: those keep the claim (reconcile drops an
   unused one after a minute).
9. **TP/SL** last, per coin: sized to the position after this plan's fills, re-priced from the entry (`pnlUsd` for Calls,
   `move` for Packs). A target on the losing side of the mark or a stop on the winning side is refused. **New first,
   then cancel**: only our own older ones of that kind (same mode and group) are cancelled, and only once the new one is
   placed; a failed new one leaves the old one (or warns "BTC unprotected").

Side effects after sending (`noteOrders`, `rememberLeverage` — browser storage — and `deps.onFill`) are wrapped: a
throw there never stops results, claim release or TP/SL placement.

### Free start

- `deps.onFill` spends the free start by what filled, and by a **resting** opening order's value when it is placed
  (`resting: true`), so a ladder can't use the same free amount twice.
- In a linked batch the builder fee is priced leg after leg: each leg's `BuilderQuery.freeUsedUsd` is what the earlier
  legs of that action already use; `engineBuilder` takes it off the free start left.

## closeGroup / cancelGroup

`closeGroup(mode, groupId, deps)`, in this order:
0. the group's coins: its table rows (`deps.positions`) **plus every coin it has tagged orders on, plus every held coin
   the table says nothing about** (no table, or no row at all for the coin — a stale view) whose opening fill carries
   this mode + group (an incomplete fills read throws). No table and positions whose opening fill can't be found →
   `Couldn’t check this group. Try again.` (instead of "Nothing open");
1. cancel the group's resting **opening** orders (nothing new opens while closing);
2. close **every open position on those coins** in full with reduce-only IOC orders (`executePlan` re-checks ownership
   against the fills, so a position someone else or another group holds now is skipped `in-use` and left alone);
3. read the positions again (dexes of ALL the coins), then cancel the group's TP/SL **only on coins with no position
   left, nobody else holding them, and every entry order cancelled**. A reduce-only order on a coin that still has a
   position is never cancelled ("{coin} not fully closed"; with no TP/SL: "{coin} unprotected: not fully closed"); a
   coin with an entry order still resting keeps its TP/SL (with none: "{coin} unprotected: order still open"). When the
   re-read fails, every TP/SL on a coin held before stays (`Couldn’t check the close: look at your positions`).

`cancelGroup(mode, groupId, deps)` cancels **only** our tagged resting orders (address-checked cloids) of that mode +
group on every dex the app shows, leaves positions open, same network guard, and releases the claims of the group's
coins that hold no position. A coin whose position stays open after its group TP/SL were cancelled, with no reduce-only
order left on it, gets "{coin} unprotected".

Both answer a `PlanResult` with `cancelled` and `warnings`. Cancel answers that say the order is already gone (filled,
cancelled, never placed) count as done.

## Warnings (stable, one line each — the UI shows `result.warnings` as is)

`{coin}` is the coin without its dex prefix (`GOLD` for `xyz:GOLD`); `{n}` a count.

| Warning | When |
|---|---|
| `{coin} not confirmed` | An order's outcome is unknown (send threw/timed out and `orderStatus` couldn't settle it, or an unreadable answer); it may be on the book or filled. The leg's message is `Not confirmed.` (linked: `Couldn’t confirm: check {coin}`). |
| `{coin} unprotected: target not set` / `{coin} unprotected: stop not set` | A new TP/SL failed and the coin had no older one of that kind. |
| `Old target on {coin} not removed` / `Old stop on {coin} not removed` | The new TP/SL is placed; cancelling the older one failed. |
| `{coin} not fully closed` | closeGroup: the coin is still open; its TP/SL are kept. |
| `{coin} unprotected: not fully closed` | closeGroup: the coin is still open and has no TP/SL of the group. |
| `{coin} unprotected: order still open` | closeGroup: an entry order couldn't be cancelled and the coin has no TP/SL. |
| `{coin} unprotected` | cancelGroup: the position stays open and its TP/SL were cancelled. |
| `{n} resting order(s) not cancelled` | closeGroup / cancelGroup: some cancels didn't go through. |
| `Nothing open in this group.` / `Nothing to cancel in this group.` | closeGroup / cancelGroup found nothing. |
| `Couldn’t check the undo: look at your positions` | Linked plan: the account couldn't be read after an undo. |
| `Couldn’t reserve the coins. Try again.` | The claim request failed (legs skipped as in use). |
| `Some coins stay reserved for a minute.` | Releasing claims failed (sync throws included). |
| `Builder fee skipped` | Hyperliquid refused an action over its builder fee; it was sent again without it. |
| `Couldn’t check the close: look at your positions` | closeGroup couldn't read the positions after closing; every TP/SL on a coin held before was kept. |
| `Couldn’t check this group. Try again.` | closeGroup with no table found positions whose opening fill it can't see. |

Leg messages the UI may match (stable): `Not confirmed.`, `Not placed.`, `Not filled.`, `Leverage not set.`,
`Not sent: {coin} leverage not set.`, `Not sent: the other side can’t open.`, `Undone: the other side didn’t open.`,
`Couldn’t undo: close {coin}`, `Couldn’t confirm: check {coin}`, `Cancel the open orders on {coin} first.`,
`Not set: the trade didn’t open.`.

**engine-client (browser)**: no feature switches (owner, 5 Dec 2026: everything built is live); every built mode trades.
The only gate is `ENGINE_MAINNET_ALLOWED = false` (testnet first); a plan for another mode is refused.

## Server: table and route

The server never trusts the client: cloids must be ours for the **session** address (check bytes); the mode and group
come from the cloid.

| Call | What |
|---|---|
| `GET ?network=` | `{ network, positions: ModePosition[] }`, reconciled with Hyperliquid. Cached **20 s** per address + network; at most **8 reconciles a minute per account** (both networks together); past that the last view. |
| `POST {action:'claim', network, claims:[{coin, cloid}]}` | Claim-first, before any order. Refused: another mode or "other" holds the coin; another group of a grouped mode; a **fresh row (< 60 s, any source: claim, fill, resting) of another group of the same mode** (second tab); a cloid of a mode that doesn't trade. |
| `POST {action:'release', network, cloids}` | Closes this account's claim rows with these cloids (never confirmed rows). |
| `POST {action:'record', network, cloid}` | After a fill or a resting order: looked up on Hyperliquid (`orderStatus`, then fills); only opening orders placed in the last 10 minutes whose position this plan opened (or an add to the mode's own row), or that rest. At most **10 a minute** per account. |
| `POST {action:'close'\|'sync', network}` | Reconcile now. |

Every reconcile closes rows whose position and resting orders are gone, drops claims older than a minute that never
filled, and gives positions found through their opening fill a row (their mode, or `other` with the fill's time). Fills
are read when the positions snapshot (coin, size **and entry price**) changed, when **a held coin has no row**, or when
asked; never on a dex the network doesn't have.

**Weight budget**: reconciles (GET, claim, record) and record's own reads take units of 20 weight from a per-account
budget (12/min) and a global one (all instances, Redis): **30 units a minute and 13 in any 30 s window** (no 10 s
slices, so a burst of closes/claims isn't starved; any 60 s stretch touches at most three 30 s windows: 39 units = 780
weight worst case), next to the archive's 240. `perpDexs` (dex filter) → 1 unit, at most once per 10 minutes per
network and instance. Charges follow Hyperliquid's weights: positions (2 per dex) and orderStatus (2) → 1 unit;
`frontendOpenOrders` → 1 unit per dex; each `userFillsByTime` page → 1 unit before it plus ceil(fills ÷ 400) after it
(1 weight per 20 fills; a full page = 6). `record` takes 1 unit (orderStatus + the order's own dex only) plus its fills
pages. Refused → the last view, or 429. Hyperliquid answering **429** → the route answers 429 and this file backs off
15 s. **Closes never depend on this budget**: the engine goes on without the table for plans with no opening legs, and
closeGroup falls back to the fills.

**Join key**: a fills reconcile (claim/record clearing a stale row) runs under its own in-flight key and never joins a
plain reconcile already running (which reads no fills); its view then becomes the cached one.

## Wiring (browser)

```ts
const transport = new HttpTransport({ isTestnet });
const network = isTestnet ? 'testnet' : 'mainnet';
const post = (body: object) => fetch('/api/markets/positions', { method: 'POST', body: JSON.stringify({ ...body, network }) }).then((r) => r.json());
const deps: EngineDeps = {
  address, network,
  exchange: sdkExchange(new ExchangeClient({ transport, wallet: agentAccount })),
  info: sdkInfo(transport),
  markets: async (coins) => /* page markets of THIS network → EngineMarket {coin, asset, dex, szDecimals, maxLeverage, markPx, growthMode} */,
  positions: async () => (await fetch(`/api/markets/positions?network=${network}`).then((r) => r.json())).positions,
  claim: (claims) => post({ action: 'claim', claims }),
  release: async (cloids) => { await post({ action: 'release', cloids }); },
  builder: engineBuilder({ approvedTenths, freeLeftUsd: freePerpsLeft }),
  onFill: spendFreeOnFill,
  ensureHip3: () => ensureDexAbstraction(address),
};
const result = await executePlan(plan, deps, { allowMainnet: network === 'mainnet' && modeIsLive });
// then, for each filled/resting opening leg: post({ action: 'record', cloid })
```

## Examples

```ts
// Calls: 5× Up on ETH with $20, goal +$10 / floor −$8 (TP/SL re-priced from the fill)
callPlan({ coin: 'ETH', side: 'up', marginUsd: 20, leverage: 5, goal: { usd: 10, px: 3150 }, floor: { usd: 8, px: 2880 } });
// Packs: today's BucketPlan as is
packsPlanFromBucket(planBucket({ legs, isLong: true, stake: 100, pace: 'steady', targetPct: 25, stopPct: 20 }), { groupId: newGroupId() });
// Rivals: back BTC vs ETH, $50, 3×, linked
{ mode: 'rivals', groupId: newGroupId(), linkedClose: true, legs: [
  { coin: 'BTC', side: 'up', marginUsd: 25, leverage: 3, order: { type: 'market' } },
  { coin: 'ETH', side: 'down', marginUsd: 25, leverage: 3, order: { type: 'market' } } ] }
// Steps: buy the dip in 3 resting steps
{ mode: 'steps', groupId, legs: [2900, 2800, 2700].map((price) => ({ coin: 'ETH', side: 'up', size: 0.01, leverage: 2, order: { type: 'limit', price } })) }
// Close a group (cancel entries, close positions, then cancel TP/SL) / stop a ladder (positions stay)
await closeGroup('rivals', groupId, deps);
await cancelGroup('steps', groupId, deps);
```

## Verify on testnet (not provable with mocks)

cloids on every order kind (IOC, GTC, ALO, `positionTpsl` triggers) and in `userFillsByTime` / `frontendOpenOrders` /
`orderStatus` (incl. HIP-3 coins); `orderStatus` by cloid for orders placed by an agent key and how soon it knows a new
cloid; the exact cancel error text for an order already gone; whether HL's $10 minimum exempts reduce-only partial
closes; `updateLeverage` isolated on a coin with an open position; HIP-3 `clearinghouseState` coin names (`xyz:GOLD`);
`tid` present on every fill (paging de-duplication); request weights (fills per-item charge); whether position TP/SL
orders are cancelled by Hyperliquid when the position closes (closeGroup keeps them on coins with an entry order still
resting); closeGroup's fills fallback on a real account (30-day read cost); the exact `apiUrl` the SDK transport
exposes (`HttpTransport.apiUrl`, string or URL); `perpDexs` names on testnet (is `io` absent, `xyz` present?) and the action-level `{status:'err'}` text when
the builder approval is missing (the retry matches /builder/i).
