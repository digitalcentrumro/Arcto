import { useState } from 'react';
import { motion } from 'motion/react';
import { coinLabel, type Position } from '../../../lib/hyperliquid';
import { bucketById, type BucketRecord } from '../../../lib/perps-app/buckets';
import { returnPercent, stakeOf } from '../../../lib/perps-app/sizing';
import { cashOutLine, money, signedMoney, signedPercent, tone } from '../../../lib/perps-app/words';
import { Crosshair, LogOut } from 'lucide-react';
import { LimitRow, STOP_LOSS_PICKS, TAKE_PROFIT_PICKS } from '../TicketParts';
import { Button, List, Row, Sheet } from '../../ui';
import { CoinIcon } from '../../PerpsMarketPicker';
import type { PerpsData } from '../use-perps-data';
import BucketIcon from './BucketIcon';
import { useBucketActions } from './use-buckets';
import '../../../styles/perps-buckets.css';

/**
 * One bucket in Your trades: the total result big, what went in, its target/stop, the coins as compact rows (each with
 * its own result), and one action: Cash out basket (closes every coin at the market price, after a kit Sheet).
 */
export default function BucketCard({ record, legs, data }: { record: BucketRecord; legs: Position[]; data: PerpsData }) {
  const actions = useBucketActions(data);
  const [cashing, setCashing] = useState(false);
  // Target profit and stop loss, changed after opening (owner, 7 Dec 2026).
  const [editing, setEditing] = useState(false);
  const [target, setTarget] = useState(record.targetPct);
  const [stop, setStop] = useState(record.stopPct);
  const saving = actions.busy === `targets:${record.id}`;
  const openTargets = () => { setTarget(record.targetPct); setStop(record.stopPct); setEditing(true); };
  async function saveTargets() {
    if (await actions.setBucketTargets(record, legs, target, stop)) setEditing(false);
  }
  const bucket = bucketById(record.bucketId);
  const name = bucket?.name ?? 'Basket';
  const stake = legs.reduce((sum, leg) => sum + stakeOf(leg), 0);
  const pnl = legs.reduce((sum, leg) => sum + leg.pnlUsd, 0);
  const t = tone(pnl);
  const working = actions.busy === `close:${record.id}`;
  const targets = data.tpsl;

  async function runCash() {
    if (await actions.cashOutBucket(record, legs)) setCashing(false);
  }

  return (
    <motion.article className={`pz-card pb-card is-${t}`} layout initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, height: 0, marginBottom: 0 }} transition={{ type: 'spring', stiffness: 300, damping: 30 }}>
      <header className="pz-card-head">
        <span className="pz-card-name">
          {bucket && <BucketIcon icon={bucket.icon} size={16} tile />}
          <b>{name}</b>
          <span className={record.isLong ? 'is-up' : 'is-down'}>{record.isLong ? 'Up' : 'Down'}</span>
          <small><span className="num">{legs.length}</span> coins</small>
        </span>
      </header>
      <p className={`pz-card-pnl num is-${t}`}>
        <motion.b key={t} initial={{ opacity: 0.4 }} animate={{ opacity: 1 }}>{signedMoney(pnl)}</motion.b>
        <small>{signedPercent(returnPercent(pnl, stake))}</small>
      </p>
      <p className="pz-card-line">You put in <b className="num">{money(stake)}</b> · now <b className="num">{money(Math.max(0, stake + pnl))}</b></p>
      <p className="pz-card-line pb-card-lines">
        {record.targetPct > 0 ? <span className="is-up">Target profit +{record.targetPct}%</span> : <span>No target profit</span>}
        {record.stopPct > 0 ? <span className="is-down"> · Stop loss −{record.stopPct}%</span> : <span> · No stop loss</span>}
      </p>
      <ul className="pb-card-legs">
        {legs.map((leg) => {
          const lines = targets[leg.coin];
          return (
            <li key={leg.coin} title={`${coinLabel(leg.coin)}${lines?.tp ? ' · target profit set' : ''}${lines?.sl ? ' · stop loss set' : ''}`}>
              <CoinIcon coin={leg.coin} size={16} />
              <span>{coinLabel(leg.coin)}</span>
              <b className={`num is-${tone(leg.pnlUsd)}`}>{signedMoney(leg.pnlUsd)}</b>
            </li>
          );
        })}
      </ul>
      <div className="pb-card-actions">
        <Button variant="quiet" icon={Crosshair} aria-haspopup="dialog" disabled={working} onClick={openTargets}>Target and stop</Button>
        <Button variant="secondary" icon={LogOut} loading={working} onClick={() => setCashing(true)}>
          {working ? 'Cashing out…' : 'Cash out basket'}
        </Button>
      </div>

      <Sheet open={editing} onOpenChange={setEditing} size="sm" title={`Target and stop · ${name}`}
        description="Set on each coin from its own entry. Closes that coin when its result reaches the line."
        footer={(
          <div className="pb-sheet-foot">
            <Button variant="primary" size="lg" block loading={saving} disabled={target === record.targetPct && stop === record.stopPct}
              onClick={() => void saveTargets()}>{saving ? 'Saving…' : 'Save'}</Button>
          </div>
        )}>
        <div className="pb-targets">
          <LimitRow label="Target profit" sign="+" tone="up" picks={TAKE_PROFIT_PICKS} value={target} onPick={setTarget} />
          <LimitRow label="Stop loss" sign="−" tone="down" picks={STOP_LOSS_PICKS} value={stop} onPick={setStop} />
        </div>
      </Sheet>

      <Sheet
        open={cashing}
        onOpenChange={setCashing}
        title={`Cash out ${name}`}
        description={cashOutLine(stake, pnl)}
        footer={(
          <div className="pb-sheet-foot">
            <Button variant="primary" size="lg" block loading={working} data-autofocus onClick={() => void runCash()}>
              {working ? 'Cashing out…' : `Cash out ${legs.length} coins`}
            </Button>
            <p className="pb-fine">Closes every coin at the market price. Their targets and stops are cancelled.</p>
          </div>
        )}
      >
        <List label={name} className="pb-facts">
          <Row label="You put in" value={money(stake)} />
          <Row label="Result" sub={legs.map((leg) => coinLabel(leg.coin)).join(' · ')} value={<span className={`is-${t}`}>{signedMoney(pnl)}</span>} />
        </List>
      </Sheet>
    </motion.article>
  );
}
