/**
 * Turns wallet / RPC errors (MetaMask, viem, Solana wallets) into one short sentence people can act on.
 * Raw messages carry request dumps, hex call data and version lines that don't fit a notification.
 */
export function friendlyWalletError(cause: unknown, fallback = 'Something went wrong. Try again.') {
  const error = cause as { code?: number; cause?: { code?: number }; shortMessage?: string; message?: string; details?: string } | null;
  const code = error?.code ?? error?.cause?.code;
  const text = [error?.shortMessage, error?.details, error?.message].filter(Boolean).join(' ');

  if (code === 4001 || /user (rejected|denied)|rejected the request|cancelled/i.test(text)) return 'Cancelled in your wallet.';
  if (code === 4100 || /not been authorized|unauthorized/i.test(text)) {
    return 'Your wallet blocked this account or network. Allow it in your wallet, then try again.';
  }
  if (code === 4902 || /unrecognized chain|chain .* not (been )?added|unknown chain/i.test(text)) return 'Your wallet doesn’t have this network yet. Add it, then try again.';
  if (/insufficient funds|exceeds balance/i.test(text)) return 'Not enough balance for this and the network fee.';
  if (/timeout|timed out/i.test(text)) return 'Your wallet didn’t respond in time. Open it and try again.';
  // Hyperliquid
  if (/must deposit before performing actions/i.test(text)) {
    return 'No money on Hyperliquid yet. Deposit first, then set up trading.';
  }
  if (/minimum value of \$?10/i.test(text)) return 'The smallest trade is $10 (amount × leverage). Try a bit more.';
  if (/insufficient margin/i.test(text)) return 'Not enough margin. Lower the amount or leverage, or add money.';
  // A market order with nothing to fill against near the price (thin books, e.g. testnet stocks).
  if (/could not (immediately )?match against any resting orders|could not immediately match/i.test(text)) return 'No match near this price. Nothing traded.';

  // Otherwise keep the first readable sentence, without hex dumps or "Details:/Version:" lines.
  const first = (error?.shortMessage || error?.message || '').split(/\n|Details:|Request Arguments:|Version:/)[0]
    .replace(/0x[a-fA-F0-9]{40,}/g, '…').trim();
  if (!first) return fallback;
  // Raw exchange text ("… asset=750001", "oid=…") is never shown: the plain fallback instead.
  if (/\b(asset|oid|cloid|coin)=\S/i.test(first)) return fallback;
  return first.length > 180 ? `${first.slice(0, 177)}…` : first;
}
