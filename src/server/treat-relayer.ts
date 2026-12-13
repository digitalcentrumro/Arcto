import { randomUUID } from 'node:crypto';
import { BaseError, ContractFunctionRevertedError, createWalletClient, http, type Log } from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { ExchangeClient, HttpTransport, InfoClient } from '@nktkas/hyperliquid';
import { ESCROW_ABI, evmUsdc, publicClientFor, type Available } from '../lib/treat/client';
import { hlHttpTransportOptions, hlNetwork } from '../lib/markets/network';
import { redis } from './redis';

/**
 * Arcto's gift relayer (server only): one key, TREAT_RELAYER_KEY (sealed Railway variable, never logged), that pays the
 * network fees so users never need HYPE (TreatEscrow v2).
 *  - On HyperEVM it sends the escrow calls users signed: createWithAuthorization, claim, takeBack (to trading),
 *    moveToTrading. Every call is simulated first: a refusal costs nothing and comes back as RelayRefused(errorName).
 *    The contract decides who gets paid; this key can never move a gift anywhere else.
 *  - On HyperCore it sends a giver a little HYPE (spot) for the 200k-gas HyperCore → HyperEVM move, which Hyperliquid
 *    charges in HYPE from the sender's spot balance.
 * Owner funds the key's address with HYPE on HyperEVM (gas) and on HyperCore spot (top-ups). It holds nothing else.
 * Sends are serialised (one nonce at a time) across every instance: a Redis lock, then this process's queue.
 */
export type EscrowCall =
  | { functionName: 'createWithAuthorization'; args: readonly [`0x${string}`, bigint, `0x${string}`, bigint, bigint, `0x${string}`] }
  | { functionName: 'claim'; args: readonly [bigint, `0x${string}`, boolean, `0x${string}`] }
  | { functionName: 'takeBack'; args: readonly [bigint, boolean] }
  | { functionName: 'moveToTrading'; args: readonly [`0x${string}`, bigint, bigint, bigint, `0x${string}`, `0x${string}`] };

export interface TreatRelay {
  address: `0x${string}`;
  /** Throws RelayRefused when the contract would refuse (nothing sent, nothing spent). */
  simulate(call: EscrowCall): Promise<void>;
  /** Simulates, sends, waits for the receipt (status success) and returns its logs. */
  send(call: EscrowCall): Promise<{ hash: `0x${string}`; logs: Log[] }>;
  /** HYPE a HyperCore → HyperEVM move costs now (200k gas at the current gas price). */
  transferGasHype(): Promise<number>;
  /** `user`'s free HYPE on HyperCore spot. */
  coreHype(user: `0x${string}`): Promise<number>;
  /** `user`'s USDC on HyperCore that could move (perps withdrawable + free spot USDC), in dollars. */
  tradingUsdc(user: `0x${string}`): Promise<number>;
  /** `user`'s USDC on HyperEVM (units). */
  evmUsdc(user: `0x${string}`): Promise<bigint>;
  /** Whether `address` has contract code on HyperEVM (gifts are for plain wallets only). */
  hasCode(address: `0x${string}`): Promise<boolean>;
  /** Sends `amount` HYPE on HyperCore spot from the relayer to `to`. */
  sendCoreHype(to: `0x${string}`, amount: number): Promise<void>;
  /** Whether Hyperliquid knows `user` (userRole isn't "missing"). Throws when it can't be read. */
  coreExists(user: `0x${string}`): Promise<boolean>;
  /**
   * Whether Hyperliquid MAINNET knows `user`. Circle's testnet deposit only reaches addresses with mainnet state ("fails
   * silently" otherwise, Circle docs; seen 8 Dec 2026 on gifts 1 and 2). Throws when it can't be read.
   */
  mainnetExists(user: `0x${string}`): Promise<boolean>;
  /**
   * Opens `user`'s HyperCore account: a dust HYPE send from the relayer, which pays Hyperliquid's 1 USDC new-account fee.
   * Resolves once Hyperliquid knows the account; throws when it couldn't (e.g. the relayer holds no USDC for the fee).
   */
  activateCore(user: `0x${string}`): Promise<void>;
}

/** Hyperliquid's one-time fee for the first transfer to a new account, paid by the sender in USDC (spot). */
export const ACTIVATION_FEE_USDC = 1;
/** The dust that opens an account (HYPE: no USDC lands apart in a friend's spot balance). */
export const ACTIVATION_HYPE = '0.001';

