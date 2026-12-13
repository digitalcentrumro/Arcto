import LifelineMode from '../lifeline';
import type { ModePageProps } from '../index';
import { useModeView } from '../calls/parts';

/** Lifeline: rescue rules run on the server with the Auto trading key; this page sets them. */
export default function LifelinePage({ onNavigate }: ModePageProps) {
  useModeView('lifeline');
  return (
    <div className="pz pz-mode" data-mode="lifeline">
      <LifelineMode onNavigate={onNavigate} />
    </div>
  );
}
