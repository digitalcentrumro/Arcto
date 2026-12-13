import { decodeEventLog, isAddress } from 'viem';
import { ESCROW_ABI } from '../lib/treat/client';
import { TREAT_MAX_USD, TREAT_MIN_USD } from '../lib/treat/config';
import { capLine, recordGift, TREAT_DAILY_CAP_USD, TreatError, type TreatDeps, type TreatRow } from './markets-treat';
import { RelayRefused, type EscrowCall } from './treat-relayer';

/**
 * Gifts without HYPE (TreatEscrow v2): what the relayer sends for a signed-in user. Users only sign; the server checks
 * the request, simulates it (a refusal costs nothing) and sends it with Arcto's relayer key. The contract decides where
 * money goes: the relayer can only carry out what the user's (or the claim key's) signature says.
 *
 * `who.wallet`: the session's wallet (the Space in use) — it signs, gives, claims and receives.
 * `who.account`: the account it belongs to — the daily gift cap and the free-gas allowance count per account.
 *
 * After anything was sent and something went wrong (a revert, a replaced transaction, a timeout, a restart), the answer
 * comes from the chain, never from a guess: a gift that exists is found and recorded (security review, 7 Dec 2026).
 */
export type Who = { wallet: string; account: string };

/** HYPE the relayer may send one giver for one HyperCore → HyperEVM move, at most. */
export const SPONSOR_MAX_HYPE = 0.002;
/** Free-gas top-ups: one per quote, at most this many per account a day and for everyone together (database-counted);
 *  a new one only once the account's last top-up was followed by a gift. */
export const SPONSOR_PER_ACCOUNT_DAY = 5;
export const SPONSOR_ALL_DAY = 500;
/** "Move to trading balance" relays per account per day. */
export const MOVES_PER_ACCOUNT_DAY = 5;
/** A failed automatic return waits this long before the worker tries that gift again. */
export const RETURN_RETRY_MS = 60 * 60_000;
/** Pending claim keys one "find" may look up. */
export const FIND_MAX = 20;
const DAY_S = 86_400;
/** Below a cent there is nothing worth moving (rounding dust). */
export const MOVE_MIN_UNITS = 10_000n;
const MOVE_MAX_UNITS = 10_000_000_000n;

const REFUSALS: Record<string, string> = {
  BadSignature: 'This link doesn’t match the gift.',
  BadRecipient: 'This link doesn’t match the gift.',
  NotOpen: 'This gift is no longer open.',
  Expired: 'This gift expired.',
  NotExpired: 'You can take it back after 7 days.',
  NotGiver: 'Only the giver can take it back.',
  BadAmount: `Pick $${TREAT_MIN_USD} to $${TREAT_MAX_USD}.`,
  BadKey: 'Couldn’t make the gift. Nothing moved.',
  TransferFailed: 'Your USDC isn’t on HyperEVM yet, or the signature ran out. Try again.',
  DepositFailed: 'Hyperliquid didn’t take the deposit. Nothing moved: try again later.',
  gas: 'Network fees are unusually high. Try again later.',
};
/** After something was sent: we don't know what happened yet, so say so (never "nothing moved"). */
const UNSURE = 'Still checking with the network. Look at your gifts in a minute before trying again.';

/** A refusal as the one line the user sees; anything else is a real failure (the route answers 503). */
function refusal(error: unknown): never {
  if (error instanceof RelayRefused) throw new TreatError(error.broadcast ? UNSURE : REFUSALS[error.reason] ?? 'Couldn’t do that. Nothing moved.', error.broadcast ? 503 : 409);
  throw error;
}
/** Certain nothing was sent: a refusal from simulation or the gas estimate. */
const nothingSent = (error: unknown) => error instanceof RelayRefused && !error.broadcast;

const uintText = (value: unknown, maxDigits: number): bigint | null =>
  (typeof value === 'string' && new RegExp(`^[0-9]{1,${maxDigits}}$`).test(value) ? BigInt(value) : null);
