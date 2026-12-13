// TreatEscrow deploy (OWNER ONLY; agents must never run it with --send).
//   node scripts/deploy-treat.mjs --network testnet            dry run: checks and prints what would be sent
//   TREAT_DEPLOYER_KEY=0x… node scripts/deploy-treat.mjs --network testnet --send
//   TREAT_DEPLOYER_KEY=0x… node scripts/deploy-treat.mjs --network mainnet --send --confirm-mainnet   (owner, real money)
// Testnet is HyperEVM chain 998, mainnet 999 (owner, 12 Dec 2026: Gifts live at launch). A mainnet send needs
// --confirm-mainnet as well. The key is read from the environment and never printed.
// Constructor arguments: the network's USDC and Circle's CoreDepositWallet for it (TreatEscrow v2 pays claims and
// returns straight into Hyperliquid trading balances through it). The artifact must match the source (compile-treat --check).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, defineChain, encodeDeployData, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const NETWORKS = {
  testnet: { chainId: 998, rpc: 'https://rpc.hyperliquid-testnet.xyz/evm', usdc: '0x2B3370eE501B4a559b57D449569354196457D8Ab', cdw: '0x0B80659a4076E9E93C7DbE0f10675A16a3e5C206' },
  // The same USDC and CoreDepositWallet the app uses on mainnet (src/lib/treat/config.ts TREAT_USDC / TREAT_CDW).
  mainnet: { chainId: 999, rpc: 'https://rpc.hyperliquid.xyz/evm', usdc: '0xb88339CB7199b77E23DB6E890353E22632Ba630f', cdw: '0x6b9e773128f453f5c2c60935ee2de2cbc5390a24' },
};

const args = process.argv.slice(2);
const network = args[args.indexOf('--network') + 1];
const send = args.includes('--send');
if (!args.includes('--network') || !NETWORKS[network]) {
  console.error('Usage: --network testnet|mainnet [--send] [--confirm-mainnet]');
  process.exit(1);
}
if (send && network === 'mainnet' && !args.includes('--confirm-mainnet')) {
  console.error('A mainnet deploy spends real HYPE and sets the real Gifts contract: add --confirm-mainnet to send.');
  process.exit(1);
}
const net = NETWORKS[network];
const artifact = JSON.parse(readFileSync(new URL('../contracts/build/TreatEscrow.json', import.meta.url), 'utf8'));
const source = readFileSync(new URL('../contracts/TreatEscrow.sol', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
if (createHash('sha256').update(source).digest('hex') !== artifact.sourceSha256) {
  console.error('Artifact is stale: run node scripts/compile-treat.mjs first.');
  process.exit(1);
}
const chain = defineChain({ id: net.chainId, name: `HyperEVM ${network}`, nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 }, rpcUrls: { default: { http: [net.rpc] } } });
const pub = createPublicClient({ chain, transport: http(net.rpc) });
const remoteChain = await pub.getChainId();
if (remoteChain !== net.chainId) { console.error(`RPC is on chain ${remoteChain}, expected ${net.chainId}.`); process.exit(1); }
const decimals = await pub.readContract({ address: net.usdc, abi: [{ type: 'function', name: 'decimals', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint8' }] }], functionName: 'decimals' });
if (Number(decimals) !== 6) { console.error('USDC does not report 6 decimals.'); process.exit(1); }
const cdwToken = await pub.readContract({ address: net.cdw, abi: [{ type: 'function', name: 'token', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] }], functionName: 'token' });
if (cdwToken.toLowerCase() !== net.usdc.toLowerCase()) { console.error('The CoreDepositWallet is not for this USDC.'); process.exit(1); }

const data = encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode, args: [net.usdc, net.cdw] });
const key = process.env.TREAT_DEPLOYER_KEY;
let account = null;
if (key) { try { account = privateKeyToAccount(key); } catch { console.error('TREAT_DEPLOYER_KEY is not a valid private key.'); process.exit(1); } }
const gas = account ? await pub.estimateGas({ account: account.address, data }) : null;
const gasPrice = await pub.getGasPrice();
console.log(JSON.stringify({
  network, chainId: net.chainId, usdc: net.usdc, depositWallet: net.cdw,
  bytecodeSha256: createHash('sha256').update(Buffer.from(artifact.deployedBytecode.slice(2), 'hex')).digest('hex'),
  deployer: account?.address ?? '(set TREAT_DEPLOYER_KEY to estimate gas)',
  gas: gas?.toString() ?? null, gasPriceGwei: Number(gasPrice) / 1e9, send,
}, null, 1));
if (!send) process.exit(0);
if (!account) { console.error('TREAT_DEPLOYER_KEY is not set.'); process.exit(1); }
const wallet = createWalletClient({ account, chain, transport: http(net.rpc) });
const hash = await wallet.sendTransaction({ data, gas: gas ? (gas * 12n) / 10n : undefined });
const receipt = await pub.waitForTransactionReceipt({ hash });
console.log(JSON.stringify({ hash, status: receipt.status, escrow: receipt.contractAddress, set: `PUBLIC_TREAT_ESCROW_${network.toUpperCase()}=${receipt.contractAddress}` }, null, 1));
