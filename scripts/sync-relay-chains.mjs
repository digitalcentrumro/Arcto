// Every network Relay has switched on, saved for the wallet layer (owner, 4 Dec 2026: "full support across all Relay
// networks"). The swap picker reads Relay's live list at runtime; wagmi, Privy, the RPC proxy and the server clients need
// each EVM network's id, gas coin, RPC, explorer and multicall before the page starts, so they read this file.
//
// Writes src/lib/relay-chains.generated.json. Runs before every build and dev start (package.json), and keeps the last
// good file when Relay or DEX Screener can't be reached, so a build never fails on it.
//
// Run by hand: node scripts/sync-relay-chains.mjs
import fs from 'node:fs/promises';

const OUT = 'src/lib/relay-chains.generated.json';
/** Chain types Relay's kit can send to or from. Others (e.g. Zero / Atlas, "atlasvm") can't take an address in the kit. */
const KIT_VM_TYPES = new Set(['evm', 'svm', 'bvm', 'hypevm', 'tvm', 'tonvm', 'lvm', 'xrpvm']);
const STABLE_ORDER = ['USDC', 'USDT', 'USDT0', 'USD₮0', 'USDC.E', 'M.USDC', 'USDBC', 'USDZC', 'USDG', 'USDE', 'DAI', 'USDS'];

let previous = { chains: [] };
try { previous = JSON.parse(await fs.readFile(OUT, 'utf8')); } catch { /* first run */ }
const previousById = new Map(previous.chains.map((chain) => [chain.id, chain]));

let relay;
try {
  const response = await fetch('https://api.relay.link/chains', { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`Relay answered ${response.status}`);
  relay = (await response.json()).chains;
} catch (error) {
  console.log(`[relay-chains] kept the saved list (${previous.chains.length} networks): ${error.message}`);
  process.exit(0);
}

/** Relay-verified dollar tokens for networks whose chain entry lists none (one network per call: a shared search is
 *  filled by the big networks first). */
async function verifiedDollars(chainIds, term = 'usd') {
  const found = [];
  for (const chainId of chainIds) {
    try {
      const response = await fetch('https://api.relay.link/currencies/v2', {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({ chainIds: [chainId], term, verified: true, limit: 20 }),
      });
      if (response.ok) found.push(...(await response.json()).filter((token) => token.metadata?.verified && token.chainId === chainId));
    } catch { /* network stays without a default dollar */ }
  }
  return found;
}

/** The network's main dollar: USDC first, then USDT, from Relay's own (verified) token lists, never a guessed address. */
function mainStable(chain, extra = []) {
  const pool = [...(chain.featuredTokens ?? []), ...(chain.erc20Currencies ?? []), ...(chain.solverCurrencies ?? []), ...extra]
    .filter((token) => token?.address && typeof token.decimals === 'number' && !/^0x0{40}$/i.test(token.address));
  for (const symbol of STABLE_ORDER) {
    const hit = pool.find((token) => String(token.symbol).toUpperCase() === symbol);
    if (hit) return { address: hit.address, symbol: hit.symbol, name: hit.name ?? hit.symbol, decimals: hit.decimals, logo: hit.metadata?.logoURI ?? null };
  }
  return null;
}

/** DEX Screener's name for the network (charts and token data), checked against a real token. Kept from the last run. */
async function dexScreenerSlug(chain, tokens) {
  const known = previousById.get(chain.id)?.dexScreenerSlug;
  if (known) return known;
  if (chain.vmType !== 'evm' || !tokens.length) return null;
  const display = String(chain.displayName).toLowerCase();
  const candidates = [...new Set([chain.name, chain.name.replace(/-/g, ''), display.replace(/[^a-z0-9]/g, ''), display.split(/\s+/)[0], `${chain.name}chain`])];
  for (const slug of candidates) {
    for (const address of tokens.slice(0, 3)) {
      try {
        const response = await fetch(`https://api.dexscreener.com/tokens/v1/${slug}/${address}`, { signal: AbortSignal.timeout(8_000) });
        if (response.ok && (await response.json()).length) return slug;
      } catch { /* try the next one */ }
    }
  }
  return null;
}

const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
/** Multicall3 sits at the same address on nearly every EVM network; checked on the network itself when Relay lists none. */
async function multicall3(chain) {
  if (chain.contracts?.multicall3) return chain.contracts.multicall3;
  const known = previousById.get(chain.id)?.multicall3;
  if (known) return known;
  if (chain.vmType !== 'evm' || !chain.httpRpcUrl) return null;
  try {
    const response = await fetch(chain.httpRpcUrl, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(8_000),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getCode', params: [MULTICALL3, 'latest'] }),
    });
    const { result } = await response.json();
    return typeof result === 'string' && result.length > 2 ? MULTICALL3 : null;
  } catch { return null; }
}

const usable = relay.filter((chain) => !chain.disabled && KIT_VM_TYPES.has(chain.vmType));
const lacking = usable.filter((chain) => chain.vmType === 'evm' && !mainStable(chain)).map((chain) => chain.id);
const extraDollars = await verifiedDollars(lacking);
/** Networks whose gas coin is itself a dollar (Gnosis xDAI, Tempo, Stable, Arc USDC) open on ETH → dollar instead. */
const dollarGas = (chain) => /USD|DAI/i.test(chain.currency?.symbol ?? '');
const ethSearch = await verifiedDollars(usable.filter((chain) => chain.vmType === 'evm' && dollarGas(chain)).map((chain) => chain.id), 'weth');
function ethToken(chain) {
  if (!dollarGas(chain)) return null;
  const hit = [...(chain.featuredTokens ?? []), ...ethSearch.filter((token) => token.chainId === chain.id)]
    .find((token) => /^W?ETH$/i.test(String(token.symbol)) && token.address && !/^0x0{40}$/i.test(token.address));
  return hit ? { address: hit.address, symbol: hit.symbol, name: hit.name ?? hit.symbol, decimals: hit.decimals, logo: hit.metadata?.logoURI ?? null } : null;
}

const chains = [];
for (const chain of usable) {
  const stable = chain.vmType === 'evm' ? mainStable(chain, extraDollars.filter((token) => token.chainId === chain.id)) : null;
  const probeTokens = [stable?.address, ...(chain.featuredTokens ?? []).map((token) => token.address)]
    .filter((address) => address && !/^0x0{40}$/i.test(address));
  chains.push({
    id: chain.id,
    name: chain.name,
    displayName: chain.displayName,
    vmType: chain.vmType,
    rpc: chain.httpRpcUrl || null,
    explorer: chain.explorerUrl || null,
    explorerName: chain.explorerName || null,
    currency: chain.currency ? { symbol: chain.currency.symbol, name: chain.currency.name, decimals: chain.currency.decimals } : null,
    multicall3: await multicall3(chain),
    depositAddress: chain.depositAddressEnabled !== false,
    stable,
    eth: chain.vmType === 'evm' ? ethToken(chain) : null,
    dexScreenerSlug: await dexScreenerSlug(chain, [...new Set(probeTokens)]),
  });
}
chains.sort((a, b) => a.id - b.id);

await fs.writeFile(OUT, `${JSON.stringify({ source: 'https://api.relay.link/chains', chains }, null, 1)}\n`);
console.log(`[relay-chains] ${chains.length} networks saved (${chains.filter((c) => c.vmType === 'evm').length} EVM)`);