const isSignature = (value: unknown): value is `0x${string}` => typeof value === 'string' && /^0x[0-9a-fA-F]{130}$/.test(value);
const isBytes32 = (value: unknown): value is `0x${string}` => typeof value === 'string' && /^0x[0-9a-fA-F]{64}$/.test(value);
const keyAddress = (value: unknown) => (typeof value === 'string' && isAddress(value) && !/^0x0{40}$/i.test(value) ? (value.toLowerCase() as `0x${string}`) : null);
const giftId = (value: unknown) => {
  const text = String(value ?? '');
  if (!/^[1-9][0-9]{0,15}$/.test(text)) throw new TreatError('Invalid gift.');
  return BigInt(text);
};
function relayOf(deps: TreatDeps) {
  if (!deps.relay) throw new TreatError('Not available yet.', 503);
  return deps.relay;
}
/** The signed window: validAfter/validBefore as uints, refusing windows already over or absurdly long. */
function windowOf(body: Record<string, unknown>, deps: TreatDeps) {
  const validAfter = uintText(body.validAfter, 20);
  const validBefore = uintText(body.validBefore, 20);
  const nowS = BigInt(Math.floor(deps.now() / 1000));
  if (validAfter == null || validBefore == null || validBefore <= nowS + 30n || validBefore > nowS + 7_200n) throw new TreatError('The signature ran out. Try again.');
  return { validAfter, validBefore };
}
/** Gifts are for plain wallets: a contract giver could make returns land where nobody can use them. */
async function plainWallet(deps: TreatDeps, address: string) {
  if (await relayOf(deps).hasCode(address as `0x${string}`)) throw new TreatError('Gifts work with your Arcto wallet only.', 403);
}

/** The row as the chain says it is now (state and, when claimed, who got it: `claimer` when the relay just paid them). */
async function syncRow(deps: TreatDeps, id: bigint, claimer?: string): Promise<TreatRow | null> {
  const row = await deps.store.get(deps.network, id.toString()).catch(() => null);
  if (!row) return null;
  const gift = await deps.gift(id).catch(() => null);
  if (!gift || gift.state === 'none') return row;
  const claimedBy = gift.state !== 'claimed' ? null : claimer?.toLowerCase() ?? await deps.claimedBy(id).catch(() => null);
  const next: TreatRow = { ...row, state: gift.state, claimedBy, updatedAt: deps.now(), ...(gift.state === 'claimed' && claimer ? { claimedAt: deps.now() } : {}) };
  await deps.store.upsert(next).catch(() => undefined);
  return next;
}

/** Records a gift found on-chain for this wallet; true when the record stuck (else the client records it later). */
async function recordFound(who: Who, id: bigint, deps: TreatDeps) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try { await recordGift(who.wallet, id.toString(), deps, who.account); return true; } catch { /* once more */ }
  }
  return false;
}

/**
 * Before the giver's HyperCore → HyperEVM move: Hyperliquid charges it in HYPE from the giver's spot balance, so the
 * relayer tops that up (a tiny amount) when it is short. Only for a real gift about to be made: one top-up per unused
 * quote, the USDC must be on HyperCore and missing on HyperEVM, and the database counts the daily allowances.
 */
export async function sponsorTransferGas(who: Who, deps: TreatDeps): Promise<{ sent: number }> {
  const relay = relayOf(deps);
  await deps.store.ensureSchema();
  const usd = await deps.store.pendingQuote({ account: who.account, network: deps.network, now: deps.now() });
  if (usd == null) throw new TreatError('Check today’s gift limit first.', 409);
  const wallet = who.wallet as `0x${string}`;
  const shortUnits = BigInt(Math.round(usd * 1e6)) - (await relay.evmUsdc(wallet));
  if (shortUnits <= 0n) return { sent: 0 };
  if ((await relay.tradingUsdc(wallet)) < Number(shortUnits) / 1e6) throw new TreatError('Not enough USDC in your trading balance for this gift.', 409);
  const need = await relay.transferGasHype();
  if (!(need > 0) || need * 2 > SPONSOR_MAX_HYPE) throw new TreatError(REFUSALS.gas, 503);
  const have = await relay.coreHype(wallet);
  if (have >= need * 1.5) return { sent: 0 };
  const granted = await deps.store.sponsorTake({ account: who.account, network: deps.network, now: deps.now(), perAccount: SPONSOR_PER_ACCOUNT_DAY, all: SPONSOR_ALL_DAY });
  if (granted === 'no-quote') throw new TreatError('Check today’s gift limit first.', 409);
  if (granted === 'account-limit') throw new TreatError('No more free network fees today. Try tomorrow.', 429);
  // A quote is free and needn't be used: without this, quote → top-up → no gift farmed HYPE (security review, 7 Dec 2026).
  if (granted === 'owed') throw new TreatError('Free network fees come back after you make the gift you got them for.', 409);
  if (granted === 'busy') throw new TreatError('Gifts are busy right now. Try later.', 503);
  const amount = Math.min(SPONSOR_MAX_HYPE, Math.max(need * 3 - have, need * 2));
  await relay.sendCoreHype(wallet, amount);
  return { sent: amount };
}

