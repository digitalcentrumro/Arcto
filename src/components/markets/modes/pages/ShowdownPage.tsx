import ShowdownMode from '../showdown';
import type { ModePageProps } from '../index';
import { useModeView } from '../calls/parts';

/** Showdown: places no orders; reads the account's own closed calls through the server (fills archive). */
export default function ShowdownPage({ onNavigate }: ModePageProps) {
  useModeView('showdown');
  return (
    <div className="pz pz-mode" data-mode="showdown">
      <ShowdownMode onNavigate={onNavigate} />
    </div>
  );
}
