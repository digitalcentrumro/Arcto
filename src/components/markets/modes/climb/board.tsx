import { useEffect, type ReactNode } from 'react';
import { ArrowDownRight, ArrowUpRight, Crown } from 'lucide-react';
import { fmtPct, toneOf } from '../../../../lib/markets/hub-ui';
import { Icon, List, Pagination, PAGE_SIZE, Row, cx, usePaged } from '../../../ui';
import { PctFigure } from '../../../social/Feed';
import '../../../../styles/markets-social.css';

/**
 * A ranked board for the Social products (League's group, a Crew's week), v3 "Polar": the top three on a podium (big
 * face, rank disc, name, the % rolling in), then everyone else as rows (rank, person, one quiet line, the %). "You" is
 * lit in the accent wherever you are. A board of fewer than three is rows only.
 */
export type BoardEntry = {
  key: string;
  rank: number | null;
  person: ReactNode;
  /** The big face on the podium (top 3); falls back to the person's own small one. */
  face?: ReactNode;
  sub?: ReactNode;
  pct: number | null;
  me?: boolean;
  /** A zone mark next to the rank: moving up / down a tier. */
  zone?: 'up' | 'down' | null;
};

export const pctTone = (pct: number | null | undefined): 'up' | 'down' | 'default' => {
  if (pct == null) return 'default';
  const tone = toneOf(pct);
  return tone === 'up' || tone === 'down' ? tone : 'default';
};

export const pctText = (pct: number | null | undefined) => (pct == null ? '–' : fmtPct(pct));

const PODIUM_ORDER = [1, 0, 2] as const;

function Podium({ label, entries }: { label: string; entries: readonly BoardEntry[] }) {
  return (
    <ol className="so-podium" aria-label={`${label}: top 3`}>
      {PODIUM_ORDER.map((index) => {
        const entry = entries[index];
        const place = index + 1;
        return (
          <li key={entry.key} className={cx('so-pod', `is-p${place}`, entry.me && 'is-me')}>
            <span className="so-pod-face">
              {entry.face ?? entry.person}
              <span className="so-pod-rank num"><span className="ui-sr">Place </span>{place === 1 ? <Icon icon={Crown} size="xs" /> : null}{entry.rank ?? place}</span>
            </span>
            <span className="so-pod-name">{entry.person}</span>
            <PctFigure pct={entry.pct} className="so-pod-pct" />
            {entry.sub != null && <span className="so-pod-sub">{entry.sub}</span>}
            <span className="so-pod-step" aria-hidden="true" />
          </li>
        );
      })}
    </ol>
  );
}

/** `paged`: the rows under the podium 10 a page (opening on the page with "you"). */
export function RankBoard({ label, entries, podium = true, paged = false }: { label: string; entries: readonly BoardEntry[]; podium?: boolean; paged?: boolean }) {
  const top = podium && entries.length >= 3 && entries.slice(0, 3).every((entry) => entry.rank != null);
  const rest = top ? entries.slice(3) : entries;
  const pages = usePaged(rest, { pageSize: paged ? PAGE_SIZE : Math.max(1, rest.length) });
  const meAt = rest.findIndex((entry) => entry.me);
  const { setPage } = pages;
  useEffect(() => { if (paged && meAt >= 0) setPage(Math.floor(meAt / PAGE_SIZE)); }, [paged, meAt, setPage]);
  return (
    <div className={cx('so-lb', top && 'has-podium')}>
      {top && <Podium label={label} entries={entries.slice(0, 3)} />}
      {rest.length > 0 && (
        <List label={top ? `${label}: from place 4` : label} className="so-board">
          {pages.items.map((entry) => (
            <Row
              key={entry.key}
              className={entry.zone ? `so-zone-${entry.zone}` : undefined}
              leading={(
                <span className="so-rank num">
                  {entry.zone && <Icon icon={entry.zone === 'up' ? ArrowUpRight : ArrowDownRight} size="xs" className={`so-rank-zone is-${entry.zone}`} />}
                  {entry.rank ?? '–'}
                </span>
              )}
              label={entry.person}
              sub={entry.sub}
              value={<PctFigure pct={entry.pct} />}
              tone={pctTone(entry.pct)}
              selected={entry.me}
            />
          ))}
        </List>
      )}
      <Pagination {...pages.control} label={`${label} pages`} />
    </div>
  );
}