/** The giver's signed gift: the relayer sends createWithAuthorization, then the gift is recorded for the giver's list. */
export async function relayCreate(who: Who, body: Record<string, unknown>, deps: TreatDeps): Promise<{ id: string; expiresAt: number; recorded: boolean }> {
  const units = uintText(body.amount, 9);
  if (units == null || units % 10_000n !== 0n || units < BigInt(TREAT_MIN_USD) * 1_000_000n || units > BigInt(TREAT_MAX_USD) * 1_000_000n) throw new TreatError(REFUSALS.BadAmount);
  const claimKey = keyAddress(body.claimKey);
  if (!claimKey) throw new TreatError('Invalid gift.');
  if (!isSignature(body.signature)) throw new TreatError('Invalid signature.');
  const { validAfter, validBefore } = windowOf(body, deps);
  const relay = relayOf(deps);
  const giver = who.wallet as `0x${string}`;
  await plainWallet(deps, giver);
  const usd = Number(units) / 1e6;
  await deps.store.ensureSchema();
  // The daily cap, atomically: this create takes its quote's reservation (or a new one), so parallel creates can't share.
  const taken = await deps.store.take({ account: who.account, network: deps.network, usd, now: deps.now(), cap: TREAT_DAILY_CAP_USD });
  if (!taken.ok) throw new TreatError(capLine(taken.left), 429);
  let id: bigint | null = null;
  try {
    const sent = await relay.send({ functionName: 'createWithAuthorization', args: [giver, units, claimKey, validAfter, validBefore, body.signature] });
    for (const log of sent.logs) {
      try {
        const event = decodeEventLog({ abi: ESCROW_ABI, data: log.data, topics: log.topics });
        if (event.eventName === 'GiftCreated' && event.args.claimKey.toLowerCase() === claimKey && event.args.giver.toLowerCase() === giver) id = event.args.id;
      } catch { /* another event */ }
    }
  } catch (error) {
    if (nothingSent(error)) {
      await deps.store.release({ account: who.account, network: deps.network, usd, now: deps.now() }).catch(() => undefined);
      return refusal(error);
    }
    // Sent, then reverted / replaced / timed out (or someone else sent the same signature first): ask the chain.
    id = await deps.findGift(giver, claimKey).catch(() => null);
    if (id == null) return refusal(error instanceof RelayRefused ? error : new RelayRefused('unknown', true));
  }
  if (id == null) id = await deps.findGift(giver, claimKey).catch(() => null);
  if (id == null) throw new Error('GiftCreated missing from a successful create');
  const recorded = await recordFound(who, id, deps);
  const row = recorded ? await deps.store.get(deps.network, id.toString()).catch(() => null) : null;
  return { id: id.toString(), expiresAt: row?.expiresAt ?? deps.now() + 7 * DAY_S * 1000, recorded };
}

/**
 * Gifts this wallet made with these claim keys (the device's pending keys: a create whose answer got lost). Each one
 * found on-chain is recorded. Only ADDRESSES of keys arrive here, never the keys.
 */
export async function findGifts(who: Who, body: Record<string, unknown>, deps: TreatDeps): Promise<{ found: Array<{ claimKey: string; id: string }> }> {
  const keys = Array.isArray(body.claimKeys) ? [...new Set(body.claimKeys.map(keyAddress))] : [];
  if (!keys.length || keys.length > FIND_MAX || keys.some((k) => !k)) throw new TreatError('Invalid request.');
  const found: Array<{ claimKey: string; id: string }> = [];
  for (const key of keys as `0x${string}`[]) {
    const id = await deps.findGift(who.wallet, key).catch(() => null);
    if (id == null) continue;
    await recordFound(who, id, deps);
    found.push({ claimKey: key, id: id.toString() });
  }
  return { found };
}

/**
 * The friend's claim, paid to the signed-in wallet: into their trading balance; if Hyperliquid's deposit refuses (or
 * costs more gas than allowed), to their HyperEVM wallet with the second signature (`fallback`).
 */
