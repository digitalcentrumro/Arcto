import { avatarGlyph, type AvatarId } from '../../lib/identity';
import '../../styles/identity.css';

/** One of the 24 picked avatars (constant glyph data, never user input), tinted by its tone. */
export default function AvatarGlyph({ id, size = 24, label }: { id: AvatarId; size?: number; label?: string }) {
  const glyph = avatarGlyph(id);
  return (
    <span className={`idp-avatar is-${glyph.tone}`} style={{ width: size, height: size }} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <svg viewBox="0 0 24 24" width={Math.round(size * 0.62)} height={Math.round(size * 0.62)} focusable="false" dangerouslySetInnerHTML={{ __html: glyph.svg }} />
    </span>
  );
}
