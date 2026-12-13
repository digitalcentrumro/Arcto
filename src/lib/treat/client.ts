import { ExchangeClient, HttpTransport, InfoClient } from '@nktkas/hyperliquid';
import { createPublicClient, http, parseAbi, toHex, type Account, type PublicClient, type WalletClient } from 'viem';
import { claimAccount, newGiftSecret } from './secret';
import { hlHttpTransportOptions, hlNetwork } from '../markets/network';
import { treatUnits, type TreatConfig } from './config';
import { AUTH_VALID_SECONDS, CLAIM_TYPES, createNonce, ESCROW_DOMAIN, moveNonce, RECEIVE_TYPES, USDC_DOMAIN } from './typed';

/**
 * Gifts without HYPE (TreatEscrow v2). Users only SIGN; Arcto's relayer (server/treat-relayer.ts) sends and pays.
 *
 *  Giver: [server tops up the HyperCore HYPE the move costs] → trading balance → HyperEVM (sendAsset, signed) → signs
 *         USDC ReceiveWithAuthorization bound to a fresh claim key → the relayer creates the gift.
 *  Friend: the claim key (from the link) signs Claim(id, friend, toTrading) → the relayer claims; the contract pays
 *          straight into the friend's trading balance (no HyperEVM step for them at all).
 *  After 7 days: the relayer returns unclaimed gifts to the giver's trading balance (or the giver taps Take back).
 *  Money a failed step left on HyperEVM: the owner signs once, the relayer moves it to their trading balance.
 * Every read goes through viem with the config's chain set explicitly.
 */
export const ESCROW_ABI = parseAbi([
  'function create(uint256 amount, address claimKey) returns (uint256 id)',
  'function createWithAuthorization(address giver, uint256 amount, address claimKey, uint256 validAfter, uint256 validBefore, bytes signature) returns (uint256 id)',
  'function claim(uint256 id, address recipient, bool toTrading, bytes signature)',
  'function takeBack(uint256 id, bool toTrading)',
  'function moveToTrading(address owner, uint256 amount, uint256 validAfter, uint256 validBefore, bytes32 salt, bytes signature)',
  'function gifts(uint256 id) view returns (address giver, uint96 amount, address claimKey, uint64 expiresAt, uint8 state)',
  'event GiftCreated(uint256 indexed id, address indexed giver, address indexed claimKey, uint256 amount, uint64 expiresAt)',
  'event GiftClaimed(uint256 indexed id, address indexed recipient, uint256 amount, bool toTrading)',
  'event GiftReturned(uint256 indexed id, address indexed giver, uint256 amount, bool toTrading)',
  'event MovedToTrading(address indexed owner, uint256 amount)',
  'error BadToken()', 'error BadDepositWallet()', 'error BadAmount()', 'error BadKey()', 'error BadRecipient()', 'error NotOpen()',
  'error Expired()', 'error NotExpired()', 'error NotGiver()', 'error BadSignature()', 'error TransferFailed()', 'error DepositFailed()', 'error Locked()',
]);
export const ERC20_ABI = parseAbi(['function balanceOf(address owner) view returns (uint256)']);

export type Available = Extract<TreatConfig, { available: true }>;
export type GiftState = 'open' | 'claimed' | 'returned' | 'none';
export type OnChainGift = { id: bigint; giver: `0x${string}`; amount: bigint; claimKey: `0x${string}`; expiresAt: number; state: GiftState };
const STATES: Record<number, GiftState> = { 0: 'none', 1: 'open', 2: 'claimed', 3: 'returned' };

export const publicClientFor = (config: Available): PublicClient => createPublicClient({ chain: config.chain, transport: http() }) as PublicClient;

function accountOf(wallet: WalletClient): Account {
  if (!wallet.account) throw new Error('Sign in again.');
  return wallet.account;
}

export async function readGift(config: Available, id: bigint, client = publicClientFor(config)): Promise<OnChainGift> {
  const [giver, amount, claimKey, expiresAt, state] = await client.readContract({ address: config.escrow, abi: ESCROW_ABI, functionName: 'gifts', args: [id] });
  return { id, giver: giver.toLowerCase() as `0x${string}`, amount, claimKey: claimKey.toLowerCase() as `0x${string}`, expiresAt: Number(expiresAt) * 1000, state: STATES[state] ?? 'none' };
}

/** The account's USDC on HyperEVM (units). */
export const evmUsdc = (config: Available, address: `0x${string}`, client = publicClientFor(config)) =>
  client.readContract({ address: config.usdc, abi: ERC20_ABI, functionName: 'balanceOf', args: [address] });

/** Hyperliquid's answer when a unified account tries to send from perps. */
const SPOT_ONLY = /only supports sending assets through spot/i;

