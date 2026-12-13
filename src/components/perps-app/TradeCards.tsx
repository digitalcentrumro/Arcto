import { useState, type CSSProperties } from 'react';
import { Flag, Inbox, LoaderCircle, LockKeyhole, LogOut, Plus, Share2, SplitSquareHorizontal } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { coinLabel, type Market, type Position, type Tpsl } from '../../lib/hyperliquid';
import type { Trip } from '../../lib/trade-replay';
import {
  HL_TAKER_FEE, afterFees, bankHalf as halfOf, canLockIn, clampStake, finishPrices, finishUsd, lockInPrice, minStake, openFeeOf, paceFor, returnPercent, roomLeft, stakeOf,
} from '../../lib/perps-app/sizing';
import {
  ago, cashOutLine, closedToast, finishLine, finishProblem, money, price, roomLine, signedMoney, signedPercent, tone,
} from '../../lib/perps-app/words';
import { useToast } from '../ToastProvider';
import { Button, Empty, Icon, IconButton, Kicker, List, NumberField, Pagination, Row, Sheet, Switch, usePaged } from '../ui';
import { CoinIcon } from '../PerpsMarketPicker';
import type { SharedCall } from './ShareCall';
import type { PerpsData } from './use-perps-data';
import BucketCard from './buckets/BucketCard';
import { useBucketGroups } from './buckets/use-buckets';
import '../../styles/trade-screen.css';

type Sheet = { kind: 'cash' | 'half' | 'finish' | 'add'; coin: string } | null;

const parseMoney = (text: string) => { const value = Number(text.replace(/[^0-9.]/g, '')); return Number.isFinite(value) ? value : 0; };

/** The leverage a card's trade acts like: its own (a share that joined at a lower leverage) or the coin's. */
const actsLike = (position: Position) => (position.shareLeverage ? Number(position.shareLeverage.toFixed(1)) : Math.round(position.leverage));
/** "Easy · 1× · in a 2× trade" when the share acts unlike the coin's trade, else "Steady · 5×". */
function paceLine(position: Position) {
  const own = actsLike(position);
  const coin = Math.round(position.leverage);
  return <>{paceFor(own).name} · <span className="num">{own}×</span>{own !== coin && <> · in a <span className="num">{coin}×</span> trade</>}</>;
}


