import { useModeEngine } from '../../../../lib/markets/engine-client';
import RivalsMode from '../rivals';
import type { ModePageProps } from '../index';
import EnginePage from './EnginePage';

/** Rivals wired to the F3 engine: open a pair (linked), close a pair (closeGroup). */
export default function RivalsPage({ onNavigate }: ModePageProps) {
  const engine = useModeEngine('rivals');
  return (
    <EnginePage mode="rivals" engine={engine}>
      <RivalsMode onSubmit={engine.submit} onCloseGroup={engine.closeGroup} positions={engine.positions} account={engine.signedIn ? engine.account : undefined} onNavigate={onNavigate} />
    </EnginePage>
  );
}
