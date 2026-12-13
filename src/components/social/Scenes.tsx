import type { PointerEvent, ReactNode } from 'react';
import { Gift, Medal } from 'lucide-react';
import { Icon } from '../ui/Icon';
import { cx } from '../ui/cx';
import Avatar from './Avatar';
import { pctToneOf } from './Feed';
import { CrewFeed, CrewHead, type FeedRow } from './CrewFeed';
import { DuelBoard } from './Duel';
import { CopyTable, examplePath, type CopyRow } from './CopyTable';
import { pctText } from '../../lib/identity';
import '../../styles/markets-social.css';

export { EquityLine, examplePath } from './CopyTable';

/**
 * Each Social tab's own picture, drawn with the same parts as the real screen (owner, 7 Dec 2026: previews must look
 * like the product, calm and aligned, not a mock-up). Still examples, made-up names, % only, labelled "Example" by
 * whoever shows them (SocialIntro, SocialWelcome):
 *   Crews       the crew's head and its trades table (CrewFeed)
 *   Duels       a finished head-to-head (DuelBoard)
 *   League      a podium with gold / silver / bronze medals
 *   Copy trades the traders-you-copy table with a small result line (CopyTable)
 *   Gifts       a gift card (also the real gift on the Gifts tab, GiftCard)
 * Every scene paints in the place's hue (--hue, data-hue="social") and never shows a $ next to another person's result.
 */
export type ScenePerson = { name: string; note: string; pct: number; tag?: string; me?: boolean; rank?: number };

/* ---------- Crews: the crew's trades, as on a real crew ---------- */
const EXAMPLE_LEVERAGE = [5, 3, 0, 2] as const;

/** "Up BTC · open 2h" → side, coin, open, time (example notes only). */
function readNote(note: string) {
  const [trade = '', status = ''] = note.split(' · ');
  const [word = 'Up', coin = 'BTC'] = trade.split(' ');
  const time = status.replace(/^(open|closed)\s*/, '').replace(/^(\d+)\s*(h|min)$/, '$1 $2');
  return { side: word.toLowerCase() === 'down' ? 'down' as const : 'up' as const, coin, open: status.startsWith('open'), time: time ? `${time} ago` : 'today' };
}

export function CrewScene({ people, crew = 'Night owls' }: { people: readonly ScenePerson[]; crew?: string }) {
  const rows: FeedRow[] = people.map((person, index) => {
    const note = readNote(person.note);
    return {
      key: `${person.name}-${index}`, name: person.me ? 'You' : person.name, me: person.me,
      face: <Avatar name={person.name} me={person.me} size="md" />,
      side: note.side, coin: note.coin, leverage: note.open ? EXAMPLE_LEVERAGE[index] || null : null, open: note.open, pct: person.pct, time: note.time,
    };
  });
  // Newest first, as the real feed: the notes' ages, shortest first.
  const age = (time: string) => { const [n = '0', unit = 'h'] = time.split(' '); return Number(n) * (unit === 'min' ? 1 : 60) || 9_999; };
  rows.sort((x, y) => age(x.time) - age(y.time));
  const open = rows.filter((row) => row.open).length;
  return (
    <div className="so-scene so-scene-crew">
      <CrewHead
        faces={people.slice(0, 4).map((p) => <Avatar key={p.name} name={p.name} me={p.me} size="md" />)}
        name={crew}
        line={`${people.length + 2} of 20 members · trades from the last 7 days`}
        aside={<span className="so-live-pill"><span className="so-live-dot" aria-hidden="true" />{open} open</span>}
      />
      <CrewFeed label={`${crew}: trades`} rows={rows} animate={false} actions={false} />
    </div>
  );
}

/* ---------- Duels: a finished duel, head to head ---------- */
export function DuelScene({ people }: { people: readonly ScenePerson[] }) {
  const [a, b] = people;
  if (!a || !b) return null;
  const player = (person: ScenePerson, role: string) => ({
    face: <Avatar name={person.name} me={person.me} size="xl" />,
    role, name: person.me ? 'You' : person.name, you: person.me, pct: person.pct, sub: person.note, win: Boolean(person.tag),
  });
  return (
    <div className="so-scene so-scene-duel">
      <DuelBoard tone="final" state="Final" length="1 day duel" animate={false}
        players={[player(a, 'Challenger'), player(b, 'Opponent')]}
        track={{ progress: 1, start: 'Ended', end: 'Today' }} />
    </div>
  );
}

