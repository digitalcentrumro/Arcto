import { useState } from 'react';
import { coinLabel, type Market } from '../../lib/hyperliquid';
import { timeLeft, twapLabel, type TwapRun } from '../../lib/markets/twap';
import { stopTwap } from '../../lib/markets/twap-client';
import { friendlyWalletError } from '../../lib/wallet-errors';
import { playSound } from '../../lib/sound';
import { useToast } from '../ToastProvider';
import { Button, Pagination, usePaged } from '../ui';

/**
 * Running TWAPs ("Over time · 37% done") on hairlines: coin and side, a thin progress line, time left, Cancel
 * (Hyperliquid twapCancel with the trading key; what filled stays in the trade).
 */
export default function TwapRows({ runs, user, marketByName, onChange }: {
  runs: TwapRun[];
  user: string | null;
  marketByName: ReadonlyMap<string, Market>;
  onChange?: () => void;
}) {
  const notify = useToast();
  const [stopping, setStopping] = useState<number | null>(null);
  const paged = usePaged(runs);
  if (!runs.length) return null;

  const stop = async (run: TwapRun) => {
    const market = marketByName.get(run.coin);
    if (!user || !market || stopping != null) return;
    setStopping(run.twapId);
    try {
      await stopTwap(user, market, run.twapId);
      notify(`Cancelled · ${coinLabel(run.coin)}`, 'success');
      playSound('tick');
      onChange?.();
    } catch (cause) {
      notify(friendlyWalletError(cause), 'error');
    } finally {
      setStopping(null);
    }
  };

  return (
    <>
      <ul className="tr-twaps" aria-label="Over time">
        {paged.items.map((run) => {
          return (
            <li key={run.twapId} className="tr-twap">
              <span className="tr-twap-text">
                <b>{twapLabel(run.pct)}</b>
                <small>
                  <span className={run.isBuy ? 'is-up' : 'is-down'}>{run.isBuy ? 'Up' : 'Down'}</span> {coinLabel(run.coin)}
                  {' · '}<span className="num">{timeLeft(run.endsAt, Date.now())}</span>
                </small>
              </span>
              <span className="tr-twap-bar" role="progressbar" aria-label={`${coinLabel(run.coin)} over time`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={run.pct}>
                <span style={{ transform: `scaleX(${run.pct / 100})` }} />
              </span>
              <Button variant="quiet" size="sm" loading={stopping === run.twapId} disabled={stopping != null && stopping !== run.twapId}
                aria-label={`Cancel ${coinLabel(run.coin)} over time`} onClick={() => { void stop(run); }}>
                {stopping === run.twapId ? 'Cancelling…' : 'Cancel'}
              </Button>
            </li>
          );
        })}
      </ul>
      <Pagination {...paged.control} label="Over time pages" />
    </>
  );
}
