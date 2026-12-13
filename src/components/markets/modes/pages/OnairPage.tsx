import OnairMode from '../onair';
import type { ModePageProps } from '../index';
import { useModeView } from '../calls/parts';

/** On air: the stream overlay's settings. Places no orders; reads the account's own open calls (server/markets-onair.ts). */
export default function OnairPage({ onNavigate }: ModePageProps) {
  useModeView('onair');
  return (
    <div className="pz pz-mode" data-mode="onair">
      <OnairMode onNavigate={onNavigate} />
    </div>
  );
}
