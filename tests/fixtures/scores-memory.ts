import { hasBurst, OPEN_LOOKBACK_MS, type BotCheck, type BotReason, type ScoresDeps, type ScoresStore } from '../../src/server/markets-scores';
import type { ClipFill, ClipFunding, LeverageSpan } from '../../src/components/markets/modes/clips/model';

/** In-memory ScoresStore for tests: plain array filters over per-address fills/funding/spans. */
export function memoryScoresStore() {
  const fills = new Map<string, ClipFill[]>();
  const funding = new Map<string, ClipFunding[]>();
  const spans = new Map<string, LeverageSpan[]>();
  const synced = new Map<string, number>();
  const bots = new Map<string, BotCheck>();
  const store: ScoresStore & {
    addFills(address: string, list: ClipFill[]): void; addFunding(address: string, list: ClipFunding[]): void;
    addSpans(address: string, list: LeverageSpan[]): void; setSynced(address: string, time: number): void; botChecks: typeof bots;
  } = {
    botChecks: bots,
    addFills(address, list) { fills.set(address, [...(fills.get(address) ?? []), ...list].sort((a, b) => a.time - b.time)); },
    addFunding(address, list) { funding.set(address, [...(funding.get(address) ?? []), ...list]); },
    addSpans(address, list) { spans.set(address, [...(spans.get(address) ?? []), ...list]); },
    setSynced(address, time) { synced.set(address, time); },
    async ensureSchema() {},
    async fillCounts(_n, requests, to) {
      return new Map(requests.map((r) => [r.address, (fills.get(r.address) ?? []).filter((f) => f.time >= r.from && f.time < to).length]));
    },
    async fills(_n, requests, to) {
      return new Map(requests.map((r) => [r.address, (fills.get(r.address) ?? []).filter((f) => f.time >= r.from - OPEN_LOOKBACK_MS && f.time < to)]));
    },
    async funding(_n, requests, to) {
      return new Map(requests.map((r) => [r.address, (funding.get(r.address) ?? []).filter((f) => f.time >= r.from && f.time < to)]));
    },
    async spans(_n, addresses) { return new Map(addresses.map((a) => [a, spans.get(a) ?? []])); },
    async burstAddresses(_n, addresses, since) {
      return new Set(addresses.filter((a) => hasBurst((fills.get(a) ?? []).filter((f) => f.time >= since).map((f) => f.time))));
    },
    async recentFills(_n, addresses, n) { return new Map(addresses.map((a) => [a, (fills.get(a) ?? []).slice(-n)])); },
    async syncedTo(_n, addresses) { return new Map(addresses.filter((a) => synced.has(a)).map((a) => [a, synced.get(a)!])); },
    async saveBots(_n, checks: ReadonlyMap<string, BotReason | null>, at) { for (const [a, reason] of checks) bots.set(a, { reason, checkedAt: at }); },
    async bots(_n, addresses) { return new Map(addresses.filter((a) => bots.has(a)).map((a) => [a, bots.get(a)!])); },
  };
  return store;
}

export const scoresDepsFor = (store: ScoresStore, now: () => number): ScoresDeps => ({ store, network: 'testnet', now });

let tid = 1;
/** A fill: `buy`, size, price, position before it, closedPnl and fee. */
export function makeFill(coin: string, time: number, buy: boolean, sz: number, px: number, startPosition: number, extra: Partial<ClipFill> = {}): ClipFill {
  return { tid: tid++, oid: tid, coin, time, buy, px, sz, feeUsd: 0, closedPnl: 0, startPosition, liquidation: false, mode: null, ...extra } as ClipFill;
}

/** One closed long: buy `sz` at `px`, sell at `exitPx` later. */
export function roundTrip(coin: string, open: number, close: number, sz: number, px: number, exitPx: number, fee = 0): ClipFill[] {
  return [
    makeFill(coin, open, true, sz, px, 0, { feeUsd: fee }),
    makeFill(coin, close, false, sz, exitPx, sz, { closedPnl: (exitPx - px) * sz, feeUsd: fee }),
  ];
}