export async function relayClaim(who: Who, body: Record<string, unknown>, deps: TreatDeps): Promise<{ amount: string; toTrading: boolean }> {
  const id = giftId(body.id);
  if (!isSignature(body.signature)) throw new TreatError('Invalid signature.');
  const fallback = isSignature(body.fallback) ? body.fallback : null;
  const relay = relayOf(deps);
  const gift = await deps.gift(id);
  if (gift.state === 'none') throw new TreatError('Gift not found.', 404);
  if (gift.state !== 'open') throw new TreatError(gift.state === 'claimed' ? 'Already claimed.' : 'The giver took it back.', 409);
  if (gift.expiresAt <= deps.now()) throw new TreatError(REFUSALS.Expired, 409);
  const recipient = who.wallet as `0x${string}`;
  // A brand-new friend: Hyperliquid must know their account before the deposit, or (testnet) the money is lost. Only
  // for a claim the contract would accept (opening an account costs the relayer 1 USDC: a wrong link mustn't).
  try { await relay.simulate({ functionName: 'claim', args: [id, recipient, true, body.signature] }); } catch (error) {
    if (!(fallback && error instanceof RelayRefused && (error.reason === 'DepositFailed' || error.reason === 'gas'))) return refusal(error);
  }
  // Not deliverable into trading (testnet: no mainnet account; or the account couldn't be opened): the friend's HyperEVM
  // wallet instead, with the fallback signature. Without one, nothing moves and the gift waits.
  const ready = await readyForDeposit(deps, recipient);
  if (!ready && !fallback) throw new TreatError(deps.network === 'testnet' ? TESTNET_NO_DEPOSIT : NOT_OPEN, 503);
  const attempt = async (toTrading: boolean, signature: `0x${string}`) => {
    await relay.send({ functionName: 'claim', args: [id, recipient, toTrading, signature] });
    return toTrading;
  };
  let toTrading: boolean;
  try {
    try {
      toTrading = ready ? await attempt(true, body.signature) : await attempt(false, fallback!);
    } catch (error) {
      if (!ready) throw error;
      if (!(fallback && error instanceof RelayRefused && !error.broadcast && (error.reason === 'DepositFailed' || error.reason === 'gas'))) throw error;
      toTrading = await attempt(false, fallback);
    }
  } catch (error) {
    if (nothingSent(error)) return refusal(error);
    // Sent but unsure (or a copier sent it first): paid to this wallet means done.
    const now = await deps.gift(id).catch(() => null);
    if (now?.state === 'claimed' && (await deps.claimedBy(id).catch(() => null)) === recipient.toLowerCase()) {
      await syncRow(deps, id, recipient);
      return { amount: gift.amount.toString(), toTrading: ready };
    }
    return refusal(error instanceof RelayRefused ? error : new RelayRefused('unknown', true));
  }
  await syncRow(deps, id, recipient);
  return { amount: gift.amount.toString(), toTrading };
}

/** A friend whose Hyperliquid account can't be opened right now: nothing moved, the gift waits in the contract. */
export const NOT_OPEN = 'Your gift is safe, but we couldn’t open your trading account just now. Try again in a few minutes.';
/** Testnet only: Circle can't pay this account's trading balance. Nothing moved. */
export const TESTNET_NO_DEPOSIT = 'Testnet: Circle only pays trading balances of accounts that also exist on Hyperliquid mainnet. Your money is safe where it is.';

/**
 * Before Circle's deposit pays `user`'s trading balance (a claim, a move, a return). Circle's deposit hands the money
 * to Hyperliquid in a step that can fail silently, leaving it in Circle's own account:
 *  - testnet: it only reaches addresses that also exist on Hyperliquid MAINNET (Circle docs; gifts 1 and 2, 8 Dec 2026,
 *    were lost that way: a testnet account opened first didn't help). False for any other address.
 *  - mainnet: Circle credits new accounts too (the 1 USDC fee waits for the account's first action). The relayer opens
 *    a new account first when it holds USDC (it pays the fee, so the friend keeps the whole gift); either way, go ahead.
 */
export async function readyForDeposit(deps: TreatDeps, user: `0x${string}`): Promise<boolean> {
  const relay = relayOf(deps);
  if (deps.network === 'testnet') return relay.mainnetExists(user).catch(() => false);
  const known = await relay.coreExists(user).catch(() => null);
  if (known) return true;
  if (known === null && deps.network === 'mainnet') return true;
  try {
    await relay.activateCore(user);
    return true;
  } catch (error) {
    console.error('[treat] could not open a Hyperliquid account before a deposit', error instanceof Error ? error.message : error);
    return deps.network === 'mainnet';
  }
}

