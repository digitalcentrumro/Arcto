import { track, type AnalyticsEvent } from '../analytics';
import { modeById, type ModeId } from './registry';

/** F12 (Markets plan §6.11): `mode` on every trading event. Pure, so tests and the server share it. The registry's analytics id wins over any `mode` in props. */
export function modeEventProps(mode: ModeId, props: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...props, mode: modeById(mode)?.analytics ?? mode };
}

/** Browser event for one mode. No-op until the visitor accepts analytics; never throws. */
export function trackMode(mode: ModeId, event: AnalyticsEvent, props: Record<string, unknown> = {}) {
  try { track(event, modeEventProps(mode, props)); } catch { /* analytics must never break the app */ }
}

/** The measure each mode is judged by 30 days after switch-on (plan §4.1 "Success"), in plain words, for later dashboards. */
export const MODE_SUCCESS: Record<ModeId, string> = {
  calls: 'First visits that turn into a first call',
  packs: 'Packs placed per week, and legs filled per pack',
  rivals: 'Matchups placed per day',
  steps: 'Ladders set, and the share of steps that fill',
  debut: 'Debut calls per week',
  blend: 'Blends saved, and blends traded',
  moments: 'Calls opened per event',
  cruise: 'Holders, and how long they hold',
  harvest: 'Dollars in Harvest after 30 days',
  mirror: 'Dollars in vaults, and followers kept after 30 days',
  autopilot: 'Active rules kept for 30 days',
  shield: 'Dollars still shielded a week later',
  lifeline: 'Saves, and money kept after a save',
  ping: 'Alerts that were acted on',
  crews: 'Crews active each week, and calls joined at own size',
  showdown: 'Showdowns finished',
  climb: 'Weekly players who come back',
  treat: 'Gifts claimed',
  onair: 'Streams that run with viewers joining',
  clips: 'Clips shared',
  logbook: 'Returning visitors who open their Logbook',
  taxpack: 'Statements downloaded',
};
