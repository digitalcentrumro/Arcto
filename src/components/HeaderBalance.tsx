import { useEffect, useId, useRef, useState } from 'react';
import { ArrowDownRight, ArrowLeftRight, ArrowUp, ArrowUpRight, Minus, Plus, Wallet } from 'lucide-react';
import { usePerpsAccount } from './perps-account/account-context';
import { usePortfolioMoney } from './perps-account/PortfolioMoney';
import { POSITIONS_PATH } from '../lib/markets/places';
import { playSound } from '../lib/sound';
import { SpaceMark } from './perps-account/WalletsMenu';
import { Figure, Icon, Skeleton, buttonClass } from './ui';

/**
 * The header's money (owner, 9 Dec 2026: "what is my total portfolio balance across all my wallets, including the open
 * trades"). Every figure comes from the shared portfolio (perps-account/PortfolioMoney.tsx), so it matches Positions:
 *  - Open P/L: one pill, the open trades' profit/loss across every Space, live; a tap opens Positions.
 *  - Portfolio: one pill, the PORTFOLIO VALUE across every Space (free money + what trades hold + open P/L + vaults),
 *    with a "+" for Add money. Its panel: that value as a sum (Available + In trades + Open P/L [+ In vaults + Coins]),
 *    the position size apart, each Space with its value and what's available there, and the money actions for the Space
 *    in use (Add money, Withdraw, and Move when there are several Spaces).
 * Signed out: nothing. Below 900px the header has no room for it (app-shell.css) and the account menu keeps the money.
 */
const USD = { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 } as const;
const SIGNED = { ...USD, signDisplay: 'exceptZero' } as const;
const toneOf = (value: number) => (Math.round(value * 100) > 0 ? 'up' : Math.round(value * 100) < 0 ? 'down' : 'flat');