/**
 * The contract refused: `reason` is its error name (BadSignature, NotOpen, DepositFailed…) or 'unknown'.
 * `broadcast`: false when nothing was sent (simulation or estimate refused: certain nothing moved); true when a sent
 * transaction reverted or was replaced (re-read the chain before telling the user anything).
 */
export class RelayRefused extends Error {
  constructor(readonly reason: string, readonly broadcast = false) { super(`refused: ${reason}`); }
}

/** Gas a HyperCore → HyperEVM transfer is charged (Hyperliquid docs: 200k gas at the next block's base fee). */
export const CORE_TO_EVM_GAS = 200_000n;
/** Most gas one relayed escrow call may use (HyperEVM small blocks hold 2M). */
const GAS_CAP = 600_000n;
const LOCK_KEY = 'arcto:lock:treat-relayer';
const LOCK_TTL_S = 60;
/** The lock is renewed this often while a send is in progress, so it can't expire under a slow receipt. */
const LOCK_RENEW_MS = 15_000;
const LOCK_WAIT_MS = 45_000;

const KEY = /^(0x)?[0-9a-fA-F]{64}$/;
/** The relayer account, or null (TREAT_RELAYER_KEY unset or malformed: gifts answer "Not available yet"). */
export function relayerAccount(env: Record<string, string | undefined> = process.env): PrivateKeyAccount | null {
  const raw = (env.TREAT_RELAYER_KEY || '').trim();
  if (!KEY.test(raw)) return null;
  try { return privateKeyToAccount((raw.startsWith('0x') ? raw : `0x${raw}`) as `0x${string}`); } catch { return null; }
}

/** The error name a viem contract error carries, else 'unknown'. */
export function revertName(error: unknown): string {
  if (error instanceof BaseError) {
    const reverted = error.walk((e) => e instanceof ContractFunctionRevertedError);
    if (reverted instanceof ContractFunctionRevertedError) return reverted.data?.errorName ?? reverted.reason ?? 'unknown';
  }
  return 'unknown';
}

let queue: Promise<unknown> = Promise.resolve();
/** One send at a time in this process, and across processes through Redis (no Redis: this process only). */
async function serialised<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(async () => {
    const instance = redis();
    const token = randomUUID();
    if (instance) {
      const until = Date.now() + LOCK_WAIT_MS;
      for (;;) {
        const got = await instance.set(LOCK_KEY, token, 'EX', LOCK_TTL_S, 'NX').catch(() => null);
        if (got === 'OK') break;
        if (Date.now() > until) throw new Error('relayer busy');
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
    }
    const renew = instance ? setInterval(() => {
      void instance.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('expire', KEYS[1], ARGV[2]) else return 0 end", 1, LOCK_KEY, token, String(LOCK_TTL_S)).catch(() => undefined);
    }, LOCK_RENEW_MS) : null;
    try { return await work(); } finally {
      if (renew) clearInterval(renew);
      if (instance) {
        await instance.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", 1, LOCK_KEY, token).catch(() => undefined);
      }
    }
  });
  queue = run.catch(() => undefined);
  return run;
}

