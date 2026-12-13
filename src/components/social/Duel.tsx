import type { ReactNode } from 'react';
import { Trophy } from 'lucide-react';
import { cx } from '../ui/cx';
import { Icon } from '../ui/Icon';
import { PctFigure } from './Feed';
import '../../styles/markets-social.css';

/**
 * A duel, head to head (owner, 7 Dec 2026: the two-tone split looked "cheap"). One calm card: the state chip and the
 * length on top; two balanced player columns (face, role, name, the % result as the hero figure in the data face) with
 * a slim "vs" rule between them; a thin time track (the invite's wait, the duel's run, or full when it's over) with its
 * words; an optional foot (a hint and the Share button). Drawn by Duels (showdown/index.tsx) and its examples.
 */
export type DuelTone = 'wait' | 'live' | 'final' | 'off';

export type DuelPlayer = {
  face: ReactNode;
  /** "Challenger", "Opponent", "Winner". */
  role: string;
  name: ReactNode;
  you?: boolean;
  /** The result; null while it isn't scored yet. */
  pct: number | null;
  /** Shown instead of the figure ("Not ranked"). */
  figureText?: string;
  /** One line under the figure ("3 trades", "Scored when it ends"). */
  sub: ReactNode;
  win?: boolean;
  /** An empty seat (an open invite). */
  empty?: boolean;
};

export function DuelBoard({ tone, state, length, players, track, foot, animate = true, className }: {
  tone: DuelTone;
  state: ReactNode;
  length: string;
  players: [DuelPlayer, DuelPlayer];
  /** The time track: how far along (0..1), and its words. Null: no track. */
  track?: { progress: number; start: ReactNode; end: ReactNode } | null;
  foot?: ReactNode;
  animate?: boolean;
  className?: string;
}) {
  const decided = players.some((p) => p.win);
  const side = (player: DuelPlayer, which: 'a' | 'b') => (
    <div className={cx('so-dc-side', `is-${which}`, player.win && 'is-win', player.you && 'is-you', player.empty && 'is-empty', decided && !player.win && 'is-lost')}>
      <div className="so-dc-who">
        <span className="so-dc-face">{player.face}</span>
        <span className="so-dc-names">
          <span className="so-dc-role">{player.win ? <><Icon icon={Trophy} size="xs" />Winner</> : player.role}</span>
          <span className="so-dc-name">{player.name}</span>
        </span>
      </div>
      {player.figureText
        ? <span className="so-dc-pct is-text">{player.figureText}</span>
        : player.pct == null
          ? <span className="so-dc-pct is-text">Not scored yet</span>
          : <PctFigure pct={player.pct} animate={animate} className="so-dc-pct" />}
      <span className="so-dc-sub">{player.sub}</span>
    </div>
  );
  return (
    <div className={cx('so-dc', `is-${tone}`, className)}>
      <header className="so-dc-head">
        <span className={cx('so-dc-state', `is-${tone}`)}>{tone === 'live' && <span className="so-live-dot" aria-hidden="true" />}{state}</span>
        <span className="so-dc-len">{length}</span>
      </header>
      <div className="so-dc-board">
        {side(players[0], 'a')}
        <span className="so-dc-vs" aria-hidden="true"><span>vs</span></span>
        {side(players[1], 'b')}
      </div>
      {track && (
        <div className="so-dc-time">
          <span className="so-dc-track" aria-hidden="true"><i style={{ transform: `scaleX(${Math.min(1, Math.max(0, track.progress)).toFixed(3)})` }} /></span>
          <span className="so-dc-when"><span>{track.start}</span><span>{track.end}</span></span>
        </div>
      )}
      {foot != null && <footer className="so-dc-foot">{foot}</footer>}
    </div>
  );
}
