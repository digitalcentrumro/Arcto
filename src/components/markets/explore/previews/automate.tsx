import type { ModeId } from '../../../../lib/markets/registry';
import type { PlanResult } from '../../../../lib/markets/engine/types';
import AutopilotMode from '../../modes/autopilot';
import LifelineMode from '../../modes/lifeline';
import MomentsMode from '../../modes/moments';
import PingMode from '../../modes/ping';
import ShieldMode from '../../modes/shield';
import { noop, previewFrame } from './common';
import '../../../../styles/places.css';

/* ---------- Automate: each tab's own page, framed as a preview (real events and prices; nothing is sent) ---------- */

type AutomatePreviewTab = 'autopilot' | 'moments' | 'shield' | 'alerts' | 'lifeline';
const AUTOMATE_MODE: Record<AutomatePreviewTab, ModeId> = { autopilot: 'autopilot', moments: 'moments', shield: 'shield', alerts: 'ping', lifeline: 'lifeline' };

const sendNothing = async () => ({ ok: false, groupId: null, legs: [], error: 'preview' }) as unknown as PlanResult;

function AutomatePreview({ tab }: { tab: AutomatePreviewTab }) {
  return (
    <div className="xr-mode pz pz-mode am-page" data-mode={AUTOMATE_MODE[tab]} data-hue="automate" data-product={tab}>
      {tab === 'autopilot' && <AutopilotMode onNavigate={noop} frame={previewFrame} />}
      {tab === 'moments' && <MomentsMode onNavigate={noop} frame={previewFrame} />}
      {tab === 'shield' && <ShieldMode onSubmit={sendNothing} positions={[]} onNavigate={noop} testnetOnly={false} frame={previewFrame} />}
      {tab === 'alerts' && <PingMode onNavigate={noop} frame={previewFrame} />}
      {tab === 'lifeline' && <LifelineMode onNavigate={noop} frame={previewFrame} />}
    </div>
  );
}

const TAB_OF: Partial<Record<ModeId, AutomatePreviewTab>> = { autopilot: 'autopilot', moments: 'moments', shield: 'shield', ping: 'alerts', lifeline: 'lifeline' };

/** Automate's previews (loaded the first time Automate is pointed at). */
export default function AutomatePreviews({ mode }: { mode: ModeId }) {
  return <AutomatePreview tab={TAB_OF[mode] ?? 'autopilot'} />;
}
