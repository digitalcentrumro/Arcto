import MomentsMode from '../moments';
import type { ModePageProps } from '../index';
import { useModeView } from '../calls/parts';

/** Moments: scheduled event calls; opened and closed by the worker with the Auto trading key. */
export default function MomentsPage({ onNavigate }: ModePageProps) {
  useModeView('moments');
  return (
    <div className="pz pz-mode" data-mode="moments">
      <MomentsMode onNavigate={onNavigate} />
    </div>
  );
}
