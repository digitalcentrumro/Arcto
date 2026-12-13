import { useMemo } from 'react';
import ShareSheet from '../share/ShareSheet';
import type { ShareTarget } from '../share/share-model';

/**
 * A call to share: an open trade (with what was put in) or a finished one (with its entry and exit). Kept as the shape
 * the Trade, Calls, Packs and Perps screens already hand over; Social v2 draws it with the ONE Share sheet
 * (components/share): card + tail link + Copy link / X / Telegram / WhatsApp / Image, % first, $ only when public.
 */
export type SharedCall = {
  coin: string;
  /** Market name for the link (e.g. "xyz:TSLA"). */
  market: string;
  isLong: boolean;
  pnl: number;
  /** Return on the money put in (open trades), percent. */
  pct: number | null;
  open: boolean;
  stake?: number;
  pace?: string;
  entryPx: number;
  exitPx?: number | null;
};

/** Pure: the old call shape → a Share target. */
export function callTarget(call: SharedCall): ShareTarget {
  const side = call.isLong ? 'up' : 'down';
  const pct = call.pct ?? (call.stake && call.stake > 0 ? (call.pnl / call.stake) * 100 : null);
  const leverage = call.pace ? Number.parseFloat(call.pace.replace(/[^\d.]/g, '')) : NaN;
  return call.open
    ? { kind: 'trade', coin: call.market, side, pct, usd: call.pnl, leverage: Number.isFinite(leverage) ? leverage : null }
    : { kind: 'result', coin: call.market, side, pct, usd: call.pnl };
}

export default function ShareCall({ call, onClose }: { call: SharedCall | null; onClose: () => void }) {
  const target = useMemo(() => (call ? callTarget(call) : null), [call]);
  return <ShareSheet target={target} onClose={onClose} />;
}
