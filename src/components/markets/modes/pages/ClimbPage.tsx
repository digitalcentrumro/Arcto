import ClimbMode from '../climb';
import type { ModePageProps } from '../index';
import { useModeView } from '../calls/parts';

/** Climb: places no orders; reads the account's own closed calls through the server (fills archive). */
export default function ClimbPage({ onNavigate }: ModePageProps) {
  useModeView('climb');
  return (
    <div className="pz pz-mode" data-mode="climb">
      <ClimbMode onNavigate={onNavigate} />
    </div>
  );
}
