import PingMode from '../ping';
import type { ModePageProps } from '../index';
import { useModeView } from '../calls/parts';

/**
 * Ping's page. No engine and no "Set up trading" row: Ping only reads (prices, your positions) and its buttons open the
 * filled ticket in the mode that trades (P3 one-tap is not built).
 */
export default function PingPage({ onNavigate }: ModePageProps) {
  useModeView('ping');
  return (
    <div className="pz pz-mode" data-mode="ping">
      <PingMode onNavigate={onNavigate} />
    </div>
  );
}