/* ---------- League: a podium in gold, silver and bronze ---------- */
const MEDAL = ['gold', 'silver', 'bronze'] as const;
export function PodiumScene({ people }: { people: readonly ScenePerson[] }) {
  const ranked = [...people].sort((a, b) => (a.rank ?? 9) - (b.rank ?? 9)).slice(0, 3);
  const order = ranked.length === 3 ? [ranked[1], ranked[0], ranked[2]] : ranked;
  return (
    <ol className="so-scene so-scene-podium">
      {order.map((person) => {
        const place = (person.rank ?? ranked.indexOf(person) + 1);
        const medal = MEDAL[place - 1] ?? 'bronze';
        return (
          <li key={person.name} className={cx('so-medal-pod', `is-${medal}`, person.me && 'is-me')}>
            <span className="so-medal-face">
              <Avatar name={person.name} me={person.me} size="xl" />
              <span className="so-medal" aria-label={`Place ${place}`}><Icon icon={Medal} size="xs" />{place}</span>
            </span>
            <span className="so-medal-name">{person.me ? 'You' : person.name}</span>
            <b className={cx('so-medal-pct num', `is-${pctToneOf(person.pct)}`)}>{pctText(person.pct)}</b>
            {person.tag ? <small className="so-medal-tag">{person.tag}</small> : <small>{person.note}</small>}
            <span className="so-medal-step" aria-hidden="true"><span className="num">{place}</span></span>
          </li>
        );
      })}
    </ol>
  );
}

/* ---------- Copy trades: the traders-you-copy table, with a small result line ---------- */
/** "Copying · $200 · stops at −10%" → budget 200, limit 10 (example notes only). */
function readTerms(note: string) {
  const budget = Number(/\$(\d+)/.exec(note)?.[1] ?? 100);
  const limit = Number(/[−-](\d+)%/.exec(note)?.[1] ?? 10);
  return { budget, limit };
}

export function LeaderScene({ people }: { people: readonly ScenePerson[] }) {
  const rows: CopyRow[] = people.map((person) => {
    const { budget, limit } = readTerms(person.note);
    return {
      key: person.name,
      who: <span className="so-ct-person"><Avatar name={person.name.replace(/^@/, '')} size="md" /><b>{person.name}</b></span>,
      status: { label: 'Copying', tone: 'live' as const },
      budget, limit, pct: person.pct, line: examplePath(person.name, person.pct),
    };
  });
  return (
    <div className="so-scene so-scene-copy">
      <CopyTable label="Traders copied" rows={rows} animate={false} />
    </div>
  );
}

/* ---------- Gifts: a gift card with a ribbon and a foil sheen ---------- */
export function GiftCard({ amount, label = 'A gift to trade with', foot, state = 'ready', className }: {
  amount: ReactNode; label?: ReactNode; foot?: ReactNode; state?: 'ready' | 'muted' | 'live'; className?: string;
}) {
  // The card tilts toward the pointer and a light follows it (markets-social.css; off with reduced motion).
  const follow = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    event.currentTarget.style.setProperty('--gx', ((event.clientX - box.left) / box.width).toFixed(3));
    event.currentTarget.style.setProperty('--gy', ((event.clientY - box.top) / box.height).toFixed(3));
  };
  const rest = (event: PointerEvent<HTMLDivElement>) => { event.currentTarget.style.removeProperty('--gx'); event.currentTarget.style.removeProperty('--gy'); };
  return (
    <div className={cx('so-giftcard', `is-${state}`, className)} onPointerMove={follow} onPointerLeave={rest}>
      <span className="so-giftcard-foil" aria-hidden="true" />
      <span className="so-giftcard-ribbon is-v" aria-hidden="true" />
      <span className="so-giftcard-ribbon is-h" aria-hidden="true" />
      <span className="so-giftcard-bow" aria-hidden="true"><Icon icon={Gift} size="lg" /></span>
      <span className="so-giftcard-brand">arcto · gift</span>
      <span className="so-giftcard-amount">{amount}</span>
      <span className="so-giftcard-label">{label}</span>
      {foot != null && <span className="so-giftcard-foot">{foot}</span>}
    </div>
  );
}

export function GiftScene() {
  return (
    <div className="so-scene so-scene-gift">
      <GiftCard amount={<span className="num">$20</span>} foot="Claim within 7 days" />
    </div>
  );
}

/** The picture of a Social tab, by its mode id. */
export function SocialScene({ mode, people }: { mode: string; people: readonly ScenePerson[] }) {
  if (mode === 'crews') return <CrewScene people={people} />;
  if (mode === 'showdown') return <DuelScene people={people} />;
  if (mode === 'climb') return <PodiumScene people={people} />;
  if (mode === 'treat') return <GiftScene />;
  return <LeaderScene people={people} />;
}
