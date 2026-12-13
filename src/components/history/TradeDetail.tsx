import { useEffect, useId, useState } from 'react';
import { ArrowDownRight, ArrowUpRight, TriangleAlert } from 'lucide-react';
import { fmtSignedUsd } from '../../lib/markets/hub-ui';
import { coinLabel, fmtHold, modeKey, modeLabel, timeLabel, type ClosedTrade } from '../markets/modes/logbook/insights';
import { Button, Card, Figure, Icon, cx, toast } from '../ui';
import { ShareButton } from '../share';
import Moods, { type MoodValue } from './Moods';
import { saveNote, type Note } from './use-history';
import { toneOf } from './parts';

const NOTE_MAX = 500;
const SIGNED_USD = { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero' } as const;

/**
 * The picked trade (one card, the region's only surface): result, its parts, when and how long, then the note and mood
 * saved to the account. Save is the one solid button.
 */
export default function TradeDetail({ trade, saved, onSaved }: {
  trade: ClosedTrade;
  saved: Note | undefined;
  onSaved: (tradeId: string, note: Note | null) => void;
}) {
  const [noteText, setNoteText] = useState(saved?.note ?? '');
  const [mood, setMood] = useState<MoodValue | null>(saved?.mood ?? null);
  const [saving, setSaving] = useState(false);
  const noteId = useId();

  useEffect(() => {
    setNoteText(saved?.note ?? '');
    setMood(saved?.mood ?? null);
  }, [trade.id, saved?.note, saved?.mood]);

  const dirty = noteText.trim() !== (saved?.note ?? '') || mood !== (saved?.mood ?? null);

  const save = async () => {
    if (saving || !dirty) return;
    setSaving(true);
    try {
      onSaved(trade.id, await saveNote(trade.id, noteText, mood));
      toast('Note saved', 'success');
    } catch {
      toast('Couldn’t save. Try again.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card
      className="hs-detail"
      kicker={modeLabel(modeKey(trade))}
      title={<>{coinLabel(trade.coin)} <span className={`hs-side is-${trade.side}`}><Icon icon={trade.side === 'long' ? ArrowUpRight : ArrowDownRight} size="xs" />{trade.side === 'long' ? 'Up' : 'Down'}</span></>}
      actions={<ShareButton kind="result" coin={trade.coin} side={trade.side === 'long' ? 'up' : 'down'} usd={trade.result} label={`Share ${coinLabel(trade.coin)} trade`} />}
      footer={(
        <>
          <span className="hs-count num" aria-hidden="true">{noteText.length}/{NOTE_MAX}</span>
          <Button variant="primary" onClick={() => { void save(); }} disabled={!dirty} loading={saving}>Save</Button>
        </>
      )}
    >
      <div className="hs-detail-result">
        <span className="hs-label">Result</span>
        <span className={cx('hs-net is-md', `hs-tone-${toneOf(trade.result)}`)}>
          {toneOf(trade.result) !== 'none' && <Icon icon={trade.result > 0 ? ArrowUpRight : ArrowDownRight} size={22} className="hs-net-arrow" />}
          <Figure value={trade.result} format={SIGNED_USD} />
        </span>
      </div>
      <dl className="hs-figures">
        <div><dt>PnL</dt><dd className={`num is-${toneOf(trade.pnl)}`}>{fmtSignedUsd(trade.pnl)}</dd></div>
        <div><dt>Fees</dt><dd className="num">{fmtSignedUsd(-trade.fees)}</dd></div>
        <div><dt>Funding</dt><dd className={`num is-${toneOf(trade.funding)}`}>{fmtSignedUsd(trade.funding)}</dd></div>
        <div><dt>Closed</dt><dd className="num">{timeLabel(trade.closedAt)}</dd></div>
        <div><dt>Held</dt><dd className="num">{trade.openedAt !== null ? fmtHold(trade.closedAt - trade.openedAt) : '–'}</dd></div>
        <div><dt>Fills</dt><dd className="num">{trade.fills}</dd></div>
      </dl>
      {trade.liquidated && <p className="hs-warn"><Icon icon={TriangleAlert} size="sm" tone="down" />Liquidated</p>}
      <Moods value={mood} onChange={setMood} disabled={saving} />
      <div className="hs-field hs-note">
        <label className="hs-field-label" htmlFor={noteId}>Note</label>
        <textarea
          id={noteId}
          rows={3}
          maxLength={NOTE_MAX}
          value={noteText}
          placeholder="Why in, why out"
          onChange={(event) => setNoteText(event.target.value.slice(0, NOTE_MAX))}
        />
      </div>
    </Card>
  );
}