/** The giver's "Take back" after 7 days: into their trading balance (the worker does the same on its own). */
export async function relayReturn(who: Who, rawId: unknown, deps: TreatDeps): Promise<{ amount: string }> {
  const id = giftId(rawId);
  const relay = relayOf(deps);
  const gift = await deps.gift(id);
  if (gift.state === 'none') throw new TreatError('Gift not found.', 404);
  if (gift.giver !== who.wallet.toLowerCase()) throw new TreatError(REFUSALS.NotGiver, 403);
  if (gift.state !== 'open') throw new TreatError(REFUSALS.NotOpen, 409);
  if (gift.expiresAt > deps.now()) throw new TreatError(REFUSALS.NotExpired, 409);
  if (!(await readyForDeposit(deps, gift.giver))) throw new TreatError(TESTNET_NO_DEPOSIT, 503);
  try {
    await relay.send({ functionName: 'takeBack', args: [id, true] });
  } catch (error) {
    if (nothingSent(error)) return refusal(error);
    if ((await deps.gift(id).catch(() => null))?.state !== 'returned') return refusal(error instanceof RelayRefused ? error : new RelayRefused('unknown', true));
  }
  await syncRow(deps, id);
  return { amount: gift.amount.toString() };
}

/** The owner's own HyperEVM USDC → their trading balance (money a failed step left there), with their signature. */
export async function relayMove(who: Who, body: Record<string, unknown>, deps: TreatDeps): Promise<{ amount: string }> {
  const units = uintText(body.amount, 12);
  if (units == null || units < MOVE_MIN_UNITS || units > MOVE_MAX_UNITS) throw new TreatError('Nothing to move.');
  if (!isBytes32(body.salt)) throw new TreatError('Invalid request.');
  if (!isSignature(body.signature)) throw new TreatError('Invalid signature.');
  const { validAfter, validBefore } = windowOf(body, deps);
  const relay = relayOf(deps);
  await plainWallet(deps, who.wallet);
  if (!(await readyForDeposit(deps, who.wallet as `0x${string}`))) {
    throw new TreatError(deps.network === 'testnet' ? TESTNET_NO_DEPOSIT : 'We couldn’t open your trading account just now. Your money is safe: try again in a few minutes.', 503);
  }
  if (!(await deps.allow('treat-move', who.account, MOVES_PER_ACCOUNT_DAY, DAY_S))) throw new TreatError('Try again tomorrow.', 429);
  try {
    await relay.send({ functionName: 'moveToTrading', args: [who.wallet as `0x${string}`, units, validAfter, validBefore, body.salt, body.signature] });
  } catch (error) { return refusal(error); }
  return { amount: units.toString() };
}

/**
 * Worker tick: gifts whose 7 days are over go back to their givers' trading balances, a few per tick. A gift the chain
 * says is already done is just marked; one whose return fails waits RETURN_RETRY_MS (others go first). Returns how many
 * were returned.
 */
export async function returnExpiredGifts(deps: TreatDeps, limit = 10, log: (line: string) => void = console.log): Promise<number> {
  if (!deps.relay) return 0;
  await deps.store.ensureSchema();
  const rows = await deps.store.listExpiredOpen(deps.network, deps.now(), limit);
  let returned = 0;
  for (const row of rows) {
    const id = BigInt(row.id);
    try {
      const gift = await deps.gift(id);
      if (gift.state !== 'open') { await syncRow(deps, id); continue; }
      if (gift.expiresAt > deps.now()) continue;
      // Testnet, a giver Circle can't pay: the gift stays safe in the contract (asked again in an hour).
      if (!(await readyForDeposit(deps, gift.giver))) throw new Error('Circle can’t pay this giver’s trading balance (testnet: no mainnet account)');
      try {
        await deps.relay.send({ functionName: 'takeBack', args: [id, true] });
      } catch (error) {
        if (!(error instanceof RelayRefused && error.broadcast && (await deps.gift(id).catch(() => null))?.state === 'returned')) throw error;
      }
      const now = await syncRow(deps, id);
      if (now?.state === 'returned') { returned += 1; log(`[treat-return] gift ${row.id} returned to its giver`); }
    } catch (error) {
      await deps.store.deferReturn(deps.network, row.id, deps.now() + RETURN_RETRY_MS).catch(() => undefined);
      log(`[treat-return] gift ${row.id}: ${error instanceof RelayRefused ? error.reason : error instanceof Error ? error.message.slice(0, 120) : 'failed'}; retry in 1 h`);
    }
  }
  return returned;
}
