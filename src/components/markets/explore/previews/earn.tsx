import type { ModeId } from '../../../../lib/markets/registry';
import { useHedgeRunner } from '../../modes/shield/data';
import HarvestMode from '../../modes/harvest';
import MirrorMode from '../../modes/mirror';
import { useVaultMoney } from '../../modes/mirror/data';
import { STUB_ENGINE, noop, previewFrame } from './common';
import '../../../../styles/places.css';

/* ---------- Earn: Harvest and Mirror, their own tabs framed as a preview ---------- */

function HarvestPreview() {
  const runner = useHedgeRunner(STUB_ENGINE, null);
  return (
    <div className="xr-mode pz pz-mode pl-page ea-page" data-mode="harvest" data-hue="earn">
      <HarvestMode runner={runner} positions={[]} onNavigate={noop} testnetOnly={false} frame={previewFrame} />
    </div>
  );
}

function MirrorPreview() {
  const money = useVaultMoney();
  return (
    <div className="xr-mode pz pz-mode pl-page ea-page" data-mode="mirror" data-hue="earn">
      <MirrorMode money={{ ...money, login: noop }} onNavigate={noop} frame={previewFrame} />
    </div>
  );
}

/** Earn's previews (loaded the first time Earn is pointed at). */
export default function EarnPreviews({ mode }: { mode: ModeId }) {
  return mode === 'mirror' ? <MirrorPreview /> : <HarvestPreview />;
}
