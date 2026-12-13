import { useModeEngine } from '../../../../lib/markets/engine-client';
import ShieldMode from '../shield';
import type { ModePageProps } from '../index';
import EnginePage from './EnginePage';

/** Shield wired to the F3 engine: a 1× isolated short per coin (mode "shield"). It reads its own account. */
export default function ShieldPage({ onNavigate, onDeposit }: ModePageProps) {
  const engine = useModeEngine('shield', { account: false });
  return (
    <EnginePage mode="shield" engine={engine}>
      <ShieldMode onSubmit={engine.submit} positions={engine.positions} onNavigate={onNavigate} onDeposit={onDeposit} testnetOnly={engine.testnetOnly} />
    </EnginePage>
  );
}
