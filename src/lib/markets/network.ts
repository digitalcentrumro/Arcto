/**
 * F11 testnet switch (Markets plan §5 P0b, §6.11): ONE switch points markets, orders and the worker at Hyperliquid's
 * testnet. `PUBLIC_HL_TESTNET=true` → testnet; anything else (unset, 'false', '1', typos) → mainnet, today's behaviour.
 *
 * Safe for the browser and the server: no Node imports. In the browser the value is the one Vite inlined at build time
 * (`import.meta.env.PUBLIC_HL_TESTNET`, a literal so it is inlined); on the server a runtime `process.env` value is used
 * when the build carries none. Every Hyperliquid URL and chain flag should come from here, so a testnet build never
 * mixes hosts.
 *
 * What differs on testnet (Hyperliquid docs; the facts spike re-checks them):
 *  - REST info/exchange host: api.hyperliquid-testnet.xyz (mainnet api.hyperliquid.xyz); websocket the same host /ws.
 *  - L1 actions (orders, cancels, leverage, margin): the phantom agent's `source` is 'b' on testnet, 'a' on mainnet.
 *    The SDK (@nktkas/hyperliquid) derives it from the transport's `isTestnet`.
 *  - User-signed actions (approveAgent, approveBuilderFee, withdraw3, usdSend…): `hyperliquidChain` 'Testnet' vs 'Mainnet'
 *    (also from `isTestnet` in the SDK). `signatureChainId` is the EIP-712 domain chain id; the SDK uses the wallet's own
 *    chain unless one is given, which keeps browser wallets happy on either network. Conventional values: 0xa4b1
 *    (Arbitrum One) on mainnet, 0x66eee (Arbitrum Sepolia) on testnet.
 *  - Explorer and app: app.hyperliquid-testnet.xyz; bridge deposits on testnet use Arbitrum Sepolia USDC (faucet in the
 *    testnet app), so deposit/withdraw texts must not promise mainnet USDC there.
 *  - Builder codes, referral codes, HIP-3 dexes and coin lists are separate state per network; a mainnet builder approval
 *    or API wallet does not exist on testnet.
 */

export type HlNetworkName = 'mainnet' | 'testnet';

export type HlNetwork = {
  name: HlNetworkName;
  isTestnet: boolean;
  /** REST base, e.g. https://api.hyperliquid.xyz (info = `${apiUrl}/info`, exchange = `${apiUrl}/exchange`). */
  apiUrl: string;
  infoUrl: string;
  exchangeUrl: string;
  /** Websocket for subscriptions (allMids, candles, user events). */
  wsUrl: string;
  /** HyperEVM / explorer RPC (the SDK's `rpcUrl`). */
  rpcUrl: string;
  /** Hyperliquid's own web app (explorer links, "open on Hyperliquid"). */
  appUrl: string;
  /** Hyperliquid's daily data files (builder fills): `${statsDataUrl}/builder_fills/<builder>/<YYYYMMDD>.csv.lz4`. */
  statsDataUrl: string;
  /** User-signed actions: the `hyperliquidChain` field. */
  hyperliquidChain: 'Mainnet' | 'Testnet';
  /** L1 actions: the phantom agent `source`. */
  l1Source: 'a' | 'b';
  /** Conventional EIP-712 chain id for user-signed actions (the SDK uses the wallet's chain unless told otherwise). */
  signatureChainId: '0xa4b1' | '0x66eee';
};

const MAINNET: HlNetwork = Object.freeze({
  name: 'mainnet',
  isTestnet: false,
  apiUrl: 'https://api.hyperliquid.xyz',
  infoUrl: 'https://api.hyperliquid.xyz/info',
  exchangeUrl: 'https://api.hyperliquid.xyz/exchange',
  wsUrl: 'wss://api.hyperliquid.xyz/ws',
  rpcUrl: 'https://rpc.hyperliquid.xyz',
  appUrl: 'https://app.hyperliquid.xyz',
  statsDataUrl: 'https://stats-data.hyperliquid.xyz/Mainnet',
  hyperliquidChain: 'Mainnet',
  l1Source: 'a',
  signatureChainId: '0xa4b1',
}) as HlNetwork;

