import { hyperEvm, hyperliquidEvmTestnet } from 'viem/chains';
import { ENGINE_MAINNET_ALLOWED } from '../markets/engine-client';
import { hlNetwork, type HlNetwork } from '../markets/network';

/**
 * Treat (P2) configuration: the escrow contract on HyperEVM per network. Unset address = "Not available yet". Money
 * moves on testnet only until the owner allows mainnet (same guard as the engine and Mirror).
 */
export const TREAT_MIN_USD = 5;
export const TREAT_MAX_USD = 50;
export const TREAT_DAYS = 7;

export const TREAT_USDC = { testnet: '0x2B3370eE501B4a559b57D449569354196457D8Ab', mainnet: '0xb88339CB7199b77E23DB6E890353E22632Ba630f' } as const;
/** Circle's CoreDepositWallet: approve + deposit(amount, 0) moves HyperEVM USDC to the perps balance. Never transfer to it. */
export const TREAT_CDW = { testnet: '0x0B80659a4076E9E93C7DbE0f10675A16a3e5C206', mainnet: '0x6b9e773128f453f5c2c60935ee2de2cbc5390a24' } as const;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const envAddress = (value: unknown) => (typeof value === 'string' && ADDRESS.test(value.trim()) && !/^0x0{40}$/.test(value.trim()) ? value.trim() as `0x${string}` : null);

export type TreatConfig =
  | { available: true; network: 'mainnet' | 'testnet'; chain: typeof hyperEvm | typeof hyperliquidEvmTestnet; escrow: `0x${string}`; usdc: `0x${string}`; cdw: `0x${string}` }
  | { available: false; reason: 'not-deployed' | 'mainnet-locked' };

export function treatConfig(
  network: Pick<HlNetwork, 'isTestnet' | 'name'> = hlNetwork(),
  env: Record<string, unknown> = import.meta.env ?? {},
  mainnetAllowed = ENGINE_MAINNET_ALLOWED,
): TreatConfig {
  const name = network.isTestnet ? 'testnet' : 'mainnet';
  if (!network.isTestnet && !mainnetAllowed) return { available: false, reason: 'mainnet-locked' };
  const escrow = envAddress(env[name === 'testnet' ? 'PUBLIC_TREAT_ESCROW_TESTNET' : 'PUBLIC_TREAT_ESCROW_MAINNET']);
  if (!escrow) return { available: false, reason: 'not-deployed' };
  return {
    available: true, network: name, chain: name === 'testnet' ? hyperliquidEvmTestnet : hyperEvm, escrow,
    usdc: TREAT_USDC[name] as `0x${string}`, cdw: TREAT_CDW[name] as `0x${string}`,
  };
}

/** $ → USDC units (6 decimals), or null outside $5–$50 / not whole cents. */
export function treatUnits(usd: number): bigint | null {
  if (!Number.isFinite(usd) || usd < TREAT_MIN_USD || usd > TREAT_MAX_USD) return null;
  const cents = Math.round(usd * 100);
  if (Math.abs(cents - usd * 100) > 1e-6) return null;
  return BigInt(cents) * 10_000n;
}
