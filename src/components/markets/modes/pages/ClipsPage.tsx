import ClipsMode from '../clips';
import type { ModePageProps } from '../index';
import { useModeView } from '../calls/parts';

/**
 * Clips: share cards of the account's closed calls (P1b still card). Places no orders, so it needs no engine, no trading
 * set-up and no network guard: it only reads the account's own history (server/markets-clips.ts).
 */
export default function ClipsPage({ onNavigate }: ModePageProps) {
  useModeView('clips');
  return (
    <div className="pz pz-mode" data-mode="clips">
      <ClipsMode onNavigate={onNavigate} />
    </div>
  );
}
