import { useMemo, useState, type ReactNode } from 'react';
import { UserCheck, type LucideIcon } from 'lucide-react';
import type { ModeEngine } from '../../lib/markets/engine-client';
import { modeById, type MarketMode, type ModeId } from '../../lib/markets/registry';
import '../../styles/markets-social.css';
import { SOCIAL_PATH, SOCIAL_TABS, socialOpensLive, socialTabFrom, type SocialTab } from '../../lib/markets/social-path';
import PerpsAttestDialog from '../PerpsAttestDialog';
import ModeShell, { type ShellParts } from '../markets/ModeShell';
import PlaceTabs from '../markets/PlaceTabs';
import { MODE_ICONS } from '../markets/previews/ModeGlyph';
import type { ModePageProps } from '../markets/modes';
import { setQueryParam, useModeView } from '../markets/modes/calls/parts';
import ClimbMode from '../markets/modes/climb';
import CrewsMode from '../markets/modes/crews';
import { useVaultMoney } from '../markets/modes/mirror/data';
import { EngineSetupRow } from '../markets/modes/pages/EnginePage';
import ShowdownMode from '../markets/modes/showdown';
import TreatMode from '../markets/modes/treat';
import GoLiveSheet from '../identity/GoLiveSheet';
import FollowingMode from './FollowingMode';
import SocialWelcome from './SocialWelcome';
import { usePerpsAccount } from '../perps-account/account-context';
import { PageHeader } from '../ui/PageHeader';
import { GlassIcon } from '../ui/GlassIcon';
import { PLACE_ICONS } from '../markets/place-icons';
import { MARKETS_PATH } from '../../lib/markets/registry';
import '../../styles/places.css';

/**
 * Social v2 (docs/arcto-v2-plan.md steps 4–5), /social?tab=… on the app site: Crews · Duels · League · Following · Gifts.
 * Built like /automate: each product hands its parts to this page (`frame`), which draws ONE shell with the tabs under
 * the title. Only the open tab is mounted; each reads its own link params as before (Crews ?join=, Duels ?id=,
 * Gifts ?gift= + #key). Merged: Clips → the Share sheet on every trade and result (?tab=clips lands on Crews);
 * On air → "Go live" on your creator page (?tab=onair opens it here over Crews). Old tab ids keep working.
 * Gifts are wired as TreatPage does (gift money signed by the account's own wallet; "Testnet only" line, no orders).
 */

const TAGLINE = 'Trade with friends. Easy, calm, together.';
const TAB_ICONS: Record<SocialTab, LucideIcon> = {
  ...(Object.fromEntries(SOCIAL_TABS.map((entry) => [entry.id, MODE_ICONS[entry.mode]])) as Record<SocialTab, LucideIcon>),
  following: UserCheck,
};
// Every tab's shell belongs to Social (crumb, hue, head tile), Copy trades too (it borrows Mirror's mode, homed on Earn).
const shellMode = (mode: ModeId): MarketMode => ({ ...modeById(mode)!, name: 'Social', tagline: TAGLINE, home: SOCIAL_PATH });

