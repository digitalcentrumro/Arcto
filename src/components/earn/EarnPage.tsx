import { useMemo, useState, type ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { EARN_TABS, earnTabFrom, type EarnTab } from '../../lib/markets/earn-path';
import { useModeEngine, type ModeEngine } from '../../lib/markets/engine-client';
import { modeById, type MarketMode, type ModeId } from '../../lib/markets/registry';
import PerpsAttestDialog from '../PerpsAttestDialog';
import { usePerpsAccount } from '../perps-account/account-context';
import ModeShell, { type ShellParts } from '../markets/ModeShell';
import PlaceTabs from '../markets/PlaceTabs';
import { MODE_ICONS } from '../markets/previews/ModeGlyph';
import type { ModePageProps } from '../markets/modes';
import { useModeView } from '../markets/modes/calls/parts';
import HarvestMode from '../markets/modes/harvest';
import MirrorMode from '../markets/modes/mirror';
import { useVaultMoney } from '../markets/modes/mirror/data';
import { EngineSetupRow } from '../markets/modes/pages/EnginePage';
import { useHedgeRunner } from '../markets/modes/shield/data';
import '../../styles/places.css';

/**
 * Phase 5: Earn (docs/phase5-nav-design.md), /earn?tab=harvest|mirror on the app site. Built like /automate:
 *
 *  - Harvest = HarvestMode wired as HarvestPage does (engine "harvest" for the perp leg, the hedge runner for the spot leg).
 *  - Mirror  = MirrorMode wired as MirrorPage does (vault money signed by the account's own wallet; ?vault= read as before).
 *
 * Each product hands its parts to this page (`frame`), which draws ONE shell with the tabs under the title. Only the open
 * tab is mounted. The old pages (/harvest, /mirror) 301 here (lib/site.ts resolveRoute), every param kept.
 */

const TAGLINE = 'Collect funding, or put money in ranked vaults.';
const TAB_ICONS = Object.fromEntries(EARN_TABS.map((entry) => [entry.id, MODE_ICONS[entry.mode]])) as Record<EarnTab, LucideIcon>;
const shellMode = (mode: ModeId): MarketMode => ({ ...modeById(mode)!, name: 'Earn', tagline: TAGLINE });

export default function EarnPage({ onNavigate, onDeposit }: ModePageProps) {
  const [tab, setTab] = useState<EarnTab>(() => (typeof window === 'undefined' ? 'harvest' : earnTabFrom(window.location.search)));
  const nav = <PlaceTabs label="Earn" tabs={EARN_TABS} value={tab} onPick={setTab} icons={TAB_ICONS} />;
  const frame = (mode: ModeId) => (parts: ShellParts): ReactNode => (
    <ModeShell mode={shellMode(mode)} nav={nav} stage={parts.stage} ticket={parts.ticket} stageAside={parts.stageAside} tabs={parts.tabs}
      status={parts.status} notice={parts.notice} risk={parts.risk} onNavigate={onNavigate} />
  );
  const activeMode = EARN_TABS.find((entry) => entry.id === tab)!.mode;
  return (
    <div className="pz pz-mode pl-page ea-page" data-mode={activeMode} data-hue="earn">
      {tab === 'harvest' && <HarvestTab key="harvest" onNavigate={onNavigate} onDeposit={onDeposit} frame={frame('harvest')} />}
      {tab === 'mirror' && <MirrorTab key="mirror" onNavigate={onNavigate} onDeposit={onDeposit} frame={frame('mirror')} />}
    </div>
  );
}

type TabProps = Pick<ModePageProps, 'onNavigate' | 'onDeposit'> & { frame: (parts: ShellParts) => ReactNode };

/** Harvest as HarvestPage wires it: the F3 engine (perp leg, mode "harvest") and the hedge runner (spot leg). */
function HarvestTab({ onNavigate, onDeposit, frame }: TabProps) {
  useModeView('harvest');
  const engine = useModeEngine('harvest', { account: false });
  const perps = usePerpsAccount();
  const address = perps.signedIn && perps.address && /^0x[0-9a-fA-F]{40}$/.test(perps.address) ? perps.address as `0x${string}` : null;
  const runner = useHedgeRunner(engine, address);
  return (
    <>
      <EngineSetupRow engine={engine} />
      <HarvestMode runner={runner} positions={engine.positions} onNavigate={onNavigate} onDeposit={onDeposit} testnetOnly={engine.testnetOnly} frame={frame} />
      <PerpsAttestDialog open={engine.attestOpen} onCancel={engine.cancelAttest} onConfirm={engine.confirmAttest} />
    </>
  );
}

const NO_ORDERS = async (): Promise<never> => { throw new Error('Mirror places no orders.'); };

/** Mirror as MirrorPage wires it: the "Testnet only" line and the location confirmation; no engine orders. */
function MirrorTab({ onNavigate, onDeposit, frame }: TabProps) {
  useModeView('mirror');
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
      <MirrorMode money={money} onNavigate={onNavigate} onDeposit={onDeposit} frame={frame} />
      <PerpsAttestDialog open={engine.attestOpen} onCancel={engine.cancelAttest} onConfirm={engine.confirmAttest} />
    </>
  );
}