/** Where the giver's trading USDC sits: spot for a unified (or portfolio margin) account, perps ('') otherwise. */
export const evmMoveSourceDex = (mode: string | null | undefined): '' | 'spot' =>
  mode === 'unifiedAccount' || mode === 'portfolioMargin' ? 'spot' : '';

/** Trading balance → the same address on HyperEVM (Hyperliquid sendAsset, signed by the account's own wallet). */
export async function moveUsdcToEvm(wallet: WalletClient, units: bigint) {
  const network = hlNetwork();
  const transport = new HttpTransport(hlHttpTransportOptions(network));
  const info = new InfoClient({ transport });
  const user = accountOf(wallet).address;
  const [meta, mode] = await Promise.all([info.spotMeta(), info.userAbstraction({ user }).then(String).catch(() => null)]);
  const usdc = meta.tokens.find((token) => token.name === 'USDC');
  if (!usdc) throw new Error('USDC is not listed. Try later.');
  // Whole cents, rounded UP (dust already on HyperEVM must not leave the gift a fraction short).
  const amount = (Number((units + 9_999n) / 10_000n) / 100).toFixed(2);
  const exchange = new ExchangeClient({ transport, wallet: wallet as never });
  const send = (sourceDex: '' | 'spot') => exchange.sendAsset({
    destination: '0x2000000000000000000000000000000000000000', sourceDex, destinationDex: 'spot', token: `${usdc.name}:${usdc.tokenId}`, amount,
  });
  const sourceDex = evmMoveSourceDex(mode);
  try {
    await send(sourceDex);
  } catch (error) {
    // The mode couldn't be read (or just changed): a unified account is told to send through spot. Once more, from spot.
    if (sourceDex === 'spot' || !SPOT_ONLY.test(error instanceof Error ? error.message : String(error))) throw error;
    await send('spot');
  }
}

export type ReceiveAuth = { validAfter: string; validBefore: string; signature: `0x${string}` };

/** The owner's USDC ReceiveWithAuthorization to the escrow (EIP-3009): a signature, no transaction, no gas. */
export async function signReceive(config: Available, wallet: WalletClient, units: bigint, nonce: `0x${string}`, nowMs = Date.now()): Promise<ReceiveAuth> {
  const account = accountOf(wallet);
  const validAfter = 0n;
  const validBefore = BigInt(Math.floor(nowMs / 1000) + AUTH_VALID_SECONDS);
  const signature = await wallet.signTypedData({
    account,
    domain: { ...USDC_DOMAIN, chainId: config.chain.id, verifyingContract: config.usdc },
    types: RECEIVE_TYPES, primaryType: 'ReceiveWithAuthorization',
    message: { from: account.address, to: config.escrow, value: units, validAfter, validBefore, nonce },
  });
  return { validAfter: validAfter.toString(), validBefore: validBefore.toString(), signature };
}

/**
 * A new gift's request: a fresh link secret (lib/treat/secret.ts), the giver's signature bound to the claim key it
 * stands for. `key` (the secret) stays here: only the link carries it.
 */
export async function prepareGift(config: Available, wallet: WalletClient, usd: number, newKey: () => string = newGiftSecret) {
  const units = treatUnits(usd);
  if (!units) throw new Error('Pick $5 to $50.');
  const key = newKey();
  const keyAddress = claimAccount(key).address;
  const auth = await signReceive(config, wallet, units, createNonce(config.escrow, keyAddress));
  return { key, request: { action: 'create' as const, amount: units.toString(), claimKey: keyAddress, ...auth } };
}

/** The friend's two claim signatures (made with the link's key, here): into trading, and the HyperEVM fallback. */
export async function prepareClaim(config: Available, id: bigint, key: string, recipient: `0x${string}`) {
  const keyAccount = claimAccount(key);
  const sign = (toTrading: boolean) => keyAccount.signTypedData({
    domain: { ...ESCROW_DOMAIN, chainId: config.chain.id, verifyingContract: config.escrow },
    types: CLAIM_TYPES, primaryType: 'Claim', message: { id, recipient, toTrading },
  });
  return { action: 'claim' as const, id: id.toString(), signature: await sign(true), fallback: await sign(false), keyAddress: keyAccount.address.toLowerCase() };
}

/** Moving the owner's own HyperEVM USDC to their trading balance: one signature, a fresh salt. */
export async function prepareMove(config: Available, wallet: WalletClient, units: bigint, salt: `0x${string}` = toHex(crypto.getRandomValues(new Uint8Array(32)))) {
  const auth = await signReceive(config, wallet, units, moveNonce(config.escrow, salt));
  return { action: 'move' as const, amount: units.toString(), salt, ...auth };
}