const TESTNET: HlNetwork = Object.freeze({
  name: 'testnet',
  isTestnet: true,
  apiUrl: 'https://api.hyperliquid-testnet.xyz',
  infoUrl: 'https://api.hyperliquid-testnet.xyz/info',
  exchangeUrl: 'https://api.hyperliquid-testnet.xyz/exchange',
  wsUrl: 'wss://api.hyperliquid-testnet.xyz/ws',
  rpcUrl: 'https://rpc.hyperliquid-testnet.xyz',
  appUrl: 'https://app.hyperliquid-testnet.xyz',
  statsDataUrl: 'https://stats-data.hyperliquid.xyz/Testnet',
  hyperliquidChain: 'Testnet',
  l1Source: 'b',
  signatureChainId: '0x66eee',
}) as HlNetwork;

export const HL_NETWORKS: Readonly<Record<HlNetworkName, HlNetwork>> = Object.freeze({ mainnet: MAINNET, testnet: TESTNET });

/** The switch's raw value: the build's (Vite-inlined) first, then the server process's. */
function switchValue(): string | undefined {
  // Literal `import.meta.env.PUBLIC_HL_TESTNET` so Vite inlines it in client bundles.
  // Optional chaining: plain Node (a future worker service) has no import.meta.env.
  const built: unknown = import.meta.env?.PUBLIC_HL_TESTNET;
  if (typeof built === 'string' && built.trim()) return built;
  if (typeof built === 'boolean') return String(built);
  if (typeof process !== 'undefined' && process.env) return process.env.PUBLIC_HL_TESTNET;
  return undefined;
}

/** True only for the exact value 'true' (any case, spaces ignored). */
export const isTestnetValue = (value: unknown) => String(value ?? '').trim().toLowerCase() === 'true';

/**
 * The Hyperliquid network this build/server talks to. Pass an env object (tests, runtime switch envs) to read the switch
 * from it instead.
 */
export function hlNetwork(env?: Record<string, string | undefined>): HlNetwork {
  const raw = env ? env.PUBLIC_HL_TESTNET : switchValue();
  return isTestnetValue(raw) ? TESTNET : MAINNET;
}

export const hlIsTestnet = (env?: Record<string, string | undefined>) => hlNetwork(env).isTestnet;

/** Options for `new HttpTransport(...)` (@nktkas/hyperliquid): host + testnet flag, which also sets both signing flags. */
export function hlHttpTransportOptions(network: HlNetwork = hlNetwork()) {
  return { isTestnet: network.isTestnet, apiUrl: network.apiUrl, rpcUrl: network.rpcUrl };
}

/** Options for `new WebSocketTransport(...)` (@nktkas/hyperliquid). */
export function hlWsTransportOptions(network: HlNetwork = hlNetwork()) {
  return { isTestnet: network.isTestnet, url: network.wsUrl };
}

/** Explorer links on Hyperliquid's app for the active network. */
export const hlExplorerTxUrl = (hash: string, network: HlNetwork = hlNetwork()) => `${network.appUrl}/explorer/tx/${hash}`;
export const hlExplorerAddressUrl = (address: string, network: HlNetwork = hlNetwork()) => `${network.appUrl}/explorer/address/${address}`;

/**
 * Coin icons always come from the mainnet app: they are static images, the same tickers on both networks, and the
 * testnet app is not a dependable image host.
 */
export const HL_ICONS_BASE = 'https://app.hyperliquid.xyz/coins/';

/** Hosts a page needs in its CSP connect-src for the active network (middleware lists mainnet today). */
export function hlConnectSources(network: HlNetwork = hlNetwork()): string[] {
  const ws = (url: string) => url.replace(/^https:/, 'wss:');
  return [network.apiUrl, ws(network.apiUrl), network.rpcUrl, ws(network.rpcUrl)];
}
