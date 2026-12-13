import type { ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { cx } from '../ui/cx';
import { Pagination, usePaged } from '../ui/Pagination';
import { CoinIcon } from '../PerpsMarketPicker';
import { PctFigure, SideTag } from './Feed';
import '../../styles/markets-social.css';

/**
 * A crew's trades as one aligned table (owner, 7 Dec 2026: the chat bubbles felt "unrealistic and clogged"). Columns:
 * member · trade (side, coin, leverage) · open / closed · result in % · when · an action (Join, Share). Day labels split
 * the days; newest first. The same table draws the example on the intro and the welcome (no actions there). It reads
 * its own width (container query): below ~620px each trade folds into two lines, so it fits the welcome art and phones.
 * 10 rows a page (the kit's pager) when there are more.
 */
export type FeedRow = {
  key: string;
  name: ReactNode;
  face: ReactNode;
  me?: boolean;
  side: 'up' | 'down';
  /** The market's display name. */
  coin: string;
  /** The market id for its logo (defaults to `coin`). */
  coinId?: string;
  leverage?: number | null;
  open: boolean;
  pct: number | null;
  /** "2 h ago", "now". */
  time: string;
  /** The day it belongs to ("Today"); a label is drawn when it changes. */
  day?: string;
  action?: ReactNode;
};

type Day = { day?: string; rows: FeedRow[] };

function byDay(rows: readonly FeedRow[]): Day[] {
  const days: Day[] = [];
  for (const row of rows) {
    const last = days[days.length - 1];
    if (last && last.day === row.day) last.rows.push(row);
    else days.push({ day: row.day, rows: [row] });
  }
  return days;
}

export function CrewFeed({ rows, label, animate = true, actions = true, className }: {
  rows: readonly FeedRow[];
  label: string;
  animate?: boolean;
  /** Draw the action column (Join / Share). Off for examples. */
  actions?: boolean;
  className?: string;
}) {
  const reduced = useReducedMotion();
  const paged = usePaged(rows);
  const days = byDay(paged.items);
  let index = 0;
  const rise = () => {
    index += 1;
    return animate && !reduced
      ? { initial: { opacity: 0, y: 6 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.28, delay: Math.min(index, 12) * 0.035, ease: [0.22, 1, 0.36, 1] as const } }
      : {};
  };
  return (
    <div className={cx('so-feed', actions && 'has-actions', className)}>
      <div className="so-feed-row is-head" aria-hidden="true">
        <span>Member</span><span>Trade</span><span>Status</span><span className="is-end">Result</span><span className="is-end">When</span>
        {actions && <span />}
      </div>
      <ol className="so-feed-list" aria-label={label}>
        {days.map((group, g) => (
          <li key={`${group.day ?? 'day'}-${g}`} className="so-feed-day">
            {group.day && days.length > 1 && <p className="so-feed-daylabel">{group.day}</p>}
            <ol className="so-feed-rows">
              {group.rows.map((row) => (
                <motion.li key={row.key} className={cx('so-feed-row', row.me && 'is-me', row.open && 'is-open')} {...rise()}>
                  <span className="so-feed-who">
                    <span className="so-feed-face">{row.face}</span>
                    <span className="so-feed-name">{row.name}</span>
                  </span>
                  <span className="so-feed-trade">
                    <SideTag side={row.side} />
                    <CoinIcon coin={row.coinId ?? row.coin} size={20} />
                    <b>{row.coin}</b>
                    {row.leverage ? <span className="so-feed-lev num">{row.leverage}×</span> : null}
                  </span>
                  <span className={cx('so-feed-state', row.open && 'is-open')}>{row.open ? 'Open' : 'Closed'}</span>
                  <span className="so-feed-pct"><PctFigure pct={row.pct} animate={animate} /></span>
                  <span className="so-feed-time"><time>{row.time}</time></span>
                  {actions && <span className="so-feed-act">{row.action}</span>}
                </motion.li>
              ))}
            </ol>
          </li>
        ))}
      </ol>
      <Pagination {...paged.control} label={`${label}: pages`} className="so-pages" />
    </div>
  );
}

/** The crew's name, its faces and how many are in it: the head of the crew card and of the example. */
export function CrewHead({ faces, more, name, line, aside }: { faces: ReactNode; more?: number; name: ReactNode; line: ReactNode; aside?: ReactNode }) {
  return (
    <header className="so-crewhead">
      <span className="so-crewhead-faces" aria-hidden="true">{faces}{more ? <span className="so-faces-more num">+{more}</span> : null}</span>
      <div className="so-crewhead-titles">
        <div className="so-crewhead-name">{name}</div>
        <p className="so-crewhead-line">{line}</p>
      </div>
      {aside != null && <span className="so-crewhead-aside">{aside}</span>}
    </header>
  );
}