/** One open trade as a plain card: the result big, what went in, how much room it has, finish lines, four actions. */
function TradeCard({ position, market, lines, busy, openFeeUsd, closeRate, onAction, onShare, onOpen }: {
  position: Position; market: Market | undefined; lines: Tpsl | null; busy: string | null;
  /** Fees already paid to open what is still held, and the fee rate a close pays now. */
  openFeeUsd: number; closeRate: number;
  onAction: (kind: 'cash' | 'half' | 'finish' | 'add') => void; onShare: () => void; onOpen: () => void;
}) {
  const coin = coinLabel(position.coin);
  const isLong = position.size > 0;
  const stake = stakeOf(position);
  const pct = returnPercent(position.pnlUsd, stake);
  const mark = market?.markPx ?? position.entryPx;
  const room = roomLeft(mark, position.liquidationPx, isLong);
  const health = room == null ? 1 : Math.min(1, room / 0.3);
  const goal = lines?.tp ? finishUsd(position, lines.tp.px) : null;
  const floor = lines?.sl ? finishUsd(position, lines.sl.px) : null;
  const half = halfOf(position.size, mark);
  const working = busy?.endsWith(`:${position.coin}`);
  const t = tone(position.pnlUsd);
  // After fees (owner, 4 Dec 2026): the result once the opening fee and the fee to close now are paid, and where that is 0.
  const net = afterFees({ size: position.size, entryPx: position.entryPx, markPx: mark, pnlUsd: position.pnlUsd, openFeeUsd, closeRate });
  return (
    <motion.article className={`pz-card is-${t}`} layout initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, height: 0, marginBottom: 0 }} transition={{ type: 'spring', stiffness: 300, damping: 30 }}>
      <header className="pz-card-head">
        <button type="button" className="pz-card-name" onClick={onOpen} title={`Open ${coin}`}>
          <CoinIcon coin={position.coin} size={26} />
          <b>{coin}</b>
          <span className={isLong ? 'is-up' : 'is-down'}>{isLong ? 'Up' : 'Down'}</span>
          <small>{paceLine(position)}</small>
        </button>
        <IconButton icon={Share2} label={`Share your ${coin} trade`} tooltip onClick={onShare} />
      </header>
      <p className={`pz-card-pnl num is-${t}`}>
        <motion.b key={t} initial={{ opacity: 0.4 }} animate={{ opacity: 1 }}>{signedMoney(position.pnlUsd)}</motion.b>
        <small>{signedPercent(pct)}</small>
      </p>
      <p className="pz-card-line">You put in <b className="num">{money(stake)}</b> · now <b className="num">{money(Math.max(0, stake + position.pnlUsd))}</b></p>
      <p className="pz-card-line pz-card-net" title={`Opening fee ${money(openFeeUsd)} paid · closing now costs about ${money(net.closeFeeUsd)} · holding cost not included`}>
        After fees <b className={`num is-${tone(net.netUsd)}`}>{signedMoney(net.netUsd)}</b>
        {net.breakEvenPx != null && <> · break-even at <b className="num">{price(net.breakEvenPx)}</b></>}
      </p>
      {room != null && (
        <div className={`pz-room${health < 0.25 ? ' is-tight' : health < 0.5 ? ' is-watch' : ''}`}>
          <i style={{ '--room': `${Math.max(2, health * 100)}%` } as CSSProperties} aria-hidden="true" />
          <span>{roomLine(coin, isLong, room)}</span>
        </div>
      )}
      <p className="pz-card-finish">
        <Icon icon={Flag} size="sm" tone="muted" />
        {finishLine(goal, floor)}
        {lines?.tp && <small className="num"> · target at {price(lines.tp.px)}</small>}
        {lines?.sl && <small className="num"> · stop at {price(lines.sl.px)}</small>}
      </p>
      <div className="pz-actions">
        <Button variant="quiet" size="sm" icon={LogOut} disabled={Boolean(working)} loading={busy === `close:${position.coin}`} onClick={() => onAction('cash')}>Cash out</Button>
        <Button variant="quiet" size="sm" icon={SplitSquareHorizontal} disabled={Boolean(working) || !half.ok} title={half.ok ? undefined : 'Too small to split'} onClick={() => onAction('half')}>{position.pnlUsd >= 0 ? 'Bank half' : 'Halve'}</Button>
        <Button variant="quiet" size="sm" icon={Flag} disabled={Boolean(working)} onClick={() => onAction('finish')}>Target & stop</Button>
        <Button variant="quiet" size="sm" icon={Plus} disabled={Boolean(working)} onClick={() => onAction('add')}>Add</Button>
      </div>
    </motion.article>
  );
}

/** Your trades column: open trade cards, then recent results (each shareable). The action sheets live here. */
const RESULTS_PER_PAGE = 5;

