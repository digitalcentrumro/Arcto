import AutopilotMode from '../autopilot';
import type { ModePageProps } from '../index';
import { useModeView } from '../calls/parts';

/** Autopilot: one-sentence rules with a 90-day replay; run by the worker with the Auto trading key. */
export default function AutopilotPage({ onNavigate }: ModePageProps) {
  useModeView('autopilot');
  return (
    <div className="pz pz-mode" data-mode="autopilot">
      <AutopilotMode onNavigate={onNavigate} />
    </div>
  );
}
