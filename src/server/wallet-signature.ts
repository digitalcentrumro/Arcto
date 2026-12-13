import { verifyMessage } from 'viem';
import { base, mainnet } from 'viem/chains';
import { serverPublicClient } from './evm-client';

/**
 * EVM signatures. A plain wallet (EOA) signature is checked locally. Smart-contract wallets (Safe, Coinbase Smart
 * Wallet, email/social smart accounts) sign with ERC-1271, or ERC-6492 before they are deployed, which needs the chain:
 * only on Base and Ethereum, where most smart wallets live. Never on a chain the caller names: the same contract address
 * can belong to someone else on another chain, who could then sign in as this wallet (review A3/P3, 26 Nov).
 */
export async function verifyEvmSignature(address: `0x${string}`, message: string, signature: `0x${string}`, chainId: number) {
  if (!/^0x[0-9a-f]+$/i.test(signature) || signature.length > 20_000) return false;
  try { if (await verifyMessage({ address, message, signature })) return true; } catch { /* not an EOA signature */ }
  void chainId;
  const chains = [base.id, mainnet.id];
  for (const id of chains) {
    const client = serverPublicClient(id);
    if (!client) continue;
    try { if (await client.verifyMessage({ address, message, signature })) return true; } catch { /* RPC error or wrong chain: try the next */ }
  }
  return false;
}

/** A message signed by an EVM wallet (hex signature). Other wallet types (the old Solana sign-in) are refused. */
export async function verifyWalletSignature(namespace: string, address: string, message: string, signature: string, chainId?: number) {
  try {
    if (namespace === 'eip155') return await verifyEvmSignature(address as `0x${string}`, message, signature as `0x${string}`, Number(chainId));
  } catch { /* malformed input */ }
  return false;
}
