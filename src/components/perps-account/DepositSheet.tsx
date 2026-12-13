import { useEffect, useId, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { createPublicClient, createWalletClient, custom, erc20Abi, formatUnits, http, isAddress, zeroAddress, type Chain, type EIP1193Provider, type WalletClient } from 'viem';
import { convertViemChainToRelayChain, createClient, getClient, type ProgressData, type RelayClient } from '@relayprotocol/relay-sdk';
import { Wallet } from 'lucide-react';
import { Button } from '../ui/Button';
import { Empty } from '../ui/Empty';
import { Icon } from '../ui/Icon';
import { List, Row } from '../ui/List';
import { Sheet } from '../ui/Sheet';
import { NumberField } from '../ui/NumberField';
import { TabPanel, Tabs } from '../ui/Tabs';
import { BRAND } from '../../lib/brand';
import { toast } from '../ToastProvider';
import { EVM_CHAIN_CONFIG_BY_ID, EVM_CHAIN_CONFIGS, HL_PERPS_USDC, RELAY_CHAIN_BY_ID, RELAY_HYPERLIQUID_CHAIN_ID } from '../../lib/chain-registry';
import type { WalletToken } from '../../lib/zerion-chains';
import { HL_BRIDGE_MIN_DEPOSIT_USD, oneLineError } from '../../lib/perps-account/withdraw-rules';
import { hlNetwork } from '../../lib/markets/network';
import {
  assertDepositQuote, assertMinDeposit, cleanDepositInput, depositAmountRaw, MIN_DEPOSIT_RAW, minOutFromPreview, USDC_DECIMALS,
} from '../../lib/perps-account/deposit-rules';
import { usePerpsAccount, walletLabel } from './account-context';
import '../../styles/perps-money.css';

/**
 * Deposit (F13, docs/perps-accounts-design-2026-12-05.md §4.8; plan §17: any token on any Relay EVM chain). Both ways land
 * as USDC on the account's Hyperliquid balance through Relay (destination RELAY_HYPERLIQUID_CHAIN_ID, our /api/relay proxy
 * and its quote policy):
 *  1. From a wallet: a browser wallet (EIP-6963) pays with any token it holds on any EVM network Relay supports (its
 *     balances, or a pasted token address). It is held in this sheet's state only, never handed to Privy (so it can't be
 *     linked to the account), and is forgotten when the sheet closes. EVM wallets only (no Solana / Bitcoin payers).
 *  2. Send to your address: the account's address + QR for native USDC on Arbitrum; "Move to trading" then runs the same
 *     route from the account's own wallet (walletClient()).
 * The recipient is always usePerpsAccount().address (the session's current wallet), never a URL or prop value. Every quote is checked with
 * assertDepositQuote() (recipient, payer, token in, exact amount, HL USDC out, ≥ $5 arriving, price, approvals) right
 * before it is executed.
 */
type Props = { onClose: () => void; /** Called once Relay has taken the deposit (before the sheet closes). */ onDone?: () => void };

/** A token the payer can pay with: Relay's currency id (zero address = the chain's own coin). */
type PayToken = { chainId: number; address: `0x${string}`; symbol: string; decimals: number; icon: string | null };

const ARBITRUM_ID = 42161;
const ARBITRUM_USDC: PayToken = { chainId: ARBITRUM_ID, address: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', symbol: 'USDC', decimals: USDC_DECIMALS, icon: null };
/** Every EVM network Relay supports (chain-registry), by name. */
const EVM_CHAINS = [...EVM_CHAIN_CONFIGS].map(({ chain, label }) => ({ id: chain.id, label, chain })).sort((a, b) => a.label.localeCompare(b.label));
const chainOf = (chainId: number): Chain | undefined => EVM_CHAIN_CONFIG_BY_ID.get(chainId)?.chain;
const chainLabel = (chainId: number) => EVM_CHAIN_CONFIG_BY_ID.get(chainId)?.label ?? `Chain ${chainId}`;

const rpcUrl = (chainId: number) => new URL(`/api/alchemy/${chainId}`, window.location.origin).toString();
const short = (value: string) => `${value.slice(0, 6)}…${value.slice(-4)}`;
const usdc = (value: number) => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const amountShown = (raw: bigint, decimals: number) => {
  const value = Number(formatUnits(raw, decimals));
  return value >= 1 ? value.toLocaleString('en-US', { maximumFractionDigits: 4 }) : Number(value.toPrecision(4)).toString();
};
const isNative = (token: PayToken) => token.address.toLowerCase() === zeroAddress;

/** The page's Relay client (RelayKitProvider makes one where it is mounted); otherwise one for every EVM chain, via our proxy. */
function relayClient(): RelayClient {
  const existing = getClient();
  if (existing) return existing;
  return createClient({
    baseApiUrl: new URL('/api/relay', window.location.origin).toString(),
    source: BRAND.domain,
    chains: EVM_CHAINS.map(({ id, chain }) => {
      const relay = convertViemChainToRelayChain(chain);
      const url = rpcUrl(id);
      return { ...relay, httpRpcUrl: url, viemChain: { ...chain, rpcUrls: { default: { http: [url] } } } };
    }),
  });
}

/** A token's live balance in base units (the chain's own coin, or an ERC-20). */
async function tokenBalance(token: PayToken, owner: `0x${string}`): Promise<bigint> {
  const chain = chainOf(token.chainId);
  if (!chain) throw new Error('Network not supported');
  const client = createPublicClient({ chain, transport: http(rpcUrl(token.chainId)) });
  return isNative(token) ? client.getBalance({ address: owner }) : client.readContract({ address: token.address, abi: erc20Abi, functionName: 'balanceOf', args: [owner] });
}

/** A pasted ERC-20's symbol and decimals, read from the chain. */
async function readToken(chainId: number, address: `0x${string}`): Promise<PayToken> {
  const chain = chainOf(chainId);
  if (!chain) throw new Error('Network not supported');
  const client = createPublicClient({ chain, transport: http(rpcUrl(chainId)) });
  const [symbol, decimals] = await Promise.all([
    client.readContract({ address, abi: erc20Abi, functionName: 'symbol' }),
    client.readContract({ address, abi: erc20Abi, functionName: 'decimals' }),
  ]);
  return { chainId, address, symbol: String(symbol).slice(0, 12) || 'Token', decimals: Number(decimals), icon: null };
}

/** The payer's balances (server-cached, 5 min), EVM networks only. */
async function loadHoldings(owner: string): Promise<WalletToken[]> {
  const response = await fetch(`/api/holdings?address=${encodeURIComponent(owner)}`);
  if (!response.ok) return [];
  const data = await response.json() as { holdings?: WalletToken[] };
  return (Array.isArray(data.holdings) ? data.holdings : []).filter((row) => EVM_CHAIN_CONFIG_BY_ID.has(row.chainId) && /^0x[0-9a-fA-F]{40}$/.test(row.address));
}
const fromHolding = (row: WalletToken): PayToken => ({ chainId: row.chainId, address: row.address as `0x${string}`, symbol: row.symbol, decimals: row.decimals, icon: row.icon });
/** The chain's dollar (Relay's stable for it), else its own coin. */
function defaultToken(chainId: number): PayToken {
  if (chainId === ARBITRUM_ID) return ARBITRUM_USDC;
  const stable = RELAY_CHAIN_BY_ID.get(chainId)?.stable;
  if (stable && /^0x[0-9a-fA-F]{40}$/.test(stable.address)) return { chainId, address: stable.address as `0x${string}`, symbol: stable.symbol, decimals: stable.decimals, icon: stable.logo };
  const chain = chainOf(chainId);
  return { chainId, address: zeroAddress, symbol: chain?.nativeCurrency.symbol ?? 'ETH', decimals: chain?.nativeCurrency.decimals ?? 18, icon: null };
}

/**
 * Relay quote: `amountRaw` of `token` from `payer` into `recipient`'s Hyperliquid USDC, checked before it is returned
 * (assertDepositQuote: ≥ $5 arriving, exact amount, recipient, approvals…). Returns the quote and what it delivers.
 */
async function quoteDeposit(token: PayToken, amountRaw: bigint, payer: `0x${string}`, recipient: `0x${string}`, options: { minOutRaw?: bigint; usdcIn?: boolean } = {}) {
  const quote = await relayClient().actions.getQuote({
    chainId: token.chainId, currency: token.address, toChainId: RELAY_HYPERLIQUID_CHAIN_ID, toCurrency: HL_PERPS_USDC,
    tradeType: 'EXACT_INPUT', amount: amountRaw.toString(), user: payer, recipient,
  });
  const outRaw = assertDepositQuote(quote, { payer, recipient, originChainId: token.chainId, originCurrency: token.address, amountRaw, ...options });
  return { quote, outRaw, outDecimals: Number((quote.details as { currencyOut?: { currency?: { decimals?: number } } } | undefined)?.currencyOut?.currency?.decimals) };
}

function failText(cause: unknown) {
  const line = oneLineError(cause, 'Couldn’t deposit. Try again');
  return /insufficient|exceeds balance/i.test(line) ? 'Not enough balance or gas' : line;
}

/* ---------- Browser wallets (EIP-6963), payer only ---------- */

type Injected = { uuid: string; name: string; icon: string; rdns: string; provider: EIP1193Provider };
type Payer = Injected & { address: `0x${string}` };

/** Browser wallets announced on this page. Read-only: nothing here connects until the user picks one. */
function useInjectedWallets() {
  const [wallets, setWallets] = useState<Injected[]>([]);
  useEffect(() => {
    const onAnnounce = (event: Event) => {
      const detail = (event as CustomEvent<{ info?: { uuid?: string; name?: string; icon?: string; rdns?: string }; provider?: EIP1193Provider }>).detail;
      const info = detail?.info;
      if (!info?.uuid || !detail.provider || /privy/i.test(info.rdns ?? '')) return;
      const entry: Injected = { uuid: info.uuid, name: info.name || 'Wallet', icon: info.icon || '', rdns: info.rdns || '', provider: detail.provider };
      setWallets((current) => (current.some((item) => item.uuid === entry.uuid || item.rdns === entry.rdns) ? current : [...current, entry]));
    };
    window.addEventListener('eip6963:announceProvider', onAnnounce);
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    // Older extensions only set window.ethereum.
    const legacy = window.setTimeout(() => {
      const provider = (window as { ethereum?: EIP1193Provider }).ethereum;
      if (provider) setWallets((current) => (current.length ? current : [{ uuid: 'legacy', name: 'Browser wallet', icon: '', rdns: 'legacy', provider }]));
    }, 500);
    return () => { window.removeEventListener('eip6963:announceProvider', onAnnounce); window.clearTimeout(legacy); };
  }, []);
  return wallets;
}

/** Asks the wallet to forget this site (best effort; many wallets don't support it). */
function forgetPayer(payer: Payer | null) {
  if (!payer) return;
  void Promise.race([
    payer.provider.request({ method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] } as never),
    new Promise((resolve) => window.setTimeout(resolve, 1500)),
  ]).catch(() => undefined);
}

export default function DepositSheet({ onClose, onDone }: Props) {
  const perps = usePerpsAccount();
  const { signedIn, address, login } = perps;
  // Phase 6a: money lands in the current Space, named when the account has several.
  const label = walletLabel(perps);
  const space = perps.walletName ?? 'Main';
  const [tab, setTab] = useState<'wallet' | 'address'>('wallet');
  const close = (open: boolean) => { if (!open) onClose(); };
  if (!signedIn || !address) {
    return (
      <Sheet open onOpenChange={close} title="Add money" size="sm" className="pm-sheet"
        footer={<Button variant="primary" size="lg" block onClick={login}>Sign in</Button>}>
        <p className="pm-note">Sign in to add money.</p>
      </Sheet>
    );
  }
  return (
    <Sheet open onOpenChange={close} title="Add money" description={label ? `Into ${label} · arrives as USDC` : 'Arrives as USDC'} className="pm-sheet">
      <div className="pm">
        <Tabs label="How to add money" value={tab} onValueChange={setTab}
          items={[{ value: 'wallet', label: 'From a wallet' }, { value: 'address', label: 'Send to address' }]}>
          <TabPanel value="wallet"><FromWallet account={address} space={space} onDone={() => { onDone?.(); onClose(); }} /></TabPanel>
          <TabPanel value="address"><ToAddress account={address} onDone={() => { onDone?.(); onClose(); }} /></TabPanel>
        </Tabs>
      </div>
    </Sheet>
  );
}

/* ---------- 1. From a wallet: any token, any EVM chain ---------- */

function FromWallet({ account, space, onDone }: { account: `0x${string}`; space: string; onDone: () => void }) {
  const id = useId();
  const wallets = useInjectedWallets();
  const [payer, setPayer] = useState<Payer | null>(null);
  const [connecting, setConnecting] = useState('');
  const [holdings, setHoldings] = useState<WalletToken[] | null>(null);
  const [chainId, setChainId] = useState(ARBITRUM_ID);
  const [token, setToken] = useState<PayToken>(ARBITRUM_USDC);
  const [pasted, setPasted] = useState('');
  const [pasteError, setPasteError] = useState('');
  const [balance, setBalance] = useState<{ key: string; raw: bigint } | null>(null);
  const [amountText, setAmountText] = useState('');
  const [preview, setPreview] = useState<{ key: string; outRaw: bigint; outDecimals: number } | null>(null);
  const [quoteError, setQuoteError] = useState<{ key: string; text: string } | null>(null);
  const [status, setStatus] = useState<'' | 'confirm' | 'sending'>('');
  // Forgotten when the sheet closes: the ref sees the latest payer at unmount.
  const payerRef = useRef<Payer | null>(null);
  payerRef.current = payer;
  useEffect(() => () => forgetPayer(payerRef.current), []);
  const reset = () => { setPayer(null); setHoldings(null); setAmountText(''); setPreview(null); setPasted(''); };
  // The wallet switched account or disconnected: drop it (the user picks again).
  useEffect(() => {
    if (!payer) return;
    const provider = payer.provider as EIP1193Provider & { on?: (event: string, fn: (...args: unknown[]) => void) => void; removeListener?: (event: string, fn: (...args: unknown[]) => void) => void };
    const drop = (accounts?: unknown) => {
      const list = Array.isArray(accounts) ? accounts.map(String) : [];
      if (!list.length || list[0].toLowerCase() !== payer.address.toLowerCase()) reset();
    };
    const disconnected = () => drop([]);
    provider.on?.('accountsChanged', drop);
    provider.on?.('disconnect', disconnected);
    return () => { provider.removeListener?.('accountsChanged', drop); provider.removeListener?.('disconnect', disconnected); };
  }, [payer]);

  async function connect(wallet: Injected) {
    setConnecting(wallet.uuid);
    try {
      const accounts = await wallet.provider.request({ method: 'eth_requestAccounts' }) as string[];
      const first = accounts?.[0];
      if (!first || !/^0x[0-9a-fA-F]{40}$/.test(first)) throw new Error('No account in that wallet');
      if (first.toLowerCase() === account.toLowerCase()) throw new Error('That’s this account. Use another wallet');
      setPayer({ ...wallet, address: first as `0x${string}` });
    } catch (cause) { toast(failText(cause), 'error'); } finally { setConnecting(''); }
  }

  // The payer's balances; start on its largest dollar (each chain's Relay stable: spam tokens often carry fake values),
  // else its most valuable token, else USDC on Arbitrum.
  useEffect(() => {
    if (!payer) return;
    let active = true;
    void loadHoldings(payer.address).then((rows) => {
      if (!active) return;
      setHoldings(rows);
      const dollar = rows.find((row) => row.address.toLowerCase() === RELAY_CHAIN_BY_ID.get(row.chainId)?.stable?.address.toLowerCase());
      const first = dollar ?? rows[0];
      if (first) { setChainId(first.chainId); setToken(fromHolding(first)); }
    }).catch(() => { if (active) setHoldings([]); });
    return () => { active = false; };
  }, [payer]);

  const tokenKey = `${token.chainId}:${token.address.toLowerCase()}:${payer?.address ?? ''}`;
  useEffect(() => {
    if (!payer) return;
    let active = true;
    void tokenBalance(token, payer.address).then((raw) => { if (active) setBalance({ key: tokenKey, raw }); }).catch(() => undefined);
    return () => { active = false; };
  }, [token, payer, tokenKey]);
  const liveBalance = balance?.key === tokenKey ? balance.raw : null;

  // A pasted token address on the chosen chain.
  useEffect(() => {
    setPasteError('');
    const value = pasted.trim();
    if (!value) return;
    if (!isAddress(value)) { setPasteError('Not a token address'); return; }
    let active = true;
    void readToken(chainId, value as `0x${string}`).then((found) => { if (active) { setToken(found); setAmountText(''); } })
      .catch(() => { if (active) setPasteError(`Not a token on ${chainLabel(chainId)}`); });
    return () => { active = false; };
  }, [pasted, chainId]);

  const onChain = useMemo(() => (holdings ?? []).filter((row) => row.chainId === chainId).slice(0, 6), [holdings, chainId]);
  const heldChains = useMemo(() => new Set((holdings ?? []).map((row) => row.chainId)), [holdings]);
  const chainChoices = useMemo(() => [...EVM_CHAINS.filter((entry) => heldChains.has(entry.id)), ...EVM_CHAINS.filter((entry) => !heldChains.has(entry.id))], [heldChains]);

  function pickChain(next: number) {
    setChainId(next);
    setPasted('');
    const first = (holdings ?? []).find((row) => row.chainId === next);
    setToken(first ? fromHolding(first) : defaultToken(next));
    setAmountText('');
  }

  const amountRaw = depositAmountRaw(amountText, token.decimals);
  const tooBig = amountRaw != null && liveBalance != null && amountRaw > liveBalance;
  const key = `${tokenKey}:${amountRaw ?? ''}`;
  const current = preview?.key === key ? preview : null;
  // Paying needs a checked preview for exactly this amount (the fresh quote is compared with it).
  const ready = Boolean(payer) && amountRaw != null && !tooBig && Boolean(current) && !status;

  // A checked quote to show what arrives, a moment after typing stops.
  useEffect(() => {
    if (!payer || amountRaw == null || tooBig) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void quoteDeposit(token, amountRaw, payer.address, account)
        .then(({ outRaw, outDecimals }) => { if (active) setPreview({ key, outRaw, outDecimals }); })
        .catch((cause) => { if (active) { setPreview(null); setQuoteError({ key, text: failText(cause) }); } });
    }, 700);
    return () => { active = false; window.clearTimeout(timer); };
  }, [key, payer, amountRaw, token, account, tooBig]);

  async function deposit() {
    if (!payer || !ready || amountRaw == null || !current) return;
    const chain = chainOf(token.chainId);
    if (!chain) return;
    setStatus('confirm');
    try {
      const wallet: WalletClient = createWalletClient({ account: payer.address, chain, transport: custom(payer.provider) });
      // A fresh quote at the moment of paying, checked again and held to the preview the user saw (at most 1% less).
      const { quote } = await quoteDeposit(token, amountRaw, payer.address, account, { minOutRaw: minOutFromPreview(current.outRaw) });
      await relayClient().actions.execute({
        quote, wallet,
        onProgress: (data: ProgressData) => { if (data.txHashes?.length) setStatus('sending'); },
      });
      toast('Deposit on its way', 'success');
      onDone();
    } catch (cause) { toast(failText(cause), 'error'); } finally { setStatus(''); }
  }

  if (!payer) {
    return (
      <div className="pm-pane">
        {wallets.length ? (
          <List label="Browser wallets" className="pm-wallets">
            {wallets.map((wallet) => (
              <Row key={wallet.uuid} disabled={Boolean(connecting)} onClick={() => void connect(wallet)} chevron
                leading={wallet.icon ? <img className="pm-wallet-icon" src={wallet.icon} alt="" width={24} height={24} /> : <span className="pm-wallet-icon is-blank"><Icon icon={Wallet} size="sm" /></span>}
                label={wallet.name} value={connecting === wallet.uuid ? <span className="pm-wallet-wait">Check your wallet…</span> : undefined} />
            ))}
          </List>
        ) : <Empty icon={Wallet} size="sm" className="pm-empty" title="No browser wallet found. Use Send to address." />}
        <p className="pm-note">EVM wallets only · any token · not linked to your account</p>
      </div>
    );
  }

  const outShown = current && current.outDecimals >= 0 ? usdc(Number(formatUnits(current.outRaw, current.outDecimals))) : '—';
  const listed = onChain.some((row) => row.address.toLowerCase() === token.address.toLowerCase());
  return (
    <div className="pm-pane">
      <div className="pm-from">
        {payer.icon ? <img className="pm-wallet-icon" src={payer.icon} alt="" width={28} height={28} /> : <span className="pm-wallet-icon is-blank"><Icon icon={Wallet} size="sm" /></span>}
        <span className="pm-from-text"><small>From</small><b>{payer.name}</b> <span className="mono">{short(payer.address)}</span></span>
        <Button variant="quiet" size="sm" onClick={() => { forgetPayer(payer); reset(); }}>Change</Button>
      </div>
      <label className="pm-field" htmlFor={`${id}-chain`}>
        <small>Network</small>
        <select id={`${id}-chain`} value={chainId} onChange={(event) => pickChain(Number(event.target.value))}>
          {chainChoices.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
        </select>
      </label>
      <div className="pm-tokens" role="radiogroup" aria-label="Token">
        {onChain.map((row) => {
          const chosen = token.chainId === row.chainId && token.address.toLowerCase() === row.address.toLowerCase();
          return (
            <button key={`${row.chainId}:${row.address}`} type="button" role="radio" aria-checked={chosen} className="pm-text" onClick={() => { setPasted(''); setToken(fromHolding(row)); setAmountText(''); }}>
              {row.icon ? <img src={row.icon} alt="" width={16} height={16} /> : null}{row.symbol}
            </button>
          );
        })}
        {!listed && <button type="button" role="radio" aria-checked className="pm-text">{token.icon ? <img src={token.icon} alt="" width={16} height={16} /> : null}{token.symbol}</button>}
      </div>
      <label className="pm-field" htmlFor={`${id}-paste`}>
        <input id={`${id}-paste`} className="mono" value={pasted} placeholder="or paste a token address" autoComplete="off" spellCheck={false}
          aria-label="Token address" aria-invalid={Boolean(pasteError)} onChange={(event) => setPasted(event.target.value.trim())} />
      </label>
      {pasteError && <p className="pm-error" role="alert">{pasteError}</p>}
      <NumberField id={`${id}-amount`} size="lg" ariaLabel={`Amount in ${token.symbol}`} suffix={token.symbol} value={amountText}
        onValueChange={(text) => setAmountText(cleanDepositInput(text, token.decimals))}
        hint={liveBalance == null ? 'Balance —' : <>Balance <b className="num">{amountShown(liveBalance, token.decimals)}</b></>}
        // The chain's own coin keeps some back for gas: no Max there.
        action={liveBalance != null && liveBalance > 0n && !isNative(token) ? <Button variant="quiet" size="sm" onClick={() => setAmountText(formatUnits(liveBalance, token.decimals))}>Max</Button> : undefined} />
      <dl className="pm-summary">
        <div><dt>To</dt><dd><b>{space}</b> <span className="mono">{short(account)}</span></dd></div>
        <div className="is-total"><dt>You get</dt><dd><b className="num">{outShown}</b> USDC</dd></div>
      </dl>
      {tooBig && <p className="pm-error" role="alert">More than your balance</p>}
      {!tooBig && quoteError?.key === key && !current && <p className="pm-error" role="alert">{quoteError.text}</p>}
      <Button variant="primary" size="lg" block disabled={!ready} aria-busy={Boolean(status) || undefined} onClick={() => void deposit()}>
        {status === 'confirm' ? `Confirm in ${payer.name}…` : status === 'sending' ? 'Sending…' : amountRaw != null ? `Deposit ${amountShown(amountRaw, token.decimals)} ${token.symbol}` : 'Deposit'}
      </Button>
      <p className="pm-note">Arrives as USDC · at least ${HL_BRIDGE_MIN_DEPOSIT_USD}</p>
    </div>
  );
}

