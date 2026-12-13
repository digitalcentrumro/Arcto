import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { GlassIcon } from '../ui/GlassIcon';
import { PRODUCT_ICONS } from '../ui/place-icons';

const PRODUCT_OF: Partial<Record<string, string>> = { crews: 'crews', showdown: 'duels', climb: 'league', mirror: 'copy', treat: 'gifts' };
import { SocialScene } from './Scenes';
import type { ModeId } from '../../lib/markets/registry';
import Avatar from './Avatar';
import { PnlChip } from './Feed';
import { cx } from '../ui';
import '../../styles/markets-social.css';

/**
 * Social v2 polish: a calm intro for a Social tab with nothing of yours yet (as Automate's StageIntro): one line on what
 * it is, a small still preview of people and their % results, clearly labelled "Example" (never real people, never
 * money), then the kit's Empty with at most one action. No big void, no made-up data passed off as live.
 */
export type ExamplePerson = {
  name: string;
  /** One quiet line under the name ("Up BTC · open 2h"). */
  note: string;
  /** The % result shown on the right (signed colour). */
  pct: number;
  /** A small accent word before the % ("Moving up", "Winner"). */
  tag?: string;
  me?: boolean;
  /** A rank number on the left ("1", "2"). */
  rank?: number;
};

/** A still list of example people as a small conversation (face, name, one line, the result chip), "Example · …" under it. */
export function ExamplePeople({ people, caption }: { people: readonly ExamplePerson[]; caption: string }) {
  return (
    <figure className="mt-example so-example" aria-label={`Example: ${caption}`}>
      <ul className="so-example-list">
        {people.map((person) => (
          <li key={person.name} className={cx('so-example-row', person.me && 'is-me', person.rank === 1 && 'is-first')}>
            {person.rank != null && <span className="so-example-rank num" aria-hidden="true">{person.rank}</span>}
            <Avatar name={person.name} me={person.me} size="lg" />
            <span className="so-example-who">
              <span className="so-example-name">{person.me ? 'You' : person.name}</span>
              <small>{person.note}</small>
            </span>
            {person.tag && <span className="so-example-tag">{person.tag}</span>}
            <PnlChip pct={person.pct} animate={false} />
          </li>
        ))}
      </ul>
      <figcaption className="mt-example-cap">Example · {caption}</figcaption>
    </figure>
  );
}

/**
 * The intro itself (owner, 7 Dec 2026: calm and credible, not a centred mock-up): one line on what it is, then the
 * tab's own picture drawn with the real screen's parts (Scenes), in a hairline frame captioned "Example", then one
 * row with the next step and at most one action. Left-aligned, so it reads like the screen it will become.
 */
export function SocialIntro({ mode, icon, line, people, caption, title, action }: {
  mode: ModeId;
  /** The mark next to the title when the tab has its own (Copy trades: UserCheck). */
  icon?: LucideIcon;
  line: ReactNode;
  people: readonly ExamplePerson[];
  caption: string;
  title: string;
  action?: ReactNode;
}) {
  return (
    <div className="so-intro" data-tab={mode}>
      <p className="so-intro-line">{line}</p>
      <figure className="so-intro-example" aria-label={`Example: ${caption}`}>
        <SocialScene mode={mode} people={people} />
        <figcaption className="so-example-cap">Example · {caption}</figcaption>
      </figure>
      <div className="so-intro-cta" role="status">
        <GlassIcon icon={PRODUCT_ICONS[PRODUCT_OF[mode] ?? mode] ?? PRODUCT_ICONS.crews} hue="social" size="sm" variant="soft" className="so-intro-mark" />
        <p className="so-intro-title">{title}</p>
        {action != null && <div className="so-intro-action">{action}</div>}
      </div>
    </div>
  );
}

/** The examples each Social tab shows (made-up names, % only). */
export const SOCIAL_EXAMPLES = {
  crews: {
    line: 'A private group for friends. See each other’s trades in %, join one with a tap.',
    caption: 'a crew’s week, trades in % only',
    people: [
      { name: 'Maya', note: 'Up BTC · open 2h', pct: 4.2 },
      { name: 'Leo', note: 'Down ETH · closed', pct: 1.8 },
      { name: 'Sam', note: 'Up SOL · open 5h', pct: -0.9 },
      { name: 'You', note: 'Down ETH · open 12 min', pct: 0.6, me: true },
    ],
  },
  showdown: {
    line: 'You vs a friend, 1 hour to 1 week. Best % on closed trades wins.',
    caption: 'a 1-day duel, scored when it ends',
    people: [
      { name: 'You', note: '3 trades closed', pct: 6.1, tag: 'Winner', me: true },
      { name: 'Leo', note: '2 trades closed', pct: 2.3 },
    ],
  },
  climb: {
    line: 'Weekly groups of 30 at your level. Top 5 move up.',
    caption: 'a group’s week, ranked by % on closed trades',
    people: [
      { name: 'Aria', note: '9 trades', pct: 12.4, tag: 'Moving up', rank: 1 },
      { name: 'You', note: '6 trades', pct: 8.0, tag: 'Moving up', rank: 2, me: true },
      { name: 'Kai', note: '4 trades', pct: 5.1, rank: 3 },
    ],
  },
  following: {
    line: 'Copy a trader’s new trades at your size, with a loss limit.',
    caption: 'two traders copied, results in %',
    people: [
      { name: '@aria', note: 'Copying · $200 · stops at −10%', pct: 9.2 },
      { name: '@kai', note: 'Copying · $100 · stops at −5%', pct: 3.1 },
    ],
  },
} as const satisfies Record<string, { line: string; caption: string; people: readonly ExamplePerson[] }>;
