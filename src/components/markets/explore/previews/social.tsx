import type { ModeId } from '../../../../lib/markets/registry';
import type { SocialTab } from '../../../../lib/markets/social-path';
import SocialWelcome from '../../../social/SocialWelcome';
import { noop } from './common';

/* ---------- Social: each tab's own picture and what it is (hover the gift card) ---------- */

function SocialPreview({ tab }: { tab: SocialTab }) {
  return <div className="xr-social" data-hue="social"><SocialWelcome tab={tab} ready onSignIn={noop} /></div>;
}

const TAB_OF: Partial<Record<ModeId, SocialTab>> = { crews: 'crews', showdown: 'showdown', climb: 'climb', treat: 'treat' };

/** Social's previews (loaded the first time Social is pointed at). */
export default function SocialPreviews({ mode }: { mode: ModeId }) {
  return <SocialPreview tab={TAB_OF[mode] ?? 'crews'} />;
}
