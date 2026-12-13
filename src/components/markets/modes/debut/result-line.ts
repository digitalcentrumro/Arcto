import type { PlanResult } from '../../../../lib/markets/engine/types';
import { friendlyError } from '../../../../lib/markets/modes/rivals';

const tickerOf = (coin: string) => (coin.includes(':') ? coin.split(':')[1] : coin).toUpperCase();

/**
 * One short line (≤ 12 words) for the engine's answer: what filled, what was skipped and why. Shared by Debut, Cruise and
 * Shield. Errors are mapped to short lines (rivals.ts friendlyError: never raw Hyperliquid text; the engine's wrong-side
 * line "You're Up on BTC. Pick Up, or close it first." passes as it is). A one-leg plan shows the line without the ticker.
 */
export function resultLine(result: PlanResult, done: string): { tone: 'up' | 'down' | 'none'; text: string } {
  const legs = result.legs;
  const ok = legs.filter((leg) => leg.status === 'filled' || leg.status === 'resting' || leg.status === 'placed');
  const skipped = legs.filter((leg) => leg.status === 'skipped');
  const failed = legs.filter((leg) => leg.status === 'error');
  const why = (leg: (typeof legs)[number]) => {
    if (leg.status === 'error') return friendlyError(leg.message);
    if (leg.status !== 'skipped') return '';
    switch (leg.reason) {
      // Shares: no coin is "in use" by another product any more; the server refused the reservation (try again).
      case 'in-use': return 'couldn’t be reserved. Try again';
      case 'below-minimum': return 'below the minimum';
      case 'region': return 'not available where you are';
      case 'not-listed': return 'not listed';
      default: return 'skipped';
    }
  };
  const first = [...skipped, ...failed][0];
  // An engine warning ("GOLD unprotected: stop not set", "Couldn't reserve the coins") says what still needs doing or
  // why nothing went: one line, down tone.
  const warning = result.warnings?.find((line) => line.trim());
  if (warning) return { tone: 'down', text: warning.trim().replace(/\.$/, '') };
  if (ok.length === legs.length && legs.length > 0) {
    const test = result.network === 'testnet' ? ' · testnet' : '';
    return { tone: 'up', text: `${done}${legs.length > 1 ? ` · ${legs.length} of ${legs.length}` : ''}${test}` };
  }
  // "OAI couldn’t be reserved. Try again" for a skip; "GOLD · Not enough money" for an error (just the line when there is one leg).
  const named = (leg: (typeof legs)[number]) => (leg.status === 'error' ? (legs.length > 1 ? `${tickerOf(leg.coin)} · ${why(leg)}` : why(leg)) : `${tickerOf(leg.coin)} ${why(leg)}`);
  if (ok.length > 0 && first) return { tone: 'none', text: `${done} · ${ok.length} of ${legs.length} · ${named(first)}` };
  if (first) return { tone: 'down', text: named(first) };
  return { tone: 'down', text: 'Nothing placed' };
}
