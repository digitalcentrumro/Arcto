import { publicProfileByName, publicProfilePage, type PublicProfile } from './public-identity';
import { followDeps, NO_TRACK_RECORD, trackRecordOk } from './social-follow';
import { tailDeps, type SharerStats } from './social-tail';
import { hlNetwork } from '../lib/markets/network';
import type { PublicCall, PublicProfilePage, PublicProfileView, PublicStats } from '../lib/identity';

/**
 * Social v2 creator page data (/p/<name>; plan step 4, "On air → creator page"). Only PUBLIC profiles: anything else is
 * null (the route answers 404, the same as an unknown name). All from existing data: results % from the fills archive
 * (public-identity.ts), followers = active trader follows of the account (social-follow.ts), views / tails of the
 * account's tail links (social-tail.ts). No address and no dollar amount leaves here.
 */
export const CREATOR_RECENT = 20;

export type CreatorPage = {
  profile: PublicProfileView & { since: string };
  network: string;
  stats: PublicStats;
  /** The trader's fee tier (a word, never the volume); absent when unreadable. */
  tier?: PublicProfilePage['tier'];
  /** null = unavailable right now (the page shows "—"). */
  followers: number | null;
  tails: number | null;
  views: number | null;
  shares: number | null;
  /** The creator allows copying AND has the track record (Follow button). */
  copyable: boolean;
  /** Allows copying but can't be followed yet: "Not enough track record yet." Else null. */
  copyNote: string | null;
  calls: PublicCall[];
  totalCalls: number;
};

export type CreatorDeps = {
  profileByName: (name: string) => Promise<PublicProfile | null>;
  page: (name: string) => Promise<PublicProfilePage | null>;
  followers: (account: string) => Promise<number>;
  tailStats: (account: string) => Promise<SharerStats>;
  copyable: (account: string) => Promise<boolean>;
  /** Enough closed calls over enough days (social-follow.ts trackRecordOk)? Throws when unreadable (= not followable). */
  trackRecord: (account: string) => Promise<boolean>;
};

let override: Partial<CreatorDeps> | null = null;
export function setCreatorDepsForTests(deps: Partial<CreatorDeps> | null) { override = deps; }

export function creatorDeps(): CreatorDeps {
  const network = hlNetwork().name;
  return {
    profileByName: publicProfileByName,
    page: (name) => publicProfilePage(name, 0, network),
    followers: async (account) => { const d = followDeps(); if (!d) throw new Error('unavailable'); return d.followers(account); },
    tailStats: async (account) => { const d = tailDeps(); if (!d.store) throw new Error('unavailable'); return d.store.stats(d.network, [account]); },
    copyable: async (account) => { const d = followDeps(); return d ? d.copyable(account) : false; },
    trackRecord: async (account) => { const d = followDeps(); return d ? trackRecordOk(await d.trackRecord(account)) : false; },
    ...override,
  };
}

export async function creatorPage(name: string, deps: CreatorDeps): Promise<CreatorPage | null> {
  const profile = await deps.profileByName(name);
  if (!profile) return null;
  const page = await deps.page(profile.name);
  if (!page) return null;
  const [followers, tails, allows, track] = await Promise.all([
    deps.followers(profile.address).catch(() => null),
    deps.tailStats(profile.address).catch(() => null),
    deps.copyable(profile.address).catch(() => false),
    deps.trackRecord(profile.address).catch(() => false),
  ]);
  const copyable = allows && track;
  return {
    profile: page.profile, network: page.network, stats: page.stats, ...(page.tier ? { tier: page.tier } : {}),
    followers, tails: tails?.tails ?? null, views: tails?.views ?? null, shares: tails?.shares ?? null, copyable,
    copyNote: allows && !track ? NO_TRACK_RECORD : null,
    calls: page.calls.slice(0, CREATOR_RECENT), totalCalls: page.total,
  };
}
