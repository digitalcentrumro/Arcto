import { useState, type ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { AUTOMATE_TABS, automateTabFrom, type AutomateTab } from '../../lib/markets/automate-path';
import { useModeEngine } from '../../lib/markets/engine-client';
import { modeById, type MarketMode, type ModeId } from '../../lib/markets/registry';
import PerpsAttestDialog from '../PerpsAttestDialog';
import ModeShell, { type ShellParts } from '../markets/ModeShell';
import PlaceTabs from '../markets/PlaceTabs';
import { MODE_ICONS } from '../markets/previews/ModeGlyph';
import type { ModePageProps } from '../markets/modes';
import AutopilotMode from '../markets/modes/autopilot';
import LifelineMode from '../markets/modes/lifeline';
import MomentsMode from '../markets/modes/moments';
import { EngineSetupRow } from '../markets/modes/pages/EnginePage';
import PingMode from '../markets/modes/ping';
import ShieldMode from '../markets/modes/shield';
import '../../styles/places.css';

/**
 * Phase 4: Automate (docs/phase4-protect-automate-design.md), /automate?tab=autopilot|moments|shield|alerts|lifeline on
 * the app site. One page for what runs for you, instead of five products in the menu:
 *
 *  - Autopilot = AutopilotMode (rules that open trades; /api/markets/autopilot, the worker, Auto trading).
 *  - Moments   = MomentsMode (timed news trades; /api/markets/moments).
 *  - Shield    = ShieldMode wired to useModeEngine('shield') with its set-up row, as ShieldPage does.
 *  - Alerts    = PingMode (/api/markets/ping, push + Telegram).
 *  - Lifeline  = LifelineMode (its settings, Auto trading, Rescues).
 *
 * Each product hands its parts to this page (`frame`), which draws ONE shell with the five tabs under the title (PlaceTabs:
 * the kit's pill Tabs). The page wears the Automate hue; each tab its product's own (automate.css, data-product). Only the open tab is mounted (each product polls its own server while up); its server state
 * is cached, so going back is instant. The old pages (/autopilot, /moments, /shield, /ping, /lifeline) are unchanged.
 */

const TAB_ICONS = Object.fromEntries(AUTOMATE_TABS.map((entry) => [entry.id, MODE_ICONS[entry.mode]])) as Record<AutomateTab, LucideIcon>;
const TAGLINE = 'Rules, alerts and guards that run for you.';

/** The shell's title row: the product's mode (its styles and marks) under the Automate name, in the Control menu. */
const shellMode = (mode: ModeId): MarketMode => ({ ...modeById(mode)!, name: 'Automate', tagline: TAGLINE, group: 'control' });

export default function AutomatePage({ onNavigate, onDeposit }: ModePageProps) {
  const [tab, setTab] = useState<AutomateTab>(() => (typeof window === 'undefined' ? 'autopilot' : automateTabFrom(window.location.search)));

  const nav = <PlaceTabs label="Automate" tabs={AUTOMATE_TABS} value={tab} onPick={setTab} icons={TAB_ICONS} defaultTab="autopilot" />;

  /** One shell for the open tab: the product's stage, ticket, tabs, status and risk line, as on its own page. */
  const frame = (mode: ModeId) => (parts: ShellParts): ReactNode => (
    <ModeShell
      mode={shellMode(mode)}
      nav={nav}
      stage={parts.stage}
      ticket={parts.ticket}
      stageAside={parts.stageAside}
      tabs={parts.tabs}
      status={parts.status}
      notice={parts.notice}
      risk={parts.risk}
      onNavigate={onNavigate}
    />
  );

  const activeMode = AUTOMATE_TABS.find((entry) => entry.id === tab)!.mode;
  return (
    <div className="pz pz-mode am-page" data-mode={activeMode} data-hue="automate" data-product={tab}>
      {tab === 'autopilot' && <AutopilotMode onNavigate={onNavigate} frame={frame('autopilot')} />}
      {tab === 'moments' && <MomentsMode onNavigate={onNavigate} frame={frame('moments')} />}
      {tab === 'shield' && <ShieldTab onNavigate={onNavigate} onDeposit={onDeposit} frame={frame('shield')} />}
      {tab === 'alerts' && <PingMode onNavigate={onNavigate} frame={frame('ping')} />}
      {tab === 'lifeline' && <LifelineMode onNavigate={onNavigate} frame={frame('lifeline')} />}
    </div>
  );
}

/** Shield as ShieldPage wires it: the F3 engine (mode "shield"), its set-up row and the location confirmation. */
function ShieldTab({ onNavigate, onDeposit, frame }: Pick<ModePageProps, 'onNavigate' | 'onDeposit'> & { frame: (parts: ShellParts) => ReactNode }) {
  const engine = useModeEngine('shield', { account: false });
  return (
    <>
      <EngineSetupRow engine={engine} />
      <ShieldMode onSubmit={engine.submit} positions={engine.positions} onNavigate={onNavigate} onDeposit={onDeposit} testnetOnly={engine.testnetOnly} frame={frame} />
      <PerpsAttestDialog open={engine.attestOpen} onCancel={engine.cancelAttest} onConfirm={engine.confirmAttest} />
    </>
  );
}