export default function HeaderBalance({ onDeposit, onWithdraw, onMove, onOpen }: { onDeposit: () => void; onWithdraw: () => void; onMove: () => void; onOpen: (href: string) => void }) {
  const account = usePerpsAccount();
  const money = usePortfolioMoney();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const panelId = useId();
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => { if (!wrap.current?.contains(event.target as Node)) setOpen(false); };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDown); window.removeEventListener('keydown', onKey); };
  }, [open]);

  if (!account.signedIn || !account.address || !money.spaces.length) return null;
  const several = money.spaces.length > 1;
  const all = money.all;
  const ready = Boolean(all);
  // Cents decide the sign shown: a −$0.004 result is flat, not red.
  const pnlTone = all ? toneOf(all.pnl) : 'flat';
  const PnlArrow = pnlTone === 'up' ? ArrowUpRight : pnlTone === 'down' ? ArrowDownRight : Minus;
  const openCount = all?.open ?? 0;
  const trades = `${openCount} open ${openCount === 1 ? 'trade' : 'trades'}${several ? ', every Space' : ''}`;
  const space = account.walletName ?? 'Main';
  const act = (run: () => void) => () => { setOpen(false); playSound('tap'); run(); };
  const scope = several ? `every Space` : null;

  return (
    <div className="hpb">
    <button type="button" className={`hp is-${pnlTone}`} onClick={() => { playSound('tap'); onOpen(POSITIONS_PATH); }}
      title={`Open profit/loss · ${trades}`} aria-label={ready ? undefined : 'Open profit/loss, loading'}>
      <span className="ui-sr">Open profit/loss, {trades}:</span>
      {all ? (
        <>
          <Icon icon={PnlArrow} size="sm" className="hp-icon" />
          <b className="hp-value num"><Figure value={all.pnl} format={SIGNED} /></b>
        </>
      ) : <Skeleton width={64} height={15} label="Loading profit/loss" />}
      <small className="hp-label" aria-hidden="true">P/L</small>
    </button>
    <div className={`hb${open ? ' is-open' : ''}`} ref={wrap} onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button type="button" className="hb-chip" aria-expanded={open} aria-controls={panelId} aria-label={ready ? undefined : 'Portfolio value, loading'}
        onClick={() => setOpen((value) => !value)} onFocus={() => setOpen(true)}>
        <Icon icon={Wallet} size="sm" className="hb-icon" />
        <span className="ui-sr">Portfolio value{scope ? `, ${scope}` : ''}</span>
        <b className="hb-value num">{all ? <Figure value={all.value} format={USD} /> : <Skeleton width={72} height={15} label="Loading portfolio value" />}</b>
      </button>
      <button type="button" className="hb-add" aria-label={`Add money to ${space}`} title={`Add money to ${space}`} onClick={act(onDeposit)}>
        <Icon icon={Plus} size="sm" />
      </button>
      {open && (
        <div id={panelId} className="hb-panel" role="group" aria-label="Portfolio">
          <div className="hb-head">
            <span className="hb-head-label">Portfolio value{scope ? `, ${scope}` : ''}</span>
            <b className="hb-head-value num">{all ? <Figure value={all.value} format={USD} /> : <Skeleton width={120} height={28} label="Loading" />}</b>
          </div>
          {/* The value as a sum: every part a user can check (lib/perps-account/portfolio-money.ts). */}
          <dl className="hb-sums">
            <div><dt>Available</dt><dd className="num">{all ? <Figure value={all.available} format={USD} /> : '–'}</dd></div>
            <div><dt>In trades</dt><dd className="num">{all ? <Figure value={all.inTrades} format={USD} /> : '–'}</dd></div>
            <div><dt>Open P/L</dt><dd className={`num is-${pnlTone}`}>{all ? <Figure value={all.pnl} format={SIGNED} /> : '–'}</dd></div>
            {all && all.vaults > 0.005 && <div><dt>In vaults</dt><dd className="num"><Figure value={all.vaults} format={USD} /></dd></div>}
            {all && all.coins >= 0.01 && <div><dt>Coins</dt><dd className="num"><Figure value={all.coins} format={USD} /></dd></div>}
          </dl>
          {all && all.open > 0 && (
            <p className="hb-size num"><span>Position size</span><b><Figure value={all.positionSize} format={USD} /></b><small>{all.open} open {all.open === 1 ? 'trade' : 'trades'}</small></p>
          )}
          {several && (
            <ul className="hb-list">
              {money.spaces.map((entry) => {
                const share = all && all.value > 0 && entry.figures ? Math.max(0, Math.min(1, entry.figures.value / all.value)) : 0;
                return (
                  <li key={entry.address} className={entry.current ? 'is-current' : undefined}>
                    <SpaceMark name={entry.name} current={entry.current} size="sm" />
                    <span className="hb-name">{entry.name}{entry.current && <small>In use</small>}</span>
                    <span className="hb-amount num">
                      {entry.figures ? <Figure value={entry.figures.value} format={USD} /> : <Skeleton width={56} height={14} label="Loading" />}
                      {entry.figures && <small>{`$${entry.figures.available.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} available`}</small>}
                    </span>
                    <i className="hb-share" aria-hidden="true"><i style={{ transform: `scaleX(${share})` }} /></i>
                  </li>
                );
              })}
            </ul>
          )}
          <div className={`hb-actions${several ? ' has-move' : ''}`}>
            <button type="button" className={buttonClass({ variant: 'primary', size: 'sm' })} onClick={act(onDeposit)}>
              <Icon icon={Plus} size="sm" /><span className="ui-button-label">Add money</span>
            </button>
            <button type="button" className={buttonClass({ variant: 'secondary', size: 'sm' })} onClick={act(onWithdraw)}>
              <Icon icon={ArrowUp} size="sm" /><span className="ui-button-label">Withdraw</span>
            </button>
            {several && (
              <button type="button" className={buttonClass({ variant: 'secondary', size: 'sm' })} onClick={act(onMove)}>
                <Icon icon={ArrowLeftRight} size="sm" /><span className="ui-button-label">Move</span>
              </button>
            )}
          </div>
          {several && <p className="hb-foot">Add money and Withdraw use {space}.</p>}
        </div>
      )}
    </div>
    </div>
  );
}
