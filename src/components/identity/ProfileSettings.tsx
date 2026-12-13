import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CopySimple, Globe } from '@phosphor-icons/react';
import { GlassIcon } from '../ui/GlassIcon';
import { AVATARS, avatarGlyph } from '../../lib/identity';
import { toast } from '../ToastProvider';
import { Button } from '../ui/Button';
import { Row } from '../ui/List';
import { Switch } from '../ui/Switch';
import { cx } from '../ui/cx';
import AvatarGlyph from './AvatarGlyph';
import { saveMyProfile, useMyPublicProfile } from './profile-store';
import { SETTINGS_API, useCopySettings, type CopySettings } from '../social/follow-api';
import { errorText, socialFetch } from '../markets/modes/social-api';
import '../../styles/identity.css';

/**
 * Account page → Profile card rows (F5): the avatar and "Public profile" on/off. Rendered inside the card's List (each
 * piece is a list item). Off by default. While on, others see the username, the avatar, the month joined and results
 * on closed calls (percent only) at /p/<name>; never the address or dollars.
 * Social v2: "Allow copying" under it (AllowCopyRow, also on Social → Following): needs the public profile.
 */
export default function ProfileSettings({ username, onNavigate }: { username: string | null; onNavigate?: (href: string) => void }) {
  const { profile, error } = useMyPublicProfile(username);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);

  const queryClient = useQueryClient();
  const save = async (change: { public?: boolean; avatar?: string }) => {
    if (busy) return;
    setBusy(true);
    const problem = await saveMyProfile(change);
    setBusy(false);
    // "Allow copying" needs the public profile: its row reads the new state.
    if (!problem && change.public !== undefined) void queryClient.invalidateQueries({ queryKey: ['social-settings'] });
    if (problem) toast(problem, 'error');
    else if (change.avatar) setPicking(false);
  };

  const blocked = !username ? 'Choose a username first' : profile?.problem ?? null;
  const loading = error ?? 'Loading';

  return (
    <>
      <Row
        leading={profile ? <AvatarGlyph id={profile.avatar} size={36} /> : <span className="idp-avatar is-anon acct-avatar-blank" aria-hidden="true" />}
        label="Avatar"
        sub={profile ? avatarGlyph(profile.avatar).label : loading}
        trailing={profile ? <Button variant="quiet" size="sm" aria-expanded={picking} onClick={() => setPicking((open) => !open)}>{picking ? 'Done' : 'Change'}</Button> : undefined}
      />
      {profile && picking && (
        <li className="ui-row-item acct-avatars">
          <div className="acct-avatar-grid" role="radiogroup" aria-label="Avatar">
            {AVATARS.map((id) => (
              <button key={id} type="button" role="radio" aria-checked={profile.avatar === id} aria-label={avatarGlyph(id).label} title={avatarGlyph(id).label}
                className={cx(profile.avatar === id && 'is-on')} disabled={busy} onClick={() => void save({ avatar: id })}>
                <AvatarGlyph id={id} size={36} />
              </button>
            ))}
          </div>
        </li>
      )}
      <Row
        leading={<GlassIcon icon={Globe} size="sm" variant="soft" className="acct-row-tile" />}
        label="Public profile"
        sub={!profile ? loading : blocked ? blocked : profile.public && profile.path
          ? <a className="acct-link" href={profile.path} onClick={onNavigate ? (event) => { event.preventDefault(); onNavigate(profile.path!); } : undefined}>{profile.path}</a>
          : 'Your name and closed-trade results, in percent'}
        trailing={<Switch ariaLabel="Public profile" checked={Boolean(profile?.public)} disabled={!profile || busy || (!profile.public && Boolean(blocked))}
          onCheckedChange={(on) => void save({ public: on })} />}
      />
      {username && <AllowCopyRow isPublic={profile ? profile.public : undefined} />}
    </>
  );
}

/** One line under the switch: what followers get and see. */
export const ALLOW_COPY_LINE = 'Followers copy your trades at their own size. They see %, never $.';

/**
 * Social v2 "Allow copying" (per account, off by default): followers' Spaces copy your new trades at their own size and
 * loss limit. Needs a public profile (the server refuses otherwise; turning the profile private stops every copy).
 * A list row (inside a List): the Account page's Profile card and Social → Following.
 */
export function AllowCopyRow({ isPublic }: { isPublic?: boolean }) {
  const queryClient = useQueryClient();
  const settings = useCopySettings(true);
  const [busy, setBusy] = useState(false);
  const data = settings.data;
  const publicNow = isPublic ?? data?.public ?? false;

  const save = async (allowCopy: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      const answer = await socialFetch<{ allowCopy: boolean }>(SETTINGS_API, { method: 'POST', body: { allowCopy } });
      queryClient.setQueryData<CopySettings>(['social-settings'], (old) => (old ? { ...old, allowCopy: answer.allowCopy } : old));
      toast(answer.allowCopy ? 'Others can copy you now' : 'Copying is off', 'success');
    } catch (error) { toast(errorText(error), 'error'); } finally { setBusy(false); }
  };

  const sub = !data ? (settings.isError ? 'Unavailable right now' : 'Loading')
    : !publicNow ? 'Make your profile public first'
    : ALLOW_COPY_LINE;
  return (
    <Row
      leading={<GlassIcon icon={CopySimple} size="sm" variant="soft" className="acct-row-tile" />}
      label="Allow copying"
      sub={sub}
      value={data && data.followers > 0 ? `${data.followers} copying` : undefined}
      trailing={<Switch ariaLabel="Allow copying" checked={Boolean(data?.allowCopy)} disabled={!data || busy || (!data.allowCopy && !publicNow)}
        onCheckedChange={(on) => void save(on)} />}
    />
  );
}
