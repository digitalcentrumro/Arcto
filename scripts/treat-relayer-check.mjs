// Gifts relayer check (read only; sends nothing). Prints the relayer's address and the HYPE it holds where it spends it:
//   - HyperEVM (gas for creating, claiming and returning gifts),
//   - HyperCore spot (the small top-ups givers get for the HyperCore → HyperEVM move).
//   TREAT_RELAYER_KEY=0x… node scripts/treat-relayer-check.mjs --network testnet
//   node scripts/treat-relayer-check.mjs --network testnet --address 0x…   (no key needed)
// The key is read from the environment and never printed.
import { createPublicClient, defineChain, formatEther, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const NETWORKS = {
  testnet: { chainId: 998, rpc: 'https://rpc.hyperliquid-testnet.xyz/evm', api: 'https://api.hyperliquid-testnet.xyz' },
  mainnet: { chainId: 999, rpc: 'https://rpc.hyperliquid.xyz/evm', api: 'https://api.hyperliquid.xyz' },
};
const args = process.argv.slice(2);
const network = args[args.indexOf('--network') + 1];
const net = NETWORKS[network];
if (!args.includes('--network') || !net) { console.error('Usage: --network testnet|mainnet [--address 0x…]'); process.exit(1); }
let address = args.includes('--address') ? args[args.indexOf('--address') + 1] : null;
if (!address) {
  const key = (process.env.TREAT_RELAYER_KEY || '').trim();
  if (!key) { console.error('Set TREAT_RELAYER_KEY or pass --address.'); process.exit(1); }
  try { address = privateKeyToAccount(key.startsWith('0x') ? key : `0x${key}`).address; } catch { console.error('TREAT_RELAYER_KEY is not a valid private key.'); process.exit(1); }
}
const chain = defineChain({ id: net.chainId, name: `HyperEVM ${network}`, nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 }, rpcUrls: { default: { http: [net.rpc] } } });
const pub = createPublicClient({ chain, transport: http(net.rpc) });
const [evm, gasPrice, spot] = await Promise.all([
  pub.getBalance({ address }),
  pub.getGasPrice(),
  fetch(`${net.api}/info`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'spotClearinghouseState', user: address }) }).then((r) => r.json()),
]);
const coreHype = spot?.balances?.find((b) => b.coin === 'HYPE');
const perCall = Number(gasPrice * 300_000n) / 1e18;
console.log(JSON.stringify({
  network, relayer: address,
  hyperEvmHype: Number(formatEther(evm)),
  hyperCoreSpotHype: coreHype ? Number(coreHype.total) - Number(coreHype.hold) : 0,
  gasPriceGwei: Number(gasPrice) / 1e9,
  roughCallsLeftOnEvm: perCall > 0 ? Math.floor(Number(formatEther(evm)) / perCall) : null,
}, null, 1));
