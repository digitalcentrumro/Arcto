import type { ReactNode } from 'react';
import type { ModeId } from '../../../../lib/markets/registry';
import type { ModeEngine } from '../../../../lib/markets/engine-client';
import { playSound } from '../../../../lib/sound';
import PerpsAttestDialog from '../../../PerpsAttestDialog';
import { useModeView } from '../calls/parts';
import '../../../../styles/markets-modes-m1.css';

/**
 * The frame every engine-wired mode page shares (Rivals, Steps, Debut, Cruise): today's mode wrapper (as Calls / Packs),
 * one "Set up trading" line above the shell while the account has no approved trading key (its own region, one solid
 * button), and the location confirmation before the first set-up. Signed out, the mode's own sign-in button shows. On a
 * mainnet build while the engine's mainnet switch is off: one "Testnet only" line instead of the set-up row.
 */
export default function EnginePage({ mode, engine, children }: { mode: ModeId; engine: ModeEngine; children: ReactNode }) {
  useModeView(mode);
  return (
    <div className="pz pz-mode" data-mode={mode}>
      <EngineSetupRow engine={engine} />
      {children}
      <PerpsAttestDialog open={engine.attestOpen} onCancel={engine.cancelAttest} onConfirm={engine.confirmAttest} />
    </div>
  );
}

/** The "Testnet only" / "Set up trading" row above an engine mode (also used by Baskets for its engine tabs). */
export function EngineSetupRow({ engine }: { engine: ModeEngine }) {
  return (
    <>
      {engine.testnetOnly ? (
        <div className="mx-setup" role="region" aria-label="Network">
          <span>Testnet only</span>
        </div>
      ) : engine.needsSetup && (
        <div className="mx-setup" role="region" aria-label="Set up trading">
          <span className={engine.setupError ? 'is-down' : undefined}>{engine.setupError ?? 'One signature. One balance for spot and trades.'}</span>
          <button type="button" className="mx-go" disabled={engine.settingUp} aria-busy={engine.settingUp || undefined} onClick={() => { playSound('tap'); void engine.setUp(); }}>
            {engine.settingUp && <span className="mx-spin" aria-hidden="true" />}
            <span>{engine.settingUp ? 'Setting up…' : 'Set up trading'}</span>
          </button>
        </div>
      )}
    </>
  );
}
