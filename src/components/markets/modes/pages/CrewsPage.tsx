import CrewsMode from '../crews';
import type { ModePageProps } from '../index';
import { useModeView } from '../calls/parts';

/** Crews: places no orders (Join opens Calls prefilled); reads the crew through the server. */
export default function CrewsPage({ onNavigate }: ModePageProps) {
  useModeView('crews');
  return (
    <div className="pz pz-mode" data-mode="crews">
      <CrewsMode onNavigate={onNavigate} />
    </div>
  );
}