export default function TradeCards({ data, onOpenMarket, onShare, onDeposit, coin: onlyCoin }: {
  data: PerpsData;
  onOpenMarket: (name: string) => void;
  onShare: (call: SharedCall) => void;
  onDeposit?: () => void;
  /** The Trade screen (phase 2): only this coin's cards and results. Absent: every coin (the Calls page). */
  coin?: string;
}) {
  const notify = useToast();
  // Shown: every coin, or only `coin` (the data itself is never filtered: pack records are pruned against all of it).
  const ofCoin = <T extends { coin: string }>(list: T[]) => (onlyCoin ? list.filter((item) => item.coin === onlyCoin) : list);
  const results = ofCoin(data.results);
  const positionCount = ofCoin(data.positions).length;
  // Recent results, 5 a page (owner, 4 Dec 2026).
  const resultsPaged = usePaged(results, { pageSize: RESULTS_PER_PAGE, resetKey: onlyCoin });
  const [sheet, setSheet] = useState<Sheet>(null);
  const [goalText, setGoalText] = useState('');
  const [floorText, setFloorText] = useState('');
  const [lockIn, setLockIn] = useState(false);
  const [addText, setAddText] = useState('');
  // Trades opened together as a bucket show as one bucket card; the rest as single cards.
  const buckets = useBucketGroups(data);
  // The open cards (buckets, then single trades), 10 a page (owner, 7 Dec 2026).
  const cards = [
    ...buckets.groups.filter(({ legs }) => !onlyCoin || legs.some((leg) => leg.coin === onlyCoin)).map((group) => ({ kind: 'bucket' as const, ...group })),
    ...ofCoin(buckets.loose).map((p) => ({ kind: 'single' as const, position: p })),
  ];
  const cardsPaged = usePaged(cards, { resetKey: onlyCoin });

  const position = sheet ? data.positions.find((p) => p.coin === sheet.coin) ?? null : null;
  const market = position ? data.marketByName.get(position.coin) : undefined;
  const coin = position ? coinLabel(position.coin) : '';
  const isLong = (position?.size ?? 0) > 0;
  const stake = position ? stakeOf(position) : 0;
  const mark = market?.markPx ?? position?.entryPx ?? 0;
  const lines = position ? data.tpsl[position.coin] ?? null : null;
  const closeSheet = () => setSheet(null);

  /** What this trade really paid to open (from its fills) and what a close pays now (taker only while it's free). */
  function cardFees(p: Position) {
    const market = data.marketByName.get(p.coin) ?? null;
    const builder = data.builderRate(market);
    const closeNotional = Math.abs(p.size) * (market?.markPx ?? p.entryPx);
    const closeRate = HL_TAKER_FEE + (data.freeLeft() >= closeNotional ? 0 : builder);
    return { openFeeUsd: openFeeOf(p.size, p.entryPx, data.openTrips.get(p.coin), HL_TAKER_FEE + builder), closeRate };
  }

  function openSheet(kind: 'cash' | 'half' | 'finish' | 'add', p: Position) {
    setSheet({ kind, coin: p.coin });
    if (kind === 'finish') {
      const current = data.tpsl[p.coin];
      setGoalText(current?.tp ? String(Math.max(0, finishUsd(p, current.tp.px))) : '');
      setFloorText(current?.sl ? String(Math.max(0, -finishUsd(p, current.sl.px))) : '');
      setLockIn(false);
    }
    if (kind === 'add') setAddText(String(Math.min(25, Math.floor((data.balance ?? 0) * 100) / 100)));
  }

  const shareOpen = (p: Position) => onShare({
    coin: coinLabel(p.coin), market: p.coin, isLong: p.size > 0, pnl: p.pnlUsd, pct: returnPercent(p.pnlUsd, stakeOf(p)), open: true,
    stake: stakeOf(p), pace: `${paceFor(actsLike(p)).name} ${actsLike(p)}×`, entryPx: p.entryPx,
  });
  const shareTrip = (trip: Trip) => onShare({
    coin: coinLabel(trip.coin), market: trip.coin, isLong: trip.isLong, pnl: trip.pnl, pct: null, open: false, entryPx: trip.entryPx, exitPx: trip.exitPx,
  });

  async function runCash() {
    if (!position) return;
    const pnl = position.pnlUsd;
    if (await data.cashOut(position)) { notify(closedToast(pnl), 'success', pnl >= 0 ? 'profit' : 'loss'); closeSheet(); }
  }
  async function runHalf() {
    if (!position) return;
    const pnl = position.pnlUsd / 2;
    if (await data.bankHalf(position)) { notify(`${pnl >= 0 ? 'Banked half' : 'Halved'} · ${signedMoney(pnl)}`, 'success', pnl >= 0 ? 'profit' : 'success'); closeSheet(); }
  }
  // Finish lines from dollars (or Lock in: the floor at the start, covering fees).
  const feeRate = data.feeRate(market ?? null);
  const finish = position ? finishPrices(position, mark, parseMoney(goalText), lockIn ? 0 : parseMoney(floorText)) : null;
  const lockPx = position ? lockInPrice(position.entryPx, isLong, feeRate) : 0;
  const floorPx = lockIn ? lockPx : finish?.floorPx ?? null;
  const goalProblem = finish?.goalPx ? finishProblem('goal', finish.goalPx, isLong, mark, position?.liquidationPx ?? null) : null;
  const floorProblem = floorPx ? finishProblem('floor', floorPx, isLong, mark, position?.liquidationPx ?? null) : null;
  async function runFinish() {
    if (!position || !finish) return;
    if (goalProblem || floorProblem) { notify(goalProblem ?? floorProblem ?? '', 'info'); return; }
    if (await data.saveFinish(position, { goalPx: finish.goalPx, floorPx })) {
      notify(finish.goalPx || floorPx ? (lockIn ? 'Locked in' : 'Target & stop saved') : 'Target & stop off', 'success');
      closeSheet();
    }
  }
  // Add: same direction, same pace.
  const lev = position ? Math.max(1, Math.round(position.leverage)) : 1;
  const balance = Math.floor((data.balance ?? 0) * 100) / 100;
  const addStake = clampStake(parseMoney(addText), 0, balance);
  const addMin = minStake(lev);
  async function runAdd() {
    if (!position || !market) return;
    if (addStake < addMin) { notify(`Add at least ${money(addMin)}`, 'info'); return; }
    data.requireAttest(async () => {
      const ok = await data.openCall(market, { isLong, notional: addStake * lev, leverage: lev, isCross: position.isolated === false, existing: position });
      if (ok) { notify(`Added ${money(addStake)} · ${coin}`, 'success', 'fill'); closeSheet(); }
    });
  }

  return (
    <aside className="pz-trades" aria-label="Your trades">
      <Kicker as="h2" className="pz-col-title">Your trades{positionCount > 0 && <span className="num">{positionCount}</span>}</Kicker>
      {!data.signedIn ? (
        <Empty size="sm" icon={LockKeyhole} title="Sign in to see your trades" />
      ) : data.checking ? (
        <Empty size="sm" icon={LoaderCircle} title="Checking…" />
      ) : positionCount === 0 ? (
        <Empty size="sm" icon={Inbox} title={data.unfunded ? 'Add money, then open your first trade' : 'No open trades'}
          action={data.unfunded && onDeposit ? <Button variant="quiet" onClick={onDeposit}>Add money</Button> : undefined} />
      ) : (
        <div className="pz-open">
          <div className="pz-cards">
            <AnimatePresence initial={false}>
              {cardsPaged.items.map((card) => (card.kind === 'bucket'
                ? <BucketCard key={card.record.id} record={card.record} legs={card.legs} data={data} />
                : (
                  <TradeCard key={card.position.coin} position={card.position} market={data.marketByName.get(card.position.coin)} lines={data.tpsl[card.position.coin] ?? null} busy={data.busy}
                    {...cardFees(card.position)}
                    onAction={(kind) => openSheet(kind, card.position)} onShare={() => shareOpen(card.position)} onOpen={() => onOpenMarket(card.position.coin)} />
                )))}
            </AnimatePresence>
          </div>
          <Pagination {...cardsPaged.control} label="Open trades pages" />
        </div>
      )}

      {results.length > 0 && (
        <section className="pz-results" aria-label="Recent results">
          <Kicker as="h3" className="pz-col-title">Recent</Kicker>
          <ul>
            {resultsPaged.items.map((trip) => (
              <li key={trip.id}>
                <CoinIcon coin={trip.coin} size={20} />
                <span className="pz-result-name"><b>{coinLabel(trip.coin)}</b><small className={trip.isLong ? 'is-up' : 'is-down'}>{trip.isLong ? 'Up' : 'Down'}</small></span>
                <span className={`num pz-result-pnl is-${tone(trip.pnl)}`}>{trip.liquidated ? 'Ended · ' : ''}{signedMoney(trip.pnl)}</span>
                <small className="pz-result-when">{trip.closedAt ? ago(trip.closedAt) : ''}</small>
                <IconButton icon={Share2} size="sm" label={`Share your ${coinLabel(trip.coin)} result`} tooltip onClick={() => shareTrip(trip)} />
              </li>
            ))}
          </ul>
          <Pagination {...resultsPaged.control} label="Recent results pages" />
        </section>
      )}

      <Sheet open={sheet?.kind === 'cash' && Boolean(position)} onOpenChange={(open) => { if (!open) closeSheet(); }} title={`Cash out ${coin}`}
        description={position ? cashOutLine(stake, position.pnlUsd) : undefined} className="tr-sheet"
        footer={position && <Button variant="primary" size="lg" block loading={data.busy === `close:${position.coin}`} onClick={() => void runCash()}>Cash out</Button>}>
        {position && (
          <>
            <List label="Cash out">
              <Row label="You put in" value={money(stake)} />
              <Row label="Result" value={<span className={`is-${tone(position.pnlUsd)}`}>{signedMoney(position.pnlUsd)}</span>} />
            </List>
            <p className="tr-fine">Closes the whole trade at the market price. Its target and stop are cancelled.</p>
          </>
        )}
      </Sheet>

      <Sheet open={sheet?.kind === 'half' && Boolean(position)} onOpenChange={(open) => { if (!open) closeSheet(); }}
        title={position && position.pnlUsd < 0 ? `Halve ${coin}` : `Bank half of ${coin}`}
        description={position ? `About ${money(Math.max(0, (stake + position.pnlUsd) / 2))} back to your balance` : undefined} className="tr-sheet"
        footer={position && <Button variant="primary" size="lg" block loading={data.busy === `half:${position.coin}`} onClick={() => void runHalf()}>{position.pnlUsd >= 0 ? 'Bank half' : 'Halve'}</Button>}>
        {position && (
          <List label="Half">
            <Row label={position.pnlUsd >= 0 ? 'You bank' : 'You take'} value={<span className={`is-${tone(position.pnlUsd)}`}>{signedMoney(position.pnlUsd / 2)}</span>} />
            <Row label="Still running" sub="Same direction, same leverage" value={money(stake / 2)} />
          </List>
        )}
      </Sheet>

      <Sheet open={sheet?.kind === 'finish' && Boolean(position && finish)} onOpenChange={(open) => { if (!open) closeSheet(); }} title={`Target & stop · ${coin}`}
        description="The trade closes itself at either one" className="tr-sheet"
        footer={position && <Button variant="primary" size="lg" block loading={data.busy === `finish:${position.coin}`} disabled={Boolean(goalProblem || floorProblem)} onClick={() => void runFinish()}>Save</Button>}>
        {position && finish && (
          <>
            <div className="tr-finish">
              <NumberField label="Target profit" prefix="+$" placeholder="off" value={goalText} className="is-up"
                onValueChange={(text) => setGoalText(text.replace(/[^0-9.]/g, '').slice(0, 9))} hint={finish.goalPx ? `at ${price(finish.goalPx)}` : 'Off'} />
              <NumberField label="Stop loss" prefix="−$" placeholder="off" value={lockIn ? '0' : floorText} disabled={lockIn} className="is-down"
                onValueChange={(text) => setFloorText(text.replace(/[^0-9.]/g, '').slice(0, 9))} hint={floorPx ? `at ${price(floorPx)}` : 'Off'} />
            </div>
            {canLockIn(mark, position.entryPx, isLong, feeRate) && (
              <Switch className="tr-lock" checked={lockIn} onCheckedChange={setLockIn} label="Lock in my start" description={`If ${coin} turns, you get out about even`} />
            )}
            {(goalProblem || floorProblem) && <p className="tr-warn" role="alert">{goalProblem ?? floorProblem}</p>}
            <p className="tr-fine">Leave a field empty to switch it off.</p>
          </>
        )}
      </Sheet>

      <Sheet open={sheet?.kind === 'add' && Boolean(position)} onOpenChange={(open) => { if (!open) closeSheet(); }} title={`Add to ${coin}`}
        description={<><span className={isLong ? 'is-up' : 'is-down'}>{coin} goes {isLong ? 'up' : 'down'}</span> · {paceFor(lev).name} {lev}×</>} className="tr-sheet"
        footer={position && <Button variant="primary" size="lg" block loading={data.busy === 'open'} disabled={addStake < addMin} onClick={() => void runAdd()}>{`Add ${money(addStake)}`}</Button>}>
        {position && (
          <>
            <NumberField size="lg" label="Add" prefix="$" value={addText} onValueChange={(text) => setAddText(text.replace(/[^0-9.]/g, '').slice(0, 10))} data-autofocus />
            <List label="After adding" className="tr-sheet-list">
              <Row label="Total in" value={money(stake + addStake)} />
              <Row label="Each 1% move" value={money((stake * actsLike(position) + addStake * lev) / 100)} />
              <Row label="Free to add" value={money(balance)} />
            </List>
          </>
        )}
      </Sheet>
    </aside>
  );
}
