import { useModeEngine } from '../../../../lib/markets/engine-client';
import CruiseMode from '../cruise';
import type { ModePageProps } from '../index';
import EnginePage from './EnginePage';

/** Cruise wired to the F3 engine (it reads its own account). */
export default function CruisePage({ onNavigate }: ModePageProps) {
  const engine = useModeEngine('cruise', { account: false });
  return (
    <EnginePage mode="cruise" engine={engine}>
      <CruiseMode onSubmit={engine.submit} positions={engine.positions} onNavigate={onNavigate} />
    </EnginePage>
  );
}
