import { createPublicClient, fallback, http, type PublicClient } from 'viem';
import { EVM_CHAIN_CONFIG_BY_ID } from '../lib/chain-registry';

/** Server-side viem clients per EVM chain: Alchemy first, the chain's public RPC as fallback. Cached per chain. */
const clients = new Map<number, PublicClient>();

export function serverPublicClient(chainId: number): PublicClient | null {
  const config = EVM_CHAIN_CONFIG_BY_ID.get(chainId);
  if (!config) return null;
  const cachedClient = clients.get(chainId);
  if (cachedClient) return cachedClient;
  const key = (process.env.ALCHEMY_API_KEY || import.meta.env.ALCHEMY_API_KEY || '').trim();
  const publicRpc = http(config.fallbackRpcUrl, { timeout: 10_000 });
  const transport = key && config.alchemyNetwork
    ? fallback([http(`https://${config.alchemyNetwork}.g.alchemy.com/v2/${key}`, { timeout: 10_000 }), publicRpc])
    : publicRpc;
  const client = createPublicClient({ chain: config.chain, transport }) as PublicClient;
  clients.set(chainId, client);
  return client;
}
