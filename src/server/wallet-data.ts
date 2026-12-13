import { cached } from './redis';

/**
 * Wallet token balances from Zerion (server only; the key never reaches the browser): the Deposit sheet's
 * "Your tokens" list (/api/holdings). Cached per wallet so the free quota lasts.
 */

const env = (name: string) => (process.env[name] || (import.meta.env as Record<string, string | undefined>)[name] || '').trim();
export const zerionConfigured = () => Boolean(env('ZERION_API_KEY'));

export const isEvmAddress = (value: string) => /^0x[a-fA-F0-9]{40}$/.test(value);

class ProviderError extends Error {
  constructor(message: string, readonly status = 502) { super(message); }
}

/**
 * Zerion's plan limits are per second and per day (the demo tier is 1 request/second, 300/day). Every
 * call goes through one queue that waits for the per-second window, retries once after a 429, and
 * remembers how many daily calls are left.
 */
let zerionQueue: Promise<unknown> = Promise.resolve();
let zerionNextAt = 0;
let zerionSpacingMs = 1_050;
const zerionBudget = { dayRemaining: Number.POSITIVE_INFINITY };

function readZerionLimits(response: Response) {
  const perSecond = Number(response.headers.get('ratelimit-org-second-limit') ?? Number.NaN);
  if (perSecond > 0) zerionSpacingMs = Math.ceil(1000 / perSecond) + 50;
  // A missing header must not read as 0 (Number(null) === 0).
  const remainingHeader = response.headers.get('ratelimit-org-day-remaining');
  const remaining = remainingHeader == null ? Number.NaN : Number(remainingHeader);
  if (Number.isFinite(remaining)) zerionBudget.dayRemaining = remaining;
}

async function zerionFetch(url: string, key: string) {
  const run = async () => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const wait = zerionNextAt - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      zerionNextAt = Date.now() + zerionSpacingMs;
      const response = await fetch(url, {
        headers: { accept: 'application/json', authorization: `Basic ${Buffer.from(`${key}:`).toString('base64')}` },
        signal: AbortSignal.timeout(12_000),
      });
      readZerionLimits(response);
      if (response.status !== 429 || attempt === 1 || zerionBudget.dayRemaining <= 0) return response;
      const reset = Number(response.headers.get('ratelimit-org-second-reset'));
      zerionNextAt = Date.now() + Math.max(1, Number.isFinite(reset) ? reset : 1) * 1000;
    }
    throw new Error('unreachable');
  };
  const result = zerionQueue.then(run, run);
  zerionQueue = result.catch(() => undefined);
  return result;
}

async function zerion(path: string) {
  const key = env('ZERION_API_KEY');
  if (!key) throw new ProviderError('Wallet balances are not configured yet.', 503);
  const response = await zerionFetch(`https://api.zerion.io${path}`, key);
  if (response.status === 429) throw new ProviderError('Wallet balances are busy. Try again in a minute.', 429);
  if (response.status === 400 || response.status === 404) throw new ProviderError('This wallet is not supported by the balance provider.', 400);
  if (response.status === 503 || response.status === 202) throw new ProviderError('This wallet is being indexed for the first time. Try again in a minute.', 503);
  if (!response.ok) throw new ProviderError(`Balance provider returned ${response.status}.`);
  return response.json();
}

const num = (value: unknown) => {
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : null;
};

export type Holding = {
  id: string;
  symbol: string;
  name: string;
  icon: string | null;
  chain: string;
  address: string | null;
  quantity: number;
  /** Raw integer balance and token decimals (for balance-aware pickers). */
  rawQuantity?: string | null;
  decimals?: number | null;
  priceUsd: number | null;
  valueUsd: number | null;
  change24hPercent: number | null;
};

async function zerionPositions(address: string): Promise<Holding[]> {
  const body = await zerion(`/v1/wallets/${encodeURIComponent(address)}/positions/?filter[positions]=only_simple&filter[trash]=only_non_trash&currency=usd&sort=-value`);
  const rows = Array.isArray(body?.data) ? body.data : [];
  return rows.flatMap((row: any): Holding[] => {
    const attributes = row?.attributes ?? {};
    const info = attributes.fungible_info ?? {};
    if (attributes.flags?.displayable === false || attributes.flags?.is_trash) return [];
    const chain = String(row?.relationships?.chain?.data?.id ?? '');
    const implementation = Array.isArray(info.implementations) ? info.implementations.find((item: any) => item?.chain_id === chain) : null;
    const quantity = num(attributes.quantity?.float) ?? 0;
    if (quantity <= 0) return [];
    return [{
      id: String(row?.id ?? `${chain}:${info.id}`),
      symbol: String(info.symbol ?? '?'),
      name: String(info.name ?? info.symbol ?? 'Token'),
      icon: typeof info.icon?.url === 'string' ? info.icon.url : null,
      chain,
      address: implementation?.address ?? null,
      quantity,
      rawQuantity: typeof attributes.quantity?.int === 'string' && /^\d+$/.test(attributes.quantity.int) ? attributes.quantity.int : null,
      decimals: Number.isInteger(attributes.quantity?.decimals) ? attributes.quantity.decimals : null,
      priceUsd: num(attributes.price),
      valueUsd: num(attributes.value),
      change24hPercent: num(attributes.changes?.percent_1d),
    }];
  });
}

/** Holdings, cached 5 minutes per wallet. When Zerion is busy or today's quota is used up, the last good copy (up to
 *  6 hours old) is shown instead of an error. */
export async function loadHoldings(address: string, refresh = false): Promise<Holding[]> {
  return cached(`holdings:v1:${address.toLowerCase()}`, 300, () => zerionPositions(address), { staleSeconds: 6 * 60 * 60, refresh });
}