export function liveRelay(config: Available, account: PrivateKeyAccount): TreatRelay {
  const client = publicClientFor(config);
  const wallet = createWalletClient({ account, chain: config.chain, transport: http() });
  const network = hlNetwork();
  const transport = new HttpTransport(hlHttpTransportOptions(network));
  const info = new InfoClient({ transport });
  const exchange = new ExchangeClient({ transport, wallet: account, signatureChainId: network.isTestnet ? '0x66eee' : '0xa4b1' });

  const simulate = async (call: EscrowCall) => {
    try {
      return await client.simulateContract({ account, address: config.escrow, abi: ESCROW_ABI, functionName: call.functionName, args: call.args } as never);
    } catch (error) {
      throw new RelayRefused(revertName(error));
    }
  };

  return {
    address: account.address,
    async simulate(call) { await simulate(call); },
    send: (call) => serialised(async () => {
      await simulate(call);
      const gas = await client.estimateContractGas({ account, address: config.escrow, abi: ESCROW_ABI, functionName: call.functionName, args: call.args } as never)
        .catch((error) => { throw new RelayRefused(revertName(error)); });
      if (gas > GAS_CAP) throw new RelayRefused('gas');
      const nonce = await client.getTransactionCount({ address: account.address, blockTag: 'pending' });
      const hash = await wallet.writeContract({
        account, chain: config.chain, address: config.escrow, abi: ESCROW_ABI, functionName: call.functionName, args: call.args, gas: (gas * 13n) / 10n, nonce,
      } as never);
      // Still serialised while waiting: the next send takes the next nonce only after this one is mined.
      const receipt = await client.waitForTransactionReceipt({ hash, timeout: 90_000 });
      // A replaced transaction gives the replacement's receipt: not ours, so not a success.
      if (receipt.transactionHash.toLowerCase() !== hash.toLowerCase()) throw new RelayRefused('replaced', true);
      if (receipt.status !== 'success') throw new RelayRefused('reverted', true);
      return { hash, logs: receipt.logs };
    }),
    async transferGasHype() {
      const gasPrice = await client.getGasPrice();
      return Number(gasPrice * CORE_TO_EVM_GAS) / 1e18;
    },
    async tradingUsdc(user) {
      const [perps, spot, mode] = await Promise.all([
        info.clearinghouseState({ user }), info.spotClearinghouseState({ user }), info.userAbstraction({ user }).then(String).catch(() => null),
      ]);
      const usdc = spot.balances.find((b) => b.coin === 'USDC');
      const spotFree = usdc ? Math.max(0, Number(usdc.total) - Number(usdc.hold)) : 0;
      // A unified account's one balance is spot USDC (the gift moves from spot); perps would count it twice.
      if (mode === 'unifiedAccount' || mode === 'portfolioMargin') return spotFree;
      return (Number(perps.withdrawable) || 0) + spotFree;
    },
    evmUsdc: (user) => evmUsdc(config, user, client),
    async hasCode(address) { const code = await client.getCode({ address }); return Boolean(code && code !== '0x'); },
    async coreHype(user) {
      const state = await info.spotClearinghouseState({ user });
      const hype = state.balances.find((b) => b.coin === 'HYPE');
      return hype ? Math.max(0, Number(hype.total) - Number(hype.hold)) : 0;
    },
    async sendCoreHype(to, amount) {
      const meta = await info.spotMeta();
      const hype = meta.tokens.find((t) => t.name === 'HYPE');
      if (!hype) throw new Error('HYPE is not listed.');
      await exchange.spotSend({ destination: to, token: `${hype.name}:${hype.tokenId}`, amount: amount.toFixed(8).replace(/0+$/, '').replace(/\.$/, '') });
    },
    async coreExists(user) {
      const role = await info.userRole({ user });
      return (role as { role?: string }).role !== 'missing';
    },
    async mainnetExists(user) {
      const role = await new InfoClient({ transport: new HttpTransport({ isTestnet: false }) }).userRole({ user });
      return (role as { role?: string }).role !== 'missing';
    },
    async activateCore(user) {
      const [spot, perps, meta] = await Promise.all([
        info.spotClearinghouseState({ user: account.address }), info.clearinghouseState({ user: account.address }), info.spotMeta(),
      ]);
      const usdc = spot.balances.find((b) => b.coin === 'USDC');
      const spotUsdc = usdc ? Number(usdc.total) - Number(usdc.hold) : 0;
      // The fee is taken from the relayer's spot USDC: bring a little over from its perps balance when spot is short.
      if (spotUsdc < ACTIVATION_FEE_USDC + 0.05) {
        const move = Math.min(Math.floor(Number(perps.withdrawable) || 0), 5);
        if (move < 2) throw new Error('The relayer holds no USDC for the new-account fee');
        await exchange.usdClassTransfer({ amount: String(move), toPerp: false });
      }
      const hype = meta.tokens.find((t) => t.name === 'HYPE');
      if (!hype) throw new Error('HYPE is not listed.');
      await exchange.spotSend({ destination: user, token: `${hype.name}:${hype.tokenId}`, amount: ACTIVATION_HYPE });
      for (let i = 0; i < 10; i += 1) {
        if ((((await info.userRole({ user }).catch(() => null)) as { role?: string } | null)?.role ?? 'missing') !== 'missing') return;
        await new Promise((resolve) => setTimeout(resolve, 700));
      }
      throw new Error('The account did not open in time');
    },
  };
}
