import { registerEngine, startWorker } from './core';
import { lifelineEngine, liveLifelineDeps } from '../markets-lifeline';
import { liveMomentDeps, momentsEngine } from '../markets-moments';
import { autopilotEngine, liveAutopilotDeps } from '../markets-autopilot';
import { copyEngine, liveCopyDeps } from '../markets-mirror-copy';
import { liveTraderCopyDeps } from '../social-follow';
import { crewCallsEngine, liveCrewCallsDeps } from '../social-crew-telegram';
import { liveTriggerSweepDeps, triggerSweepEngine } from '../markets-trigger-sweep';
import { hlInfo, type Network } from '../markets-positions';
import { liveLossGuardDeps, lossGuardEngine } from '../loss-limit-guard';
import { hlNetwork } from '../../lib/markets/network';
import { livePingPriceEngine } from '../markets-ping';
import { publishAccount } from '../live-events';
import { autopilotPush, copyPush, lifelinePush, momentPush, notifyWallet } from '../worker-notify';
import { announceEvents } from './announce-events';
import type { LifelineEvent } from '../markets-lifeline';
import type { ApEvent } from '../markets-autopilot';
import type { CopyEvent } from '../markets-mirror-copy';

// Engine event writes also reach the account's open pages and its devices: announceEvents (worker/announce-events.ts).

/** The P3 mode engines the worker runs (each registers once), and the trigger sweep. Started only with ARCTO_ROLE=worker. */
let done = false;
export function startWorkerWithEngines() {
  if (done) return;
  done = true;
  // Engines are added here as each P3 mode lands (Lifeline, Moments, Autopilot, Mirror copy).
  const lifeline = liveLifelineDeps();
  if (lifeline) registerEngine(lifelineEngine({ ...lifeline, store: announceEvents(lifeline.store, 'lifeline', (event: LifelineEvent) => lifelinePush(event)) }));
  const network = hlNetwork().name as Network;
  const moments = liveMomentDeps(network, (body) => hlInfo(network, body));
  if (moments) {
    const transition = moments.store.transition.bind(moments.store);
    const get = moments.store.get.bind(moments.store);
    moments.store.transition = async (id, from, patch) => {
      const moved = await transition(id, from, patch);
      if (moved) {
        void get(id).then((moment) => {
          publishAccount(moment?.address, 'moments');
          if (moment) notifyWallet(moment.address, momentPush(moment));
        }).catch(() => undefined);
      }
      return moved;
    };
    registerEngine(momentsEngine(moments));
  }
  const autopilot = liveAutopilotDeps(network, (body) => hlInfo(network, body));
  if (autopilot) registerEngine(autopilotEngine({ ...autopilot, store: announceEvents(autopilot.store, 'autopilot', (event: ApEvent) => autopilotPush(event)) }));
  const copy = liveCopyDeps(network);
  if (copy) registerEngine(copyEngine({ ...copy, store: announceEvents(copy.store, 'mirror-copy', (event: CopyEvent) => copyPush(event, 'mirror-copy')) }));
  // Social v2: Follow a trader (Mirror copy's engine with an Arcto account as the leader), and crew calls to Telegram.
  const follow = liveTraderCopyDeps(network);
  // No push from here: Follow a trader sends its own (social-follow.ts liveNotify), one per follow, coin and hour.
  if (follow) registerEngine(copyEngine({ ...follow, store: announceEvents(follow.store, 'trader-copy') }));
  const crewCalls = liveCrewCallsDeps(network);
  if (crewCalls) registerEngine(crewCallsEngine(crewCalls));
  // Targets/stops of one share never act on another share (review 6 Dec, finding 1): Auto trading accounts.
  const sweep = liveTriggerSweepDeps(network);
  if (sweep) registerEngine(triggerSweepEngine(sweep));
  // Safety: a Space past its daily loss limit has its working opens (TWAPs, resting opening orders) stopped.
  const guard = liveLossGuardDeps();
  if (guard) registerEngine(lossGuardEngine(guard));
  // Price alerts on the shared feed (every few seconds; the one-minute Ping tick keeps the other alert kinds).
  const pingPrice = livePingPriceEngine();
  if (pingPrice) registerEngine(pingPrice);
  startWorker();
}
