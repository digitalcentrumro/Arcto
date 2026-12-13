import { useModeEngine } from '../../../../lib/markets/engine-client';
import DebutMode from '../debut';
import type { ModePageProps } from '../index';
import EnginePage from './EnginePage';

/** Debut wired to the F3 engine (it reads its own account). */
export default function DebutPage({ onNavigate }: ModePageProps) {
  const engine = useModeEngine('debut', { account: false });
  return (
    <EnginePage mode="debut" engine={engine}>
      <DebutMode onSubmit={engine.submit} positions={engine.positions} onNavigate={onNavigate} />
    </EnginePage>
  );
}