export default function SocialPage({ onNavigate }: ModePageProps) {
  const [tab, setTab] = useState<SocialTab>(() => (typeof window === 'undefined' ? 'crews' : socialTabFrom(window.location.search)));
  const [live, setLive] = useState(() => typeof window !== 'undefined' && socialOpensLive(window.location.search));
  const pick = (next: SocialTab) => setTab(next);
  const nav = <PlaceTabs label="Social" tabs={SOCIAL_TABS} value={tab} onPick={pick} icons={TAB_ICONS} />;
  const frame = (mode: ModeId) => (parts: ShellParts): ReactNode => (
    <ModeShell mode={shellMode(mode)} nav={nav} stage={parts.stage} ticket={parts.ticket} stageAside={parts.stageAside} tabs={parts.tabs}
      status={parts.status} notice={parts.notice} risk={parts.risk} onNavigate={onNavigate} />
  );
  const findTraders = () => { setTab('climb'); setQueryParam('tab', 'climb'); };
  const closeLive = (open: boolean) => { setLive(open); if (!open) setQueryParam('tab', tab); };
  // Signed out, with nothing to act on (no crew invite, duel link or gift link): one centred welcome per tab.
  const perps = usePerpsAccount();
  const [linked] = useState(() => typeof window !== 'undefined' && (/[?&](join|id|gift)=/.test(window.location.search) || /[#&]k(ey)?=/.test(window.location.hash)));
  if (perps.ready && !perps.signedIn && !linked) {
    return (
      <div className="pz pz-mode pl-page so-page" data-mode={tab} data-hue="social">
        {tab !== 'following' && <ModeView key={tab} mode={tab} />}
        <div className="mk mk-shell so-welcome-shell">
          <div className="mk-shell-head has-nav">
            <PageHeader
              kicker={<span className="mk-crumbs"><a href={MARKETS_PATH} onClick={(event) => { if (onNavigate && event.button === 0 && !event.metaKey && !event.ctrlKey) { event.preventDefault(); onNavigate(MARKETS_PATH); } }}>Markets</a><span aria-hidden="true">/</span><span>Social</span></span>}
              title={<span className="mk-shell-name"><GlassIcon icon={PLACE_ICONS.social} size="md" />Social</span>} lead={TAGLINE} className="mk-shell-title" />
            <div className="mk-shell-tools">{nav}</div>
          </div>
          <SocialWelcome key={tab} tab={tab} ready={perps.ready} onSignIn={() => perps.login()} />
        </div>
        <GoLiveSheet open={live} onOpenChange={closeLive} onNavigate={onNavigate} />
      </div>
    );
  }
  return (
    <div className="pz pz-mode pl-page so-page" data-mode={tab} data-hue="social">
      {tab !== 'following' && <ModeView key={tab} mode={tab} />}
      {tab === 'crews' && <CrewsMode onNavigate={onNavigate} frame={frame('crews')} />}
      {tab === 'showdown' && <ShowdownMode onNavigate={onNavigate} frame={frame('showdown')} />}
      {tab === 'climb' && <ClimbMode onNavigate={onNavigate} frame={frame('climb')} />}
      {tab === 'following' && <FollowingMode onNavigate={onNavigate} frame={frame('mirror')} onFind={findTraders} />}
      {tab === 'treat' && <TreatTab onNavigate={onNavigate} frame={frame('treat')} />}
      <GoLiveSheet open={live} onOpenChange={closeLive} onNavigate={onNavigate} />
    </div>
  );
}

/** mode_view for the open tab (as each old page sent it). */
function ModeView({ mode }: { mode: ModeId }) {
  useModeView(mode);
  return null;
}

const NO_ORDERS = async (): Promise<never> => { throw new Error('Gifts place no orders.'); };

/** Gifts as TreatPage wires it: the "Testnet only" line and the location confirmation; no engine orders. */
function TreatTab({ onNavigate, frame }: Pick<ModePageProps, 'onNavigate'> & { frame: (parts: ShellParts) => ReactNode }) {
  const money = useVaultMoney();
  const engine = useMemo<ModeEngine>(() => ({
    ready: money.signedIn && !money.testnetOnly,
    testnetOnly: money.testnetOnly,
    signedIn: money.signedIn,
    needsSetup: false,
    setUp: async () => {},
    settingUp: false,
    setupError: null,
    submit: NO_ORDERS,
    closeGroup: NO_ORDERS,
    cancelGroup: NO_ORDERS,
    positions: [],
    account: null,
    refresh: async () => {},
    attestOpen: money.attestOpen,
    confirmAttest: money.confirmAttest,
    cancelAttest: money.cancelAttest,
  }), [money.signedIn, money.testnetOnly, money.attestOpen, money.confirmAttest, money.cancelAttest]);
  return (
    <>
      <EngineSetupRow engine={engine} />
      <TreatMode money={money} onNavigate={onNavigate} frame={frame} />
      <PerpsAttestDialog open={engine.attestOpen} onCancel={engine.cancelAttest} onConfirm={engine.confirmAttest} />
    </>
  );
}
