import { publishAccount, type LiveKind } from '../live-events';
import { notifyWallet } from '../worker-notify';
import type { PingPush } from '../markets-ping';

/**
 * Each engine's event writes also tell the account's open pages (server/live-events.ts), so a rescue, a moment opening
 * or closing, an Autopilot fire or a copied trade shows in seconds instead of on the page's next poll. Wrapped once
 * (worker/engines.ts), so the engines and their stores stay unaware of the channel.
 */
export function announceEvents<S extends { addEvent(network: string, address: string, event: never): Promise<void> }, E>(store: S, kind: LiveKind, push?: (event: E) => PingPush | null): S {
  const addEvent = store.addEvent.bind(store);
  return Object.assign(store, {
    addEvent: async (network: string, address: string, event: never) => {
      await addEvent(network, address, event);
      publishAccount(address, kind);
      // Build 6: the same event as a push to the account's devices and Telegram (where alerts go), in the background.
      if (push) notifyWallet(address, push(event as E));
    },
  });
}
