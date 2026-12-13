import { LogIn, TriangleAlert } from 'lucide-react';
import { ArrowCounterClockwise, ArrowUpRight, Gauge, Gift, LockKey, Medal, Percent, Prohibit, ShieldCheck, Sword, Trophy, UserCheck, UsersThree, type Icon as PhosphorIcon } from '@phosphor-icons/react';
import { GlassIcon } from '../ui/GlassIcon';
import { PRODUCT_ICONS } from '../ui/place-icons';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { Kicker } from '../ui/Kicker';
import { SOCIAL_NAMES, type SocialTab } from '../../lib/markets/social-path';
import { TREAT_DAYS } from '../../lib/treat/config';
import { SOCIAL_EXAMPLES } from './SocialIntro';
import { SocialScene } from './Scenes';
import '../../styles/markets-social.css';
import { useInPreview } from '../markets/preview-context';

/**
 * Social v3 round 2, signed out: one centred composition per tab instead of a stage with a stranded Empty and a half-empty
 * ticket (owner review). Left: the tab's own picture (an Example). Right: what it is, three things you get (icon tiles),
 * ONE solid Sign in, the risk line. Shown by SocialPage only while signed out and without a link to act on (an invite,
 * a duel link or a gift link keep the tab's own screen).
 */
type Pitch = { icon: PhosphorIcon; title: string; line: string; points: ReadonlyArray<{ icon: PhosphorIcon; text: string }>; risk: string; caption: string };

const PITCH: Record<SocialTab, Pitch> = {
  crews: {
    icon: PRODUCT_ICONS.crews,
    title: 'Trade with your friends',
    line: 'A private group where everyone’s trades show up in one feed.',
    points: [
      { icon: UsersThree, text: 'Invite link only, up to 20 friends' },
      { icon: Percent, text: 'Everyone’s trades in %, never amounts' },
      { icon: ArrowUpRight, text: 'Join a friend’s trade in one tap, at your size' },
    ],
    risk: 'Join trades at your own size and risk. No pots.',
    caption: SOCIAL_EXAMPLES.crews.caption,
  },
  showdown: {
    icon: PRODUCT_ICONS.duels,
    title: 'Challenge a friend',
    line: 'You against one friend, for an hour or a week.',
    points: [
      { icon: Sword, text: '1 vs 1, from 1 hour to 1 week' },
      { icon: Trophy, text: 'Best % on closed trades wins' },
      { icon: ShieldCheck, text: 'No pot, no money between you' },
    ],
    risk: 'Nothing is at stake: no pot, no money between you.',
    caption: SOCIAL_EXAMPLES.showdown.caption,
  },
  climb: {
    icon: PRODUCT_ICONS.league,
    title: 'Climb the League',
    line: 'Every week, a group of 30 traders at your level.',
    points: [
      { icon: UsersThree, text: 'Ranked by % on closed trades, every night' },
      { icon: ArrowUpRight, text: 'Top 5 move up: Base, Ridge, Summit, Peak, Aurora' },
      { icon: Medal, text: 'Badges for your best weeks' },
    ],
    risk: 'Ranked on closed trades only. No prizes, no money between people.',
    caption: SOCIAL_EXAMPLES.climb.caption,
  },
  following: {
    icon: PRODUCT_ICONS.copy,
    title: 'Copy a trader you trust',
    line: 'Their new trades, opened in your Space at your size.',
    points: [
      { icon: UserCheck, text: 'Pick a trader from League or your crew' },
      { icon: Gauge, text: 'You set the budget and a loss limit' },
      { icon: Prohibit, text: 'Stop any time: the copies close' },
    ],
    risk: 'Copies trade real money in your Space. Past % isn’t a promise.',
    caption: SOCIAL_EXAMPLES.following.caption,
  },
  treat: {
    icon: PRODUCT_ICONS.gifts,
    title: 'Give a friend their first trade',
    line: 'Send $5 to $50 as a link. They claim it, then trade.',
    points: [
      { icon: Gift, text: 'Shared privately: Copy link, Telegram, WhatsApp' },
      { icon: LockKey, text: 'Held by a contract until they claim it' },
      { icon: ArrowCounterClockwise, text: `Unclaimed after ${TREAT_DAYS} days, it comes back to you` },
      { icon: LockKey, text: 'No network fees: you only sign' },
    ],
    risk: 'Anyone with the link can claim it. Share it carefully.',
    caption: 'a $20 gift card',
  },
};

const EXAMPLE_KEY: Record<SocialTab, keyof typeof SOCIAL_EXAMPLES | null> = { crews: 'crews', showdown: 'showdown', climb: 'climb', following: 'following', treat: null };
const SCENE_MODE: Record<SocialTab, string> = { crews: 'crews', showdown: 'showdown', climb: 'climb', following: 'mirror', treat: 'treat' };

export default function SocialWelcome({ tab, onSignIn, ready }: { tab: SocialTab; onSignIn: () => void; ready: boolean }) {
  const pitch = PITCH[tab];
  // Explore Arcto's previews show the picture and the pitch, without Sign in (markets/preview-context.ts).
  const inPreview = useInPreview();
  const key = EXAMPLE_KEY[tab];
  const people = key ? SOCIAL_EXAMPLES[key].people : [];
  return (
    <section className="so-welcome" data-tab={tab} aria-labelledby="so-welcome-h">
      <figure className="so-welcome-art" aria-label={`Example: ${pitch.caption}`}>
        <span className="so-welcome-glow" aria-hidden="true" />
        <SocialScene mode={SCENE_MODE[tab]} people={people} />
        <figcaption className="so-example-cap">Example · {pitch.caption}</figcaption>
      </figure>
      <div className="so-welcome-copy">
        <GlassIcon icon={pitch.icon} hue="social" size="lg" className="so-welcome-mark" />
        <Kicker tone="accent">{SOCIAL_NAMES[tab]}</Kicker>
        <h2 id="so-welcome-h" className="so-welcome-title">{pitch.title}</h2>
        <p className="so-welcome-line">{pitch.line}</p>
        <ul className="so-welcome-points">
          {pitch.points.map((point) => (
            <li key={point.text}><GlassIcon icon={point.icon} hue="social" size="sm" variant="soft" />{point.text}</li>
          ))}
        </ul>
        {!inPreview && <Button variant="primary" size="lg" icon={LogIn} className="so-welcome-go" disabled={!ready} onClick={onSignIn}>Sign in</Button>}
        <p className="so-welcome-risk"><Icon icon={TriangleAlert} size="sm" tone="warn" />{pitch.risk}</p>
      </div>
    </section>
  );
}
