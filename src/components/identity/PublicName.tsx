import { ANONYMOUS, publicView, type PublicProfile, type PublicProfileView } from '../../lib/identity';
import AvatarGlyph from './AvatarGlyph';

/**
 * A person as others see them (F5): avatar + @name linking to their profile while it is public, else "Anonymous".
 * Never shows an address: a full PublicProfile is narrowed with publicView first.
 */
export default function PublicName({ profile, size = 'sm', onNavigate }: {
  profile: PublicProfile | PublicProfileView | null | undefined; size?: 'sm' | 'md'; onNavigate?: (href: string) => void;
}) {
  const px = size === 'md' ? 28 : 20;
  if (!profile) return <span className={`idp-name is-${size} is-anon`}><span className="idp-avatar is-anon" style={{ width: px, height: px }} aria-hidden="true" />{ANONYMOUS}</span>;
  const view = publicView(profile);
  return (
    <a className={`idp-name is-${size}`} href={view.path} onClick={onNavigate ? (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
      event.preventDefault(); onNavigate(view.path);
    } : undefined}>
      <AvatarGlyph id={view.avatar} size={px} />@{view.name}
    </a>
  );
}