/* ---------- 2. Send to your address ---------- */

function ToAddress({ account, onDone }: { account: `0x${string}`; onDone: () => void }) {
  const { walletClient } = usePerpsAccount();
  const [qr, setQr] = useState('');
  const [copied, setCopied] = useState(false);
  const [balance, setBalance] = useState<bigint | null>(null);
  const [status, setStatus] = useState<'' | 'sending'>('');

  useEffect(() => {
    void QRCode.toDataURL(account, { margin: 1, width: 320, errorCorrectionLevel: 'M', color: { dark: '#08121fff', light: '#ffffffff' } }).then(setQr).catch(() => setQr(''));
  }, [account]);
  // Native USDC waiting on Arbitrum at the account's address; read again every 4 s while the sheet is open (one balance
  // call; Arbitrum makes a block every ~0.25 s, so an arrival shows within seconds).
  useEffect(() => {
    let active = true;
    const read = () => void tokenBalance(ARBITRUM_USDC, account).then((value) => { if (active) setBalance(value); }).catch(() => undefined);
    read();
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') read(); }, 4_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [account]);

  // Everything waiting there, in base units (no float rounding).
  const movable = balance ?? 0n;
  const canMove = movable >= MIN_DEPOSIT_RAW;
  async function move() {
    if (!canMove || status) return;
    setStatus('sending');
    try {
      assertMinDeposit(movable);
      const wallet = await walletClient();
      // Payer and recipient are both the account; USDC in, so the 90% floor is checked on raw amounts.
      const { quote } = await quoteDeposit(ARBITRUM_USDC, movable, account, account, { usdcIn: true });
      await relayClient().actions.execute({ quote, wallet });
      toast('Moving to trading', 'success');
      onDone();
    } catch (cause) { toast(failText(cause), 'error'); } finally { setStatus(''); }
  }

  return (
    <div className="pm-pane pm-receive">
      <div className="pm-qr-panel">
        <span className="pm-qr-frame">
          {qr ? <img className="pm-qr" src={qr} alt="QR code of your address" width={168} height={168} /> : <span className="pm-qr" aria-hidden="true" />}
        </span>
        <span className="pm-net"><span className="pm-net-dot" aria-hidden="true" />USDC · Arbitrum</span>
      </div>
      <p className="pm-address">
        <code className="mono">{account}</code>
        <Button variant="quiet" size="sm" onClick={() => {
          void navigator.clipboard?.writeText(account).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1600); }).catch(() => undefined);
        }}>{copied ? 'Copied' : 'Copy'}</Button>
      </p>
      {/* Owner, 8 Dec 2026: "what is Waiting on Arbitrum?" Say what it watches, what to do next, and that a transfer on
          Hyperliquid itself skips this step. */}
      <p className="pm-note">
        Send native USDC on <b>Arbitrum</b> (min {HL_BRIDGE_MIN_DEPOSIT_USD} USDC). It shows below once it lands; then tap Move to trading.
        Sending from another Hyperliquid account? Use the same address: it goes straight to your trading balance, nothing to move.
      </p>
      {hlNetwork().isTestnet && <p className="pm-note is-warn">Testnet: this watches real Arbitrum USDC. For test money, use Hyperliquid’s testnet faucet.</p>}
      <dl className="pm-summary">
        <div className="is-total"><dt>Arrived on Arbitrum, not moved yet</dt><dd><b className="num">{balance == null ? '—' : usdc(Number(formatUnits(balance, USDC_DECIMALS)))}</b> USDC</dd></div>
      </dl>
      <Button variant="primary" size="lg" block disabled={!canMove || Boolean(status)} aria-busy={Boolean(status) || undefined} onClick={() => void move()}>
        {status ? 'Moving…' : 'Move to trading'}
      </Button>
    </div>
  );
}
