// Every kit component imports this file, so the kit's styles load wherever any piece of the kit is used.
import '../../styles/ui.css';

/** Joins class names, skipping empty ones: cx('ui-button', primary && 'is-primary', className). */
export function cx(...names: Array<string | false | null | undefined | 0>): string {
  return names.filter(Boolean).join(' ');
}
